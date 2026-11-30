import { ShieldAlert } from "lucide-react";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { ResultsReview } from "@/components/hyrox/ResultsReview";
import { getAdminAccess } from "@/app/admin/_components/adminAccess";

/**
 * /admin/review?tab=hyrox-results — 待審核中心的「完賽成績」分頁（F-05）
 *
 * Server 殼：只負責「未連接資料庫」降級；名單與核可／拒絕互動在
 * ResultsReview（client）——GET /api/admin/hyrox/results 的名單含
 * signed URL（私有桶），不適合整包 SSR 進 HTML。
 *
 * 空狀態降級（§1.5-⑥）：migration 未跑時 API 回 400 SCHEMA_OUTDATED，
 * client 顯示「目前沒有待審核的完賽成績。」的空名單，不 500。
 */
export default async function HyroxResultsTab() {
  /*
   * 匯出按鈕的可見性跟「本頁能不能寫」一致（review），不是看 events。
   * 白客已把三支 /api/admin/hyrox/results* 的守衛改歸 review（與本頁同模組），
   * 所以「看得到的按鈕一定按得動」在任何級別配置下都成立。
   * read / none 一律不渲染（不是 disabled——不留一顆永遠按不動的灰按鈕）。
   */
  const access = await getAdminAccess();
  const canExport = access.review === "full";
  /*
   * 刪除（2026-12-01）：與匯出同一把尺——只有 review=full 才看得到。
   * 政策已定稿：admin_module_access('review')='full'，第二級 read 一定被擋
   * （API 403、DB 0 列），所以 read 連按鈕都不該出現。
   */
  const canDelete = access.review === "full";

  if (!isSupabaseConfigured) {
    return (
      <div className="card-dark p-6">
        <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-amber-300">
          <ShieldAlert size={14} /> 未連接資料庫
        </div>
        <p className="mt-3 text-sm leading-relaxed text-white/70">
          尚未設定 Supabase 環境變數，暫時無法讀取完賽成績。
        </p>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-4">
      <p className="text-sm leading-relaxed text-white/70">
        核對完賽截圖與成績；核可後即時上榜（完賽排行榜 60 秒內更新）。
        拒絕要填原因，會員會看到。
      </p>
      <ResultsReview canExport={canExport} canDelete={canDelete} />
    </div>
  );
}
