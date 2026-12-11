/**
 * POST /api/log/error — 錯誤上報端點（公開、匿名可寫）
 *
 * 契約：supabase/migration-20261211-error-logs.sql、src/lib/error-log.ts
 * Owner：白客（backend-engineer）
 *
 * 【設計原則：永遠回 204】
 * 這個端點的唯一工作是把「別處的錯誤」記下來。它自己**絕對不能**變成另一個錯誤來源：
 *   · 任何輸入問題（缺欄位、型別錯、JSON 壞掉、body 過大）→ 204，不記錄
 *   · 超過限流 → 204，靜默丟棄
 *   · DB 寫入失敗、Supabase 未設定、取 session 例外 → 204，只寫 server log
 * 為什麼不回 400：前端是在 error boundary 裡呼叫它，回 400/500 只會在已經壞掉的
 * 頁面 console 多一行紅字，沒有人會處理，還可能觸發二次上報迴圈。
 * 204 的語意是「我收到了（或不值得收）」，不再多說一句。
 *
 * 欄位級規則（實作在 src/lib/error-log.ts，可被 node 腳本直接驗證）：
 *   · message ≤ 1000 字元、stack ≤ 6000、path ≤ 300、userAgent ≤ 300（按字元截斷）
 *   · path 只留 pathname，query／hash 一律丟棄
 *   · 看起來像 email 的字串一律換成 <email>
 *   · source 不在 client|server|boundary 內 → 存 client
 *
 * user_id 只從伺服器端的 session 取，**不信任 body**：這張表匿名可寫，
 * 若接受 body 傳來的 user id，任何人都能把錯誤栽贓給任何會員。
 */

import { NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";
import { jsonMethodNotAllowed } from "@/lib/api";
import { clientIp } from "@/lib/rate-limit";
import {
  ERROR_LOG_MAX,
  clampChars,
  createRateLimiter,
  maskEmails,
  parseErrorLogBody,
} from "@/lib/error-log";

export const dynamic = "force-dynamic";

/** 同一 IP 每分鐘最多 20 筆（見 src/lib/error-log.ts 的 createRateLimiter） */
const limiter = createRateLimiter({ windowMs: 60 * 1000, max: 20 });

/**
 * body 大小上限。正常錯誤（含 6KB stack）遠小於此；
 * 超過直接丟棄而不是先讀進來，避免有人用超大 body 消耗 function 記憶體。
 */
const MAX_BODY_BYTES = 200_000;

function noContent() {
  return new NextResponse(null, { status: 204, headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request) {
  try {
    // ① 限流：超限一樣回 204（不告訴對方「你被擋了」，也不給 Retry-After）
    if (!limiter.allow(clientIp(request))) return noContent();

    // ② body 大小：宣告過大就直接放棄，不必真的讀進來
    const declared = Number(request.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return noContent();

    let raw: unknown;
    try {
      raw = JSON.parse(await request.text());
    } catch {
      return noContent(); // JSON 壞掉：不記錄、不回 400
    }

    const row = parseErrorLogBody(raw);
    if (!row) return noContent();

    // 前端沒送 userAgent 時，用請求標頭補（仍是「裝置資訊」而非個資）
    if (!row.user_agent) {
      const ua = request.headers.get("user-agent");
      if (ua) row.user_agent = clampChars(maskEmails(ua.trim()), ERROR_LOG_MAX.userAgent) || null;
    }

    const supabase = await createClient();
    if (!supabase) return noContent(); // Supabase 未設定：記不了，也不吵

    // ③ user_id：只認 session，body 傳什麼都不看
    let userId: string | null = null;
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      userId = user?.id ?? null;
    } catch {
      userId = null; // 取 session 失敗就當匿名，不影響記錄
    }

    // ④ 寫入。失敗只寫 server log：這個端點對外永遠是 204
    const { error } = await supabase.from("error_logs").insert({
      ...row,
      user_id: userId,
    });
    if (error) {
      console.error(`[api] POST /api/log/error 寫入失敗（已丟棄）：${error.message}`);
    }

    return noContent();
  } catch (err) {
    console.error("[api] POST /api/log/error 例外（已丟棄）：", err);
    return noContent();
  }
}

/** 其他方法一律 405（仍然回 JSON，符合 H6：任何情況都不讓例外裸奔成 HTML） */
export async function GET() {
  return jsonMethodNotAllowed();
}
