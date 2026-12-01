/**
 * src/lib/hyrox-athlete-name.ts — 運動員姓名（athlete_name）的唯一驗證口徑
 *
 * 為什麼要獨立一支：會員提交 API 與管理端 PATCH 都要驗同一個規則，
 * 前端（表單／OCR 預填）也會用到長度上限——三處各寫一份一定會漂移。
 *
 * 規則：trim 後 1–40 字（以 code point 計，中文不算 2 字）；空字串視為「未提供」。
 * 不做「只准中英文」這種限制：官方成績頁可能出現 `MARY-JANE O'NEIL`、
 * `陳大文`、`A. LOPES` 等寫法，硬性字元白名單只會讓真名填不進去。
 * 長度與控制字元（換行／定位點）才是真正該擋的東西。
 *
 * 沒有 server-only import，client 可安全引用。
 *
 * Owner：白客（backend-engineer）｜需求：ISSUE-85（2026-12-02）
 */

export const ATHLETE_NAME_MAX = 40;

export type AthleteNameResult =
  | { ok: true; value: string | null }
  | { ok: false; error: string };

/**
 * 驗證運動員姓名（選填）。
 *   · undefined／null／空白 → value = null（DB 存 NULL）
 *   · 非字串 → 錯誤
 *   · 含換行、定位點等控制字元 → 錯誤（會弄壞榜單排版／CSV）
 *   · 長度超過 40 → 錯誤
 */
export function normalizeAthleteName(raw: unknown): AthleteNameResult {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") {
    return { ok: false, error: "運動員姓名格式錯誤。" };
  }

  const text = raw.trim();
  if (text === "") return { ok: true, value: null };

  // 控制字元（含 \n \r \t）一律拒絕：榜單是單行顯示，CSV 也不該被斷行
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(text)) {
    return { ok: false, error: "運動員姓名不可包含換行或特殊控制字元。" };
  }

  if (Array.from(text).length > ATHLETE_NAME_MAX) {
    return { ok: false, error: `運動員姓名請填 ${ATHLETE_NAME_MAX} 字以內。` };
  }

  return { ok: true, value: text };
}
