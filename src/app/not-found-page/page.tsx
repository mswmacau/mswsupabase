import type { Metadata } from "next";
import { NotFoundView } from "@/components/NotFoundView";

export const metadata: Metadata = {
  title: "找不到頁面",
  robots: { index: false, follow: false },
};

/**
 * /not-found-page — 給 Proxy rewrite 用的 404 頁（M-10）。
 *
 * 這條路由不會出現在任何導覽，也不會被 sitemap 收錄；
 * 它的唯一用途是讓「格式不合法的動態路由」在渲染前就拿到 HTTP 404，
 * 同時仍然顯示站內一致的版式（而不是純文字）。
 */
export default function NotFoundPageRoute() {
  return <NotFoundView />;
}
