/**
 * src/lib/hyrox-stations.ts — HYROX 8 站的唯一定義與「時間字串 ⇄ 秒數」轉換
 *
 * 為什麼要單獨一支（不寫進任何一個元件）：
 *   站名清單與驗證口徑同時被四個地方用到——
 *     ① 提交表單（src/components/hyrox/ResultSubmitForm.tsx）
 *     ② 提交 API（src/app/api/hyrox/results/route.ts）
 *     ③ 管理端 PATCH（src/app/api/admin/hyrox/results/route.ts）
 *     ④ 管理端審核畫面（src/components/hyrox/ResultsReview.tsx）
 *   任何一處自己抄一份，就會出現「表單接受 4:21、API 卻只收秒數」這種
 *   兩邊不一致的鬼故事。DB 端的白名單在 supabase/migration-20261129-station-splits.sql
 *   的觸發器裡，是第三道防線，不是這一份的替代品。
 *
 * 本檔刻意沒有任何 server-only import（不使用 next/headers、supabase client），
 * 因此可以安全地被 "use client" 元件 import。
 *
 * Owner：白客（backend-engineer）｜工單：docs/plan-20261129/工單-20261129-1200-8站分段.md §三、§四
 */

/** 一站：code（DB key）／英文主標／中文小字／官方順序 01–08 */
export interface HyroxStation {
  code: string;
  en: string;
  zh: string;
  order: number;
}

/**
 * 8 站固定順序（HYROX 官方順序；中文名稱參照 HYROX 中國官方標準轉繁體）。
 * 順序同時是表單的列序與站榜 pill 的次序——Pill／表單／DB 白名單必須同一份。
 */
export const HYROX_STATIONS: readonly HyroxStation[] = [
  { code: "skierg", en: "SkiErg", zh: "滑雪機", order: 1 },
  { code: "sled_push", en: "Sled Push", zh: "推雪橇", order: 2 },
  { code: "sled_pull", en: "Sled Pull", zh: "拉雪橇", order: 3 },
  { code: "burpee_broad_jump", en: "Burpee Broad Jumps", zh: "波比跳遠", order: 4 },
  { code: "rowing", en: "Rowing", zh: "划船機", order: 5 },
  { code: "farmers_carry", en: "Farmers Carry", zh: "農夫行走", order: 6 },
  { code: "sandbag_lunge", en: "Sandbag Lunges", zh: "沙袋弓箭步", order: 7 },
  { code: "wall_ball", en: "Wall Balls", zh: "藥球投擲", order: 8 },
] as const;

/** 8 個合法 key（白名單比對用） */
export const HYROX_STATION_CODES: readonly string[] = HYROX_STATIONS.map((s) => s.code);

/** 單站時間下限／上限（秒）：工單 §二-3 與 §三-1 同值；2400 = 40:00 */
export const STATION_MIN_SECONDS = 30;
export const STATION_MAX_SECONDS = 2400;

/** code → 站別（找不到回 undefined；呼叫端自己決定要不要當錯誤） */
export function stationByCode(code: string): HyroxStation | undefined {
  return HYROX_STATIONS.find((s) => s.code === code);
}

/** 秒數 → `4:21`（分:秒，不補零；站別時間最長 40:00，不需要小時欄） */
export function formatStationTime(seconds: number): string {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

/** 解析結果：空字串＝這一站沒填（不是錯誤） */
export type StationParse =
  | { state: "empty" }
  | { state: "ok"; seconds: number }
  | { state: "invalid" };

/**
 * 解析使用者輸入：接受 `4:21` 或 `261`（工單 §四-1）。
 *   · `4:21` / `04:21` → 261（分:秒，秒必須剛好兩位；`4:2` 不接受，
 *     因為那在兩種寫法之間有歧義）
 *   · 純數字 1–4 位 → 當秒數
 *   · 其餘（`4:21.5`、`abc`、`4:`）→ invalid
 * 範圍檢查留給呼叫端（表單要能顯示「30–2400」的理由，不必在解析層先擋）。
 */
export function parseStationTime(raw: string): StationParse {
  // 中文輸入法常打出全形冒號「：」；行動鍵盤的符號頁也可能給全形。
  // 這裡統一成半形，避免「打得入但解析不到」。
  const text = raw.trim().replace(/：/g, ":");
  if (text === "") return { state: "empty" };

  const clock = /^(\d{1,3}):([0-5]\d)$/.exec(text);
  if (clock) {
    return { state: "ok", seconds: Number(clock[1]) * 60 + Number(clock[2]) };
  }

  if (/^\d{1,4}$/.test(text)) {
    return { state: "ok", seconds: Number(text) };
  }

  return { state: "invalid" };
}

/** 表單／管理端的「已填幾站」計數（只算 30–2400 的合法值） */
export function countFilledStations(value: Record<string, number> | null | undefined): number {
  if (!value) return 0;
  let n = 0;
  for (const code of HYROX_STATION_CODES) {
    const secs = value[code];
    if (
      typeof secs === "number" &&
      Number.isInteger(secs) &&
      secs >= STATION_MIN_SECONDS &&
      secs <= STATION_MAX_SECONDS
    ) {
      n += 1;
    }
  }
  return n;
}

/** 表單／管理端要顯示的 8 列（永遠 8 列，沒填的 seconds = null） */
export interface StationInputRow extends HyroxStation {
  seconds: number | null;
}

/** 把 jsonb（或表單 state）攤成固定 8 列，順序固定、缺的補 null */
export function stationRows(value: Record<string, number> | null | undefined): StationInputRow[] {
  return HYROX_STATIONS.map((s) => {
    const secs = value?.[s.code];
    const valid =
      typeof secs === "number" &&
      Number.isInteger(secs) &&
      secs >= STATION_MIN_SECONDS &&
      secs <= STATION_MAX_SECONDS;
    return { ...s, seconds: valid ? (secs as number) : null };
  });
}

/** 驗證結果：ok 時 value 為 null（＝全部沒填，存 NULL）或 1–8 站的合法物件 */
export type StationSplitsResult =
  | { ok: true; value: Record<string, number> | null }
  | { ok: false; error: string; key?: string };

/**
 * 驗證並正規化一段 `station_splits`（API 與管理端共用同一個口徑）。
 *
 * 規則（工單 §三-1，逐條對應）：
 *   · 只收 8 個 key；未知 key **明確報錯並指出是哪個 key**（不靜默丟棄）
 *   · 值必須是整數秒 30–2400；字串（含 `"4:21"`）、小數、0、負數一律不接受
 *   · 8 站合計必須 < finishSeconds，否則報錯（finishSeconds 傳 null 時跳過
 *     這條——完賽時間本身還沒填對，先讓 finish_time 的錯誤說話）
 *   · 全空（undefined／null／{}）→ value = null（DB 存 NULL）
 *
 * @param raw body 裡的原始值（型別未知，這裡負責收斂）
 * @param finishSeconds 該筆提交的完賽秒數；未知時傳 null（只驗 8 站本身）
 */
export function normalizeStationSplits(
  raw: unknown,
  finishSeconds: number | null
): StationSplitsResult {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "項目時間格式錯誤：必須是物件。" };
  }

  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length === 0) return { ok: true, value: null };

  const out: Record<string, number> = {};
  let sum = 0;

  for (const [key, value] of entries) {
    const station = stationByCode(key);
    if (!station) {
      // 工單要求：指出是哪個 key（不是「格式錯誤」四個字打發）
      return { ok: false, key, error: `未知的站點「${key}」。` };
    }
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return {
        ok: false,
        key,
        error: `站點「${station.en}」的時間必須是秒數。`,
      };
    }
    if (!Number.isInteger(value) || value < STATION_MIN_SECONDS || value > STATION_MAX_SECONDS) {
      return {
        ok: false,
        key,
        error: `站點「${station.en}」的時間必須是 ${STATION_MIN_SECONDS}–${STATION_MAX_SECONDS} 秒的整數。`,
      };
    }
    out[key] = value;
    sum += value;
  }

  if (finishSeconds !== null) {
    if (!Number.isFinite(finishSeconds) || finishSeconds <= 0) {
      return { ok: false, error: "請先填寫完賽時間。" };
    }
    if (sum >= finishSeconds) {
      return {
        ok: false,
        error: `8 站合計（${sum} 秒）必須小於完賽時間（${finishSeconds} 秒）。`,
      };
    }
  }

  return { ok: true, value: out };
}
