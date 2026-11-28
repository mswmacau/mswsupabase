import type { Metadata } from "next";
import { permanentRedirect } from "next/navigation";

/**
 * 收費與會籍（/pricing）—— 已於 2026-11-28 由站主決定下架。
 *
 * 兩層轉址，與 `/about` 的處理方式一致：
 *   1. `next.config.ts` 的 `redirects()`：路由層、渲染之前生效，回真正的 308。
 *      這是搜尋引擎真正看到的那一層。
 *   2. 本檔的 `permanentRedirect`：第二層保險。日後若有人移除 config 裡的
 *      redirects，這個路由仍然是轉址而不是 404（本頁有 `loading.tsx` 的
 *      串流外殼，頁面層的 redirect 會變成 RSC 客戶端跳轉、回 200，所以
 *      不能只靠這一層）。
 *
 * 頁面內容與 `./pricing-data` 的 import 已整段移除；`pricing-data.ts` 目前
 * 沒有任何引用者（孤兒檔），本輪刻意不刪，避免波及其他未完成的改動。
 *
 * `metadata.robots` 保留 noindex：即使某一層轉址失效，也不要把一個
 * 「只有轉址」的頁面收進搜尋結果。
 */
export const metadata: Metadata = {
  title: "收費與會籍",
  robots: { index: false, follow: false },
};

export default function PricingPage() {
  permanentRedirect("/");
}
