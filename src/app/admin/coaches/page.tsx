import { CoachManager } from "./CoachManager";
import { createClient } from "@/lib/supabase/server";
import type { Coach } from "@/lib/queries";
import { hasColumn } from "@/lib/schema-probe";
import { getAdminAccess } from "@/app/admin/_components/adminAccess";
import { AdminDeniedCard } from "@/app/admin/_components/AdminDeniedCard";
import { MODULE_LABELS, canView } from "@/components/adminModules";

export const metadata = { title: "教練管理" };
export const dynamic = "force-dynamic";

/**
 * 後台：教練管理
 *
 * 用 server client（帶使用者 session）讀取，
 * 因此會走 RLS 的 coaches_admin_all 政策，管理員可讀到全部（含隱藏的）。
 *
 * ⚠️ 若尚未執行 supabase/migration-coaches.sql，coaches 表不存在，
 *    這裡會回傳空陣列，頁面仍可正常顯示並提示，不會壞掉。
 *
 * avatar_path（migration-20261218-coach-avatar.sql）：先用 hasColumn 探測（anon 唯讀探測；
 * 欄位存在性在 PostgREST 解析階段判斷，唔受 RLS 影響），未跑 migration 時退回不含該欄的
 * select、avatar_path 一律 null——列表唔會顯示「有頭像」、儲存唔會被 42703 擋住。
 * 貼完 SQL 後負面快取 60 秒內自動生效，唔使重啟。
 */
export default async function AdminCoachesPage() {
  const access = await getAdminAccess();
  if (!canView(access, "coaches")) {
    return <AdminDeniedCard moduleLabel={MODULE_LABELS.coaches} />;
  }

  const supabase = await createClient();
  let coaches: Coach[] = [];

  if (supabase) {
    const withAvatar = await hasColumn("coaches", "avatar_path");
    const cols = withAvatar
      ? "id, name, specialty, bio, photo_path, avatar_path, sort_order, is_visible"
      : "id, name, specialty, bio, photo_path, sort_order, is_visible";
    const { data, error } = await supabase
      .from("coaches")
      .select(cols)
      .order("sort_order", { ascending: true })
      .order("created_at", { ascending: true })
      .limit(100);

    if (!error && data?.length) {
      // select 字串是變數（依 withAvatar 二選一），型別推導不到欄位形狀 → 同本站既有慣例經 unknown 轉型
      coaches = (data as unknown as Coach[]).map((c) => ({
        id: c.id,
        name: c.name,
        specialty: c.specialty ?? null,
        bio: c.bio ?? null,
        photo_path: c.photo_path ?? null,
        avatar_path: withAvatar ? (c.avatar_path ?? null) : null,
        sort_order: Number(c.sort_order ?? 0),
        is_visible: Boolean(c.is_visible),
      }));
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold">教練管理</h2>
        <p className="mt-2 text-sm text-white/70">
          上載教練相片並填寫姓名、專長、簡介。勾選「前台顯示」後會出現在教練介紹頁。
        </p>
        <p className="mt-1 text-xs text-white/50">
          首次使用請先到 Supabase 執行 <code>supabase/migration-coaches.sql</code>。
        </p>
      </div>

      <CoachManager coaches={coaches} />
    </div>
  );
}
