import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { isSessionEnded } from "@/lib/utils";
import {
  isUuid,
  jsonBadJson,
  jsonConflict,
  jsonDbError,
  jsonErr,
  jsonMethodNotAllowed,
  jsonNotFound,
  jsonNotConfigured,
  jsonOk,
  jsonUnauthenticated,
  jsonValidation,
  readJson,
} from "@/lib/api";

/**
 * 報名／取消報名某一場訓練
 *
 * 【R6 驗收 P1-2 修正】原本 `await request.json()` 沒有保護，
 * 畸形 body 讓會員端報名 API 回 HTTP 500 + 空 body（違反 SPEC H6）。
 * 現在改用 readJson() + jsonBadJson()，並全支包 try/catch。
 */

/** 報名／簽到某一場訓練 */
export async function POST(request: Request) {
  try {
    if (!isSupabaseConfigured) return jsonNotConfigured();

    const supabase = await createClient();
    if (!supabase) return jsonErr("客戶端初始化失敗。", "INTERNAL", 500);

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return jsonUnauthenticated();

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    const sessionId = typeof body.session_id === "string" ? body.session_id.trim() : "";
    if (!sessionId) return jsonValidation({}, "缺少場次。");
    // NEW-P2-1：UUID 格式先驗，不讓 Postgres 22P02 變成 500
    if (!isUuid(sessionId)) return jsonValidation({ session_id: "編號格式錯誤。" });

    // NEW-P2-2 & B-08：先查後寫，驗證場次存在、狀態為 open、尚未結束且未額滿
    const { data: session } = await supabase
      .from("training_sessions")
      .select("id, event_id, status, session_date, end_time, capacity")
      .eq("id", sessionId)
      .maybeSingle();
    if (!session) return jsonNotFound("找不到這個訓練場次。");

    const sessionRow = session as {
      id: string;
      event_id?: string | null;
      status?: string | null;
      session_date: string;
      end_time?: string | null;
      capacity?: number | null;
    };

    if (sessionRow.status === "cancelled") {
      return jsonConflict("此訓練場次已取消，無法報名。");
    }
    if (sessionRow.status !== "open") {
      return jsonConflict("此訓練場次已截止報名。");
    }
    if (isSessionEnded(sessionRow.session_date, sessionRow.end_time)) {
      return jsonConflict("此訓練場次已結束，無法報名。");
    }

    /*
     * 2026-12-02 站主要求：同一活動的「活動報名」與「班表報名」要走同一套收費流程，
     * 後台與數據分析只認 event_registrations 一份資料。
     *
     * 因此：若這個班次已連結到「收費活動」（training_sessions.event_id → events.fee_cents > 0），
     * 就不在這裡建立免費的 training_checkins，而是要求會員到活動頁完成報名與付款。
     * 回 409 + register_url，前端會顯示可點的連結直接帶過去。
     *
     * 免費活動（fee_cents = 0 或 null）維持原本行為，不影響一般班表報名。
     */
    const linkedEventId = sessionRow.event_id ?? null;
    if (linkedEventId) {
      const { data: linkedEvent } = await supabase
        .from("events")
        .select("id, fee_cents, status")
        .eq("id", linkedEventId)
        .maybeSingle();

      const fee = Number(
        (linkedEvent as { fee_cents?: number | null } | null)?.fee_cents ?? 0
      );
      if (fee > 0) {
        return jsonErr(
          "這堂課屬於收費活動，請在活動頁完成報名與付款。",
          "EVENT_PAYMENT_REQUIRED",
          409,
          { register_url: `/hyrox/register?event=${linkedEventId}` }
        );
      }
    }

    // B-08：若場次有設名額上限，檢查剩餘名額（先排除本人已報名，維持冪等）
    if (sessionRow.capacity != null && sessionRow.capacity > 0) {
      const { data: mineExisting } = await supabase
        .from("training_checkins")
        .select("id")
        .eq("session_id", sessionId)
        .eq("user_id", user.id)
        .maybeSingle();

      if (!mineExisting) {
        const { count } = await supabase
          .from("training_checkins")
          .select("id", { count: "exact", head: true })
          .eq("session_id", sessionId)
          .in("status", ["pending", "approved"]);
        if (typeof count === "number" && count >= sessionRow.capacity) {
          return jsonConflict("此訓練場次名額已滿。");
        }
      }
    }

    const { error } = await supabase.from("training_checkins").upsert(
      { session_id: sessionId, user_id: user.id, status: "pending" },
      { onConflict: "session_id,user_id", ignoreDuplicates: true }
    );

    if (error) return jsonDbError("POST /api/training/checkins upsert", error);

    revalidatePath("/training");
    revalidatePath(`/training/${sessionRow.session_date}`);
    revalidatePath("/dashboard");

    return jsonOk();
  } catch (err) {
    return jsonDbError("POST /api/training/checkins", err);
  }
}

/** 取消報名（僅限尚未確認） */
export async function DELETE(request: Request) {
  try {
    if (!isSupabaseConfigured) return jsonNotConfigured();

    const supabase = await createClient();
    if (!supabase) return jsonErr("客戶端初始化失敗。", "INTERNAL", 500);

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return jsonUnauthenticated();

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    const sessionId = typeof body.session_id === "string" ? body.session_id.trim() : "";
    if (!sessionId) return jsonValidation({}, "缺少場次。");
    // NEW-P2-1：UUID 格式先驗，不讓 Postgres 22P02 變成 500
    if (!isUuid(sessionId)) return jsonValidation({ session_id: "編號格式錯誤。" });

    const { error } = await supabase
      .from("training_checkins")
      .delete()
      .eq("session_id", sessionId)
      .eq("user_id", user.id)
      .eq("status", "pending");

    if (error) return jsonDbError("DELETE /api/training/checkins delete", error);

    revalidatePath("/training");
    revalidatePath("/dashboard");

    return jsonOk();
  } catch (err) {
    return jsonDbError("DELETE /api/training/checkins", err);
  }
}

/**
 * 讀取「我在這幾場的報名狀態」（日期頁 `/training/[date]` 用）。
 *
 * 為什麼要另外開一個 GET：日期頁是 ISR（`revalidate = 60`），
 * 一旦在 Server Component 讀 cookie／profile，整頁就會被迫轉成動態渲染，
 * 快取直接失效。所以把那一段「只有本人看得到」的狀態留給 client 元件在
 * mount 後自己問，頁面本體維持可快取。
 *
 * 契約：
 *   GET /api/training/checkins?ids=<uuid>,<uuid>  （最多 20 個）
 *   200 { ok: true, authenticated: boolean, checkins: { [session_id]: status } }
 *   - 未登入不是錯誤：回 authenticated:false + 空物件，前台據此顯示「登入後報名」
 *   - ids 缺漏／格式錯誤 → 400 VALIDATION
 *
 * 只回自己的資料：RLS 的 `checkins_select` 是 `auth.uid() = user_id or is_admin()`，
 * 這裡再顯式加 `.eq("user_id", user.id)` 當第二道保險。
 */
export async function GET(request: Request) {
  try {
    if (!isSupabaseConfigured) return jsonNotConfigured();

    const supabase = await createClient();
    if (!supabase) return jsonErr("客戶端初始化失敗。", "INTERNAL", 500);

    const url = new URL(request.url);
    const raw = url.searchParams.get("ids") ?? "";
    const ids = raw
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);

    if (ids.length === 0) return jsonValidation({ ids: "缺少場次。" });
    if (ids.length > 20) return jsonValidation({ ids: "一次最多查 20 場。" });
    if (ids.some((id) => !isUuid(id))) {
      return jsonValidation({ ids: "編號格式錯誤。" });
    }

    /**
     * ⚠️ `getUser()` 有三種結果，不能一律當成「未登入」：
     *   1. user 有值              → 已登入
     *   2. error = SessionMissing → 真的沒登入（正常情況，回 authenticated:false）
     *   3. error = 其他（網路／Auth 服務暫時失敗）
     *      → 若也回 authenticated:false，已登入的會員會突然看到「登入後報名」，
     *        這是**靜默失敗**：使用者以為自己沒登入，其實只是查不到。
     *        這種情況回 500，讓前台顯示「無法取得報名狀態＋重試」。
     */
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError && authError.name !== "AuthSessionMissingError") {
      return jsonErr("目前無法確認登入狀態，請稍後重試。", "INTERNAL", 500);
    }
    if (!user) return jsonOk({ authenticated: false, checkins: {} });

    const { data, error } = await supabase
      .from("training_checkins")
      .select("session_id, status")
      .eq("user_id", user.id)
      .in("session_id", ids);

    if (error) return jsonDbError("GET /api/training/checkins", error);

    const checkins: Record<string, string> = {};
    for (const row of (data ?? []) as { session_id: string; status: string }[]) {
      checkins[row.session_id] = row.status;
    }

    return jsonOk({ authenticated: true, checkins });
  } catch (err) {
    return jsonDbError("GET /api/training/checkins", err);
  }
}

/** NEW-P3：未實作的方法也要回 JSON（H6），不要讓框架回 405 空 body */
export async function PUT() {
  return jsonMethodNotAllowed();
}
