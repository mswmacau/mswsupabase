import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { jsonBadJson, jsonInternal, jsonMethodNotAllowed, readJson } from "@/lib/api";
import { safeNext } from "@/lib/safe-next";
import {
  checkLoginLimit,
  clearLoginFailures,
  clientIp,
  recordLoginFailure,
} from "@/lib/rate-limit";

/**
 * 會員登入（API Route 而非 Server Action）
 * 註：部署平台的 WAF 會攔截帶 next-action 標頭的請求，故全站寫入操作改用 API Route。
 *
 * 【順手修】原本 `await request.json()` 無保護，畸形 body 會裸奔成 500 空 body
 * （違反 SPEC H6）。改用 readJson() + jsonBadJson() 並包 try/catch；
 * 其餘回應內容與 HTTP status 一字不改。
 */
/** 只接受 POST：其他方法回統一 JSON 錯誤信封，避免 Next 預設 405 空 body 破壞 API 契約。 */
export async function GET() {
  return jsonMethodNotAllowed();
}

export async function POST(request: Request) {
  try {
    if (!isSupabaseConfigured)
      return NextResponse.json(
        { ok: false, error: "尚未連接 Supabase，無法登入。" },
        { status: 400 }
      );

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    const email = typeof body.email === "string" ? body.email.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const next = typeof body.next === "string" ? body.next : "";

    if (!email || !password)
      return NextResponse.json(
        { ok: false, error: "請填寫電郵與密碼。" },
        { status: 400 }
      );

    /*
     * ISSUE-31：登入原本完全沒有速率限制，可以無限次嘗試密碼。
     * 這裡用記憶體計數器擋「同一 email／同一 IP 連續失敗」，
     * 詳細限制與限制本身的可信範圍見 src/lib/rate-limit.ts 檔頭。
     */
    const ip = clientIp(request);
    const limited = checkLoginLimit(email, ip);
    if (limited) {
      return NextResponse.json(
        {
          ok: false,
          code: "RATE_LIMITED",
          error:
            limited.scope === "email"
              ? `這個帳號嘗試次數過多，請 ${Math.ceil(limited.retryAfterSec / 60)} 分鐘後再試，或使用「忘記密碼」。`
              : `嘗試次數過多，請 ${Math.ceil(limited.retryAfterSec / 60)} 分鐘後再試。`,
        },
        { status: 429, headers: { "Retry-After": String(limited.retryAfterSec) } }
      );
    }

    const supabase = await createClient();
    if (!supabase)
      return NextResponse.json(
        { ok: false, error: "Supabase 客戶端初始化失敗。" },
        { status: 500 }
      );

    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      // 只有「憑證錯誤」計入限流；電郵未驗證不算暴力嘗試
      if (!/email not confirmed/i.test(error.message)) {
        recordLoginFailure(email, ip);
      }
      let msg = error.message;
      if (/email not confirmed/i.test(msg)) msg = "請先到電郵信箱點擊驗證連結，再回來登入。";
      else if (/invalid login/i.test(msg)) msg = "電郵或密碼錯誤。";
      return NextResponse.json({ ok: false, error: msg }, { status: 401 });
    }

    // 成功登入：清掉失敗計數，避免正常使用者被先前的錯字累積懲罰
    clearLoginFailures(email, ip);

    // 帳號狀態強制（v2）：被停權／停用的會員即使密碼正確也必須擋下，
    // 並立刻清掉剛建立的 session，避免拿著有效 token 繼續打 API。
    // profile 不存在時（例如舊資料）不在此擋，交由後續頁面處理。
    const { data: profile } = await supabase
      .from("profiles")
      .select("role, status, status_reason")
      .eq("id", data.user.id)
      .maybeSingle();

    if (profile && profile.status !== "active") {
      await supabase.auth.signOut();
      return NextResponse.json(
        {
          ok: false,
          code: "ACCOUNT_INACTIVE",
          error:
            profile.status === "suspended"
              ? "此帳號已被停權，請聯絡管理員。"
              : "此帳號已停用，請聯絡管理員。",
        },
        { status: 403 }
      );
    }

    // 每日登入 +10（best-effort）：fire-and-forget，絕不影響登入結果。
    // 刻意不 await：RPC 慢、失敗或函式未部署（PGRST202）都只寫 server log，
    // 登入本身永遠成功——積分是贈品，不是登入的前置條件。
    try {
      void Promise.resolve(supabase.rpc("award_daily_login"))
        .then(({ error: awardError }) => {
          if (awardError && awardError.code !== "PGRST202") {
            console.warn(
              "[login] award_daily_login failed:",
              awardError.code,
              awardError.message
            );
          }
        })
        .catch(() => {
          /* 忽略：積分發放失敗不影響登入 */
        });
    } catch {
      /* 同步拋錯同樣吞掉 */
    }

    // 防開放重定向：只放行單一斜線開頭的站內相對路徑，擋 //evil.com、/\evil.com、/api/*
    // B-06：管理員預設進 /admin 且保留顯式 /admin/... 深連結；一般會員阻擋 /admin 路徑。
    const requested = safeNext(next, "");
    const isAdmin = profile?.role === "admin";
    const target = isAdmin
      ? requested || "/admin"
      : requested && !requested.startsWith("/admin")
        ? requested
        : "/dashboard";

    return NextResponse.json({ ok: true, next: target });
  } catch (err) {
    return jsonInternal("POST /api/auth/login", err);
  }
}
