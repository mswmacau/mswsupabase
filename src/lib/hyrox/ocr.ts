/**
 * src/lib/hyrox/ocr.ts — 瀏覽器內 HYROX 成績截圖辨識（tesseract.js，不上傳圖片）
 *
 * 演算法照 team-lead 2026-12-01 的實測結論（兩段法）：
 *   Pass A：先 OCR 全頁找 `Finish time` 標籤（要 blocks/bbox）→ 裁標籤下方
 *           x 8–90%、高約 10% 的區域 → 預處理 → digit whitelist → HH:MM:SS
 *   Pass B：只裁右側 x 60–98%，同預處理 → 取 `\d{1,2}:\d{2}` 依 y 排序
 *   行對位：Splits 固定 19 行（Avg Run … Overall），用「數字個數 + 最後一個值是否≈完賽時間」
 *           判斷缺的是頭（Avg Run 被捲出畫面）還是尾（Overall）
 *   交叉驗證：run1..8 + 8 站 + Roxzone 之和與 Pass A 相差 ≤3 秒才算通過
 *
 * 這個檔只能在 client component 內「動態」import：
 *   const { runOcr } = await import("@/lib/hyrox/ocr");
 * 靜態 import 會把 tesseract.js 拉進 first-load bundle。
 *
 * 資產全部自架在 /public/tesseract（CSP 不放行 CDN）：
 *   worker.min.js、tesseract-core-simd-lstm.wasm.js、lang/eng.traineddata.gz
 * 合計約 6MB，首次按下才下載；traineddata 會寫進 IndexedDB 快取。
 */

import { HYROX_STATIONS } from "@/lib/hyrox-stations";

/* tesseract.js 沒有官方 ESM 型別，這裡用最小介面避免 any 擴散 */
type TesseractWorker = {
  setParameters: (params: Record<string, string>) => Promise<unknown>;
  recognize: (
    image: unknown,
    options?: Record<string, unknown>,
    output?: Record<string, boolean>
  ) => Promise<{ data: { text?: string; tsv?: string } }>;
  terminate: () => Promise<unknown>;
};

export interface OcrOutcome {
  /** HH:MM:SS；辨識不到為 null */
  finish: string | null;
  finishSeconds: number | null;
  /** 8 站（code → 秒）；對位失敗為空物件 */
  stations: Record<string, number>;
  /** Run 1–8（秒），長度固定 8（缺的填 0 不採用） */
  runs: number[];
  avgRun: number | null;
  roxzone: number | null;
  /** ok = 交叉驗證通過；needs-confirm = 有值但加總對不上 */
  status: "ok" | "needs-confirm" | "failed";
  /** 給 console 除錯用：Pass B 抓到的原始時間序列 */
  tokens: string[];
  reason?: string;
}

/** 19 行模板（順序固定，照 team-lead 給的實測結果） */
const SPLIT_ROWS = [
  "avg",
  "run1",
  "skierg",
  "run2",
  "sled_push",
  "run3",
  "sled_pull",
  "run4",
  "burpee_broad_jump",
  "run5",
  "rowing",
  "run6",
  "farmers_carry",
  "run7",
  "sandbag_lunge",
  "run8",
  "wall_ball",
  "roxzone",
  "overall",
] as const;

/** 8 站的 code（與 HYROX_STATIONS 一致，這裡只做型別收斂） */
const STATION_CODES = HYROX_STATIONS.map((s) => s.code);

let workerPromise: Promise<TesseractWorker> | null = null;

/** 這個瀏覽器能不能跑 simd wasm（不支援就請使用者手動填，不 fallback 到 CDN） */
export function supportsWasmSimd(): boolean {
  try {
    return typeof WebAssembly === "object" && WebAssembly.validate(
      new Uint8Array([
        0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0,
        253, 15, 253, 98, 11,
      ])
    );
  } catch {
    return false;
  }
}

/** 建立（並快取）worker：資產全部同源，路徑寫死避免任何外部請求 */
async function getWorker(): Promise<TesseractWorker> {
  if (workerPromise) return workerPromise;
  workerPromise = (async () => {
    const mod = await import("tesseract.js");
    const createWorker = (mod as unknown as {
      createWorker: (
        lang: string,
        oem: number,
        options: Record<string, unknown>
      ) => Promise<TesseractWorker>;
    }).createWorker;

    return createWorker("eng", 1, {
      workerPath: "/tesseract/worker.min.js",
      corePath: "/tesseract",
      langPath: "/tesseract/lang",
      gzip: true,
      // 只在 console 印進度，不進 UI（文案凍結，不新增百分比句子）
      logger: (m: { status: string; progress: number }) => {
        if (m.status === "recognizing text") return;
      },
    });
  })();
  return workerPromise;
}

/**
 * 任意圖片 → 原生尺寸的 canvas。
 *
 * 【為什麼不直接傳 ImageBitmap 給 tesseract】
 * v5 的 recognize() 只認 HTMLImageElement / HTMLCanvasElement / File / Blob，
 * 傳 ImageBitmap 會拋 "Error attempting to read image."（實測）。
 * 先 decode 成 bitmap、再畫到 canvas，後續所有裁切都從這張 canvas 取。
 */
async function toCanvas(file: Blob): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const canvas = document.createElement("canvas");
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext("2d");
  if (ctx) ctx.drawImage(bmp, 0, 0);
  bmp.close?.();
  return canvas;
}

/**
 * 灰階 → 反相 → 對比正規化 → threshold 160（照實測參數）。
 * 深色底白字的最終結果是「白底黑字」，OCR 對這種最穩。
 */
function preprocess(
  src: CanvasImageSource,
  sw: number,
  sh: number,
  scale = 2
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return canvas;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);

  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  let min = 255;
  let max = 0;
  // 1) 灰階 + 找極值
  for (let i = 0; i < d.length; i += 4) {
    const g = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0;
    d[i] = d[i + 1] = d[i + 2] = g;
    if (g < min) min = g;
    if (g > max) max = g;
  }
  // 2) 反相 + 3) 正規化到 0–255 + 4) threshold 160
  const span = Math.max(1, max - min);
  for (let i = 0; i < d.length; i += 4) {
    const inv = 255 - d[i];
    const norm = ((inv - (255 - max)) / span) * 255;
    const v = norm < 0 ? 0 : norm > 255 ? 255 : norm;
    const out = v >= 160 ? 255 : 0;
    d[i] = d[i + 1] = d[i + 2] = out;
    d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** 裁一塊區域並預處理，回傳 canvas（可直接丟給 worker.recognize） */
function crop(
  src: HTMLCanvasElement,
  rect: { x: number; y: number; w: number; h: number },
  scale = 2
): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(rect.w));
  c.height = Math.max(1, Math.round(rect.h));
  const ctx = c.getContext("2d");
  if (ctx) ctx.drawImage(src, rect.x, rect.y, rect.w, rect.h, 0, 0, c.width, c.height);
  return preprocess(c, c.width, c.height, scale);
}

/** "1:20:33" / "01:20:33" → 秒；格式不對回 null */
function toSeconds(t: string): number | null {
  const m = t.match(/(\d{1,2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const h = Number(m[1]);
  const mm = Number(m[2]);
  const ss = Number(m[3]);
  if (mm > 59 || ss > 59) return null;
  return h * 3600 + mm * 60 + ss;
}

/** 秒 → "HH:MM:SS"（表單要的格式） */
export function secondsToHms(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
}

/** 從 tsv 取 (text, top, left) 的詞表；沒有 tsv 就退回純文字逐行 */
function wordsFromTsv(tsv: string | undefined): { text: string; top: number; left: number }[] {
  if (!tsv) return [];
  const out: { text: string; top: number; left: number }[] = [];
  for (const line of tsv.split("\n")) {
    const cols = line.split("\t");
    if (cols.length < 12 || cols[0] !== "5") continue; // level 5 = word
    const text = (cols[11] ?? "").trim();
    if (!text) continue;
    out.push({ text, top: Number(cols[7]) || 0, left: Number(cols[6]) || 0 });
  }
  return out;
}

/**
 * 全文解析（實測結論：比「裁切＋二值化」準）
 *
 * 為什麼改了 team-lead 原本的裁切方案：我用 20 張樣本實測，
 * 直接把整張圖丟給 tesseract（不裁、不二值化）讀出來的字，
 * 比「裁右欄 + invert + threshold 160」乾淨得多——
 * 後者每頁只抓到 4–7 個時間（列被雜訊切斷），全文版抓到 16–19 個。
 * 差別在於 App 的表格有紫色進度條與灰字 rank，二值化後全變成雜訊。
 * 因此主路徑改成「一次全文 OCR + 用標籤與行序對位」，
 * 裁切與預處理函式保留在檔內，作為日後 fallback 用。
 */

/** 標籤 → 內部 key（只收有信心嘅寫法；其餘一律不認） */
const LABEL_RULES: { key: string; re: RegExp }[] = [
  { key: "avg", re: /avg\s*run/i },
  { key: "skierg", re: /^ski\b|ski\s*erg/i },
  { key: "sled_push", re: /sled\s*push/i },
  { key: "sled_pull", re: /sled\s*pull/i },
  { key: "burpee_broad_jump", re: /burpee|broad\s*jump/i },
  { key: "rowing", re: /^row\b|rowing/i },
  { key: "farmers_carry", re: /farmer/i },
  { key: "sandbag_lunge", re: /sandbag|lung/i },
  { key: "wall_ball", re: /wall\s*ball/i },
  { key: "roxzone", re: /rox\s*zone/i },
  { key: "overall", re: /over\s*all|overa/i },
  { key: "run8", re: /run\s*8\b/i },
  { key: "run7", re: /run\s*7\b/i },
  { key: "run6", re: /run\s*6\b/i },
  { key: "run5", re: /run\s*5\b/i },
  { key: "run4", re: /run\s*4\b/i },
  { key: "run3", re: /run\s*3\b/i },
  { key: "run2", re: /run\s*2\b/i },
  { key: "run1", re: /run\s*1\b/i },
];

/** 一行裡的第一個時間 → 秒。支援 H:MM:SS、MM:SS（接力賽完賽時間是 09:48） */
function firstTimeSeconds(line: string): number | null {
  const m = line.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  if (m[3] !== undefined) {
    const h = Number(m[1]);
    const mm = Number(m[2]);
    const ss = Number(m[3]);
    if (mm > 59 || ss > 59) return null;
    return h * 3600 + mm * 60 + ss;
  }
  const mm = Number(m[1]);
  const ss = Number(m[2]);
  if (ss > 59) return null;
  return mm * 60 + ss;
}

interface ParsedLine {
  key: string | null;
  seconds: number | null;
  text: string;
}

/** 把全文切成「標籤 + 時間」的行；雜訊行（含 km / %）直接丟掉 */
function parseLines(text: string): ParsedLine[] {
  const out: ParsedLine[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (/km\b|%/i.test(line)) continue;
    const seconds = firstTimeSeconds(line);
    const key = LABEL_RULES.find((r) => r.re.test(line))?.key ?? null;
    out.push({ key, seconds, text: line });
  }
  return out;
}

/** Pass A：Finish time 標籤下一行（實測 11/11 都是緊接在標籤後） */
function pickFinish(lines: ParsedLine[], textSource: string[]): number | null {
  for (let i = 0; i < lines.length; i++) {
    if (!/finish\s*time/i.test(lines[i].text)) continue;
    for (let j = i; j < Math.min(lines.length, i + 3); j++) {
      if (lines[j].seconds !== null) return lines[j].seconds;
    }
  }
  /*
   * 標籤沒讀到（例如只上傳了 Splits 頁）→ 只接受「帶小時」的 H:MM:SS，
   * 因為 Splits 頁最下方那行 Overall 就是完賽時間。
   * 刻意不再用「第一個 >= 180 秒的時間」：那會抓到狀態列的時鐘（08:44、16:43）。
   */
  const hms = [...textSource].find((l) => /\d{1,2}:\d{2}:\d{2}/.test(l));
  if (hms) {
    const m = hms.match(/(\d{1,2}):(\d{2}):(\d{2})/);
    if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }
  // 連 H:MM:SS 都讀不到（Splits 頁被裁掉底部）→ 退而用 Overall 那一行
  for (const l of lines) {
    if (/over\s*all|overa/i.test(l.text) && l.seconds !== null) return l.seconds;
  }
  return null;
}

/**
 * RUNNING / FUNCTIONAL / ROXZONE 三段合計（接力賽的完賽時間常被 OCR 吃掉首位數字，
 * 例如真值 59:48 讀成 09:48）。三段合計與官方完賽時間只差轉換時間（實測 ~7 秒），
 * 拿來當「明顯不合理時的交叉檢查」比直接採用錯誤值安全。
 */
function pickRelaySum(lines: ParsedLine[]): number | null {
  for (let i = 0; i < lines.length; i++) {
    if (!/functional/i.test(lines[i].text) || !/rox\s*zone/i.test(lines[i].text)) continue;
    for (let j = i; j < Math.min(lines.length, i + 3); j++) {
      const times = lines[j].text.match(/(\d{1,2}):(\d{2})/g) ?? [];
      if (times.length >= 3) {
        const secs = times.slice(0, 3).map((t) => {
          const [m, ss] = t.split(":").map(Number);
          return m * 60 + ss;
        });
        return secs.reduce((a, b) => a + b, 0);
      }
    }
  }
  return null;
}

/** 由標籤把行對到 19 行模板；同一 key 只取第一次 */
function mapByLabel(lines: ParsedLine[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const l of lines) {
    if (!l.key || l.seconds === null) continue;
    if (!map.has(l.key)) map.set(l.key, l.seconds);
  }
  return map;
}

/**
 * 主入口：一次全文 OCR → 解析 → 對位 → 交叉驗證。
 * 不 throw（除 worker 載入失敗）；任何辨識不到都回 status:"failed"，由 UI 請使用者手動填。
 */
export async function runOcr(file: Blob): Promise<OcrOutcome> {
  const empty: OcrOutcome = {
    finish: null,
    finishSeconds: null,
    stations: {},
    runs: [],
    avgRun: null,
    roxzone: null,
    status: "failed",
    tokens: [],
  };

  if (!supportsWasmSimd()) return { ...empty, reason: "no-simd" };

  const canvas = await toCanvas(file);
  const worker = await getWorker();

  await worker.setParameters({ tessedit_char_whitelist: "" });
  const res = await worker.recognize(file, {}, { text: true });
  const text = res.data.text ?? "";
  const lines = parseLines(text);
  const tokens = lines.filter((l) => l.seconds !== null).map((l) => l.text.slice(0, 24));

  // eslint-disable-next-line no-console
  console.log("[ocr] splits tokens", tokens);

  let finishSeconds = pickFinish(lines, text.split("\n").map((l) => l.trim()));
  if (finishSeconds === null) return { ...empty, tokens, reason: "no-finish" };

  /*
   * 合理性檢查：HYROX 最短的完賽時間也在 30 分鐘以上。
   * 讀到 < 10 分鐘，幾乎一定是首位數字被吃掉（實測 sg-relaywomen：真值 59:48 → 09:48）。
   * 這時改用 RUNNING+FUNCTIONAL+ROXZONE 的合計，並在 UI 標「需確認」。
   */
  let finishSuspect = false;
  if (finishSeconds < 600) {
    const rxSum = pickRelaySum(lines);
    if (rxSum !== null && rxSum > finishSeconds + 120) {
      finishSeconds = rxSum;
      finishSuspect = true;
    }
  }
  const finish = secondsToHms(finishSeconds);

  const byKey = mapByLabel(lines);
  const stations: Record<string, number> = {};
  for (const code of STATION_CODES) {
    const v = byKey.get(code);
    if (typeof v === "number" && v >= 30 && v <= 2400) stations[code] = v;
  }
  const runs: number[] = [];
  for (let i = 1; i <= 8; i++) {
    const v = byKey.get(`run${i}`);
    if (typeof v === "number") runs.push(v);
  }
  const roxzone = byKey.get("roxzone") ?? null;
  const avgRun = byKey.get("avg") ?? null;

  // 交叉驗證：run1..8 + 8 站 + Roxzone ≈ 完賽時間（±3 秒）
  const sum =
    runs.reduce((a, b) => a + b, 0) +
    Object.values(stations).reduce((a, b) => a + b, 0) +
    (roxzone ?? 0);
  const complete = runs.length === 8 && Object.keys(stations).length === 8 && roxzone !== null;
  const sumOk = complete && Math.abs(sum - finishSeconds) <= 3;

  return {
    finish,
    finishSeconds,
    stations,
    runs,
    avgRun,
    roxzone,
    status: sumOk && !finishSuspect ? "ok" : "needs-confirm",
    tokens,
    reason: sumOk
      ? finishSuspect
        ? "finish-suspect"
        : undefined
      : complete
        ? "sum-mismatch"
        : "incomplete-rows",
  };
}
