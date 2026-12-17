/**
 * /api/profile/instagram — 登入會員更新自己嘅 Instagram 帳號（選填；可清空）
 *
 * PATCH { instagram: string | null } → 200 { ok:true, instagram, notice_dismissed }
 *
 * 契約來源：docs/plan-20261217-purge-id-last4-and-instagram-notice.md §4.1
 * 資料表：profiles.instagram（migration-20261217-member-instagram.sql）、
 *         profiles.id_last4_notice_dismissed_at（migration-20261217-purge-id-last4.sql）
 *
 * 處理順序（固定）：
 *   1) isSupabaseConfigured → 400 jsonNotConfigured
 *   2) createClient() 失敗 → 500 jsonInternal（client）
 *   3) getUser() 無 user → 401 jsonUnauthenticated
 *   4) readJson(request) 無效 → 400 jsonBadJson
 *   5) body 缺 own property「instagram」→ 400 jsonValidation（缺少 instagram 欄位。）
 *   6) value 非 null 亦非 string → 400 jsonValidation（IG_MSG）
 *   7) 正規化後非空但格式不合 INSTAGRAM_RE → 400 jsonValidation（IG_MSG）
 *   8) 有值 → 連 id_last4_notice_dismissed_at 一齊寫（補填 IG 視為已處理通知）；
 *      清空（null）→ 只寫 instagram（唔蓋 dismissed）
 *   9) 42703 / PGRST204（dismissed 欄未存在）→ 降級只寫 instagram
 *  10) 降級後仍 42703 / PGRST204 → 503 SCHEMA_OUTDATED
 *  11) 23514 / 22001 → 400 jsonValidation（IG_MSG）
 *  12) 更新列數 0 → 404
 *
 * 【安全】
 *   · 只改自己：user.id 一律取自 supabase.auth.getUser()；body 內任何 id / user_id
 *     唔會讀取；UPDATE 同時 .eq("id", user.id) 與既有 RLS profiles_update_own 雙重限制。
 *   · 只寫 instagram 同 id_last4_notice_dismissed_at 兩欄。
 *   · 錯誤訊息不含 SQL、表名、他人資料。
 *
 * H6：全部包 try/catch，任何情況都回 JSON。
 */

import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import {
  jsonBadJson,
  jsonErr,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonNotConfigured,
  jsonNotFound,
  jsonOk,
  jsonUnauthenticated,
  jsonValidation,
  readJson,
} from "@/lib/api";
import { INSTAGRAM_RE } from "@/lib/profile-fields";

const IG_MSG =
  "Instagram 帳號只能包含英文字母、數字、底線與點，最多 30 字。";

export async function PATCH(request: Request) {
  try {
    if (!isSupabaseConfigured) return jsonNotConfigured();

    const supabase = await createClient();
    if (!supabase) return jsonInternal("PATCH /api/profile/instagram client");

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return jsonUnauthenticated();

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    if (!Object.prototype.hasOwnProperty.call(body, "instagram")) {
      return jsonValidation({ instagram: "缺少 instagram 欄位。" });
    }

    const value = body.instagram;
    if (value !== null && typeof value !== "string") {
      return jsonValidation({ instagram: IG_MSG });
    }

    // null → 清空；"" 或全空白 → 清空（存 null）；字串 → trim → 去掉開頭所有 @
    const cleaned = (value ?? "").trim().replace(/^@+/, "");
    if (cleaned !== "" && !INSTAGRAM_RE.test(cleaned)) {
      return jsonValidation({ instagram: IG_MSG });
    }

    const instagram = cleaned === "" ? null : cleaned;
    const nowIso = new Date().toISOString();

    /*
     * 補填／更新（非 null）就順手蓋上 id_last4_notice_dismissed_at；
     * 清空（null）就只寫 instagram（唔蓋 dismissed）。
     * 只改自己：.eq("id", user.id)（另有 RLS profiles_update_own）。
     */
    let noticeDismissed = instagram !== null;
    const patch =
      instagram !== null
        ? { instagram, id_last4_notice_dismissed_at: nowIso }
        : { instagram };
    let res = await supabase
      .from("profiles")
      .update(patch)
      .eq("id", user.id)
      .select("id");

    /*
     * migration-20261217-purge-id-last4.sql 未貼時 profiles.id_last4_notice_dismissed_at
     * 未存在 → 42703 / PGRST204：退回只寫 instagram（notice_dismissed:false）。
     */
    if (res.error && (res.error.code === "42703" || res.error.code === "PGRST204")) {
      noticeDismissed = false;
      res = await supabase
        .from("profiles")
        .update({ instagram })
        .eq("id", user.id)
        .select("id");
      if (res.error && (res.error.code === "42703" || res.error.code === "PGRST204")) {
        // profiles.instagram 本身仍未存在（migration-20261217-member-instagram.sql 未貼）
        return jsonErr(
          "Instagram 欄位尚未啟用，請先執行 supabase/migration-20261217-member-instagram.sql。",
          "SCHEMA_OUTDATED",
          503
        );
      }
    }

    if (res.error) {
      // 23514 = CHECK 違反；22001 = 長度超限（DB 護欄與 API 驗證不一致時才會走到）
      if (res.error.code === "23514" || res.error.code === "22001") {
        return jsonValidation({ instagram: IG_MSG });
      }
      return jsonInternal("PATCH /api/profile/instagram update", res.error);
    }

    const updated = res.data;
    if (!updated || updated.length === 0) {
      return jsonNotFound("找不到你的會員資料，請重新登入後再試。");
    }

    return jsonOk({ instagram, notice_dismissed: noticeDismissed });
  } catch (err) {
    return jsonInternal("PATCH /api/profile/instagram", err);
  }
}

/** H6：未實作的方法也要回 JSON 405 */
export async function GET() {
  return jsonMethodNotAllowed();
}
export const POST = GET;
export const PUT = GET;
export const DELETE = GET;
