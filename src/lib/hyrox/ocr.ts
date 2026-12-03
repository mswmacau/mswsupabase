/**
 * src/lib/hyrox/ocr.ts — 瀏覽器內 HYROX 成績截圖辨識（tesseract.js，圖片不外傳）
 *
 * 【2026-12-01 第二版：就近指派】第一版把「偵測到的時間序列」按出現順序對到
 * 19 行模板，只要漏一行，後面全部位移一格，造成「8 站只中 0–5 個」。
 * 這版改成 team-lead 指定的 proximity assignment：
 *   1. 整張 OCR（含 tsv），取所有時間 token 的 y 座標
 *   2. 用「讀得到的站名標籤」當錨點（標籤只用來定位，不用來決定時間值）
 *   3. 錨點之間線性插值出每行預期 y，逐行找最近且 |Δy| < 0.45×行距 的 token
 *   4. 距離太遠就留空，**不會往下一個補**（漏行只空一格，不整體位移）
 *   5. 只對留空的行做逐行小裁切重辨識（每張上限 6 行）
 *
 * 其餘照舊：
 *   · 完賽時間：`Finish time` 下一行；接力賽 MM:SS 被吃首位時用
 *     RUNNING+FUNCTIONAL+ROXZONE 合計回推並標「需確認」
 *   · 交叉驗證：run1..8 + 8 站 + Roxzone 與完賽時間差 ≤3 秒才算通過
 *
 * 這個檔只能在 client component 內「動態」import（靜態 import 會進 first-load bundle）：
 *   const { runOcr } = await import("@/lib/hyrox/ocr");
 *
 * 資產全部自架在 /public/tesseract（CSP 不放行 CDN）：
 *   worker.min.js、tesseract-core-simd-lstm.wasm.js、lang/eng.traineddata.gz
 * 合計約 5.8MB，首次按下才下載；traineddata 會寫進 IndexedDB 快取。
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
  /** 8 站（code → 秒）；對不出來的站不會出現 */
  stations: Record<string, number>;
  /** Run 1–8（秒），只放有值的 */
  runs: number[];
  avgRun: number | null;
  roxzone: number | null;
  /** ok = 交叉驗證通過；needs-confirm = 有值但加總對不上／有空格 */
  status: "ok" | "needs-confirm" | "failed";
  /** 完賽頁的三個分項（RUNNING / FUNCTIONAL / ROXZONE），用於分組驗算 */
  runningSeconds: number | null;
  functionalSeconds: number | null;
  roxTargetSeconds: number | null;
  /**
   * 三個子集合的驗算結果（各自獨立）：
   *  · runs：sum(run1..8) vs RUNNING
   *  · stations：sum(8 站) vs FUNCTIONAL
   *  · roxzone：Roxzone vs ROXZONE
   */
  checks: {
    runs: { state: "ok" | "short" | "unknown"; diff: number | null };
    stations: { state: "ok" | "short" | "unknown"; diff: number | null };
    roxzone: { state: "ok" | "short" | "unknown"; diff: number | null };
  };
  /** Race result 頁首四欄（地點／類別／年齡組／日期）；解析不到為 null */
  header: {
    place: string | null;
    divisionText: string | null;
    /** 對應到現有 8 個 division code；對不上為 null（不猜） */
    divisionCode: string | null;
    ageGroup: string | null;
    dateISO: string | null;
  } | null;
  /** 除錯用：19 行模板逐格是否有值 */
  filled: boolean[];
  /** 除錯用：token 的 y 序列取樣（前 5、後 5） */
  tokens: string[];
  reason?: string;
}

/** 19 行模板（順序固定，照 team-lead 給的官方順序） */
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

type SplitKey = (typeof SPLIT_ROWS)[number];

/** 8 站的 code（與 HYROX_STATIONS 一致） */
const STATION_CODES = HYROX_STATIONS.map((s) => s.code);

/** 每張圖最多重試幾行（成本控制） */
const MAX_ROW_RETRY = 6;

/** 站名 → 模板 key。標籤只用來當錨點 */
const LABEL_RULES: { key: SplitKey; re: RegExp }[] = [
  { key: "avg", re: /avg\s*run/i },
  { key: "skierg", re: /ski\s*erg|^ski\b/i },
  { key: "sled_push", re: /sled\s*pu(?!l)/i },
  { key: "sled_pull", re: /sled\s*pu|sled\s*pi/i },
  { key: "burpee_broad_jump", re: /burpee|broad\s*ju/i },
  { key: "rowing", re: /row(ing)?\b/i },
  { key: "farmers_carry", re: /farmer/i },
  { key: "sandbag_lunge", re: /sandbag|lung/i },
  { key: "wall_ball", re: /wall\s*ba/i },
  { key: "roxzone", re: /rox\s*zon/i },
  { key: "overall", re: /over\s*all|overa/i },
  { key: "run1", re: /run\s*1\b/i },
  { key: "run2", re: /run\s*2\b/i },
  { key: "run3", re: /run\s*3\b/i },
  { key: "run4", re: /run\s*4\b/i },
  { key: "run5", re: /run\s*5\b/i },
  { key: "run6", re: /run\s*6\b/i },
  { key: "run7", re: /run\s*7\b/i },
  { key: "run8", re: /run\s*8\b/i },
];

let workerPromise: Promise<TesseractWorker> | null = null;

/** 這個瀏覽器能不能跑 simd wasm（不支援就請使用者手動填，不 fallback 到 CDN） */
export function supportsWasmSimd(): boolean {
  try {
    return (
      typeof WebAssembly === "object" &&
      WebAssembly.validate(
        new Uint8Array([
          0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65,
          0, 253, 15, 253, 98, 11,
        ])
      )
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
    const createWorker = (
      mod as unknown as {
        createWorker: (
          lang: string,
          oem: number,
          options: Record<string, unknown>
        ) => Promise<TesseractWorker>;
      }
    ).createWorker;

    return createWorker("eng", 1, {
      workerPath: "/tesseract/worker.min.js",
      corePath: "/tesseract",
      langPath: "/tesseract/lang",
      gzip: true,
      logger: () => {},
    });
  })();
  return workerPromise;
}

/**
 * 任意圖片 → 原生尺寸 canvas。
 * v5 的 recognize() 只認 HTMLImageElement / HTMLCanvasElement / File / Blob；
 * 傳 ImageBitmap 會拋 "Error attempting to read image."（實測）。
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

/** 灰階 → 反相 → 對比正規化 → threshold 160（只用於逐行重試） */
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
  for (let i = 0; i < d.length; i += 4) {
    const g = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0;
    d[i] = d[i + 1] = d[i + 2] = g;
    if (g < min) min = g;
    if (g > max) max = g;
  }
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

/** 裁一塊區域並預處理，回傳 canvas */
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

/** 秒 → "HH:MM:SS" */
export function secondsToHms(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
}

/**
 * 英文類別 → 現有 8 個 division code（白客確認 code 不可變，缺的 4 類不硬映）。
 * 對不上回 null，讓使用者自己選；硬映會把 Pro 成績混進普通雙人榜。
 */
export function mapDivisionText(text: string): string | null {
  const t = text.toLowerCase();
  // 2026-12-03：DB 已補 4 類（白客 SQL），接力與 Pro 雙人現在可以對上
  if (/relay/.test(t)) {
    if (/mixed/.test(t)) return "mixed_relay";
    if (/women/.test(t)) return "women_relay";
    if (/men/.test(t)) return "men_relay";
    return null;
  }
  if (/double/.test(t)) {
    if (/mixed/.test(t)) return "mixed_double";
    if (/pro/.test(t)) {
      if (/women/.test(t)) return "women_double_pro";
      if (/men/.test(t)) return "men_double_pro";
      return null;
    }
    if (/women/.test(t)) return "women_double";
    if (/men/.test(t)) return "men_double";
    return null;
  }
  if (/pro/.test(t)) {
    if (/women/.test(t)) return "women_open_pro";
    if (/men/.test(t)) return "men_open_pro";
    return null;
  }
  if (/women/.test(t)) return "women_open";
  if (/men/.test(t)) return "men_open";
  return null;
}

/**
 * Race result 頁首：`🇨🇳 Shenzhen · Pro Doubles Men · 35-39 · 16 8月 26`
 * 容忍國旗 emoji（OCR 常讀成亂碼）、`·` 分隔符與多餘空白。
 */
export function parseHeader(text: string): NonNullable<OcrOutcome["header"]> | null {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  // 頁首固定接在 "Race result" 之後；找不到就退回「含城市／類別關鍵字的那一行」
  const idx = lines.findIndex((l) => /race\s*result/i.test(l));
  const line =
    (idx >= 0 ? lines[idx + 1] : undefined) ??
    lines.find((l) => /(men|women|mixed|relay|double)/i.test(l) && /\d/.test(l));
  if (!line) return null;

  // 分隔符在 OCR 下會變形（· « ° - 等）→ 先全部換成 " - "，再按「空格-空格」切
  const norm = line.replace(/[·•‧・«»°•]/g, " - ").replace(/\s+/g, " ").trim();
  const segs = norm.split(/\s+-\s+/).map((x) => x.trim()).filter(Boolean);

  // 地點：第一段去掉國旗／emoji／標點，只留字母
  const place =
    (segs[0] ?? "")
      .replace(/[\u{1F1E6}-\u{1F1FF}]/gu, " ")
      .replace(/[^\p{L}\s'-]/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^(?:[a-z]{1,3}\s+)+/, "")
      .trim() || null;

  const divisionText =
    segs.find((x) => /(open|pro|doubles?|relay|mixed)\s*(men|women|doubles?)/i.test(x)) ??
    segs.find((x) => /^(men|women|mixed)\b/i.test(x)) ??
    null;

  const ageMatch = line.match(/\b(\d{2})\s*[-–]\s*(\d{2})\b/);
  const ageGroup = ageMatch ? `${ageMatch[1]}-${ageMatch[2]}` : null;

  // 日期：`16 8月 26` 或 `21 Nov 26`（英文月份）；兩種都容錯
  const MONTHS = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
  let dateISO: string | null = null;
  const en = line.match(/(\d{1,2})\s*([A-Za-z]{3,9})\.?\s*(\d{2,4})\b/);
  const zh = line.match(/(\d{1,2})\s*(\d{1,2})\s*月\s*(\d{2,4})/);
  const build = (d: string, m: string, y: string) => {
    const dd = Number(d);
    const mm = Number(m);
    let yy = Number(y);
    if (yy < 100) yy += 2000;
    return mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31
      ? `${yy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`
      : null;
  };
  if (zh) dateISO = build(zh[1], zh[2], zh[3]);
  else if (en) {
    const mi = MONTHS.indexOf(en[2].slice(0, 3).toLowerCase());
    if (mi >= 0) dateISO = build(en[1], String(mi + 1), en[3]);
  }

  return {
    place,
    divisionText,
    divisionCode: divisionText ? mapDivisionText(divisionText) : null,
    ageGroup,
    dateISO,
  };
}

/** OCR 的一行（含 y 中心座標） */
interface Row {
  y: number;
  text: string;
  seconds: number | null;
  key: SplitKey | null;
}

/**
 * tsv → 行（level 5 = word）。
 * 同一行的判定：與上一行的 top 相差 ≤ 14px（1080 高的截圖行距約 50px）。
 */
function rowsFromTsv(tsv: string | undefined): Row[] {
  if (!tsv) return [];
  const words: { text: string; top: number }[] = [];
  for (const line of tsv.split("\n")) {
    const c = line.split("\t");
    if (c.length < 12 || c[0] !== "5") continue;
    const text = (c[11] ?? "").trim();
    if (!text) continue;
    words.push({ text, top: Number(c[7]) || 0 });
  }
  if (!words.length) return [];

  words.sort((a, b) => a.top - b.top);
  const rows: Row[] = [];
  let cur: typeof words = [];
  let curTop = words[0].top;
  const flush = () => {
    if (!cur.length) return;
    const text = cur.map((w) => w.text).join(" ");
    const y = cur.reduce((s, w) => s + w.top, 0) / cur.length;
    rows.push({
      y,
      text,
      seconds: firstTimeSeconds(text),
      key: LABEL_RULES.find((r) => r.re.test(text))?.key ?? null,
    });
    cur = [];
  };
  for (const w of words) {
    if (cur.length && w.top - curTop > 14) {
      flush();
      curTop = w.top;
    }
    if (!cur.length) curTop = w.top;
    cur.push(w);
  }
  flush();
  return rows;
}

/** 取某一行的時間（該行沒有就往下找 1 行，處理 OCR 換行） */
function rowSeconds(rows: Row[], i: number): number | null {
  const cur = rows[i];
  if (cur?.seconds !== null && cur?.seconds !== undefined) return cur.seconds;
  const nxt = rows[i + 1];
  if (nxt && Math.abs(nxt.y - (cur?.y ?? 0)) < 20 && nxt.seconds !== null) return nxt.seconds;
  return null;
}

/** 完賽時間：Finish time 下一行；退而用 Overall；再退用帶小時的 H:MM:SS */
function pickFinish(rows: Row[]): number | null {
  for (let i = 0; i < rows.length; i++) {
    if (!/finish\s*time/i.test(rows[i].text)) continue;
    for (let j = i; j < Math.min(rows.length, i + 3); j++) {
      const v = rowSeconds(rows, j);
      if (v !== null) return v;
    }
  }
  const hms = rows.find((r) => /\d{1,2}:\d{2}:\d{2}/.test(r.text));
  if (hms) {
    const m = hms.text.match(/(\d{1,2}):(\d{2}):(\d{2})/);
    if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }
  for (const r of rows) {
    if (/over\s*all|overa/i.test(r.text) && r.seconds !== null) return r.seconds;
  }
  return null;
}

/**
 * 完賽頁的分項列：`RUNNING  FUNCTIONAL  ROXZONE` 三個標籤同一行，
 * 下一行就是 `46:25  59:17  09:11`。取這三個值做分組驗算。
 */
function pickTriple(
  rows: Row[]
): { running: number; functional: number; roxzone: number } | null {
  for (let i = 0; i < rows.length; i++) {
    const t = rows[i].text;
    if (!/running/i.test(t) || !/functional/i.test(t)) continue;
    for (let j = i; j < Math.min(rows.length, i + 3); j++) {
      const times = rows[j].text.match(/(\d{1,2}):(\d{2})/g) ?? [];
      if (times.length >= 3) {
        const [a, b, c] = times.slice(0, 3).map((x) => {
          const [m, s] = x.split(":").map(Number);
          return m * 60 + s;
        });
        return { running: a, functional: b, roxzone: c };
      }
    }
  }
  return null;
}

/** RUNNING / FUNCTIONAL / ROXZONE 三段合計（接力賽完賽時間被吃首位時用） */
function pickRelaySum(rows: Row[]): number | null {
  for (let i = 0; i < rows.length; i++) {
    if (!/functional/i.test(rows[i].text) || !/rox\s*zon/i.test(rows[i].text)) continue;
    for (let j = i; j < Math.min(rows.length, i + 3); j++) {
      const times = rows[j].text.match(/(\d{1,2}):(\d{2})/g) ?? [];
      if (times.length >= 3) {
        return times
          .slice(0, 3)
          .map((t) => {
            const [m, s] = t.split(":").map(Number);
            return m * 60 + s;
          })
          .reduce((a, b) => a + b, 0);
      }
    }
  }
  return null;
}

/**
 * 就近指派：時間 token 依 y 對到 19 行模板。
 * 錨點（有標籤的行）先固定 → 錨點之間插值 → 每行取最近且 <0.45×行距 的 token。
 */
function assignByProximity(
  rows: Row[],
  step: number
): { slots: (number | null)[]; expectY: (number | null)[]; anchors: number } {
  const slots: (number | null)[] = new Array(SPLIT_ROWS.length).fill(null);
  const expectY: (number | null)[] = new Array(SPLIT_ROWS.length).fill(null);
  const used = new Set<Row>();

  const anchors: { idx: number; y: number }[] = [];
  for (const r of rows) {
    if (!r.key || r.seconds === null) continue;
    const idx = SPLIT_ROWS.indexOf(r.key);
    if (idx < 0 || slots[idx] !== null) continue;
    slots[idx] = r.seconds;
    expectY[idx] = r.y;
    used.add(r);
    anchors.push({ idx, y: r.y });
  }
  anchors.sort((a, b) => a.idx - b.idx);

  const candidates = rows.filter((r) => r.seconds !== null && !used.has(r));
  for (let i = 0; i < SPLIT_ROWS.length; i++) {
    if (slots[i] !== null) continue;

    const left = [...anchors].reverse().find((a) => a.idx < i) ?? null;
    const right = anchors.find((a) => a.idx > i) ?? null;
    let y: number;
    if (left && right) {
      y = left.y + ((right.y - left.y) * (i - left.idx)) / (right.idx - left.idx);
    } else if (left) {
      y = left.y + step * (i - left.idx);
    } else if (right) {
      y = right.y - step * (right.idx - i);
    } else {
      const first = rows.find((r) => r.seconds !== null);
      if (!first) break;
      y = first.y + step * i;
    }
    expectY[i] = y;

    let best: Row | null = null;
    let bestD = Infinity;
    for (const c of candidates) {
      if (used.has(c)) continue;
      const d = Math.abs(c.y - y);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    if (best && bestD <= step * 0.45) {
      slots[i] = best.seconds;
      used.add(best);
    }
  }

  return { slots, expectY, anchors: anchors.length };
}

/** token 的 y 序列取樣（前 5、後 5），給 console 與報告對照 */
function sampleTokens(rows: Row[]): string[] {
  const t = rows
    .filter((r) => r.seconds !== null)
    .map((r) => `y${Math.round(r.y)}:${r.text.slice(0, 12)}`);
  if (t.length <= 10) return t;
  return [...t.slice(0, 5), "…", ...t.slice(-5)];
}

/**
 * 主入口：全文 OCR → 就近指派 → 逐行重試 → 交叉驗證。
 * 不 throw（除 worker 載入失敗）；辨識不到一律 status:"failed"。
 */
export async function runOcr(
  /**
   * ISSUE-90：第一張（完賽證明）可為 null——使用者可能只上傳「項目時間截圖」，
   * 那就只從第二張辨識分段。兩張都缺時回 failed。
   */
  file: Blob | null,
  tableFile?: Blob | null
): Promise<OcrOutcome> {
  const empty: OcrOutcome = {
    finish: null,
    finishSeconds: null,
    stations: {},
    runs: [],
    avgRun: null,
    roxzone: null,
    status: "failed",
    header: null,
    runningSeconds: null,
    functionalSeconds: null,
    roxTargetSeconds: null,
    checks: {
      runs: { state: "unknown", diff: null },
      stations: { state: "unknown", diff: null },
      roxzone: { state: "unknown", diff: null },
    },
    filled: new Array(SPLIT_ROWS.length).fill(false),
    tokens: [],
  };

  if (!supportsWasmSimd()) return { ...empty, reason: "no-simd" };

  /*
   * ISSUE-90：允許只給第二張（項目時間截圖）。此時把第二張當主要圖辨識一次，
   * 不再重複 recognize 同一張（tableFile 之後設為 null，避免跑兩次拖慢）。
   */
  const primary = file ?? tableFile;
  if (!primary) return empty;
  const secondary = file ? tableFile : null;

  const canvas = await toCanvas(secondary ?? primary);
  const worker = await getWorker();

  await worker.setParameters({ tessedit_char_whitelist: "" });
  /*
   * 兩張圖分工（2026-12-01 A2）：
   *   第 1 張（完賽證明）→ 完賽時間 + RUNNING/FUNCTIONAL/ROXZONE
   *   第 2 張（項目時間截圖）→ Splits 表格
   * 只有一張時：同一張同時當兩者（表格頁也能單獨用）。
   */
  const primaryRes = await worker.recognize(primary, {}, { text: true, tsv: true });
  const rows = rowsFromTsv(primaryRes.data.tsv);
  /** Race result 頁首（地點／類別／年齡組／日期）：任何分支都要帶出去 */
  const header = parseHeader(primaryRes.data.text ?? "");
  // eslint-disable-next-line no-console
  console.log("[ocr] header " + JSON.stringify(header));

  let tableRows = rows;
  if (secondary) {
    const tableRes = await worker.recognize(secondary, {}, { text: true, tsv: true });
    tableRows = rowsFromTsv(tableRes.data.tsv);
  }

  /*
   * 右欄裁切重試（2026-12-01）：
   * 實測 gz-doubleswomen / gz-relaymixed 這兩張，全文 OCR 只抓到 4–6 個時間
   * （版面分析把整張表格當成一塊圖），但同一張圖只裁右欄（x 55–95%）就抓到 17–18 個。
   * 所以「全文時間行 < 12」時，再試一次右欄裁切；哪一種抓到較多就用哪一種。
   * 不針對特定檔案放寬門檻，只是多跑一次。
   */
  const timeRowsOf = (rs: Row[]) => rs.filter((r) => r.seconds !== null).length;
  /** 用過裁切 → y 是裁切座標，不能再拿去整張圖逐行重試 */
  let usedCropFallback = false;

  /*
   * 「明確只辨分段表」（2026-12-03）：呼叫端 file === null 且給了 tableFile，
   * 表示使用者按的是「自動辨識（項目時間與分段）」，這張圖就**是**分段表。
   * 此時下面那個「有時間的行 >= 12 才算表格」的門檻不該再套用——
   * 那個門檻的用途是「從一張不知是什麼的圖裡猜它是不是分段表」，
   * 一旦使用者已指定，猜錯只會把合法分段圖（低解析度、只抓到 8–11 行）直接判失敗。
   * 反之，走第一張（完賽證明）路徑時門檻照舊，避免把完賽頁誤判成表格。
   */
  const splitOnly = file === null && !!tableFile;

  /*
   * 表格重試（2026-12-02）：手機截圖被壓到 720 寬時，全文與「右欄裁切」都可能只抓到
   * 幾個時間 → 使用者看到「只有完賽時間、8 站空白」。這裡依序試三種策略，取抓到最多的：
   *   1) 全文（上面已跑）
   *   2) 右欄裁切（原圖座標）
   *   3) 右欄裁切 → 放大 2 倍 → 反相＋threshold 160（低解析度截圖靠這步救）
   *
   * splitOnly（2026-12-03）：原本 `!tableFile` 會讓「只辨第二張」模式整個跳過這裡，
   * 而那些在兩張圖模式下靠右欄裁切才救得回來的手機截圖（實測 gz-openwomen /
   * gz-doubleswomen），單獨辨識時就只剩 2–4 行 → 8 站全空。裁切用的就是
   * tableFile（= 第二張）與它的 canvas，這條路徑本來就成立，所以一併開放。
   */
  if (timeRowsOf(tableRows) < 12 && (!tableFile || splitOnly)) {
    const rect = {
      left: Math.round(canvas.width * 0.55),
      top: Math.round(canvas.height * 0.1),
      width: Math.round(canvas.width * 0.4),
      height: Math.round(canvas.height * 0.85),
    };
    try {
      const rr = await worker.recognize(
        tableFile ?? file,
        { rectangle: rect },
        { text: true, tsv: true }
      );
      const cropped = rowsFromTsv(rr.data.tsv);
      if (timeRowsOf(cropped) > timeRowsOf(tableRows)) {
        tableRows = cropped;
        usedCropFallback = true;
      }
    } catch {
      /* 策略 2 失敗就往下 */
    }

    if (timeRowsOf(tableRows) < 12) {
      try {
        const upscaled = crop(
          canvas,
          { x: rect.left, y: rect.top, w: rect.width, h: rect.height },
          2
        );
        const rr2 = await worker.recognize(upscaled, {}, { text: true, tsv: true });
        const rows2 = rowsFromTsv(rr2.data.tsv);
        if (timeRowsOf(rows2) > timeRowsOf(tableRows)) {
          tableRows = rows2;
          usedCropFallback = true;
        }
      } catch {
        /* 策略 3 失敗就沿原結果 */
      }
    }
  }

  let finishSeconds = pickFinish(rows) ?? pickFinish(tableRows);
  /*
   * 完賽時間與表格分屬兩張圖（完賽頁 / Splits 頁），所以這裡不再「沒 finish 就整張失敗」：
   * 只有表格時仍回分段，status 一律 needs-confirm（沒有完賽時間無法驗算，不自動套用）。
   */
  const timeRowCountEarly = tableRows.filter((r) => r.seconds !== null).length;
  // splitOnly（明確指定只辨分段表）不套用行數門檻，見上方 splitOnly 註解
  const tableLikely = splitOnly || timeRowCountEarly >= 12;
  if (finishSeconds === null && !tableLikely) {
    return { ...empty, header, tokens: sampleTokens(rows), reason: "no-finish" };
  }

  /*
   * 合理性檢查：HYROX 最短也在 30 分鐘以上。讀到 < 10 分鐘幾乎一定是首位被吃掉
   * （實測 sg-relaywomen 真值 59:48 → 09:48），改用 RUNNING+FUNCTIONAL+ROXZONE 合計。
   */
  let finishSuspect = false;
  if (finishSeconds !== null && finishSeconds < 600) {
    const rxSum = pickRelaySum(rows) ?? pickRelaySum(tableRows);
    if (rxSum !== null && rxSum > finishSeconds + 120) {
      finishSeconds = rxSum;
      finishSuspect = true;
    }
  }

  // 行距：用有時間的行的中位數間距；估不到就用 50px
  const ys = tableRows.filter((r) => r.seconds !== null).map((r) => r.y);
  const gaps: number[] = [];
  for (let i = 1; i < ys.length; i++) {
    const d = ys[i] - ys[i - 1];
    if (d > 8) gaps.push(d);
  }
  gaps.sort((a, b) => a - b);
  const step = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 50;

  const { slots, expectY, anchors } = assignByProximity(tableRows, step);

  /*
   * 右欄裁切的路徑沒有站名（標籤在裁切區外），只能按順序對位；
   * 而裁切從 y=10% 開始，Avg Run 通常已被切掉，所以整體要往後挪一格，
   * 否則 Run 1 會被當成 Avg Run、後面全部位移（實測 doubleswomen 就是這樣）。
   * 只有 19 個 token（含 Overall、Avg 也在）時才不挪。
   */
  const tokenCount = slots.filter((v) => v !== null).length;
  if (usedCropFallback && tokenCount > 0 && tokenCount < 19) {
    slots.unshift(null);
    slots.pop();
    expectY.unshift(null);
    expectY.pop();
  }

  /*
   * 表格存在性判斷：只有完賽頁（沒有 Splits 表）時，整頁只有狀態列時鐘、
   * 「View 1 race together 59:48」等雜訊，硬套 19 行會把它們填進 Run 1 / Avg Run
   * （實測出現 Run 1 = 4880:33）。
   *
   * 判準用「有時間的行數」而不是「標籤錨點數」：實測 Splits 頁的站名標籤只讀得到
   * 3–5 個（team-lead 的 2–9/19 完全正確），用錨點數會把真的表格判成不存在。
   * 完賽頁最多 8 行有時間（時鐘、三段、finish、Avg Pace…），Splits 頁 16–19 行，
   * 所以門檻取 12。
   */
  const timeRowCount = tableRows.filter((r) => r.seconds !== null).length;
  /*
   * splitOnly（明確指定只辨分段表）→ 直接視為表格存在，不再用 12 行門檻。
   * 仍保留後面 filledCount >= 6 的「太零星就整組留空」保護，避免亂填。
   */
  const tablePresent = splitOnly || timeRowCount >= 12;

  // 逐行重試：只補「留空」的行，上限 MAX_ROW_RETRY
  const retryIdx = tablePresent && !usedCropFallback
    ? slots
        .map((v, i) => (v === null && expectY[i] !== null ? i : -1))
        .filter((i) => i >= 0)
        .slice(0, MAX_ROW_RETRY)
    : [];

  if (retryIdx.length) {
    await worker.setParameters({ tessedit_char_whitelist: "0123456789:" });
    for (const i of retryIdx) {
      const y = expectY[i] as number;
      const top = Math.max(0, y - step * 0.35);
      const rect = {
        x: canvas.width * 0.55,
        y: top,
        w: canvas.width * 0.4,
        h: Math.min(canvas.height - top, step * 0.8),
      };
      try {
        const r = await worker.recognize(crop(canvas, rect, 2), {}, { text: true });
        const v = firstTimeSeconds((r.data.text ?? "").replace(/\s+/g, " "));
        if (v !== null && v >= 30 && v <= 3600) slots[i] = v;
      } catch {
        /* 單行失敗不影響其他行 */
      }
    }
    await worker.setParameters({ tessedit_char_whitelist: "" });
  }

  /*
   * 站主要求「看不清就留空，不要猜」：表格若只對到零星幾格（例如完賽頁底部剛好露出的
   * 一兩行），寧可整組當作沒有，也不要填 2 段跑步讓使用者誤以為抓到了。
   * 門檻 6 格＝至少要有「Avg＋Run1＋兩站」這種規模才值得顯示。
   */
  const filledCount = slots.filter((v) => v !== null).length;
  const effectivelyPresent = tablePresent && filledCount >= 6;

  const at = (key: SplitKey) =>
    effectivelyPresent ? slots[SPLIT_ROWS.indexOf(key)] : null;
  const stations: Record<string, number> = {};
  for (const code of STATION_CODES) {
    const v = at(code as SplitKey);
    if (typeof v === "number" && v >= 30 && v <= 2400) stations[code] = v;
  }
  const runs: number[] = [];
  for (let i = 1; i <= 8; i++) {
    const v = at(`run${i}` as SplitKey);
    if (typeof v === "number") runs.push(v);
  }
  const avgRun = at("avg");
  const roxzone = at("roxzone");

  const sum =
    runs.reduce((a, b) => a + b, 0) +
    Object.values(stations).reduce((a, b) => a + b, 0) +
    (roxzone ?? 0);
  const complete =
    runs.length === 8 && Object.keys(stations).length === 8 && roxzone !== null;

  /*
   * 分組驗算（2026-12-01 升級）：
   * 原本用「全部加總 ≈ Overall」，只要漏一站就一定不過；改成拿完賽頁的
   * RUNNING / FUNCTIONAL / ROXZONE 三個分項各自比對，這樣「跑段全中、站缺 1」
   * 仍然可以讓跑段那組通過，只把站那組標需確認並寫出差額。
   */
  const triple = pickTriple(rows) ?? pickTriple(tableRows);
  const runsSum = runs.reduce((a, b) => a + b, 0);
  const stationsSum = Object.values(stations).reduce((a, b) => a + b, 0);

  const check = (
    sum: number,
    target: number | null,
    filledCount: number,
    total: number
  ): { state: "ok" | "short" | "unknown"; diff: number | null } => {
    if (target === null || filledCount === 0) return { state: "unknown", diff: null };
    const diff = target - sum;
    if (Math.abs(diff) <= 3 && filledCount === total) return { state: "ok", diff: 0 };
    return { state: "short", diff };
  };

  const checks = {
    runs: check(runsSum, triple?.running ?? null, runs.length, 8),
    stations: check(stationsSum, triple?.functional ?? null, Object.keys(stations).length, 8),
    roxzone: check(
      roxzone ?? 0,
      triple?.roxzone ?? null,
      typeof roxzone === "number" ? 1 : 0,
      1
    ),
  };

  // 沒有三段分項（只交了表格頁）→ 退回舊的總和驗算，作為最後一道
  const sumOk = triple
    ? checks.runs.state === "ok" &&
      checks.stations.state === "ok" &&
      checks.roxzone.state === "ok"
    : complete &&
      finishSeconds !== null &&
      Math.abs(sum - finishSeconds) <= 3;

  // 除錯用（一行 JSON，確保每張都有；站主回報時可直接貼）
  // eslint-disable-next-line no-console
  console.log(
    "[ocr] outcome " +
      JSON.stringify({
        timeRows: timeRowCount,
        tablePresent,
        anchors,
        stations: Object.keys(stations).length,
        runs: runs.length,
        filled: slots.map((v) => (v === null ? "0" : "1")).join(""),
        finish: finishSeconds,
      })
  );

  return {
    finish: finishSeconds !== null ? secondsToHms(finishSeconds) : null,
    finishSeconds,
    stations,
    runs,
    avgRun,
    roxzone,
    header,
    /*
     * 只有表格（沒完賽時間）→ 一律 needs-confirm；就算加總看起來合理也不能自動套用。
     */
    status:
      sumOk && !finishSuspect && finishSeconds !== null ? "ok" : "needs-confirm",
    runningSeconds: triple?.running ?? null,
    functionalSeconds: triple?.functional ?? null,
    roxTargetSeconds: triple?.roxzone ?? null,
    checks,
    filled: slots.map((v) => v !== null),
    tokens: sampleTokens(rows),
    reason:
      finishSeconds === null
        ? "no-finish"
        : sumOk
          ? finishSuspect
            ? "finish-suspect"
            : undefined
          : complete
            ? "sum-mismatch"
            : "incomplete-rows",
  };
}
