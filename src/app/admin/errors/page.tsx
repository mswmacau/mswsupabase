import { authorizeModule } from "@/lib/admin-guard";
import { AdminDeniedCard } from "@/app/admin/_components/AdminDeniedCard";
import { ErrorsClient } from "./ErrorsClient";

export const metadata = { title: "錯誤紀錄" };
export const dynamic = "force-dynamic";

/**
 * src/app/admin/errors/page.tsx — 後台「錯誤紀錄」檢視頁（2026-12-11）
 *
 * 資料來源：public.error_logs（supabase/migration-20261211-error-logs.sql）
 *   · 前端：src/components/ErrorReporter.tsx（window error / unhandledrejection）
 *     ＋ error.tsx／global-error.tsx 的 boundary 上報
 *   · 後端：POST /api/log/error 寫入；本頁只讀，批次標記走 PATCH
 *
 * 權限：authorizeModule("errors", { write: false })
 *   · 第一級（站主）→ full：可讀、可批次標記已處理
 *   · 第二級 → read：唯讀（API 的 PATCH 會 403，這裡也不渲染按鈕）
 *   · 其餘 → none：拒訪卡
 *   與 API 使用同一個模組名 "errors"；若 migration 未跑，
 *   authorizeModule 會 fallback 成「admin 全開」，行為與其他後台頁一致。
 *
 * 為什麼不做 server 端查詢：篩選／勾選／批次標記都在 client，
 * 全部走 API 才能與 PATCH 的守衛與稽核保持同一條路徑。
 */
export default async function AdminErrorsPage() {
  const guard = await authorizeModule("errors", { write: false });
  if (!guard.ok) {
    return <AdminDeniedCard moduleLabel="錯誤紀錄" />;
  }

  return (
    <div className="min-w-0 space-y-6">
      <div>
        <h2 className="text-2xl font-bold">錯誤紀錄</h2>
        <p className="mt-2 text-sm leading-relaxed text-white/75">
          網站出錯時會自動記錄在這裡，不需要使用者回報。
          看到未處理的項目，修好之後可以勾選並標記為已處理。
        </p>
      </div>

      <ErrorsClient canWrite={guard.access === "full"} />
    </div>
  );
}
