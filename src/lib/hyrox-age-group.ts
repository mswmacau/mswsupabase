/**
 * src/lib/hyrox-age-group.ts — 年齡組別（age_group）的唯一驗證口徑
 *
 * 來源：OCR 會從成績頁抽到年齡組別（例如 `35-39`），需要一個欄位存它。
 * 為什麼不是自由文字：這個值日後要用來分榜／篩選，格式不統一（`35–39` 全形破折號、
 * `35 - 39`、`M35-39`）等於不能用。所以只收 `NN-NN` 一種形狀。
 *
 * 這支同時被會員提交 API 與管理端 PATCH 使用；DB 另有 CHECK 作第二道防線。
 * 沒有任何 server-only import，client 可安全引用。
 *
 * Owner：白客（backend-engineer）｜需求：OCR 年齡組別（2026-12-01）
 */

/** 年齡組別格式：兩位數-兩位數（例：35-39、18-24） */
export const AGE_GROUP_RE = /^[0-9]{2}-[0-9]{2}$/;

export type AgeGroupResult =
  | { ok: true; value: string | null }
  | { ok: false; error: string };

/**
 * 驗證年齡組別（選填）。
 *   · undefined／null／空字串 → value = null（＝沒有這個值，DB 存 NULL）
 *   · 必須符合 `NN-NN`（半形、兩位數、中間一個連字號）；全形破折號與空白一律不收
 *   · 額外檢查下限 < 上限，避免 `39-35` 這種明顯顛倒的資料
 */
export function normalizeAgeGroup(raw: unknown): AgeGroupResult {
  if (raw === undefined || raw === null) return { ok: true, value: null };

  if (typeof raw !== "string") {
    return { ok: false, error: "年齡組別格式錯誤（例：35-39）。" };
  }

  const text = raw.trim();
  if (text === "") return { ok: true, value: null };

  if (!AGE_GROUP_RE.test(text)) {
    return { ok: false, error: "年齡組別格式錯誤（例：35-39）。" };
  }

  const from = Number(text.slice(0, 2));
  const to = Number(text.slice(3, 5));
  if (from >= to) {
    return { ok: false, error: "年齡組別的起始年齡必須小於結束年齡（例：35-39）。" };
  }

  return { ok: true, value: text };
}
