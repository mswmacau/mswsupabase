import Link from "next/link";
import { getAdminAccess } from "@/app/admin/_components/adminAccess";
import { AdminDeniedCard } from "@/app/admin/_components/AdminDeniedCard";
import { MODULE_LABELS, canView } from "@/components/adminModules";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "活動名單" };
export const dynamic = "force-dynamic";

/**
 * /admin/event-roster — 活動名單（活動報名 ＋ 班表報名，同一份）
 *
 * 背景（2026-12-02 站主要求）：
 *   同一個活動會有兩個入口——活動頁報名（收費）與班表報名（原本免費）。
 *   站主要求「後台統一管理、名單共用同一份、方便數據分析」。
 *
 * 資料來源：public.event_roster_summary（每個「活動＋會員」一列）
 *   via_event   = 從活動頁報名
 *   via_session = 從班表報名
 *   付費狀態仍以 event_registrations.payment_status 為準（只有活動報名才有）
 *
 * 這一頁只做「看」：不提供核准／取消（避免與 /admin/review 的簽到審核重複動作）。
 * 守衛歸 events 模組，與側欄過濾同一份對照。
 */

type RosterRow = {
  user_id: string;
  via_event: boolean;
  via_session: boolean;
  event_registered: boolean;
  event_cancelled: boolean;
  session_pending: boolean;
  session_approved: boolean;
  first_at: string | null;
};

function fmtTime(iso: string | null): string {
  if (!iso) return "—";
  // 只取到分鐘，澳門時間（資料庫存 UTC）
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("zh-HK", {
    timeZone: "Asia/Macau",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

function sourceLabel(r: RosterRow): string {
  if (r.via_event && r.via_session) return "活動＋班表";
  if (r.via_event) return "活動報名";
  if (r.via_session) return "班表報名";
  return "—";
}

/*
 * 付款狀態的實際允許值（migration-paid-events-1.sql:234）：
 *   not_required / pending_review / confirmed / rejected
 * 2026-12-02 修正：原本寫成 paid/pending/waived，與 DB 對不上，全部顯示「無付款紀錄」。
 */
function paymentLabel(status: string | null): { text: string; cls: string } {
  switch (status) {
    case "confirmed":
      return { text: "已確認付款", cls: "text-emerald-300" };
    case "pending_review":
      return { text: "待審付款", cls: "text-amber-300" };
    case "rejected":
      return { text: "付款被駁回", cls: "text-red-300" };
    case "not_required":
      return { text: "免費", cls: "text-white/60" };
    default:
      return { text: "無付款紀錄", cls: "text-white/35" };
  }
}

export default async function AdminEventRosterPage({
  searchParams,
}: {
  searchParams: Promise<{ event?: string }>;
}) {
  const access = await getAdminAccess();
  if (!canView(access, "events")) {
    return <AdminDeniedCard moduleLabel={MODULE_LABELS.events} />;
  }

  const params = await searchParams;
  const selectedId = typeof params.event === "string" ? params.event : "";

  const supabase = await createClient();
  if (!supabase) {
    return (
      <div className="min-w-0 space-y-6">
        <h2 className="text-2xl font-bold">活動名單</h2>
        <p className="text-sm text-white/60">資料庫未設定，無法讀取名單。</p>
      </div>
    );
  }

  // 可選活動：未封存的活動，新的排前面
  const { data: eventsRaw } = await supabase
    .from("events")
    .select("id, title, event_date, start_time, fee_cents, status")
    .neq("status", "archived")
    .neq("status", "draft")
    .order("event_date", { ascending: false })
    .limit(40);

  const events = (eventsRaw ?? []) as {
    id: string;
    title: string;
    event_date: string | null;
    start_time: string | null;
    fee_cents: number | null;
    status: string;
  }[];

  const currentId = selectedId || events[0]?.id || "";
  const current = events.find((e) => e.id === currentId) ?? null;

  let rows: RosterRow[] = [];
  const names = new Map<string, { name: string; phone: string | null }>();
  const payments = new Map<string, string | null>();

  if (currentId) {
    const { data: summaryRaw } = await supabase
      .from("event_roster_summary")
      .select(
        "user_id, via_event, via_session, event_registered, event_cancelled, session_pending, session_approved, first_at"
      )
      .eq("event_id", currentId);

    rows = (summaryRaw ?? []) as RosterRow[];
    const ids = rows.map((r) => r.user_id);

    if (ids.length > 0) {
      const { data: profilesRaw } = await supabase
        .from("profiles")
        .select("id, display_name, full_name, phone")
        .in("id", ids);
      for (const p of (profilesRaw ?? []) as {
        id: string;
        display_name: string | null;
        full_name: string | null;
        phone: string | null;
      }[]) {
        names.set(p.id, { name: p.full_name || p.display_name || "（未命名）", phone: p.phone });
      }

      const { data: regsRaw } = await supabase
        .from("event_registrations")
        .select("user_id, payment_status")
        .eq("event_id", currentId)
        .in("user_id", ids);
      for (const r of (regsRaw ?? []) as {
        user_id: string;
        payment_status: string | null;
      }[]) {
        payments.set(r.user_id, r.payment_status);
      }
    }

    rows.sort((a, b) => String(a.first_at ?? "").localeCompare(String(b.first_at ?? "")));
  }

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold">活動名單</h2>
          <p className="mt-1 text-sm text-white/55">
            活動報名與班表報名合併成同一份；付費狀態以活動報名為準。
          </p>
        </div>
        <span className="text-sm text-white/60">共 {rows.length} 人</span>
      </div>

      {/* 活動切換 */}
      <div className="flex flex-wrap gap-2">
        {events.map((e) => {
          const active = e.id === currentId;
          return (
            <Link
              key={e.id}
              href={`/admin/event-roster?event=${e.id}`}
              className={`inline-flex min-h-9 items-center gap-2 border px-3 text-xs ${
                active
                  ? "border-vital bg-vital/10 text-white"
                  : "border-white/15 text-white/60 hover:border-white/35 hover:text-white"
              }`}
            >
              <span>{e.title}</span>
              <span className="text-white/40">{e.event_date ?? ""}</span>
              {Number(e.fee_cents ?? 0) > 0 && (
                <span className="text-[10px] text-amber-300">收費</span>
              )}
            </Link>
          );
        })}
        {events.length === 0 && (
          <p className="text-sm text-white/50">目前沒有可列出名單的活動。</p>
        )}
      </div>

      {current && (
        <div className="border border-white/10 bg-white/[0.02] px-4 py-3 text-sm text-white/70">
          <span className="font-semibold text-white">{current.title}</span>
          <span className="ml-3 text-white/50">
            {current.event_date ?? "—"} {current.start_time ? `· ${current.start_time.slice(0, 5)}` : ""}
          </span>
          {Number(current.fee_cents ?? 0) > 0 && (
            <span className="ml-3 text-amber-300">
              費用 MOP {Math.round(Number(current.fee_cents) / 100)}
            </span>
          )}
        </div>
      )}

      {/* 桌機表格 */}
      <div className="hidden overflow-x-auto border border-white/10 md:block">
        <table className="w-full min-w-[760px] text-sm">
          <thead className="bg-white/[0.04] text-left text-xs text-white/50">
            <tr>
              <th className="px-4 py-3 font-medium">#</th>
              <th className="px-4 py-3 font-medium">姓名</th>
              <th className="px-4 py-3 font-medium">電話</th>
              <th className="px-4 py-3 font-medium">來源</th>
              <th className="px-4 py-3 font-medium">付款</th>
              <th className="px-4 py-3 font-medium">簽到</th>
              <th className="px-4 py-3 font-medium">首次報名</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const person = names.get(r.user_id);
              const pay = paymentLabel(payments.get(r.user_id) ?? null);
              return (
                <tr key={r.user_id} className="border-t border-white/10">
                  <td className="px-4 py-3 text-white/40">{i + 1}</td>
                  <td className="px-4 py-3 font-semibold text-white">
                    {person?.name ?? "（查無資料）"}
                  </td>
                  <td className="px-4 py-3 text-white/60">{person?.phone ?? "—"}</td>
                  <td className="px-4 py-3 text-white/60">{sourceLabel(r)}</td>
                  <td className={`px-4 py-3 ${pay.cls}`}>{pay.text}</td>
                  <td className="px-4 py-3 text-white/60">
                    {r.session_approved ? "已核准" : r.session_pending ? "待審核" : "—"}
                  </td>
                  <td className="px-4 py-3 text-white/45">{fmtTime(r.first_at)}</td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-white/45">
                  這個活動目前還沒有人報名。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* 手機卡片列 */}
      <ul className="space-y-3 md:hidden">
        {rows.map((r, i) => {
          const person = names.get(r.user_id);
          const pay = paymentLabel(payments.get(r.user_id) ?? null);
          return (
            <li key={r.user_id} className="border border-white/10 bg-white/[0.02] px-4 py-3">
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-semibold text-white">
                  {i + 1}. {person?.name ?? "（查無資料）"}
                </span>
                <span className={`text-xs ${pay.cls}`}>{pay.text}</span>
              </div>
              <div className="mt-1 text-xs text-white/50">
                {sourceLabel(r)} · {person?.phone ?? "—"} ·{" "}
                {r.session_approved ? "已核准" : r.session_pending ? "待審核" : "未簽到"}
              </div>
            </li>
          );
        })}
        {rows.length === 0 && (
          <li className="border border-white/10 px-4 py-6 text-center text-sm text-white/45">
            這個活動目前還沒有人報名。
          </li>
        )}
      </ul>
    </div>
  );
}
