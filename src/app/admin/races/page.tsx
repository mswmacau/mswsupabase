import { getAdminAccess } from "@/app/admin/_components/adminAccess";
import { AdminDeniedCard } from "@/app/admin/_components/AdminDeniedCard";
import { MODULE_LABELS, canView } from "@/components/adminModules";
import { RacesManager } from "./_components/RacesManager";

export const metadata = { title: "賽事名單" };
export const dynamic = "force-dynamic";

/**
 * /admin/races — 賽事名單（HYROX 完賽成績提交時的下拉來源）
 *
 * 與 /admin/events?tab=races 的分工：
 *   · /admin/events?tab=races → MSW 自己主辦的賽事（`events.series='race'`，
 *     有名單、組別、報名費）
 *   · /admin/races（本頁）    → 外部 HYROX 官方賽事的「名單字典」，
 *     只做會員提交成績時的下拉選項，不涉及報名
 * 兩者寫不同表，互不影響。
 *
 * 守衛：歸 `events` 模組（HYROX 是活動的子集），與側欄過濾同一份對照，
 * 避免「側欄看不到、直接打 URL 進得去」。
 */
export default async function AdminRacesPage() {
  const access = await getAdminAccess();
  if (!canView(access, "events")) {
    return <AdminDeniedCard moduleLabel={MODULE_LABELS.events} />;
  }

  return (
    <div className="min-w-0 space-y-6">
      <h2 className="text-2xl font-bold">賽事名單</h2>
      <RacesManager />
    </div>
  );
}
