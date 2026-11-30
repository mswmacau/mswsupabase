/**
 * src/lib/hyrox-runs.ts — 8 段跑步（Run 1–8）與 Avg Run 的唯一定義與驗證
 *
 * 為什麼要單獨一支（與 hyrox-stations.ts 同一個理由）：
 *   同一套口徑同時被三處用到——
 *     ① 會員提交 API（src/app/api/hyrox/results/route.ts）
 *     ② 管理端 PATCH（src/app/api/admin/hyrox/results/route.ts）
 *     ③ 之後的 OCR 預填表單（前端）
 *   任何一處自己抄一份，就會出現「前端收 4:21、API 只收秒數」這種不一致。
 *   DB 端另有 migration-20261130-run-splits.sql 的觸發器作第三道防線。
 *
 * 本檔沒有任何 server-only import，client 與 server 都能安全引用。
 *
 * Owner：白客（backend-engineer）｜需求：OCR 預填（2026-11-30）
 */

/** 8 段跑步的 key（DB 白名單，順序即官方順序） */
export const RUN_SPLIT_CODES: readonly string[] = [
  "run1",
  "run2",
  "run3",
  "run4",
  "run5",
  "run6",
  "run7",
  "run8",
] as const;

/** 單段跑步時間下限／上限（秒）：與 DB 觸發器同值；3600 = 60:00 */
export const RUN_MIN_SECONDS = 30;
export const RUN_MAX_SECONDS = 3600;

/**
 * 8 段跑步的顯示標籤（en 主標、zh 小字），與 RUN_SPLIT_CODES 同一個順序。
 *
 * 為什麼放在這裡而不是元件裡：表單、管理端、OCR 面板都要顯示「Run 1–8」，
 * 各寫一份就會出現「表單寫 Run 1、後台寫 第1段」這種漂移；而且日後若改成
 * 「Run 1（第 1 公里）」只要改這一處。
 */
export const RUN_SPLIT_LABELS: Record<string, { en: string; zh: string }> = {
  run1: { en: "Run 1", zh: "跑步 1" },
  run2: { en: "Run 2", zh: "跑步 2" },
  run3: { en: "Run 3", zh: "跑步 3" },
  run4: { en: "Run 4", zh: "跑步 4" },
  run5: { en: "Run 5", zh: "跑步 5" },
  run6: { en: "Run 6", zh: "跑步 6" },
  run7: { en: "Run 7", zh: "跑步 7" },
  run8: { en: "Run 8", zh: "跑步 8" },
};

/** Avg Run 的合理範圍（與 DB CHECK 同值） */
export const AVG_RUN_MIN_SECONDS = 30;
export const AVG_RUN_MAX_SECONDS = 3600;

/** 已填幾段（只算合法的 30–3600 整數） */
export function countFilledRuns(
  value: Record<string, number> | null | undefined
): number {
  if (!value) return 0;
  let n = 0;
  for (const code of RUN_SPLIT_CODES) {
    const secs = value[code];
    if (
      typeof secs === "number" &&
      Number.isInteger(secs) &&
      secs >= RUN_MIN_SECONDS &&
      secs <= RUN_MAX_SECONDS
    ) {
      n += 1;
    }
  }
  return n;
}

/** 秒數 → `4:21`（分:秒，不補零；跑步段最長 60 分，不需要小時欄） */
export function formatRunTime(seconds: number): string {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

/** 驗證結果：ok 時 value 為 null（全空）或 1–8 段的合法物件 */
export type RunSplitsResult =
  | { ok: true; value: Record<string, number> | null }
  | { ok: false; error: string; key?: string };

/**
 * 驗證並正規化 `run_splits`（API 與管理端共用）。
 *
 * 規則（與 DB 觸發器逐條對應）：
 *   · 只收 run1…run8；未知 key **明確報錯並指出 key**（不靜默丟棄）
 *   · 值必須是整數秒 30–3600；字串（含 "4:21"）、小數、0、負數一律不收
 *   · 合計必須 < finishSeconds（傳 null 時跳過——完賽時間還沒填對時，
 *     先讓 finish_time 的錯誤說話）
 *   · 全空（undefined／null／{}）→ value = null（DB 存 NULL）
 */
export function normalizeRunSplits(
  raw: unknown,
  finishSeconds: number | null
): RunSplitsResult {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "跑步分段格式錯誤：必須是物件（run1…run8）。" };
  }

  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length === 0) return { ok: true, value: null };

  const out: Record<string, number> = {};
  let sum = 0;

  for (const [key, value] of entries) {
    if (!RUN_SPLIT_CODES.includes(key)) {
      return { ok: false, key, error: `未知的跑步段「${key}」。只接受 run1–run8。` };
    }
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return { ok: false, key, error: `跑步段「${key}」的時間必須是秒數（整數）。` };
    }
    if (
      !Number.isInteger(value) ||
      value < RUN_MIN_SECONDS ||
      value > RUN_MAX_SECONDS
    ) {
      return {
        ok: false,
        key,
        error: `跑步段「${key}」必須是 ${RUN_MIN_SECONDS}–${RUN_MAX_SECONDS} 秒的整數。`,
      };
    }
    out[key] = value;
    sum += value;
  }

  if (finishSeconds !== null && sum >= finishSeconds) {
    return {
      ok: false,
      error: "跑步分段合計不可大於或等於完賽時間，請檢查是否填錯。",
    };
  }

  return { ok: true, value: out };
}

/** Avg Run 的驗證結果：ok 時 value 為 null（清空）或 30–3600 的整數 */
export type AvgRunResult =
  | { ok: true; value: number | null }
  | { ok: false; error: string };

/**
 * 驗證 `avg_run_seconds`（選填）。
 *   · undefined／null → value = null（＝沒有這個值，DB 存 NULL）
 *   · 必須是整數秒 30–3600（與 DB CHECK 同口徑）
 *   · 字串（"4:21"、"255"）、小數、0、負數一律不收
 */
export function normalizeAvgRun(raw: unknown): AvgRunResult {
  if (raw === undefined || raw === null) return { ok: true, value: null };

  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { ok: false, error: "平均跑段必須是秒數（整數）。" };
  }
  if (
    !Number.isInteger(raw) ||
    raw < AVG_RUN_MIN_SECONDS ||
    raw > AVG_RUN_MAX_SECONDS
  ) {
    return {
      ok: false,
      error: `平均跑段必須是 ${AVG_RUN_MIN_SECONDS}–${AVG_RUN_MAX_SECONDS} 秒的整數。`,
    };
  }
  return { ok: true, value: raw };
}
