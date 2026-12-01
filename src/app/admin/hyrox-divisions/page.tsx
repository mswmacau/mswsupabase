/**
 * src/app/admin/hyrox-divisions/page.tsx — 完賽榜類別管理（2026-12-02）
 *
 * 站主需求：管理 12 個 HYROX 比賽類別，**不能刪、只能停用**。
 * 守衛沿用 /admin/races 的寫法（events 模組），避免「側欄看不到、直接打 URL 進得去」。
 */

import { getAdminAccess } from "@/app/admin/_components/adminAccess";
import { AdminDeniedCard } from "@/app/admin/_components/AdminDeniedCard";
import { MODULE_LABELS, canView } from "@/components/adminModules";
import { HyroxDivisionsManager } from "./_components/HyroxDivisionsManager";

export const metadata = { title: "HYROX 完賽榜" };
export const dynamic = "force-dynamic";

export default async function AdminHyroxDivisionsPage() {
  const access = await getAdminAccess();
  if (!canView(access, "events")) {
    return <AdminDeniedCard moduleLabel={MODULE_LABELS.events} />;
  }

  return (
    <div className="min-w-0 space-y-6">
      <h2 className="text-2xl font-black tracking-tight md:text-3xl">HYROX 完賽榜</h2>
      <HyroxDivisionsManager />
    </div>
  );
}
