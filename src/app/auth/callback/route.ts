import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { safeNext } from "@/lib/safe-next";

/** 補填頁需要齊的欄位；任一為空就先去 /complete-profile */
type CompletionFields = {
  full_name?: string | null;
  gender?: string | null;
  phone?: string | null;
};

function needsCompletion(p: CompletionFields | null): boolean {
  if (!p) return true; // 還沒有 profiles 列（首次 OAuth 登入）＝視為未補齊
  const filled = (v?: string | null) => typeof v === "string" && v.trim() !== "";
  return !filled(p.full_name) || !filled(p.gender) || !filled(p.phone);
}

/**
 * 電郵驗證連結 / OAuth 回調：把 code 換成 session。
 * 一律回**相對路徑**的 Location，避免在反向代理後被導向內網 localhost。
 *
 * 換到 session 之後多做一件事（Google 註冊的人資料不齊）：
 * 若 full_name / gender / phone 任一為空 → 轉去 /complete-profile 補填，
 * 補完再回到原本的 next。（2026-12-17 起唔再要求 id_last4，改收 Instagram 選填。）
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");
  /*
   * token_hash 流程（2026-12-02）：
   *   PKCE 的 code_verifier 存在「發出請求那個瀏覽器」的 cookie 裡，
   *   用電郵 App 點重設連結（換了瀏覽器／裝置）就會交換失敗，直接被丟回登入頁。
   *   因為站主要求「任何裝置點連結都能用」，所以同時支援 Supabase 的 token_hash：
   *   在 Email Template 用 {{ .TokenHash }} 產生連結，這裡用 verifyOtp 換 session。
   */
  const tokenHash = searchParams.get("token_hash");
  const otpType = searchParams.get("type") ?? "recovery";
  const rawNext = searchParams.get("next") ?? "/dashboard";
  // 防開放重定向：本值會直接寫進 Location 標頭，必須過白名單（擋 //evil.com、/\evil.com、/api/*）
  const next = safeNext(rawNext, "/dashboard");

  const supabase = await createClient();
  if (!supabase) return fail();

  // Route Handler 內可以寫 cookie（server.ts 的 setAll 會走 cookieStore.set），
  // 換 session 後的 token 才會落進瀏覽器。
  // 兩條路：有 code 走 PKCE；有 token_hash 走 OTP（跨裝置可用）。
  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) return fail();
  } else if (tokenHash) {
    const allowedTypes = ["recovery", "email", "magiclink", "signup"] as const;
    type OtpType = (typeof allowedTypes)[number];
    if (!allowedTypes.includes(otpType as OtpType)) return fail();
    const { error } = await supabase.auth.verifyOtp({
      type: otpType as OtpType,
      token_hash: tokenHash,
    });
    if (error) return fail();
  } else {
    return fail();
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return fail();

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("status, full_name, gender, phone")
    .eq("id", user.id)
    .maybeSingle();

  // 查詢失敗（DB 暫時不可用、欄位尚未建立）一律「放行」到 next，
  // 不可因為一次查詢錯誤把人卡在補填頁轉圈（同 src/proxy.ts 的既有取捨）。
  if (profileError) return redirectTo(next);

  // 帳號狀態強制：停權／停用帳號即使經 OAuth／OTP 換得 session 也立刻登出並導回登入頁
  // （對齊 src/proxy.ts:195 與 src/app/login/page.tsx:31 的 ?error=inactive 提示）
  const profileStatus = (profile as { status?: string | null } | null)?.status;
  if (profileStatus && profileStatus !== "active") {
    await supabase.auth.signOut();
    return redirectTo("/login?error=inactive");
  }

  /*
   * 忘記密碼（recovery）不要被「補填資料」攔走。
   * 流程是：重設信 → /auth/callback?next=/auth/reset → 這裡換 session →
   * 直接進重設頁。若中途因為 profile 不齊被轉去 /complete-profile，
   * 使用者就永遠到不了輸入新密碼那一步（而且他還沒有新密碼可用）。
   * 因此 next 指到 /auth/reset 時跳過補填判斷。
   */
  const isPasswordReset = next.startsWith("/auth/reset");
  if (!isPasswordReset && needsCompletion(profile as CompletionFields | null)) {
    return redirectTo(
      `/complete-profile?next=${encodeURIComponent(next)}`
    );
  }

  return redirectTo(next);
}

/** 相對路徑 Location；303 與本檔既有寫法一致（GET → GET，語意等同 302 且不會被改寫成 POST） */
function redirectTo(location: string) {
  return new NextResponse(null, {
    status: 303,
    headers: { Location: location },
  });
}

/** 沒有 code 或換 session 失敗：回首頁並由登入頁顯示可讀訊息 */
function fail() {
  return redirectTo("/login?error=oauth");
}
