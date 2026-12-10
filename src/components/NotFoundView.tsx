import Link from "next/link";

/**
 * 站內 404 版式（M-10）。
 *
 * 為什麼要抽成元件：
 *   1. app/not-found.tsx —— Next 找不到路由時用
 *   2. app/not-found-page/page.tsx —— Proxy 驗到「格式不合法的動態路由」
 *      時 rewrite 過來，並由 Proxy 指定 HTTP 404。
 *
 * 為什麼不是直接在頁面裡 notFound()：
 *   根層有 app/loading.tsx，動態頁一進來就開始串流，HTTP 標頭早已送出 200，
 *   之後才呼叫 notFound() 只會換到 404 的 UI，狀態碼仍然是 200（soft-404）。
 *   只有 Proxy 在渲染前介入，才能給出真正的 404。
 */
export function NotFoundView() {
  return (
    <section className="container-msw flex min-h-[60vh] flex-col justify-center py-24">
      <span className="eyebrow">404</span>
      <h1 className="display-xl mt-4">找不到頁面</h1>
      <p className="mt-5 max-w-xl text-sm leading-relaxed text-white/70">
        這頁不存在，或者已經搬走了。
      </p>

      <div className="mt-9 flex flex-wrap gap-3">
        <Link href="/" className="btn-base btn-vital">
          回到主頁
        </Link>
        <Link href="/events" className="btn-base btn-ghost btn-slab">
          查看活動
        </Link>
      </div>
    </section>
  );
}
