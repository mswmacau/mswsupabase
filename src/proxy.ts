/**
 * ⚠️ 本檔檔名必須維持 `proxy.ts`，請勿改名。
 *
 * 1. Next.js 16 起已將 `middleware` 檔案慣例「棄用並更名為 Proxy」
 *    （v16.0.0 release notes：Middleware is deprecated and renamed to Proxy），
 *    且 Proxy 預設跑在 Node.js runtime。本站 next 版本為 16.3.6，
 *    因此本檔是「生效中的正規中介層」，不是死碼。
 *
 * 2. 不要改名為 `middleware.ts`：那是 Next ≤15 的舊慣例，已被官方棄用，
 *    且兩者預設 runtime 不同（Edge vs Node.js），改名會踩到 runtime 差異，
 *    導致 Supabase SSR 的 cookie 行為出現非預期結果。
 *
 * 3. `export const config.matcher` 請勿加入 `/api/*` 路徑：
 *    一旦把 API 路徑納入 matcher，未登入呼叫 `/api/admin/*` 會從原本的
 *    JSON 401 變成 307 重導到 `/login`（HTML），前端 `res.json()` 會直接拋錯，
 *    屬回歸 bug。API 的鑑權一律由各 route handler 自行處理。
 */
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { SUPABASE_ANON_KEY, SUPABASE_URL, isSupabaseConfigured } from "@/lib/supabase/env";
import { withAuthCookieOptions } from "@/lib/supabase/cookie-options";

export default async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });

  if (!isSupabaseConfigured) return response;

  const supabase = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) =>
          request.cookies.set(name, value)
        );
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          // 寫回 response 的 session cookie 一律帶 secure / sameSite=lax / path=/
          response.cookies.set(name, value, withAuthCookieOptions(options))
        );
      },
    },
  });

  // 刷新 session，務必呼叫以維持登入狀態
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;

  if (!user && pathname.startsWith("/dashboard")) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }

  if (!user && pathname.startsWith("/admin")) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }

  // 帳號狀態強制（v2）：停權／停用的會員即使還持有有效 session，
  // 也不可進入會員中心與後台。
  // 注意：查詢失敗（DB 暫時不可用、RLS 異常）一律「放行」，
  // 不可因為一次查詢錯誤把全站鎖死；真正的權限仍由各頁／API 把關。
  if (user) {
    const { data: profile, error: statusError } = await supabase
      .from("profiles")
      .select("status")
      .eq("id", user.id)
      .maybeSingle();

    if (!statusError && profile && profile.status !== "active") {
      // B-07：停權／停用帳號必須主動清掉 session cookie，否則導去 /login 後
      // /login 見到既有 session 又導回 /dashboard，陷入無限重導迴圈。
      await supabase.auth.signOut();
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      url.search = "";
      url.searchParams.set("error", "inactive");
      const redirectRes = NextResponse.redirect(url);
      response.cookies.getAll().forEach((c) => {
        redirectRes.cookies.set(c);
      });
      return redirectRes;
    }
  }

  return response;
}

export const config = {
  matcher: ["/dashboard/:path*", "/admin/:path*"],
};
