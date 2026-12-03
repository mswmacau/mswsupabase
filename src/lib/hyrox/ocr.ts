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
  /** Run 1–8（秒），只放有值的（相容舊呼叫端） */
  runs: number[];
  /** B-02：Run 1–8 保留槽位（run1..run8 → 秒），漏段時不位移後續編號 */
  runSlots: Record<string, number>;
  avgRun: number | null;
  roxzone: number | null;
  /** ok = 交叉驗證通過；needs-confirm = 有值但加總對不上／有空格 */
  status: "ok" | "needs-confirm" | "failed";
  /** 完賽頁的摘要指標（RUNNING / FUNCTIONAL / ROXZONE / #OV / #AG / AVG PACE） */
  runningSeconds: number | null;
  functionalSeconds: number | null;
  roxTargetSeconds: number | null;
  ovRank: number | null;
  agRank: number | null;
  avgPaceSeconds: number | null;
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
    /** 對應到現有 12 個 division code；對不上為 null（不猜） */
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

/** 建立（並快取）worker：資產全部同源，路徑寫死避免任何外部請求；失敗時清快取允許重試 */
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
  })().catch((err) => {
    workerPromise = null;
    throw err;
  });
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

  // 地點：第一段去掉國旗／emoji／標點與可能黏在一起的類別名稱，只留城市／地點
  const rawPlace = (segs[0] ?? "")
    .replace(/[\u{1F1E6}-\u{1F1FF}]/gu, " ")
    .replace(/[^\p{L}\s'-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:[a-z]{1,3}\s+)+/, "")
    .trim();
  const place =
    rawPlace
      .replace(
        /\s+(?:(?:open|pro)\s+)?(?:doubles?|relay)\s*(?:men|women|mixed|pro)?$/i,
        ""
      )
      .replace(/\s+(?:open|pro|mixed)\s+(?:men|women|doubles?|relay)$/i, "")
      .trim() ||
    rawPlace ||
    null;

  // B-01：補齊 Mixed 群組，涵蓋 Doubles Mixed / Relay Mixed / Pro Doubles Men 等全部 12 類
  const divisionText =
    segs.find((x) =>
      /(?:(?:open|pro)\s+)?(?:doubles?|relay)\s*(?:men|women|mixed|pro)|(?:open|pro|mixed)\s*(?:men|women|doubles?|relay)/i.test(
        x
      )
    ) ??
    segs.find((x) => /^(men|women|mixed|doubles?|relay)\b/i.test(x)) ??
    null;

  // B-01：與 hyrox-age-group.ts 同步，支援 NN-NN、U40、40+ 三種合法寫法
  const ageRangeMatch = line.match(/\b(\d{2})\s*[-–]\s*(\d{2})\b/);
  const ageUnderMatch = line.match(/\b(U\d{2})\b/i);
  const agePlusMatch = line.match(/(?:^|[\s·•‧・\-–])(\d{2}\+)(?=$|[\s·•‧・\-–])/);
  const ageGroup = ageRangeMatch
    ? `${ageRangeMatch[1]}-${ageRangeMatch[2]}`
    : ageUnderMatch
      ? ageUnderMatch[1].toUpperCase()
      : agePlusMatch
        ? agePlusMatch[1]
        : null;

  // 日期：`16 8月 26`、`28 11月 26` 或 `21 Nov 26`；eng 語言包會把「月」誤辨為 1–4 字非數字亂碼
  const MONTHS = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
  let dateISO: string | null = null;
  const en = line.match(/(\d{1,2})\s*([A-Za-z]{3,9})\.?\s*(\d{2,4})\b/);
  const zh = line.match(/(\d{1,2})\s*(\d{1,2})\s*月\s*(\d{2,4})/);
  const build = (d: string, m: string, y: string) => {
    const dd = Number(d);
    const mm = Number(m);
    let yy = Number(y);
    if (yy < 100) yy += 2000;
    return yy >= 2020 && yy <= 2035 && mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31
      ? `${yy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`
      : null;
  };
  if (zh) dateISO = build(zh[1], zh[2], zh[3]);
  else if (en) {
    const mi = MONTHS.indexOf(en[2].slice(0, 3).toLowerCase());
    if (mi >= 0) dateISO = build(en[1], String(mi + 1), en[3]);
  }
  if (!dateISO) {
    // 容錯：英文 OCR 讀中文「9 5月 26」→「9 5A 26」／「28 11 FA 26」，先比最後一段再比整行末尾
    const tailSeg = segs[segs.length - 1] ?? line;
    const fuzzyZh =
      tailSeg.match(/\b(\d{1,2})\s+(\d{1,2})\s*[^\d\s]{1,5}\s*(\d{2,4})\b/) ??
      line.match(/\b(\d{1,2})\s+(\d{1,2})\s*[^\d\s]{1,5}\s*(\d{2,4})\s*$/);
    if (fuzzyZh) dateISO = build(fuzzyZh[1], fuzzyZh[2], fuzzyZh[3]);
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
 * B-01：同行內必須再依 left 座標排序，避免 RUNNING / FUNCTIONAL / ROXZONE 三欄順序錯亂。
 */
function rowsFromTsv(tsv: string | undefined, maxLeft?: number): Row[] {
  if (!tsv) return [];
  const words: { text: string; top: number; left: number }[] = [];
  for (const line of tsv.split("\n")) {
    const c = line.split("\t");
    if (c.length < 12 || c[0] !== "5") continue;
    const text = (c[11] ?? "").trim();
    if (!text) continue;
    const left = Number(c[6]) || 0;
    if (maxLeft !== undefined && left > maxLeft) continue;
    words.push({ text, top: Number(c[7]) || 0, left });
  }
  if (!words.length) return [];

  words.sort((a, b) => a.top - b.top || a.left - b.left);
  const rows: Row[] = [];
  let cur: typeof words = [];
  let curTop = words[0].top;
  const flush = () => {
    if (!cur.length) return;
    cur.sort((a, b) => a.left - b.left);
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

/** 解析單一時間字串（支援 H:MM:SS 與 MM:SS）→ 秒 */
function parseTimeToken(token: string): number | null {
  const parts = token.split(":").map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return null;
  if (parts.length === 3) {
    const [h, m, s] = parts;
    if (m > 59 || s > 59) return null;
    return h * 3600 + m * 60 + s;
  }
  if (parts.length === 2) {
    const [m, s] = parts;
    if (s > 59) return null;
    return m * 60 + s;
  }
  return null;
}

/**
 * 完賽頁的分項列：`RUNNING  FUNCTIONAL  ROXZONE` 三個標籤同一行，
 * 下一行就是 `46:25  59:17  09:11`（或含 `1:05:12` 的 H:MM:SS）。
 * 容錯：暗底灰字標籤偶爾缺一詞（例如 RUNNING 漏辨），先比對含任一標籤的鄰近行，
 * 再退回摘要區唯一含 3 個合理時間（且不含 /km）的同列數值。
 */
function pickTriple(
  rows: Row[]
): { running: number; functional: number; roxzone: number } | null {
  const tryRow = (text: string): { running: number; functional: number; roxzone: number } | null => {
    if (/\/\s*km\b/i.test(text)) return null;
    const times = text.match(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g) ?? [];
    if (times.length < 3) return null;
    const parsed = times.slice(0, 3).map(parseTimeToken);
    if (!parsed.every((v): v is number => v !== null)) return null;
    const [running, functional, roxzone] = parsed;
    if (running < 300 || functional < 300 || roxzone < 20 || roxzone > 3600) return null;
    return { running, functional, roxzone };
  };

  for (let i = 0; i < rows.length; i++) {
    const t = rows[i].text;
    if (!/runn|funct|rox\s*zon/i.test(t) || /avg\s*pace|avg\s*run|splits/i.test(t)) continue;
    for (let j = i; j < Math.min(rows.length, i + 4); j++) {
      const hit = tryRow(rows[j].text);
      if (hit) return hit;
    }
  }

  // Fallback：摘要區內（AVG PACE / Share results / Splits 之前）唯一含 3 個時間值的列
  for (const r of rows) {
    if (/avg\s*pace|share\s*results|^\s*splits\b/i.test(r.text)) break;
    const hit = tryRow(r.text);
    if (hit) return hit;
  }
  return null;
}

/** RUNNING / FUNCTIONAL / ROXZONE 三段合計（接力賽完賽時間被吃首位時用） */
function pickRelaySum(rows: Row[]): number | null {
  for (let i = 0; i < rows.length; i++) {
    if (!/functional/i.test(rows[i].text) || !/rox\s*zon/i.test(rows[i].text)) continue;
    for (let j = i; j < Math.min(rows.length, i + 3); j++) {
      const times = rows[j].text.match(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g) ?? [];
      if (times.length >= 3) {
        const parsed = times.slice(0, 3).map(parseTimeToken);
        if (parsed.every((v): v is number => v !== null)) {
          return parsed[0] + parsed[1] + parsed[2];
        }
      }
    }
  }
  return null;
}

/** B-01：完賽頁排名徽章 `#OV 358 · #AG 78`（含前導邊界，避免誤把 `Nov 26` 當成 `OV 26`） */
function pickRanks(rows: Row[]): { ovRank: number | null; agRank: number | null } {
  let ovRank: number | null = null;
  let agRank: number | null = null;
  for (const r of rows) {
    const t = r.text;
    if (ovRank === null) {
      const m = t.match(/(?:^|[\s·•‧・(])#?\s*[O0]V(?:\s*[:#]|\s+)(\d{1,5})\b/i);
      if (m) {
        const n = Number(m[1]);
        if (n >= 1 && n <= 99999) ovRank = n;
      }
    }
    if (agRank === null) {
      const m =
        t.match(/(?:^|[\s·•‧・.,\-:(])#\s*AG\s*[:#]?\s*(\d{1,5})\b/i) ??
        t.match(/(?:^|[\s·•‧・.,\-:(])AG(?:\s*[:#]|\s+)(\d{1,5})\b/i);
      if (m) {
        const n = Number(m[1]);
        if (n >= 1 && n <= 99999) agRank = n;
      }
    }
    if (ovRank !== null && agRank !== null) break;
  }
  return { ovRank, agRank };
}

/**
 * B-01：抽出 Finish time 下方紫底深字 `#OV XX · #AG YY` 徽章並轉成純白底黑字 3x 圖，
 * 避免原圖暗底包圍紫色膠囊導致短數字（如 `#OV 43 · #AG 9`）漏辨。
 */
function cropRankPill(
  src: HTMLCanvasElement,
  rect: { x: number; y: number; w: number; h: number }
): HTMLCanvasElement | null {
  const sw = Math.max(1, Math.round(rect.w));
  const sh = Math.max(1, Math.round(rect.h));
  const tmp = document.createElement("canvas");
  tmp.width = sw;
  tmp.height = sh;
  const tctx = tmp.getContext("2d", { willReadFrequently: true });
  if (!tctx) return null;
  tctx.drawImage(src, rect.x, rect.y, rect.w, rect.h, 0, 0, sw, sh);
  const img = tctx.getImageData(0, 0, sw, sh);
  const d = img.data;

  // 定位紫色膠囊邊界（藍通道顯著偏高：b > 150 且 b > r + 15）
  let minX = sw;
  let maxX = -1;
  let minY = sh;
  let maxY = -1;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = (y * sw + x) * 4;
      const r = d[i];
      const b = d[i + 2];
      if (b > 150 && b > r + 15) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX - minX < 30 || maxY - minY < 10) return null;

  const pw = maxX - minX + 1;
  const ph = maxY - minY + 1;
  const scale = 3;
  const pad = 16;
  const out = document.createElement("canvas");
  out.width = pw * scale + pad * 2;
  out.height = ph * scale + pad * 2;
  const octx = out.getContext("2d", { willReadFrequently: true });
  if (!octx) return null;
  octx.fillStyle = "#ffffff";
  octx.fillRect(0, 0, out.width, out.height);
  octx.imageSmoothingEnabled = true;
  octx.drawImage(tmp, minX, minY, pw, ph, pad, pad, pw * scale, ph * scale);

  const oImg = octx.getImageData(0, 0, out.width, out.height);
  const od = oImg.data;
  for (let i = 0; i < od.length; i += 4) {
    const g = (od[i] * 0.299 + od[i + 1] * 0.587 + od[i + 2] * 0.114) | 0;
    const v = g < 115 ? 0 : 255;
    od[i] = od[i + 1] = od[i + 2] = v;
    od[i + 3] = 255;
  }
  octx.putImageData(oImg, 0, 0);
  return out;
}

/** B-01：完賽頁 `AVG PACE / AVG RUN / PERCENTILE` 列（抽平均配速與摘要平均跑段） */
function pickAvgPaceAndRun(
  rows: Row[]
): { avgPaceSeconds: number | null; summaryAvgRun: number | null } {
  let avgPaceSeconds: number | null = null;
  let summaryAvgRun: number | null = null;

  for (let i = 0; i < rows.length; i++) {
    const t = rows[i].text;
    // 形式 1：直接含 `04:59/km` 或 `4:59 /km`
    const paceInline = t.match(/\b(\d{1,2}:\d{2})\s*\/\s*km\b/i);
    if (paceInline && avgPaceSeconds === null) {
      const s = parseTimeToken(paceInline[1]);
      if (s !== null && s >= 120 && s <= 1200) avgPaceSeconds = s;
    }

    if (!/avg\s*pace/i.test(t)) continue;
    for (let j = i + 1; j < Math.min(rows.length, i + 3); j++) {
      const rowTxt = rows[j].text;
      const times = rowTxt.match(/\b\d{1,2}:\d{2}\b/g) ?? [];
      if (times[0] && avgPaceSeconds === null) {
        const s = parseTimeToken(times[0]);
        if (s !== null && s >= 120 && s <= 1200) avgPaceSeconds = s;
      }
      if (times[1] && summaryAvgRun === null) {
        const s = parseTimeToken(times[1]);
        if (s !== null && s >= 60 && s <= 1800) summaryAvgRun = s;
      }
      if (avgPaceSeconds !== null || summaryAvgRun !== null) break;
    }
  }
  return { avgPaceSeconds, summaryAvgRun };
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

/** 原圖裁切（不反相、不二值化），供長截圖切出上半摘要與下半 Splits 表 */
function rawCrop(
  src: HTMLCanvasElement,
  rect: { x: number; y: number; w: number; h: number }
): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(rect.w));
  c.height = Math.max(1, Math.round(rect.h));
  const ctx = c.getContext("2d");
  if (ctx) ctx.drawImage(src, rect.x, rect.y, rect.w, rect.h, 0, 0, c.width, c.height);
  return c;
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
    runSlots: {},
    avgRun: null,
    roxzone: null,
    status: "failed",
    header: null,
    runningSeconds: null,
    functionalSeconds: null,
    roxTargetSeconds: null,
    ovRank: null,
    agRank: null,
    avgPaceSeconds: null,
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

  const primaryCanvas = await toCanvas(primary);
  const canvas = secondary ? await toCanvas(secondary) : primaryCanvas;
  const worker = await getWorker();

  await worker.setParameters({ tessedit_char_whitelist: "" });

  const splitOnly = file === null && !!tableFile;
  const isLongScroll = !secondary && !splitOnly && primaryCanvas.height / Math.max(1, primaryCanvas.width) > 2.4;

  /*
   * B-01（2026-12-03）：單張長截圖（高寬比 > 2.4，例如 Roxfit 滾動截圖）
   * 同時包含上半摘要與下半 19 行 Splits 表。整張一次餵給 Tesseract 會因高度 > 3000px
   * 導致版面壓縮漏辨，因此拆成上半摘要（0..58%）與下半 Splits 表（48%..100%，去最右 Rank 欄）
   * 分別辨識，保留原解析度與行距。
   */
  let summaryCanvas = primaryCanvas;
  let splitsCanvas = canvas;
  let rows: Row[] = [];
  let header: OcrOutcome["header"] = null;
  let tableRows: Row[] = [];

  if (isLongScroll) {
    const topH = Math.round(primaryCanvas.height * 0.58);
    summaryCanvas = rawCrop(primaryCanvas, { x: 0, y: 0, w: primaryCanvas.width, h: topH });
    const topRes = await worker.recognize(summaryCanvas, {}, { text: true, tsv: true });
    rows = rowsFromTsv(topRes.data.tsv);
    header = parseHeader(topRes.data.text ?? "");

    const botY = Math.round(primaryCanvas.height * 0.48);
    const botH = primaryCanvas.height - botY;
    const botW = Math.round(primaryCanvas.width * 0.86);
    splitsCanvas = rawCrop(primaryCanvas, { x: 0, y: botY, w: botW, h: botH });
    const botRes = await worker.recognize(splitsCanvas, {}, { text: true, tsv: true });
    tableRows = rowsFromTsv(botRes.data.tsv);
  } else {
    /*
     * 兩張圖分工（2026-12-01 A2）：
     *   第 1 張（完賽證明）→ 完賽時間 + RUNNING/FUNCTIONAL/ROXZONE + #OV/#AG + AVG PACE
     *   第 2 張（項目時間截圖）→ Splits 表格
     * 只有一張時：同一張同時當兩者（表格頁也能單獨用）。
     */
    const primaryRes = await worker.recognize(primaryCanvas, {}, { text: true, tsv: true });
    rows = rowsFromTsv(primaryRes.data.tsv);
    header = parseHeader(primaryRes.data.text ?? "");
    tableRows = rows;
    if (secondary) {
      const tableRes = await worker.recognize(canvas, {}, { text: true, tsv: true });
      tableRows = rowsFromTsv(tableRes.data.tsv);
    }
  }
  console.log("[ocr] header " + JSON.stringify(header));

  const timeRowsOf = (rs: Row[]) => rs.filter((r) => r.seconds !== null).length;
  /** 用過裁切 → y 仍換算回原圖座標，但保留旗標避免重複逐行重試 */
  let usedCropFallback = false;
  // 保留整張圖辨識到的左側站名錨點（Avg Run / Run 1 / Ski / ... / Roxzone），
  // 讓右欄裁切回來的時間 token 依 y 座標精準對齊，不再發生整張下移一格的錯位。
  const fullLabelAnchors = tableRows.filter((r) => r.key !== null);
  const attachAnchors = (timeRows: Row[]): Row[] => {
    if (!fullLabelAnchors.length) return timeRows;
    const usedLabels = new Set<Row>();
    const ysT = timeRows.filter((r) => r.seconds !== null).map((r) => r.y);
    const gs: number[] = [];
    for (let i = 1; i < ysT.length; i++) {
      const d = ysT[i] - ysT[i - 1];
      if (d > 8) gs.push(d);
    }
    gs.sort((a, b) => a - b);
    const estStep = gs.length ? gs[Math.floor(gs.length / 2)] : 110;
    const maxDist = Math.max(28, estStep * 0.45);
    return timeRows.map((r) => {
      if (r.key !== null || r.seconds === null) return r;
      let best: Row | null = null;
      let bestD = Infinity;
      for (const a of fullLabelAnchors) {
        if (usedLabels.has(a)) continue;
        const d = Math.abs(a.y - r.y);
        if (d < bestD) {
          bestD = d;
          best = a;
        }
      }
      if (best && bestD <= maxDist) {
        usedLabels.add(best);
        return { ...r, key: best.key };
      }
      return r;
    });
  };

  if (timeRowsOf(tableRows) < 12 && (!tableFile || splitOnly || isLongScroll)) {
    const cropTarget = isLongScroll ? splitsCanvas : canvas;
    const rect = isLongScroll
      ? {
          left: Math.round(cropTarget.width * 0.65),
          top: Math.round(cropTarget.height * 0.04),
          width: Math.round(cropTarget.width * 0.34),
          height: Math.round(cropTarget.height * 0.94),
        }
      : {
          left: Math.round(cropTarget.width * 0.55),
          top: Math.round(cropTarget.height * 0.1),
          width: Math.round(cropTarget.width * 0.4),
          height: Math.round(cropTarget.height * 0.85),
        };
    try {
      const croppedCanvas = rawCrop(cropTarget, {
        x: rect.left,
        y: rect.top,
        w: rect.width,
        h: rect.height,
      });
      const rr = await worker.recognize(croppedCanvas, {}, { text: true, tsv: true });
      const cropped = rowsFromTsv(rr.data.tsv).map((r) => ({ ...r, y: rect.top + r.y }));
      if (timeRowsOf(cropped) > timeRowsOf(tableRows)) {
        tableRows = attachAnchors(cropped);
        usedCropFallback = true;
      }
    } catch {
      /* 策略 2 失敗就往下 */
    }

    if (timeRowsOf(tableRows) < 12) {
      try {
        const upscaled = crop(
          cropTarget,
          { x: rect.left, y: rect.top, w: rect.width, h: rect.height },
          2
        );
        const rr2 = await worker.recognize(upscaled, {}, { text: true, tsv: true });
        const rows2 = rowsFromTsv(rr2.data.tsv).map((r) => ({ ...r, y: rect.top + r.y / 2 }));
        if (timeRowsOf(rows2) > timeRowsOf(tableRows)) {
          tableRows = attachAnchors(rows2);
          usedCropFallback = true;
        }
      } catch {
        /* 策略 3 失敗就沿原結果 */
      }
    }
  }

  let finishSeconds = pickFinish(rows) ?? pickFinish(tableRows);

  /*
   * B-01：完賽時間大字精準補辨（修正白字黑底 59:48 掉 5 → 09:48，或漏讀為 null）。
   * 若原圖已讀到合理區間（30 分–8 小時）則保留原讀數，避免二值化反將清晰數字（如 33）誤傷為 53。
   */
  if (!splitOnly && (finishSeconds === null || finishSeconds < 1800 || finishSeconds > 28800)) {
    const finishLabel = rows.find((r) => /finish\s*time/i.test(r.text));
    if (finishLabel) {
      try {
        const bandTop = Math.max(0, Math.round(finishLabel.y + 4));
        const bandH = Math.min(
          summaryCanvas.height - bandTop,
          Math.max(70, Math.round(summaryCanvas.width * 0.2))
        );
        if (bandH > 20) {
          await worker.setParameters({ tessedit_char_whitelist: "0123456789:" });
          const band = crop(
            summaryCanvas,
            {
              x: Math.round(summaryCanvas.width * 0.15),
              y: bandTop,
              w: Math.round(summaryCanvas.width * 0.7),
              h: bandH,
            },
            2
          );
          const fRes = await worker.recognize(band, {}, { text: true });
          const precise = firstTimeSeconds((fRes.data.text ?? "").replace(/\s+/g, " "));
          if (precise !== null && precise >= 1800 && precise <= 28800) {
            finishSeconds = precise;
          }
          await worker.setParameters({ tessedit_char_whitelist: "" });
        }
      } catch {
        await worker.setParameters({ tessedit_char_whitelist: "" }).catch(() => {});
      }
    }
  }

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
   * 右欄裁切的路徑若完全沒有站名錨點（anchors === 0）且整圖也沒有 Avg Run 標籤時，
   * 才退回舊的往後挪一格假設；只要對到任何站名錨點，assignByProximity 已依真實 y 精準對位。
   */
  const tokenCount = slots.filter((v) => v !== null).length;
  const hasAvgAnchor = fullLabelAnchors.some((a) => a.key === "avg");
  if (usedCropFallback && !isLongScroll && anchors === 0 && !hasAvgAnchor && tokenCount > 0 && tokenCount < 19) {
    slots.unshift(null);
    slots.pop();
    expectY.unshift(null);
    expectY.pop();
  }

  const timeRowCount = tableRows.filter((r) => r.seconds !== null).length;
  const tablePresent = splitOnly || timeRowCount >= 12;

  // 逐行重試：只補「留空」的行，上限 MAX_ROW_RETRY
  const retryCanvas = isLongScroll ? splitsCanvas : canvas;
  const retryIdx =
    tablePresent && !usedCropFallback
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
        x: retryCanvas.width * (isLongScroll ? 0.62 : 0.55),
        y: top,
        w: retryCanvas.width * (isLongScroll ? 0.36 : 0.4),
        h: Math.min(retryCanvas.height - top, step * 0.8),
      };
      try {
        const r = await worker.recognize(crop(retryCanvas, rect, 2), {}, { text: true });
        const v = firstTimeSeconds((r.data.text ?? "").replace(/\s+/g, " "));
        if (v !== null && v >= 30 && v <= 3600) slots[i] = v;
      } catch {
        /* 單行失敗不影響其他行 */
      }
    }
    await worker.setParameters({ tessedit_char_whitelist: "" });
  }

  /*
   * 合理性檢查：HYROX 最短也在 30 分鐘以上。若完賽時間 < 10 分鐘（首位被吃掉），
   * 優先用 Splits 表的 Overall（精準值），沒有才退回 RUNNING+FUNCTIONAL+ROXZONE 合計。
   */
  let finishSuspect = false;
  const overallSlot = slots[SPLIT_ROWS.indexOf("overall")];
  if (finishSeconds !== null && finishSeconds < 600) {
    if (overallSlot !== null && overallSlot >= 1800 && overallSlot <= 28800) {
      finishSeconds = overallSlot;
    } else {
      const rxSum = pickRelaySum(rows) ?? pickRelaySum(tableRows);
      if (rxSum !== null && rxSum > finishSeconds + 120) {
        finishSeconds = rxSum;
        finishSuspect = true;
      }
    }
  }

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
  const runSlots: Record<string, number> = {};
  for (let i = 1; i <= 8; i++) {
    const k = `run${i}` as SplitKey;
    const v = at(k);
    if (typeof v === "number") {
      runs.push(v);
      runSlots[k] = v;
    }
  }
  let { ovRank, agRank } = splitOnly ? { ovRank: null, agRank: null } : pickRanks(rows);
  if (!splitOnly && (ovRank === null || agRank === null)) {
    const finRow = rows.find((r) => /finish\s*time/i.test(r.text));
    if (finRow) {
      const bandTop = Math.max(0, Math.round(finRow.y + summaryCanvas.width * 0.12));
      const bandH = Math.min(
        summaryCanvas.height - bandTop,
        Math.round(summaryCanvas.width * 0.16)
      );
      if (bandH > 20) {
        const pillCanvas = cropRankPill(summaryCanvas, {
          x: Math.round(summaryCanvas.width * 0.2),
          y: bandTop,
          w: Math.round(summaryCanvas.width * 0.6),
          h: bandH,
        });
        if (pillCanvas) {
          try {
            const pRes = await worker.recognize(pillCanvas, {}, { text: true });
            const pText = (pRes.data.text ?? "").replace(/\s+/g, " ").trim();
            const parsed = pickRanks([{ y: 0, text: pText, seconds: null, key: null }]);
            if (ovRank === null && parsed.ovRank !== null) ovRank = parsed.ovRank;
            if (agRank === null && parsed.agRank !== null) agRank = parsed.agRank;
            // 膠囊內只會有「#OV 總排 · #AG 組排」兩組數字；若 #AG 字母被吃掉但兩個數字都讀到，取第 2 個作組別排名
            if (ovRank !== null && agRank === null) {
              const nums = (pText.match(/\d{1,5}/g) ?? [])
                .map(Number)
                .filter((n) => Number.isInteger(n) && n >= 1 && n <= 99999);
              if (nums.length === 2 && nums[0] === ovRank) {
                agRank = nums[1];
              }
            }
          } catch {
            /* 補辨失敗則維持原值 */
          }
        }
      }
    }
  }
  const { avgPaceSeconds, summaryAvgRun } = splitOnly
    ? { avgPaceSeconds: null, summaryAvgRun: null }
    : pickAvgPaceAndRun(rows);

  const avgRun = at("avg") ?? summaryAvgRun;
  const roxzone = at("roxzone");

  const sum =
    runs.reduce((a, b) => a + b, 0) +
    Object.values(stations).reduce((a, b) => a + b, 0) +
    (roxzone ?? 0);
  const complete =
    runs.length === 8 && Object.keys(stations).length === 8 && roxzone !== null;

  let triple = pickTriple(rows) ?? pickTriple(tableRows);
  /*
   * B-01 補辨：若原圖整頁辨識未抓到 RUNNING / FUNCTIONAL / ROXZONE 三欄數值，
   * 以 AVG PACE（或 Finish time）定位摘要三欄橫帶，做反相高對比補辨。
   */
  if (!triple && !splitOnly) {
    const avgRow = rows.find((r) => /avg\s*pace/i.test(r.text));
    const finRow = rows.find((r) => /finish\s*time/i.test(r.text));
    const bandTop = avgRow
      ? Math.max(0, Math.round(avgRow.y - summaryCanvas.width * 0.15))
      : finRow
        ? Math.max(0, Math.round(finRow.y + summaryCanvas.width * 0.28))
        : -1;
    const bandH = avgRow
      ? Math.min(summaryCanvas.height - bandTop, Math.round(summaryCanvas.width * 0.15))
      : Math.min(summaryCanvas.height - bandTop, Math.round(summaryCanvas.width * 0.22));
    if (bandTop >= 0 && bandH > 20) {
      try {
        await worker.setParameters({ tessedit_char_whitelist: "0123456789: " });
        const band = crop(
          summaryCanvas,
          {
            x: Math.round(summaryCanvas.width * 0.03),
            y: bandTop,
            w: Math.round(summaryCanvas.width * 0.94),
            h: bandH,
          },
          2
        );
        const tRes = await worker.recognize(band, {}, { text: true });
        const times = (tRes.data.text ?? "").match(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g) ?? [];
        if (times.length >= 3) {
          const parsed = times.slice(0, 3).map(parseTimeToken);
          if (
            parsed.every((v): v is number => v !== null) &&
            parsed[0] >= 300 &&
            parsed[1] >= 300 &&
            parsed[2] >= 20 &&
            parsed[2] <= 3600
          ) {
            triple = { running: parsed[0], functional: parsed[1], roxzone: parsed[2] };
          }
        }
        await worker.setParameters({ tessedit_char_whitelist: "" });
      } catch {
        await worker.setParameters({ tessedit_char_whitelist: "" }).catch(() => {});
      }
    }
  }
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

  const sumOk = triple
    ? checks.runs.state === "ok" &&
      checks.stations.state === "ok" &&
      checks.roxzone.state === "ok"
    : complete &&
      finishSeconds !== null &&
      Math.abs(sum - finishSeconds) <= 3;

  console.log(
    "[ocr] outcome " +
      JSON.stringify({
        isLongScroll,
        timeRows: timeRowCount,
        tablePresent,
        anchors,
        stations: Object.keys(stations).length,
        runs: runs.length,
        filled: slots.map((v) => (v === null ? "0" : "1")).join(""),
        finish: finishSeconds,
        ovRank,
        agRank,
        avgPaceSeconds,
      })
  );

  return {
    finish: finishSeconds !== null ? secondsToHms(finishSeconds) : null,
    finishSeconds,
    stations,
    runs,
    runSlots,
    avgRun,
    roxzone,
    header,
    status:
      sumOk && !finishSuspect && finishSeconds !== null ? "ok" : "needs-confirm",
    runningSeconds: triple?.running ?? null,
    functionalSeconds: triple?.functional ?? null,
    roxTargetSeconds: triple?.roxzone ?? null,
    ovRank,
    agRank,
    avgPaceSeconds,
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
