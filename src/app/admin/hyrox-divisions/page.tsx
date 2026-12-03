/**
 * src/app/admin/hyrox-divisions/page.tsx — HYROX 完賽榜管理
 *
 * 兩個分頁：
 *   · 完賽榜紀錄（預設）：檢視／編輯／刪除已確認、待審或已拒絕的完賽榜資料
 *   · 比賽類別設定：管理 12 個 HYROX 比賽類別（不能刪、只能停用）
 *
 * 守衛沿用 events 模組；紀錄的編輯／刪除 API 走 review 模組（第一級與有權限者可寫）。
 */

import Link from "next/link";
import { getAdminAccess } from "@/app/admin/_components/adminAccess";
import { AdminDeniedCard } from "@/app/admin/_components/AdminDeniedCard";
import { MODULE_LABELS, canView } from "@/components/adminModules";
import { ResultsReview } from "@/components/hyrox/ResultsReview";
import { HyroxDivisionsManager } from "./_components/HyroxDivisionsManager";

export const metadata = { title: "HYROX 完賽榜" };
export const dynamic = "force-dynamic";

export default async function AdminHyroxDivisionsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const access = await getAdminAccess();
  if (!canView(access, "events")) {
    return <AdminDeniedCard moduleLabel={MODULE_LABELS.events} />;
  }

  const { tab } = await searchParams;
  const active = tab === "divisions" ? "divisions" : "records";
  const canReview = canView(access, "review");
  const canExport = access.review === "full";

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-black tracking-tight md:text-3xl">HYROX 完賽榜</h2>
          <p className="mt-1 text-sm text-white/60">
            管理已確認上榜的完賽紀錄（可編輯基本資料、分段與狀態，或直接刪除），以及 12 個比賽類別設定。
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-white/10 pb-3">
        <Link
          href="/admin/hyrox-divisions?tab=records"
          className={`min-h-11 inline-flex items-center px-4 py-2 text-sm transition ${
            active === "records"
              ? "slab bg-vital font-bold text-white"
              : "border border-white/15 bg-white/[0.03] text-white/70 hover:text-white"
          }`}
        >
          完賽榜紀錄
        </Link>
        <Link
          href="/admin/hyrox-divisions?tab=divisions"
          className={`min-h-11 inline-flex items-center px-4 py-2 text-sm transition ${
            active === "divisions"
              ? "slab bg-vital font-bold text-white"
              : "border border-white/15 bg-white/[0.03] text-white/70 hover:text-white"
          }`}
        >
          比賽類別設定
        </Link>
      </div>

      {active === "divisions" ? (
        <HyroxDivisionsManager />
      ) : canReview ? (
        <ResultsReview initialStatus="approved" canExport={canExport} />
      ) : (
        <AdminDeniedCard moduleLabel={MODULE_LABELS.review} />
      )}
    </div>
  );
}
