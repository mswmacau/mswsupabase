import Link from "next/link";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Download,
  Users,
} from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { getAdminAccess } from "@/app/admin/_components/adminAccess";
import { AdminDeniedCard } from "@/app/admin/_components/AdminDeniedCard";
import { MODULE_LABELS, canView } from "@/components/adminModules";
import {
  loadMonthRoster,
  loadSessionRoster,
  sessionName,
  statusText,
  timeRangeText,
  type RosterEntry,
  type RosterSession,
} from "@/lib/training-roster";
import {
  currentMacauMonth,
  monthDayLabel,
  pad2,
  shiftMonth,
  weekdayLabel,
} from "../format";

export const metadata = { title: "班表報名名單" };
export const dynamic = "force-dynamic";

/**
 * /admin/schedule/roster — 班表報名名單（後台）
 *
 * 【為什麼要有這一頁】（2026-12-11 站主回報）
 *   會員在日曆報名 → /admin/review?tab=checkins 看到「待確認」→
 *   按下確認後 status 變 approved、從清單消失，後台再也找不到：
 *   看不到報名人數、看不到名單、不能匯出 CSV。
 *   本頁按「月份 → 場次 → 名單」三層呈現，三種狀態都保留，
 *   並提供單場／整月 CSV（UTF-8 BOM，Excel 直接開）。
 *
 * 【與活動名單的分工】
 *   /admin/event-roster 只收 event_id 非 null 的班次（活動視角，看付款與問卷）；
 *   本頁收「所有班次」（班表視角，看報名與確認狀態）。兩者互補，不改動前者。
 *
 * 【守衛】schedule 模組（與 /admin/schedule 一致；read 即可看）
 */
export default async function ScheduleRosterPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; session?: string }>;
}) {
  const access = await getAdminAccess();
  if (!canView(access, "schedule")) {
    return <AdminDeniedCard moduleLabel={MODULE_LABELS.schedule} />;
  }

  const params = await searchParams;
  const monthParam =
    typeof params.month === "string" ? params.month.trim() : "";
  const sessionParam =
    typeof params.session === "string" ? params.session.trim() : "";

  const now = currentMacauMonth();
  const monthMatch = /^(\d{4})-(\d{2})$/.exec(monthParam);
  const year = monthMatch ? Number(monthMatch[1]) : now.year;
  const month = monthMatch ? Number(monthMatch[2]) : now.month;
  const monthValid = year >= 2024 && year <= 2100 && month >= 1 && month <= 12;
  const cursor = monthValid ? { year, month } : now;
  const monthKey = `${cursor.year}-${pad2(cursor.month)}`;

  const prev = shiftMonth(cursor, -1);
  const next = shiftMonth(cursor, 1);
  const hrefFor = (m: { year: number; month: number }, session?: string) => {
    const base = `/admin/schedule/roster?month=${m.year}-${pad2(m.month)}`;
    return session ? `${base}&session=${encodeURIComponent(session)}` : base;
  };

  const supabase = await createClient();
  if (!supabase) {
    return (
      <div className="min-w-0 space-y-6">
        <h2 className="text-2xl font-bold">班表報名名單</h2>
        <p className="text-sm text-white/60">資料庫未設定，無法讀取名單。</p>
      </div>
    );
  }

  let sessions: RosterSession[] = [];
  let loadError: string | null = null;
  try {
    sessions = await loadMonthRoster(supabase, cursor.year, cursor.month);
  } catch (err) {
    loadError = err instanceof Error ? err.message : "讀取名單失敗。";
  }

  const detail =
    !loadError && sessionParam
      ? await loadSessionRoster(supabase, sessionParam).catch(() => null)
      : null;

  const totals = sessions.reduce(
    (acc, s) => {
      acc.pending += s.pending;
      acc.approved += s.approved;
      acc.rejected += s.rejected;
      return acc;
    },
    { pending: 0, approved: 0, rejected: 0 }
  );

  const csvMonth = `/api/admin/training/registrations?year=${cursor.year}&month=${cursor.month}&format=csv`;
  const csvSession = sessionParam
    ? `/api/admin/training/registrations?session_id=${encodeURIComponent(
        sessionParam
      )}&format=csv`
    : "";

  return (
    <div className="min-w-0 space-y-5">
      {/* 標題與說明 */}
      <div>
        <h2 className="text-2xl font-bold">班表報名名單</h2>
        <p className="mt-1 max-w-3xl text-sm leading-relaxed text-white/55">
          每一場的完整報名紀錄都在這裡——<span className="text-amber-200">待確認</span>、
          <span className="text-emerald-200">已確認</span>、
          <span className="text-red-200">已駁回</span> 三種狀態都會保留，
          按完確認不會消失。可逐場或整月匯出 CSV（Excel 可直接開）。
        </p>
      </div>

      {/* 月份切換 + 整月匯出 */}
      <div className="flex flex-wrap items-center gap-2">
        <Link
          href={hrefFor(prev)}
          className="inline-flex min-h-10 items-center gap-1 border border-white/15 px-3 text-xs font-semibold text-white/75 transition hover:border-white/40 hover:text-white"
          aria-label={`上一月 ${prev.year} 年 ${prev.month} 月`}
        >
          <ChevronLeft size={14} aria-hidden />
          {prev.year} 年 {prev.month} 月
        </Link>

        <span className="inline-flex min-h-10 items-center border border-vital/50 bg-vital/10 px-4 text-sm font-bold text-white">
          {cursor.year} 年 {cursor.month} 月
        </span>

        <Link
          href={hrefFor(next)}
          className="inline-flex min-h-10 items-center gap-1 border border-white/15 px-3 text-xs font-semibold text-white/75 transition hover:border-white/40 hover:text-white"
          aria-label={`下一月 ${next.year} 年 ${next.month} 月`}
        >
          {next.year} 年 {next.month} 月
          <ChevronRight size={14} aria-hidden />
        </Link>

        <a
          href={csvMonth}
          download
          className="ml-auto inline-flex min-h-10 items-center gap-1.5 border border-white/20 bg-white/[0.04] px-3 text-xs font-semibold text-white/85 transition hover:border-white/45 hover:text-white"
        >
          <Download size={14} aria-hidden />
          匯出 {cursor.month} 月全部 CSV
        </a>
      </div>

      {/* 月度小計 */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <StatCard label="場次" value={sessions.length} tone="plain" />
        <StatCard label="待確認" value={totals.pending} tone="amber" />
        <StatCard label="已確認" value={totals.approved} tone="emerald" />
        <StatCard label="已駁回" value={totals.rejected} tone="red" />
      </div>

      {loadError && (
        <div
          role="alert"
          className="flex items-start gap-2 border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm leading-relaxed text-red-100"
        >
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          <span className="min-w-0 break-words">讀取名單失敗：{loadError}</span>
        </div>
      )}

      {/* 選中場次的名單 */}
      {detail && (
        <section className="border border-white/15 bg-white/[0.03]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-4 py-3">
            <div className="min-w-0">
              <h3 className="text-base font-bold text-white">
                {monthDayLabel(detail.session.session_date)}（
                {weekdayLabel(detail.session.session_date)}） ·{" "}
                {timeRangeText(detail.session.start_time, detail.session.end_time)} ·{" "}
                {sessionName({
                  title: detail.session.title,
                  class_name: detail.session.class_name,
                })}
              </h3>
              <p className="mt-0.5 text-xs text-white/55">
                教練 {detail.session.coach_name?.trim() || "—"} · 場地{" "}
                {detail.session.location ?? "—"} · 名額 {detail.session.capacity}（已佔{" "}
                {detail.session.taken}
                {detail.session.remaining !== null
                  ? ` · 剩 ${detail.session.remaining}`
                  : ""}
                ）
              </p>
            </div>
            <a
              href={csvSession}
              download
              className="inline-flex min-h-9 items-center gap-1.5 border border-white/20 px-3 text-xs font-semibold text-white/85 transition hover:border-white/45 hover:text-white"
            >
              <Download size={13} aria-hidden />
              匯出這場 CSV
            </a>
          </div>

          {/* 桌機表格 */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-white/[0.04] text-left text-xs text-white/50">
                <tr>
                  <th className="px-4 py-3 font-medium">#</th>
                  <th className="px-4 py-3 font-medium">姓名</th>
                  <th className="px-4 py-3 font-medium">電話</th>
                  <th className="px-4 py-3 font-medium">狀態</th>
                  <th className="px-4 py-3 font-medium">報名時間</th>
                  <th className="px-4 py-3 font-medium">備註</th>
                </tr>
              </thead>
              <tbody>
                {detail.entries.map((e, i) => (
                  <tr key={e.checkin_id} className="border-t border-white/10">
                    <td className="px-4 py-3 text-white/40">{i + 1}</td>
                    <td className="px-4 py-3 font-semibold text-white">{e.name}</td>
                    <td className="px-4 py-3 text-white/60">{e.phone ?? "—"}</td>
                    <td className="px-4 py-3">
                      <StatusBadge entry={e} />
                    </td>
                    <td className="px-4 py-3 text-white/55">
                      {formatMacau(e.created_at)}
                    </td>
                    <td className="px-4 py-3 text-white/50">
                      {e.admin_note?.trim() || "—"}
                    </td>
                  </tr>
                ))}
                {detail.entries.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-white/45">
                      這一場目前還沒有人報名。
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* 手機卡片 */}
          <ul className="divide-y divide-white/10 md:hidden">
            {detail.entries.map((e, i) => (
              <li key={e.checkin_id} className="px-4 py-3">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 font-semibold text-white">
                    {i + 1}. {e.name}
                  </span>
                  <StatusBadge entry={e} />
                </div>
                <p className="mt-1 text-xs text-white/50">
                  {e.phone ?? "—"} · 報名 {formatMacau(e.created_at)}
                </p>
                {e.admin_note?.trim() && (
                  <p className="mt-1 break-words text-xs text-white/45">
                    備註：{e.admin_note}
                  </p>
                )}
              </li>
            ))}
            {detail.entries.length === 0 && (
              <li className="px-4 py-6 text-center text-sm text-white/45">
                這一場目前還沒有人報名。
              </li>
            )}
          </ul>
        </section>
      )}

      {/* 場次列表（含報名數） */}
      {!loadError && sessions.length > 0 && (
        <div className="overflow-hidden border border-white/10">
          <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-white/[0.03] px-4 py-2.5">
            <h3 className="text-xs font-bold tracking-[0.06em] text-white/75">
              本月場次與報名數
            </h3>
            <span className="text-xs text-white/40">
              點「名單」查看該場報名者
            </span>
          </div>

          {/* 桌機表 */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[860px] text-sm">
              <thead className="bg-white/[0.02] text-left text-xs text-white/45">
                <tr>
                  <th className="px-4 py-2.5 font-medium">日期</th>
                  <th className="px-4 py-2.5 font-medium">時間</th>
                  <th className="px-4 py-2.5 font-medium">課程</th>
                  <th className="px-4 py-2.5 font-medium">教練</th>
                  <th className="px-4 py-2.5 font-medium">名額</th>
                  <th className="px-4 py-2.5 font-medium">待確認</th>
                  <th className="px-4 py-2.5 font-medium">已確認</th>
                  <th className="px-4 py-2.5 font-medium">剩餘</th>
                  <th className="px-4 py-2.5 font-medium">名單</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((s) => {
                  const active = s.id === sessionParam;
                  return (
                    <tr
                      key={s.id}
                      className={`border-t border-white/10 ${
                        active ? "bg-vital/10" : ""
                      }`}
                    >
                      <td className="whitespace-nowrap px-4 py-2.5 text-white/70">
                        {monthDayLabel(s.session_date)}（{weekdayLabel(s.session_date)}）
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-white/60">
                        {timeRangeText(s.start_time, s.end_time)}
                      </td>
                      <td className="px-4 py-2.5 font-semibold text-white">
                        {sessionName({ title: s.title, class_name: s.class_name })}
                        {s.status === "cancelled" && (
                          <span className="ml-2 text-[11px] font-normal text-red-300">
                            已取消
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-white/55">
                        {s.coach_name?.trim() || "—"}
                      </td>
                      <td className="px-4 py-2.5 text-white/55">{s.capacity > 0 ? s.capacity : "未定"}</td>
                      <td className="px-4 py-2.5">
                        <Num n={s.pending} tone="amber" />
                      </td>
                      <td className="px-4 py-2.5">
                        <Num n={s.approved} tone="emerald" />
                      </td>
                      <td className="px-4 py-2.5 text-white/55">
                        {s.remaining === null ? "—" : s.remaining}
                      </td>
                      <td className="px-4 py-2.5">
                        <Link
                          href={hrefFor(cursor, s.id)}
                          className={`inline-flex min-h-8 items-center gap-1 border px-2.5 text-xs font-semibold transition ${
                            active
                              ? "border-vital bg-vital/20 text-white"
                              : "border-white/20 text-white/75 hover:border-white/45 hover:text-white"
                          }`}
                        >
                          <Users size={12} aria-hidden />
                          名單 {s.taken}
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* 手機卡片 */}
          <ul className="divide-y divide-white/10 md:hidden">
            {sessions.map((s) => {
              const active = s.id === sessionParam;
              return (
                <li
                  key={s.id}
                  className={`px-4 py-3 ${active ? "bg-vital/10" : ""}`}
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 font-semibold text-white">
                      {monthDayLabel(s.session_date)}（{weekdayLabel(s.session_date)}）{" "}
                      {timeRangeText(s.start_time, s.end_time)}
                    </span>
                    <Link
                      href={hrefFor(cursor, s.id)}
                      className="shrink-0 text-xs font-semibold text-blue-200"
                    >
                      名單 {s.taken} ›
                    </Link>
                  </div>
                  <p className="mt-0.5 text-xs text-white/60">
                    {sessionName({ title: s.title, class_name: s.class_name })} · 名額{" "}
                    {s.capacity > 0 ? s.capacity : "未定"}
                  </p>
                  <p className="mt-1 text-xs text-white/50">
                    待確認 <span className="text-amber-200">{s.pending}</span> · 已確認{" "}
                    <span className="text-emerald-200">{s.approved}</span> · 剩餘{" "}
                    {s.remaining === null ? "—" : s.remaining}
                  </p>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {!loadError && sessions.length === 0 && (
        <div className="border border-dashed border-white/15 px-4 py-12 text-center">
          <p className="text-sm font-semibold text-white/75">
            {cursor.year} 年 {cursor.month} 月還沒有場次
          </p>
          <p className="mt-1 text-xs text-white/50">
            先到「班表」建立場次，會員報名後名單就會出現在這裡。
          </p>
        </div>
      )}

      <p className="text-xs text-white/40">
        說明：這頁只讀不寫。要確認／駁回報名，請到「待審核 → 簽到」；
        確認後紀錄仍會留在本頁（狀態顯示「已確認」）。
      </p>
    </div>
  );
}

/* ---------------------------- 小元件 ---------------------------- */

/** 澳門時間 yyyy/mm/dd hh:mm */
function formatMacau(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Macau",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}/${get("month")}/${get("day")} ${get("hour")}:${get("minute")}`;
}

function StatusBadge({ entry }: { entry: RosterEntry }) {
  const cls =
    entry.status === "approved"
      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
      : entry.status === "rejected"
        ? "border-red-500/40 bg-red-500/15 text-red-200"
        : "border-amber-500/40 bg-amber-500/15 text-amber-200";
  return (
    <span
      className={`inline-flex shrink-0 items-center border px-2 py-0.5 text-[11px] font-semibold ${cls}`}
    >
      {statusText(entry.status)}
    </span>
  );
}

function Num({ n, tone }: { n: number; tone: "amber" | "emerald" }) {
  if (n === 0) return <span className="text-white/30">0</span>;
  const cls = tone === "amber" ? "text-amber-200" : "text-emerald-200";
  return <span className={`font-semibold ${cls}`}>{n}</span>;
}

function StatCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: "plain" | "amber" | "emerald" | "red";
}) {
  const valueCls =
    tone === "amber"
      ? "text-amber-200"
      : tone === "emerald"
        ? "text-emerald-200"
        : tone === "red"
          ? "text-red-200"
          : "text-white";
  return (
    <div className="border border-white/10 bg-white/[0.02] px-4 py-2.5">
      <p className="text-[11px] tracking-[0.06em] text-white/45">{label}</p>
      <p className={`mt-0.5 text-xl font-bold tabular-nums ${valueCls}`}>{value}</p>
    </div>
  );
}
