/**
 * ⚠️ 本檔檔名必須維持 `proxy.ts`，請勿改名。
 *
 * 1. Next.js 16 起已將 `middleware` 檔案慣例「棄用並更名為 Proxy」
 *    （v16.0.0 release notes：Middleware is deprecated and renamed to Proxy），
 *    且 Proxy 預設跑在 Node.js runtime。本站 next 版本為 16.4.6（package.json），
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

/* =============================================================
 * M-10：格式不合法的動態路由，在渲染前就回真正的 404
 *
 * 為什麼不在頁面裡 notFound()：
 *   根層 app/loading.tsx 令動態頁一開始就串流，HTTP 200 早已送出，
 *   之後的 notFound() 只換 UI、不改狀態碼（soft-404）。
 *   Proxy 係唯一在渲染前介入的位置。
 *
 * 只驗「格式」不查 DB：/training/abc、/training/2026-13-45、
 * /hyrox/not-a-uuid 這類一眼可判的錯路徑。比賽事的 slug 存在性仍由頁面判斷。
 * ============================================================= */
const HYROX_STATIC_SEGMENTS = new Set(["register", "results", "submit", "admin"]);
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/*
 * 網址代稱（events.slug；2027-01-01 slug 化）：格式對齊 DB CHECK events_slug_fmt。
 * 只驗格式、唔查 DB（/races/<slug>、/hyrox/<slug> 唔存在時由頁面 notFound）。
 * 保留字（共 8 個：register／results／submit／admin／prep／new／edit／api）由 DB CHECK
 * （events_slug_fmt）與後台 API（parseSlugField）擋；proxy 本身唔查保留字表，
 * 呢度只放行格式（/hyrox/register 等靜態路由靠上面 HYROX_STATIC_SEGMENTS 先接住）。
 */
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SLUG_MIN = 2;
const SLUG_MAX = 60;
function isSlug(seg: string): boolean {
  return seg.length >= SLUG_MIN && seg.length <= SLUG_MAX && SLUG_RE.test(seg);
}

/* =============================================================
 * 複製貼上防呆：尾端夾帶空白或不可見字元時，308 轉回乾淨路徑
 *
 * 例：社群／WhatsApp 複製的 `https://www.mswmacau.com/%20`、`/%E2%80%8B`
 * （零寬空格）、`/%C2%A0`（NBSP）、`/%E3%80%80`（全形空格）、`/%EF%BB%BF`。
 * 只有尾端真的含這類字元時才轉址，不影響正常 `/events/` 等路徑。
 * ============================================================= */
const INVISIBLE_TAIL_RE = /[\s\u00A0\u200B-\u200D\u2060\u3000\uFEFF]+$/;
const INVISIBLE_OR_SLASH_TAIL_RE = /[\s\u00A0\u200B-\u200D\u2060\u3000\uFEFF/]+$/;

function normalizeInvisibleTail(rawPathname: string): string | null {
  let decoded = rawPathname;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return null;
  }
  const trimmedSlashes = decoded.replace(/\/+$/, "");
  if (!INVISIBLE_TAIL_RE.test(trimmedSlashes)) return null;
  const cleaned = trimmedSlashes.replace(INVISIBLE_OR_SLASH_TAIL_RE, "");
  // 收斂開頭斜線，避免 `//evil.com ` 之類的輸入產生協議相對路徑
  return "/" + cleaned.replace(/^\/+/, "");
}

function isBadDynamicPath(pathname: string): boolean {
  const segs = pathname.replace(/\/+$/, "").split("/").filter(Boolean);

  // 賽事子頁：/races/<uuid|slug>/prep 與 /races/<uuid|slug>/register 同樣在渲染前擋掉非法格式
  if (
    segs.length === 3 &&
    segs[0] === "races" &&
    (segs[2] === "prep" || segs[2] === "register")
  ) {
    return !(UUID_RE.test(segs[1]) || isSlug(segs[1]));
  }

  if (segs.length !== 2) return false;

  if (segs[0] === "training") {
    const raw = segs[1];
    if (!DATE_RE.test(raw)) return true;
    const y = Number(raw.slice(0, 4));
    const m = Number(raw.slice(5, 7));
    const d = Number(raw.slice(8, 10));
    if (y < 2024 || y > 2100 || m < 1 || m > 12 || d < 1) return true;
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return d > lastDay;
  }

  if (segs[0] === "hyrox" && !HYROX_STATIC_SEGMENTS.has(segs[1])) {
    // Phase C（2027-01-01）：/hyrox/<uuid> 或 /hyrox/<slug> 都放行；靜態頁（register 等）由上面 Set 先接住
    return !(UUID_RE.test(segs[1]) || isSlug(segs[1]));
  }

  // 賽事詳情：/races/<uuid>（舊連結）同 /races/<slug>（新連結）都放行；存在性由頁面 getRace 判斷
  if (segs[0] === "races") {
    return !(UUID_RE.test(segs[1]) || isSlug(segs[1]));
  }

  return false;
}

export default async function proxy(request: NextRequest) {
  const cleanedPath = normalizeInvisibleTail(request.nextUrl.pathname);
  if (cleanedPath !== null) {
    const url = request.nextUrl.clone();
    url.pathname = cleanedPath;
    return NextResponse.redirect(url, 308);
  }

  if (isBadDynamicPath(request.nextUrl.pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = "/not-found-page";
    url.search = "";
    return NextResponse.rewrite(url, { status: 404 });
  }

  /*
   * 公開路徑（/training、/hyrox、/races）只借用 Proxy 做 M-10 的格式驗證，
   * 驗完就放行——不要為公開頁建立 Supabase client、也不要多打一次 getUser()，
   * 否則每個訪客都會多一次 auth round-trip。
   */
  const pathname = request.nextUrl.pathname;
  const needsAuth =
    pathname.startsWith("/dashboard") ||
    pathname.startsWith("/admin") ||
    pathname === "/complete-profile" ||
    pathname.startsWith("/complete-profile/") ||
    pathname === "/hyrox/register" ||
    pathname.startsWith("/hyrox/register/");
  if (!needsAuth) return NextResponse.next({ request });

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

  /*
   * 未登入導去登入頁：next 必須連 query 一起帶走。
   * 原本只寫 pathname，於是 /dashboard/records?tab=hyrox、
   * /admin/review?tab=member-requests 登入後都掉回預設分頁。
   * 先清空 url.search（否則 tab 會同時黏在 /login 的網址上），
   * 再把 pathname + 原 search 一併塞進 next。
   */
  if (!user && needsAuth) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    url.searchParams.set("next", pathname + request.nextUrl.search);
    const redirectRes = NextResponse.redirect(url);
    redirectRes.headers.set("Cache-Control", "private, no-store");
    return redirectRes;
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
      redirectRes.headers.set("Cache-Control", "private, no-store");
      response.cookies.getAll().forEach((c) => {
        redirectRes.cookies.set(c);
      });
      return redirectRes;
    }
  }

  return response;
}

export const config = {
  /*
   * /training/:path* 與 /hyrox/:path* 只為了 M-10 的格式驗證；
   * isBadDynamicPath 回 false 時會在建立 Supabase client 之前就 return，
   * 不會為公開頁多打一次 auth。
   */
  matcher: [
    "/dashboard/:path*",
    "/admin/:path*",
    "/complete-profile/:path*",
    "/training/:path*",
    "/hyrox/:path*",
    "/races/:path*",
    // 排除 /api、/_next 與常見靜態檔，避免影響既有 API 401/405 契約
    "/((?!api(?:/|$)|_next/|favicon\\.ico|og-image\\.png|robots\\.txt|sitemap\\.xml).*)",
  ],
};
