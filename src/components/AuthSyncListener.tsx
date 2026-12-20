"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

const PUBLIC_AUTH_PREFIXES = ["/login", "/signup", "/auth"];

function isExcludedPath(pathname: string): boolean {
  return PUBLIC_AUTH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

/**
 * 受保護區（/dashboard、/admin）專用的跨分頁登出與 BFcache 防護監聽器：
 * 1. 訂閱 onAuthStateChange：僅在 event === "SIGNED_OUT" 時導向 /login
 *    （絕不在 SIGNED_IN / TOKEN_REFRESHED / INITIAL_SESSION 觸發 reload，且排除 /login、/signup、/auth/*）
 * 2. 監聽 pageshow：僅在 BFcache 還原（event.persisted === true）時呼叫 getUser()，
 *    確認未登入才導向 /login，不影響已登入者的返回鍵體驗。
 */
export function AuthSyncListener() {
  const pathname = usePathname();

  useEffect(() => {
    if (isExcludedPath(pathname)) return;
    const supabase = createClient();
    if (!supabase) return;

    const redirectToLogin = () => {
      if (isExcludedPath(window.location.pathname)) return;
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- 登出或 BFcache 失效後需整頁重載清除受保護畫面
      window.location.assign("/login");
    };

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") {
        redirectToLogin();
      }
    });

    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      if (isExcludedPath(window.location.pathname)) return;
      void supabase.auth.getUser().then(({ data, error }) => {
        if (error || !data.user) {
          redirectToLogin();
        }
      });
    };

    window.addEventListener("pageshow", handlePageShow);

    return () => {
      subscription.unsubscribe();
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [pathname]);

  return null;
}
