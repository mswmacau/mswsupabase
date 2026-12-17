/**
 * /api/profile/id-last4-notice — 會員關閉「身份證後四位已拆除」提示條
 *
 * POST {} → 200 { ok:true, dismissed_at:"<ISO 8601 UTC>" }
 *
 * 契約來源：docs/plan-20261217-purge-id-last4-and-instagram-notice.md §4.2
 * 資料表：profiles.id_last4_notice_dismissed_at（migration-20261217-purge-id-last4.sql）
 *
 * 處理順序：
 *   1) isSupabaseConfigured → 400 jsonNotConfigured
 *   2) createClient() 失敗 → 500 jsonInternal（client）
 *   3) getUser() 無 user → 401 jsonUnauthenticated
 *   4) readJson(request) 無效 → 400 jsonBadJson
 *   5) 寫入自己列（.eq("id", user.id)，另有 RLS profiles_update_own）
 *   6) 42703 / PGRST204（purge SQL 未貼）→ 503 SCHEMA_OUTDATED
 *   7) 更新列數 0 → 404
 *   8) 成功 → 200 { ok:true, dismissed_at }（冪等）
 *
 * 【安全】
 *   · 只改自己：user.id 一律取自 supabase.auth.getUser()；body 內任何 id 唔會讀取。
 *   · 只寫 id_last4_notice_dismissed_at 一欄。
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
  readJson,
} from "@/lib/api";

export async function POST(request: Request) {
  try {
    if (!isSupabaseConfigured) return jsonNotConfigured();

    const supabase = await createClient();
    if (!supabase) return jsonInternal("POST /api/profile/id-last4-notice client");

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return jsonUnauthenticated();

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    const nowIso = new Date().toISOString();

    const { data, error } = await supabase
      .from("profiles")
      .update({ id_last4_notice_dismissed_at: nowIso })
      .eq("id", user.id)
      .select("id");

    if (error) {
      if (error.code === "42703" || error.code === "PGRST204") {
        // migration-20261217-purge-id-last4.sql 未貼 → 欄位尚未存在
        return jsonErr(
          "身份證資料清理通知尚未啟用，請先執行 supabase/migration-20261217-purge-id-last4.sql。",
          "SCHEMA_OUTDATED",
          503
        );
      }
      return jsonInternal("POST /api/profile/id-last4-notice update", error);
    }

    if (!data || data.length === 0) {
      return jsonNotFound("找不到你的會員資料，請重新登入後再試。");
    }

    return jsonOk({ dismissed_at: nowIso });
  } catch (err) {
    return jsonInternal("POST /api/profile/id-last4-notice", err);
  }
}

/** H6：未實作的方法也要回 JSON 405 */
export async function GET() {
  return jsonMethodNotAllowed();
}
export const PUT = GET;
export const PATCH = GET;
export const DELETE = GET;
