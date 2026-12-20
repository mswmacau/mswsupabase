import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { jsonMethodNotAllowed } from "@/lib/api";
import { SUPABASE_ANON_KEY, SUPABASE_URL, isSupabaseConfigured } from "@/lib/supabase/env";
import { withAuthCookieOptions } from "@/lib/supabase/cookie-options";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

/**
 * 登出（前端以 fetch 呼叫）。
 * 這裡自行把 cookie 寫入回應物件，確保瀏覽器真的收到清除 Set-Cookie，
 * 不依賴 next/headers 的隱含行為。
 */
export async function POST(request: NextRequest) {
  const response = NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });

  if (!isSupabaseConfigured) return response;

  const supabase = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value, options }) => {
          // 清除 cookie 也要帶同樣的屬性，否則某些瀏覽器會留下舊 scope 的殘留 cookie
          response.cookies.set(name, value, withAuthCookieOptions(options));
        });
      },
    },
  });

  const { error } = await supabase.auth.signOut();
  if (error) {
    console.error("[api/auth/logout] signOut failed:", error.message);
    const errRes = NextResponse.json(
      { ok: false, error: "登出失敗，請重試。" },
      { status: 500, headers: NO_STORE_HEADERS }
    );
    response.cookies.getAll().forEach((cookie) => {
      errRes.cookies.set(cookie);
    });
    return errRes;
  }

  return response;
}

export async function GET() {
  return jsonMethodNotAllowed();
}
