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

/**
 * 年齡組別格式（三種，ISSUE-83）：
 *   · `NN-NN`  例：35-39、18-24（HYROX 主流格式）
 *   · `U\d{2}` 例：U40（接力／部分地區用「40 歲以下」）
 *   · `\d{2}\+` 例：40+（「40 歲以上」）
 * 舊版只收第一種，把 U40／40+ 一律判成格式錯誤——那正是 ISSUE-83。
 * 與 DB 的 hyrox_results_age_group_fmt 保持同一條 regex。
 */
export const AGE_GROUP_RE = /^([0-9]{2}-[0-9]{2}|U[0-9]{2}|[0-9]{2}\+)$/;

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

  // U40 → u40 這種小寫也收，統一存大寫（榜單與篩選才不會出現兩種寫法）
  const normalized = text.toUpperCase();

  if (!AGE_GROUP_RE.test(normalized)) {
    return {
      ok: false,
      error: "年齡組別格式錯誤（可用 35-39、U40 或 40+）。",
    };
  }

  // `NN-NN` 額外檢查下限 < 上限；U40／40+ 沒有區間可比較
  if (/^[0-9]{2}-[0-9]{2}$/.test(normalized)) {
    const from = Number(normalized.slice(0, 2));
    const to = Number(normalized.slice(3, 5));
    if (from >= to) {
      return {
        ok: false,
        error: "年齡組別的起始年齡必須小於結束年齡（例：35-39）。",
      };
    }
  }

  return { ok: true, value: normalized };
}
