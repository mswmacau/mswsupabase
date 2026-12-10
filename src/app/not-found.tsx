import { NotFoundView } from "@/components/NotFoundView";

export const metadata = { title: "找不到頁面" };

/**
 * 404：取代 Next.js 預設頁。
 * 預設頁會把 "404: This page could not be found." 直接混進版面，
 * 且標題沿用首頁 metadata；這裡改成站內一致的深色版式與中文文案。
 *
 * 版式本體在 src/components/NotFoundView.tsx —— Proxy 驗到格式不合法的
 * 動態路由時，會 rewrite 到 /not-found-page 並指定 HTTP 404（M-10）。
 */
export default function NotFound() {
  return <NotFoundView />;
}
