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
import { RaceStageNotice } from "@/components/RaceStageNotice";
import { getPromoRace } from "@/app/races/_data";
import {
  RACE_REG_STATUS_LABEL,
  RACE_STAGE1_CANCELLED,
  RACE_STAGE2_NOTE,
  RACE_STAGE2_STATUS,
  RACE_STAGE3_ALBUM_CTA,
  RACE_STAGE3_STATUS,
  RACE_STAGE_LABELS,
  RACE_STAGE_NOTICE_TEXT,
  stage1Rows,
} from "@/lib/race-stages";
import type { RaceStageNoticeProps } from "@/components/RaceStageNotice";
import { getMyRaceRegistrations } from "@/lib/races";
import { getRewardsEnabled } from "@/lib/rewards";
import { getPointRules } from "@/lib/queries";
import { currentMonth, formatDate, formatKm, monthLabel, todayISO, weekdayLabel } from "@/lib/utils";
import { PaymentBadge } from "@/components/hyrox/PaymentBadge";
import { eventDateValue, feeLabel, pickNextEvent } from "@/components/hyrox/shared";
import { isRaceNoticesOpen } from "@/lib/race-notices";
import { DashboardCockpit, type ActivityDayPoint } from "./_components/DashboardCockpit";
import { shiftISODate } from "@/lib/queries";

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
    getUserSubmissions(profile.id, 30),
    getUserCoupons(profile.id),
    getUserCheckins(profile.id, 30),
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
    {
      title: string;
      event_date: string;
      end_date: string | null;
      body: string | null;
      registration_note: string | null;
      /** 對外短網址代稱（events.slug；SQL 未貼／未設 → null，連結 fallback event_id） */
      slug: string | null;
    }
  >();
  if (raceEventIds.length > 0) {
    try {
      const supabase = await createClient();
      if (supabase) {
        const readRaceEvents = (cols: string) =>
          supabase.from("events").select(cols).in("id", raceEventIds);
        let evRes = await readRaceEvents(
          "id,title,event_date,end_date,body,registration_note,slug"
        );
        if (evRes.error) {
          // events.slug 未貼（42703／PGRST204）→ 用原本欄位清單重試一次（連結 fallback uuid）
          evRes = await readRaceEvents(
            "id,title,event_date,end_date,body,registration_note"
          );
        }
        for (const row of (evRes.data as unknown as Array<{
          id: string;
          title: string;
          event_date: string;
          end_date: string | null;
          body: string | null;
          registration_note: string | null;
          slug?: string | null;
        }>) ?? []) {
          raceEvents.set(row.id, { ...row, slug: row.slug ?? null });
        }
      }
    } catch {
      // 降級：卡片仍要顯示（只有賽事名變成「賽事資料暫未公開」）
    }
  }

  const activeCoupons = coupons.filter((c) => c.status === "active").length;
  // 近 28 天訓練活躍度熱圖資料（由真實跑步提交與簽到紀錄彙總，純讀取）
  const today = todayISO();
  const kmByDate = new Map<string, number>();
  for (const s of submissions) {
    if (s.status === "rejected") continue;
    const d = (s.created_at ?? "").slice(0, 10);
    if (d) kmByDate.set(d, (kmByDate.get(d) ?? 0) + Number(s.km ?? 0));
  }
  const checkinsByDate = new Map<string, number>();
  for (const c of checkins) {
    if (c.status === "rejected" || c.status === "cancelled") continue;
    const d = (c.session?.session_date ?? c.created_at ?? "").slice(0, 10);
    if (d) checkinsByDate.set(d, (checkinsByDate.get(d) ?? 0) + 1);
  }
  const activityDays: ActivityDayPoint[] = Array.from({ length: 28 }, (_, i) => {
    const date = shiftISODate(today, -(27 - i));
    return {
      date,
      km: kmByDate.get(date) ?? 0,
      checkins: checkinsByDate.get(date) ?? 0,
    };
  });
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

  /*
   * §14.1.4 登入後提示條（一條一次；唔可關、唔用 localStorage）：
   *   P1 myRaces 有任何一場 needs_info → 「你的賽事報名需要補資料」→ /races/{event_id}/register
   *   P2 冇 P1 ＋ getPromoRace() 回 open 賽事而本人未報名 → 「{賽事名稱} 現正接受報名」→ /races/{slug}
   * 兩條都唔含姓名／電話（P2 用賽事名，公開資料）。
   */
  let raceNotice: RaceStageNoticeProps | null = null;
  const needsInfoReg = myRaces.find((r) => r.status === "needs_info");
  if (needsInfoReg) {
    raceNotice = {
      kind: "needs_info",
      message: RACE_STAGE_NOTICE_TEXT.needsInfo,
      ctaLabel: RACE_STAGE_NOTICE_TEXT.needsInfoCta,
      href: `/races/${raceEvents.get(needsInfoReg.event_id)?.slug ?? needsInfoReg.event_id}/register`,
    };
  } else {
    // getPromoRace()：站主標記要上主頁（promo_on_home）且仍在報名的最近一場（內部已 cache）
    const promo = await getPromoRace();
    if (
      promo &&
      promo.status === "open" &&
      !myRaces.some((r) => r.event_id === promo.id)
    ) {
      raceNotice = {
        kind: "open",
        message: RACE_STAGE_NOTICE_TEXT.openMessage(promo.title),
        ctaLabel: RACE_STAGE_NOTICE_TEXT.openCta,
        href: `/races/${promo.slug}`,
      };
    }
  }

  return (
    <section className="relative overflow-hidden pb-20 pt-20 md:pt-28">
      {/* Direction E 競技場俐落光影（去除 AI 模糊光球） */}
      <div aria-hidden className="arena-hero-accent pointer-events-none absolute inset-0" />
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
        {raceNotice && <RaceStageNotice {...raceNotice} />}

        <DashboardCockpit
          racesCount={myRaces.filter((r) => r.status !== "cancelled").length}
          couponsCount={activeCoupons}
          activityDays={activityDays}
          overviewSlot={
            <>
              {/* ===== 不對稱 Bento：積分／里程用超大數字主導 ===== */}
              <div className="grid gap-4 lg:grid-cols-12">
                {/* 會員卡：積分超大數字（跨 2 列 2 行） */}
                <div
                  style={CUT_MD}
                  data-fx="tilt"
                  data-glare="cobalt"
                  data-tilt-max="5"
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
          <div
            data-fx="tilt"
            data-glare="cobalt"
            data-tilt-max="5"
            className="clip-notch card-dark z-raise order-3 flex flex-col justify-between p-6 lg:order-2 lg:col-span-4"
          >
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
            data-fx="tilt"
            data-tilt-max="5"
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
            </>
          }
          racesSlot={
        /* 我的賽事報名（新增卡；資料來自 race_registrations，只讀本人） */
        <div
          data-fx="tilt"
          data-glare="cobalt"
          data-tilt-max="4"
          className="clip-notch-br card-dark z-raise mt-4 p-5 md:p-7"
          data-race-card=""
        >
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
                const badge =
                  RACE_REG_BADGE[r.status] ?? {
                    label: r.status,
                    cls: "border-white/20 text-white/60",
                  };
                const statusLabel = RACE_REG_STATUS_LABEL[r.status] ?? r.status;
                const cancelled = r.status === "cancelled";
                /* §14.3.2：賽事已完賽（最後一日 < 澳門今日）→ 段③ 出「相片回顧」連結；
                   唔查 album_url（實際有冇相簿由賽事頁講） */
                const lastDay = ev ? (ev.end_date ?? ev.event_date) : null;
                const eventOver = Boolean(lastDay && lastDay < todayISO());
                const prepOpen = ev
                  ? isRaceNoticesOpen(ev.body, ev.registration_note)
                  : false;
                const rows = stage1Rows(r);
                /* 對外連結用 slug（無 slug／賽事資料讀唔到 → fallback event_id；uuid 連結永遠有效） */
                const evSlug = ev?.slug ?? r.event_id;
                const stageNo =
                  "inline-flex h-[22px] w-[22px] flex-none items-center justify-center rounded-full border border-white/25 text-[11px] font-extrabold leading-none text-white/80";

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
                        {statusLabel}
                      </span>
                    </div>

                    {/* §14.3.2：三段總覽（① 已提交結果摘要 ② 賽前準備：未開放 ③ 賽後回顧）
                        摘要只顯示參賽組別／隊友／攝影收費服務／報名狀態＋提交時間，唔顯示姓名電話。 */}
                    <div className="mt-3 grid gap-2.5 md:grid-cols-3">
                      <div className="slab flex min-w-0 flex-col border border-white/10 bg-white/[0.02] p-3">
                        <div className="flex items-center gap-1.5">
                          <span className={stageNo} aria-hidden>
                            ①
                          </span>
                          <h3 className="min-w-0 text-sm font-black text-white">
                            {RACE_STAGE_LABELS[1]}
                          </h3>
                        </div>
                        <dl className="mt-2 flex flex-col gap-1">
                          {rows.map((row) => (
                            <div
                              key={row.label}
                              className="flex min-w-0 gap-2 text-[13px] leading-relaxed"
                            >
                              <dt className="flex-none text-white/45">
                                {row.label}
                              </dt>
                              <dd className="min-w-0 break-words font-bold text-white/85">
                                {row.value}
                              </dd>
                            </div>
                          ))}
                          <div className="flex min-w-0 gap-2 text-[13px] leading-relaxed">
                            <dt className="flex-none text-white/45">提交時間</dt>
                            <dd className="tnum min-w-0 break-words font-bold text-white/85">
                              報名於 {formatDate(r.created_at)}
                            </dd>
                          </div>
                        </dl>
                        {cancelled && (
                          <p className="mt-2 text-[12px] leading-relaxed text-white/55">
                            {RACE_STAGE1_CANCELLED}
                          </p>
                        )}
                      </div>

                      <div
                        className={`slab flex min-w-0 flex-col border p-3 ${
                          prepOpen
                            ? "border-emerald-400/30 bg-ink-soft/70"
                            : "border-white/10 bg-white/[0.02]"
                        }`}
                      >
                        <div className="flex items-center gap-1.5">
                          <span className={stageNo} aria-hidden>
                            ②
                          </span>
                          <h3 className="min-w-0 text-sm font-black text-white">
                            {RACE_STAGE_LABELS[2]}
                          </h3>
                          {prepOpen && (
                            <span className="ml-auto shrink-0 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                              已開放
                            </span>
                          )}
                        </div>
                        {prepOpen ? (
                          <Link
                            href={`/races/${evSlug}/prep`}
                            className="mt-2 inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-emerald-300 transition hover:text-white"
                          >
                            查看賽前須知
                            <ArrowRight size={14} aria-hidden />
                          </Link>
                        ) : (
                          <>
                            <p className="mt-2 text-[13px] font-extrabold leading-relaxed text-white/45">
                              {`${RACE_STAGE_LABELS[2]}：${RACE_STAGE2_STATUS}`}
                            </p>
                            <p className="mt-1 text-[11.5px] leading-relaxed text-white/45">
                              {RACE_STAGE2_NOTE}
                            </p>
                          </>
                        )}
                      </div>

                      <div className="slab flex min-w-0 flex-col border border-white/10 bg-white/[0.02] p-3">
                        <div className="flex items-center gap-1.5">
                          <span className={stageNo} aria-hidden>
                            ③
                          </span>
                          <h3 className="min-w-0 text-sm font-black text-white">
                            {RACE_STAGE_LABELS[3]}
                          </h3>
                        </div>
                        {eventOver ? (
                          <Link
                            href={`/races/${evSlug}`}
                            className="mt-2 inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-vital-bright transition hover:text-white"
                          >
                            {RACE_STAGE3_ALBUM_CTA}
                            <ArrowRight size={14} aria-hidden />
                          </Link>
                        ) : (
                          <p className="mt-2 text-[13px] font-extrabold leading-relaxed text-white/45">
                            {RACE_STAGE3_STATUS.early}
                          </p>
                        )}
                      </div>
                    </div>

                    {!cancelled && (
                      <div className="mt-3 flex flex-wrap items-start gap-2">
                        <Link
                          href={`/races/${evSlug}/register`}
                          className="btn-base btn-ghost btn-slab min-h-11 px-4 text-sm"
                        >
                          查看／修改報名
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
          }
          hyroxSlot={
        /* HYROX 戶外場（優化 M1）：下一場＋我的報名狀態＋完賽榜入口。
            390 卡片式單欄；所有可點元素 ≥44px。 */
        <div
          data-fx="tilt"
          data-tilt-max="4"
          className="clip-notch-br card-dark z-raise mt-4 p-5 md:p-7"
          data-hyrox-card=""
        >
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
          }
          recordsSlot={
        /* ===== 紀錄區：節奏式排版 ===== */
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
                items={submissions.slice(0, 5)}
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
                      {checkins.slice(0, 5).map((c) => (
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
          }
        />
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
