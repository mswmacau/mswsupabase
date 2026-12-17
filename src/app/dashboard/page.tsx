import type { Metadata } from "next";
import type { CSSProperties } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  ArrowRight,
  CalendarDays,
  Gift,
  Route,
  Ticket,
  TrendingUp,
  Trophy,
} from "lucide-react";
import { createClient, getCurrentProfile } from "@/lib/supabase/server";
import {
  getHyroxEvents,
  getMyHyroxRegistrations,
  getMyHyroxResults,
  getUserCheckins,
  getUserCoupons,
  getUserMonthKm,
  getUserPoints,
  getUserSubmissions,
  getSitePages,
} from "@/lib/queries";
import { MyHyroxSubmissions } from "@/components/hyrox/MyHyroxSubmissions";
import { ProgressBar } from "@/components/ProgressBar";
import { ProfileCompletionNotice } from "@/components/ProfileCompletionNotice";
import { IdLast4RemovedNotice } from "@/components/IdLast4RemovedNotice";
import { shouldShowIdLast4Notice } from "@/lib/member-notices";
import { RunSubmissionList } from "@/components/RunSubmissionList";
import { CancelRegistrationButton } from "@/app/races/_components/CancelRegistrationButton";
import { getMyRaceRegistrations } from "@/lib/races";
import { getRewardsEnabled } from "@/lib/rewards";
import { getPointRules } from "@/lib/queries";
import { currentMonth, formatDate, formatKm, monthLabel, todayISO, weekdayLabel } from "@/lib/utils";
import { PaymentBadge } from "@/components/hyrox/PaymentBadge";
import { eventDateValue, feeLabel, pickNextEvent } from "@/components/hyrox/shared";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const pages = await getSitePages();
  return { title: pages.dashboard.page_title };
}

/** 斜切角尺寸 */
const CUT_SM = { "--cut": "8px" } as CSSProperties;
const CUT_MD = { "--cut": "22px" } as CSSProperties;

/**
 * 賽事報名狀態徽章（口徑與賽事報名頁一致，避免兩處用字走音）。
 * 未知值照原樣顯示，不吞資料、不 crash。
 */
const RACE_REG_BADGE: Record<string, { label: string; cls: string }> = {
  submitted: { label: "待確認", cls: "border-amber-500/40 text-amber-300" },
  confirmed: { label: "已確認", cls: "border-emerald-500/40 text-emerald-300" },
  needs_info: { label: "需補資料", cls: "border-red-500/40 text-red-300" },
  cancelled: { label: "已取消", cls: "border-white/20 text-white/50" },
};

export default async function DashboardPage() {
  const profile = await getCurrentProfile();
  if (!profile) redirect("/login?next=/dashboard");

  const month = currentMonth();
  const [
    monthKm,
    submissions,
    coupons,
    checkins,
    points,
    pages,
    rewardsEnabled,
    myRaces,
  ] = await Promise.all([
    getUserMonthKm(profile.id, month),
    getUserSubmissions(profile.id, 5),
    getUserCoupons(profile.id),
    getUserCheckins(profile.id, 5),
    getUserPoints(profile.id, 10),
    getSitePages(),
    getRewardsEnabled(),
    getMyRaceRegistrations(profile.id),
  ]);

  /* HYROX 卡（優化 M1）：下一場戶外場次＋我的報名狀態。
     與 /hyrox 主頁同一組查詢（published 場次有快取；我的報名只讀本人）。 */
  const [hyroxEvents, myHyroxRegs, myHyroxResults] = await Promise.all([
    getHyroxEvents(),
    getMyHyroxRegistrations(profile.id),
    getMyHyroxResults(profile.id),
  ]);
  const nextHyrox = pickNextEvent(hyroxEvents, todayISO());
  const myHyroxReg = nextHyrox
    ? (myHyroxRegs.find((r) => r.event_id === nextHyrox.id) ?? null)
    : null;
  const nextHyroxDate = eventDateValue(nextHyrox?.event_date);
  const t = pages.dashboard;

  /* 賽事名稱與日期：getMyRaceRegistrations 只回報名本身，賽事資訊要另外查。
     查不到（例如賽事已回到 draft，RLS 不對會員開放）→ 顯示降級文案，不拋錯。 */
  const raceEventIds = Array.from(new Set(myRaces.map((r) => r.event_id)));
  const raceEvents = new Map<
    string,
    { title: string; event_date: string; end_date: string | null }
  >();
  if (raceEventIds.length > 0) {
    try {
      const supabase = await createClient();
      if (supabase) {
        const { data } = await supabase
          .from("events")
          .select("id,title,event_date,end_date")
          .in("id", raceEventIds);
        for (const row of (data ?? []) as Array<{
          id: string;
          title: string;
          event_date: string;
          end_date: string | null;
        }>) {
          raceEvents.set(row.id, row);
        }
      }
    } catch {
      // 降級：卡片仍要顯示（只有賽事名變成「賽事資料暫未公開」）
    }
  }

  const activeCoupons = coupons.filter((c) => c.status === "active").length;
  // ISSUE-16：積分規則以 DB 為準（後台改了就生效），讀不到才回落 config 預設
  const pointRules = await getPointRules();
  const goal = pointRules.monthlyGoalKm;

  // 資料補填提示：full_name / gender 任一為空就提醒（不擋任何操作）。
  // 2026-12-17：唔再要求 id_last4（取消收集身份證後四位）。
  // 型別在本檔本地宣告，避免與 src/lib/types.ts 的 Profile 定義時序耦合。
  const completion = profile as typeof profile & {
    full_name?: string | null;
    gender?: string | null;
  };
  const filled = (v?: string | null) => typeof v === "string" && v.trim() !== "";
  const needsProfileCompletion =
    !filled(completion.full_name) || !filled(completion.gender);

  // 2026-12-17：身份證後四位清理通知（只限清理當刻受影響、未填 IG、未關閉、已貼清理 SQL 嘅會員）
  const showIdLast4Notice = shouldShowIdLast4Notice(profile);

  return (
    <section className="relative overflow-hidden pb-20 pt-24 md:pt-28">
      {/* 單側光暈（只在右上，刻意不對稱） */}
      <div
        className="pointer-events-none absolute -right-[15%] -top-[25%] h-[520px] w-[520px] rounded-full blur-[130px]"
        style={{
          background:
            "radial-gradient(circle, color-mix(in srgb, var(--color-cobalt) 72%, transparent), transparent 66%)",
          opacity: 0.32,
        }}
      />
      <div className="grid-lines absolute inset-0" />
      <div className="noise-overlay" />

      <div className="container-msw relative z-10">
        {/* ===== 標題：宣言式大字 ===== */}
        <div className="flex gap-6">
          <span className="vlabel hidden shrink-0 text-white/40 lg:block">
            My Account
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="display-xl mt-6 break-words">
              <span className="block text-white">你好，</span>
              <span className="mt-1 block break-words text-vital-bright">
                {profile.display_name ?? "會員"}
              </span>
            </h1>
            {/* ISSUE-77：個人資料入口（顯示名稱／電話／密碼） */}
            <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1">
              <Link
                href="/dashboard/profile"
                className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-white/70 underline-offset-4 transition hover:text-white hover:underline"
              >
                個人資料 <ArrowRight size={15} aria-hidden />
              </Link>
              {/* 2026-12-14：全部報名／過往紀錄／上載數據的分頁入口 */}
              <Link
                href="/dashboard/records"
                className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-accent-blue underline-offset-4 transition hover:text-white hover:underline"
              >
                我的紀錄 <ArrowRight size={15} aria-hidden />
              </Link>
            </div>
          </div>
        </div>

        {needsProfileCompletion && <ProfileCompletionNotice />}
        {showIdLast4Notice && <IdLast4RemovedNotice />}

        {/* ===== 不對稱 Bento：積分／里程用超大數字主導 ===== */}
        <div className="mt-10 grid gap-4 lg:grid-cols-12">
          {/* 會員卡：積分超大數字（跨 2 列 2 行） */}
          <div
            style={CUT_MD}
            className="clip-notch-br relative order-2 overflow-hidden border border-[var(--line-fine)] bg-gradient-to-br from-cobalt/30 via-ink-soft to-ink-soft p-7 md:p-8 lg:order-1 lg:col-span-5 lg:row-span-2"
          >
            <div className="hero-grid absolute inset-0 opacity-30" />
            <div className="noise-overlay" />

            <div className="relative flex h-full flex-col">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    style={CUT_SM}
                    className="clip-notch flex h-12 w-12 flex-none items-center justify-center bg-vital text-lg font-black"
                  >
                    {(profile.display_name ?? "M").slice(0, 1).toUpperCase()}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-lg font-bold">
                      {profile.display_name ?? "MSW 會員"}
                    </div>
                    <div className="text-xs text-white/60">
                      加入於 {formatDate(profile.created_at)}
                    </div>
                  </div>
                </div>

                {profile.role === "admin" && (
                  <Link
                    href="/admin"
                    className="slab flex-none border border-white/20 bg-white/5 px-3 py-1.5 text-xs font-semibold transition hover:border-white/50"
                  >
                    管理員 · 進入後台
                  </Link>
                )}
              </div>

              <div className="mt-auto pt-12">
                <div className="text-[11px] uppercase tracking-[0.22em] text-white/55">
                  總積分
                </div>
                <div className="mt-2 flex flex-wrap items-baseline gap-3">
                  <span className="stat-figure text-6xl text-white md:text-7xl">
                    {profile.points}
                  </span>
                  <span className="text-xs font-bold uppercase tracking-[0.22em] text-vital-bright">
                    pts
                  </span>
                </div>

                <div className="mt-6 grid grid-cols-2 gap-4 border-t border-[var(--line-fine)] pt-4">
                  <div>
                    <div className="stat-figure text-2xl text-white">
                      {formatKm(profile.total_km)}
                      <span className="ml-1 font-sans text-[11px] font-medium text-white/55">
                        km
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] uppercase tracking-[0.18em] text-white/50">
                      累積里程
                    </div>
                  </div>
                  <div>
                    <div className="stat-figure text-2xl text-white">
                      {activeCoupons}
                      <span className="ml-1 font-sans text-[11px] font-medium text-white/55">
                        張
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] uppercase tracking-[0.18em] text-white/50">
                      可用優惠券
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* 總里程 */}
          <div className="clip-notch card-dark z-raise order-3 flex flex-col justify-between p-6 lg:order-2 lg:col-span-4">
            <div className="flex items-center gap-2 text-[11px] uppercase tracking-[0.22em] text-white/55">
              <Route size={14} /> Total Distance
            </div>
            <div className="mt-8">
              <div className="stat-figure text-5xl text-accent-blue">
                {formatKm(profile.total_km)}
                <span className="ml-1 font-sans text-sm font-semibold text-white/55">
                  km
                </span>
              </div>
              <div className="mt-2 text-xs text-white/60">
                每公里 +{pointRules.pointsPerKm} 積分，後台確認後入帳
              </div>
            </div>
          </div>

          {/* 優惠券 */}
          <Link
            href="/dashboard/coupons"
            className="clip-notch card-dark z-raise order-4 flex flex-col justify-between p-6 transition hover:border-vital/50 lg:order-3 lg:col-span-3"
          >
            <div className="flex items-center gap-2 text-[11px] uppercase tracking-[0.22em] text-white/55">
              <Ticket size={14} /> Coupons
            </div>
            <div className="mt-8">
              <div className="stat-figure text-5xl text-vital-bright">
                {activeCoupons}
                <span className="ml-1 font-sans text-sm font-semibold text-white/55">
                  / {coupons.length}
                </span>
              </div>
              <div className="mt-2 inline-flex items-center gap-1 text-xs text-white/60">
                查看券碼 <ArrowRight size={13} />
              </div>
            </div>
          </Link>

          {/* 本月進度：手機排第一（主動作要在首屏），桌面維持第四格 lg:order-4 */}
          <div className="clip-notch-br card-dark z-raise order-1 p-4 md:p-6 lg:order-4 lg:col-span-7">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="min-w-0">
                <div className="text-[11px] uppercase tracking-[0.22em] text-white/55">
                  {monthLabel(month)} 跑步進度
                </div>
                <div className="mt-1.5 flex flex-wrap items-baseline gap-2 md:mt-2">
                  <span className="stat-figure text-4xl text-accent-blue md:text-5xl">
                    {formatKm(monthKm.km)}
                  </span>
                  <span className="text-sm font-semibold text-white/55">
                    / {goal} km
                  </span>
                </div>
              </div>
              <span className="stat-figure flex-none text-2xl text-white">
                {goal > 0 ? Math.round((monthKm.km / goal) * 100) : 0}
                <span className="ml-0.5 font-sans text-xs font-semibold text-white/55">
                  %
                </span>
              </span>
            </div>

            <div className="mt-3 md:mt-5">
              <ProgressBar value={monthKm.km} max={goal} />
            </div>

            <p className="mt-2 text-xs leading-relaxed text-white/60 md:mt-4">
              {monthKm.km >= goal
                ? "已達標！月底結算後會自動發放優惠券。"
                : `還差 ${formatKm(goal - monthKm.km)} 公里達標。`}
              {monthKm.pendingKm > 0 && (
                <span className="ml-1 text-amber-300">
                  另有 {formatKm(monthKm.pendingKm)} km 待後台確認。
                </span>
              )}
            </p>

            <Link
              href="/run"
              className="btn-base btn-vital btn-slab mt-3 min-h-11 w-full text-sm md:mt-6"
            >
              上傳跑步紀錄 <ArrowRight size={16} />
            </Link>
          </div>
        </div>

        {/* 快速連結 */}
        <div className="stagger mt-4 grid gap-4 sm:grid-cols-3">
          <QuickLink
            href="/training"
            icon={<CalendarDays size={18} />}
            title="定期訓練"
            desc="報名近期場次"
          />
          <QuickLink
            href="/dashboard/coupons"
            icon={<Ticket size={18} />}
            title="我的優惠券"
            desc={`${coupons.length} 張`}
          />
          <QuickLink
            href="/leaderboard"
            icon={<TrendingUp size={18} />}
            title="排行榜"
            desc="查看目前名次"
          />
        </div>

        {/* 禮品換領：入口卡片（rewards_enabled=false 時整張隱藏） */}
        {rewardsEnabled && (
          <div className="clip-notch-br card-dark z-raise mt-4 flex flex-col gap-5 border-vital/25 p-6 sm:flex-row sm:items-center sm:justify-between sm:p-7">
            <div className="flex min-w-0 items-center gap-4">
              <span className="clip-slab flex h-12 w-12 flex-none items-center justify-center bg-vital/15 text-vital-bright">
                <Gift size={22} />
              </span>
              <div className="min-w-0">
                <h2 className="text-lg font-black tracking-tight">禮品換領</h2>
                <p className="mt-0.5 text-xs leading-relaxed text-white/60">
                  用積分換蜂蜜水、運動毛巾等，兌換後到商戶出示 QR 領取。
                </p>
              </div>
            </div>

            <div className="flex items-center justify-between gap-5 border-t border-[var(--line-fine)] pt-4 sm:border-l sm:border-t-0 sm:pl-7 sm:pt-0">
              <div className="text-left sm:text-right">
                <div className="stat-figure text-3xl text-white">
                  {profile.points}
                  <span className="ml-1 font-sans text-xs font-medium text-white/55">
                    分
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] uppercase tracking-[0.18em] text-white/50">
                  可用積分
                </div>
              </div>
              <Link
                href="/dashboard/rewards"
                className="btn-base btn-vital btn-slab min-h-11 flex-none text-sm"
              >
                去換禮品 <ArrowRight size={15} />
              </Link>
            </div>
          </div>
        )}

        {/* 我的賽事報名（新增卡；資料來自 race_registrations，只讀本人） */}
        <div className="clip-notch-br card-dark z-raise mt-4 p-5 md:p-7" data-race-card="">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="clip-slab flex h-10 w-10 flex-none items-center justify-center bg-vital/15 text-vital-bright">
                <Trophy size={18} />
              </span>
              <h2 className="min-w-0 text-lg font-black tracking-tight">
                我的賽事報名
              </h2>
            </div>
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <Link
                href="/dashboard/records?tab=races"
                className="inline-flex min-h-11 flex-none items-center gap-1 text-sm font-semibold text-white/70 transition hover:text-white"
              >
                全部紀錄 <ArrowRight size={15} />
              </Link>
              <Link
                href="/races"
                className="inline-flex min-h-11 flex-none items-center gap-1 text-sm font-semibold text-accent-blue transition hover:text-white"
              >
                所有賽事 <ArrowRight size={15} />
              </Link>
            </div>
          </div>

          {myRaces.length === 0 ? (
            <div className="slab mt-4 border border-dashed border-white/15 px-4 py-10 text-center">
              <p className="text-sm text-white/70">暫未報名任何賽事</p>
              <Link
                href="/races"
                className="btn-base btn-ghost btn-slab mt-4 inline-flex min-h-11 px-5 text-sm"
              >
                去報名賽事 <ArrowRight size={15} />
              </Link>
            </div>
          ) : (
            <ul className="mt-4 divide-y divide-white/10">
              {myRaces.map((r) => {
                const ev = raceEvents.get(r.event_id) ?? null;
                const title = ev?.title ?? "賽事資料暫未公開";
                const dateRange = ev
                  ? ev.end_date && ev.end_date !== ev.event_date
                    ? `${formatDate(ev.event_date)}–${formatDate(ev.end_date)}`
                    : formatDate(ev.event_date)
                  : null;
                const entryNames = r.entries
                  .map((e) => e.category?.name)
                  .filter((n): n is string => Boolean(n));
                const badge =
                  RACE_REG_BADGE[r.status] ?? {
                    label: r.status,
                    cls: "border-white/20 text-white/60",
                  };
                const cancelled = r.status === "cancelled";

                return (
                  <li
                    key={r.id}
                    className={`py-4 first:pt-0 last:pb-0 ${cancelled ? "opacity-75" : ""}`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="break-words font-bold">{title}</div>
                        {dateRange && (
                          <div className="tnum mt-0.5 text-xs text-white/55">
                            {dateRange}
                          </div>
                        )}
                      </div>
                      <span
                        className={`slab inline-flex flex-none items-center border px-2.5 py-1 text-xs font-semibold ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                    </div>

                    <dl className="mt-3 grid gap-x-5 gap-y-1.5 text-sm sm:grid-cols-2">
                      <div className="flex min-w-0 gap-2 sm:col-span-2">
                        <dt className="flex-none text-white/45">參賽項目</dt>
                        <dd className="min-w-0 break-words text-white/80">
                          {entryNames.length > 0
                            ? entryNames.join("、")
                            : "組別資料暫不可用"}
                        </dd>
                      </div>
                      <div className="flex min-w-0 gap-2">
                        <dt className="flex-none text-white/45">巴士</dt>
                        <dd className="min-w-0 break-words text-white/80">
                          {r.needs_bus ? `${r.bus_seats} 位` : "不需要"}
                        </dd>
                      </div>
                      <div className="flex min-w-0 gap-2">
                        <dt className="flex-none text-white/45">住宿</dt>
                        <dd className="min-w-0 break-words text-white/80">
                          {r.needs_lodging
                            ? `${r.lodging_people} 人 ${r.lodging_nights} 晚`
                            : "不需要"}
                        </dd>
                      </div>
                    </dl>

                    {!cancelled && (
                      <div className="mt-3 flex flex-wrap items-start gap-2">
                        <Link
                          href={`/races/${r.event_id}/register`}
                          className="btn-base btn-ghost btn-slab min-h-11 px-4 text-sm"
                        >
                          修改
                        </Link>
                        <CancelRegistrationButton
                          eventId={r.event_id}
                          eventTitle={title}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* HYROX 戶外場（優化 M1）：下一場＋我的報名狀態＋完賽榜入口。
            390 卡片式單欄；所有可點元素 ≥44px。 */}
        <div className="clip-notch-br card-dark z-raise mt-4 p-5 md:p-7" data-hyrox-card="">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="clip-slab flex h-10 w-10 flex-none items-center justify-center bg-cobalt/20 text-accent-blue">
                <CalendarDays size={18} />
              </span>
              <h2 className="min-w-0 text-lg font-black tracking-tight">
                HYROX 戶外訓練
              </h2>
            </div>
            <Link
              href="/hyrox"
              className="inline-flex min-h-11 flex-none items-center gap-1 text-sm font-semibold text-accent-blue transition hover:text-white"
            >
              所有場次 <ArrowRight size={15} />
            </Link>
          </div>

          {nextHyrox ? (
            <div className="mt-4 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="slab inline-flex items-center gap-1.5 border border-vital/50 bg-vital/90 px-3 py-1 text-[11px] font-bold text-white">
                  <CalendarDays size={13} />
                  {nextHyroxDate
                    ? `${formatDate(nextHyroxDate)}（週${weekdayLabel(nextHyroxDate)}）`
                    : "日期待定"}
                </span>
                {myHyroxReg && <PaymentBadge status={myHyroxReg.payment_status} />}
              </div>

              <p className="min-w-0 break-words text-sm font-bold text-white/90">
                {nextHyrox.title}
              </p>

              <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-sm text-white/65 sm:grid-cols-3">
                <div className="flex min-w-0 items-baseline gap-2">
                  <dt className="flex-none text-xs uppercase tracking-[0.16em] text-white/40">
                    時間
                  </dt>
                  <dd className="min-w-0 break-words text-white/80">
                    {[nextHyrox.start_time, nextHyrox.end_time].filter(Boolean).join(" – ") ||
                      "待公布"}
                  </dd>
                </div>
                <div className="flex min-w-0 items-baseline gap-2">
                  <dt className="flex-none text-xs uppercase tracking-[0.16em] text-white/40">
                    地點
                  </dt>
                  <dd className="min-w-0 break-words text-white/80">
                    {nextHyrox.location ?? "待公布"}
                  </dd>
                </div>
                <div className="flex min-w-0 items-baseline gap-2">
                  <dt className="flex-none text-xs uppercase tracking-[0.16em] text-white/40">
                    費用
                  </dt>
                  <dd className="min-w-0 break-words text-white/80">
                    {feeLabel(nextHyrox.fee_cents ?? 5000)}
                  </dd>
                </div>
              </dl>

              <div className="flex flex-wrap gap-2 pt-1">
                {myHyroxReg ? (
                  <Link
                    href="/hyrox/register"
                    className="btn-base btn-ghost btn-slab min-h-11 w-full text-sm sm:w-auto"
                  >
                    查看我的報名 <ArrowRight size={15} />
                  </Link>
                ) : nextHyroxDate ? (
                  <Link
                    href="/hyrox/register"
                    className="btn-base btn-vital btn-slab min-h-11 w-full text-sm sm:w-auto"
                  >
                    立即報名 <ArrowRight size={15} />
                  </Link>
                ) : (
                  <Link
                    href="/hyrox"
                    className="btn-base btn-ghost btn-slab min-h-11 w-full text-sm sm:w-auto"
                  >
                    查看詳情 <ArrowRight size={15} />
                  </Link>
                )}
              </div>
            </div>
          ) : (
            <div className="slab mt-4 border border-dashed border-white/15 px-4 py-8 text-center">
              <p className="text-sm text-white/70">暫未公布下一場 HYROX</p>
              <Link
                href="/hyrox"
                className="btn-base btn-ghost btn-slab mt-4 inline-flex min-h-11 px-5 text-sm"
              >
                查看 HYROX <ArrowRight size={15} />
              </Link>
            </div>
          )}

          <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1 border-t border-[var(--line-fine)] pt-3">
            <Link
              href="/hyrox/results"
              className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-white/70 transition hover:text-white"
            >
              <Trophy size={15} className="text-vital-bright" />
              查看完賽排行榜 <ArrowRight size={15} />
            </Link>
            <Link
              href="/dashboard/records?tab=hyrox"
              className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-white/70 transition hover:text-white"
            >
              我的 HYROX 報名 <ArrowRight size={15} />
            </Link>
          </div>
        </div>

        {/* ===== 紀錄區：節奏式排版 ===== */}
        <div className="mt-12 grid gap-8 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <div>
                <h2 className="mt-3 text-xl font-black tracking-tight">
                  最近的跑步提交
                </h2>
                <p className="mt-1 text-xs text-white/50">顯示最近 5 筆，完整紀錄請到「我的紀錄」。</p>
              </div>
              <Link
                href="/dashboard/records?tab=runs"
                className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-accent-blue transition hover:text-white"
              >
                全部紀錄 <ArrowRight size={15} />
              </Link>
            </div>
            <div className="mt-5">
              <RunSubmissionList
                items={submissions}
                emptyText={t.empty_submissions}
              />
            </div>
          </div>

          <div className="lg:col-span-5">
            <h2 className="mt-3 text-xl font-black tracking-tight">積分明細</h2>
            <div className="mt-5">
              {points.length ? (
                <div className="overflow-x-auto">
                  <table className="ledger">
                    <thead>
                      <tr>
                        <th>項目</th>
                        <th className="text-right">積分</th>
                      </tr>
                    </thead>
                    <tbody>
                      {points.map((p) => (
                        <tr key={p.id}>
                          <td>
                            <div className="truncate text-sm">{p.reason}</div>
                            <div className="mt-0.5 text-xs text-white/55">
                              {formatDate(p.created_at)}
                            </div>
                          </td>
                          <td className="text-right">
                            <span
                              className={`stat-figure text-base ${
                                p.delta >= 0
                                  ? "text-emerald-400"
                                  : "text-red-400"
                              }`}
                            >
                              {p.delta >= 0 ? "+" : ""}
                              {p.delta}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="slab border border-dashed border-white/15 px-4 py-10 text-center text-sm text-white/70">
                  {t.empty_points}
                </div>
              )}
            </div>
          </div>

          {myHyroxResults.length > 0 && (
            <div className="lg:col-span-12">
              <MyHyroxSubmissions
                initialItems={myHyroxResults}
                compact
                moreHref="/dashboard/records?tab=results"
              />
            </div>
          )}

          <div className="lg:col-span-12">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <div>
                <h2 className="mt-3 text-xl font-black tracking-tight">
                  近期訓練紀錄
                </h2>
                <p className="mt-1 text-xs text-white/50">顯示最近 5 筆，完整紀錄請到「我的紀錄」。</p>
              </div>
              <Link
                href="/dashboard/records?tab=training"
                className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-accent-blue transition hover:text-white"
              >
                全部紀錄 <ArrowRight size={15} />
              </Link>
            </div>
            <div className="mt-5">
              {checkins.length ? (
                <div className="overflow-x-auto">
                  <table className="ledger">
                    <thead>
                      <tr>
                        <th>場次</th>
                        <th>簽到時間</th>
                        <th className="text-right">狀態</th>
                      </tr>
                    </thead>
                    <tbody>
                      {checkins.map((c) => (
                        <tr key={c.id}>
                          <td>
                            <div className="text-sm">
                              {c.session?.session_date ?? "—"}
                            </div>
                            <div className="mt-0.5 truncate text-xs text-white/55">
                              {c.session?.title ?? ""}
                            </div>
                          </td>
                          <td className="text-xs text-white/60">
                            {formatDate(c.created_at)}
                          </td>
                          <td className="text-right">
                            <span
                              className={`slab inline-flex items-center border px-2.5 py-1 text-xs font-semibold ${
                                c.status === "approved"
                                  ? "border-emerald-500/40 text-emerald-300"
                                  : c.status === "rejected"
                                    ? "border-red-500/40 text-red-300"
                                    : c.status === "cancelled"
                                      ? "border-white/20 text-white/50"
                                      : "border-amber-500/40 text-amber-300"
                              }`}
                            >
                              {c.status === "approved"
                                ? `已確認 +${pointRules.checkinPoints}`
                                : c.status === "rejected"
                                  ? "已駁回"
                                  : c.status === "cancel_requested"
                                    ? "已申請取消"
                                    : c.status === "cancelled"
                                      ? "已取消"
                                      : "待確認"}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="slab border border-dashed border-white/15 px-4 py-10 text-center text-sm text-white/70">
                  {t.empty_checkins}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function QuickLink({
  href,
  icon,
  title,
  desc,
}: {
  href: string;
  icon: React.ReactNode;
  title: string;
  desc: string;
}) {
  return (
    <Link
      href={href}
      className="slab z-raise flex items-center gap-4 border border-[var(--line-fine)] bg-white/[0.03] p-5"
    >
      <span className="clip-slab flex h-10 w-10 flex-none items-center justify-center bg-vital/15 text-vital-bright">
        {icon}
      </span>
      <div className="min-w-0">
        <div className="font-semibold">{title}</div>
        <div className="truncate text-xs text-white/60">{desc}</div>
      </div>
      <ArrowRight size={16} className="ml-auto flex-none text-white/50" />
    </Link>
  );
}
