import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import {
  jsonErr,
  jsonMethodNotAllowed,
  jsonNotConfigured,
  jsonOk,
  jsonUnauthenticated,
} from "@/lib/api";


/**
 * POST /api/points/daily-login — 補領今日登入分（ISSUE-53）
 *
 * 為什麼需要這支：正式登入流程裡的每日登入分是 fire-and-forget，
 * RPC 失敗時只留 server log，會員當天就少了分數且無處補領。
 *
 * 安全性：只認呼叫者自己的 session，**不收任何 user_id 參數**——
 * 會員無法替別人補領。發放本身由 `award_daily_login()` 以
 * `uq_point_tx_per_day` 每日冪等，重複呼叫不會重複發分。
 */
export async function GET() {
  return jsonMethodNotAllowed();
}

export async function POST() {
  try {
    if (!isSupabaseConfigured) return jsonNotConfigured();

    const supabase = await createClient();
    if (!supabase) return jsonErr("客戶端初始化失敗。", "INTERNAL", 500);

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return jsonUnauthenticated();

    const { data, error } = await supabase.rpc("award_daily_login");

    if (error) {
      // 函式尚未部署（migration 未貼）→ 明確告知，不要假裝成功
      if (error.code === "PGRST202" || error.code === "42883") {
        return jsonErr("簽到功能尚未啟用。", "SCHEMA_OUTDATED", 503);
      }
      return jsonErr("領取失敗，請稍後再試。", "INTERNAL", 500);
    }

    const payload = (data ?? {}) as {
      ok?: boolean;
      skipped?: boolean;
      points?: number;
      reason?: string;
    };

    if (payload.ok === false) {
      return jsonErr("領取失敗，請稍後再試。", "INTERNAL", 500);
    }

    return jsonOk({
      skipped: payload.skipped === true,
      points: payload.points ?? 0,
      reason: payload.reason ?? null,
    });
  } catch {
    return jsonErr("領取失敗，請稍後再試。", "INTERNAL", 500);
  }
}
