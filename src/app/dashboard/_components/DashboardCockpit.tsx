"use client";

import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { CalendarDays, Flame, Route, Ticket, Trophy } from "lucide-react";

type MobileTab = "overview" | "races" | "hyrox" | "records";

export interface ActivityDayPoint {
  /** 'YYYY-MM-DD' */
  date: string;
  km: number;
  checkins: number;
}

/**
 * 會員中心 App 級座艙：
 *   · 手機（< 1024px）：4 格拇指快捷鈕 ＋ 4 分頁切換（總覽／我的賽事／HYROX／紀錄積分），零長捲動疲勞
 *   · 桌面（≥ 1024px）：同時完整展開所有區塊＋互動 28 天訓練熱圖
 */
export function DashboardCockpit({
  overviewSlot,
  racesSlot,
  hyroxSlot,
  recordsSlot,
  racesCount,
  couponsCount,
  activityDays,
}: {
  overviewSlot: ReactNode;
  racesSlot: ReactNode;
  hyroxSlot: ReactNode;
  recordsSlot: ReactNode;
  racesCount: number;
  couponsCount: number;
  activityDays: ActivityDayPoint[];
}) {
  const [tab, setTab] = useState<MobileTab>("overview");
  const [selectedDate, setSelectedDate] = useState<string | null>(() => {
    const active = [...activityDays].reverse().find((d) => d.km > 0 || d.checkins > 0);
    return active?.date ?? activityDays[activityDays.length - 1]?.date ?? null;
  });

  const selectedPoint = useMemo(
    () => activityDays.find((d) => d.date === selectedDate) ?? null,
    [activityDays, selectedDate]
  );

  const activeDayCount = useMemo(
    () => activityDays.filter((d) => d.km > 0 || d.checkins > 0).length,
    [activityDays]
  );

  const tabs: Array<{ id: MobileTab; label: string; badge?: number }> = [
    { id: "overview", label: "總覽" },
    { id: "races", label: "我的賽事", badge: racesCount > 0 ? racesCount : undefined },
    { id: "hyrox", label: "HYROX" },
    { id: "records", label: "紀錄積分" },
  ];

  const heatmapCard = (
    <div
      data-fx="tilt"
      data-glare="cobalt"
      data-tilt-max="4"
      className="cinema-card clip-notch-br mt-4 p-5 md:p-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <span className="eyebrow">28-Day Activity</span>
          <h2 className="mt-1.5 text-base font-black tracking-tight text-white md:text-lg">
            近 28 天訓練活躍度
          </h2>
        </div>
        <span className="font-mono text-xs text-white/60">
          活躍 {activeDayCount} / 28 天
        </span>
      </div>

      <div className="mt-4 grid grid-cols-7 gap-1.5 sm:gap-2" role="group" aria-label="近 28 天訓練熱圖">
        {activityDays.map((day) => {
          const intensity =
            day.km >= 10 || (day.km > 0 && day.checkins > 0)
              ? 3
              : day.km >= 5 || day.checkins > 0
                ? 2
                : day.km > 0
                  ? 1
                  : 0;
          const isSelected = day.date === selectedDate;
          const bgClass =
            intensity === 3
              ? "bg-vital border-vital-bright"
              : intensity === 2
                ? "bg-vital/60 border-vital/80"
                : intensity === 1
                  ? "bg-cobalt/55 border-cobalt-bright/70"
                  : "bg-white/[0.04] border-white/10";
          return (
            <button
              key={day.date}
              type="button"
              onClick={() => setSelectedDate(day.date)}
              aria-pressed={isSelected}
              aria-label={`${day.date}：跑步 ${day.km.toFixed(1)} 公里，簽到 ${day.checkins} 次`}
              className={`flex h-9 cursor-pointer items-center justify-center rounded-md border font-mono text-[11px] font-bold transition active:scale-95 sm:h-10 ${bgClass} ${
                isSelected ? "ring-2 ring-white ring-offset-1 ring-offset-ink" : "hover:border-white/40"
              }`}
            >
              <span className={intensity > 0 ? "text-white" : "text-white/40"}>
                {Number(day.date.slice(8, 10))}
              </span>
            </button>
          );
        })}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3 text-xs">
        {selectedPoint ? (
          <p className="font-mono text-white/85">
            <span className="text-white/50">{selectedPoint.date}</span>
            {" · "}
            <span className="font-bold text-vital-bright">
              {selectedPoint.km.toFixed(1)} km
            </span>
            {selectedPoint.checkins > 0 && (
              <span className="ml-2 text-emerald-300">
                訓練簽到 ×{selectedPoint.checkins}
              </span>
            )}
            {selectedPoint.km === 0 && selectedPoint.checkins === 0 && (
              <span className="ml-2 text-white/45">休息日</span>
            )}
          </p>
        ) : (
          <span className="text-white/45">點擊任意日期查看當日紀錄</span>
        )}
        <span className="text-[11px] text-white/45">點日期格即時檢視</span>
      </div>
    </div>
  );

  return (
    <div className="mt-6 lg:mt-10">
      {/* 手機 4 格拇指快捷動作列（< lg 顯示，讓最常用動作免找免滑） */}
      <div className="grid grid-cols-4 gap-2 lg:hidden">
        <Link
          href="/run"
          className="flex min-h-[64px] flex-col items-center justify-center gap-1.5 rounded-xl border border-vital/45 bg-vital/15 px-1.5 py-2 text-center text-[11px] font-bold text-white transition active:scale-95"
        >
          <Route size={17} className="text-vital-bright" aria-hidden />
          <span>上傳跑步</span>
        </Link>
        <Link
          href="/training"
          className="flex min-h-[64px] flex-col items-center justify-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.04] px-1.5 py-2 text-center text-[11px] font-bold text-white/90 transition active:scale-95"
        >
          <CalendarDays size={17} className="text-accent-blue" aria-hidden />
          <span>定期訓練</span>
        </Link>
        <Link
          href="/hyrox/results"
          className="flex min-h-[64px] flex-col items-center justify-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.04] px-1.5 py-2 text-center text-[11px] font-bold text-white/90 transition active:scale-95"
        >
          <Trophy size={17} className="text-gold" aria-hidden />
          <span>完賽榜</span>
        </Link>
        <Link
          href="/dashboard/coupons"
          className="flex min-h-[64px] flex-col items-center justify-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.04] px-1.5 py-2 text-center text-[11px] font-bold text-white/90 transition active:scale-95"
        >
          <Ticket size={17} className="text-vital-bright" aria-hidden />
          <span>優惠券{couponsCount > 0 ? `(${couponsCount})` : ""}</span>
        </Link>
      </div>

      {/* 手機 4 分頁切換列（< lg 顯示，消除 5 屏長捲動疲勞） */}
      <div
        role="tablist"
        aria-label="會員中心分頁"
        className="mt-4 grid grid-cols-4 gap-1 rounded-xl border border-white/12 bg-ink-soft/90 p-1 lg:hidden"
      >
        {tabs.map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.id)}
              className={`inline-flex min-h-10 cursor-pointer items-center justify-center gap-1 rounded-lg px-1.5 text-xs font-bold transition ${
                active
                  ? "bg-vital text-white shadow-[0_6px_16px_-6px_rgba(227,0,27,0.75)]"
                  : "text-white/65 hover:text-white"
              }`}
            >
              <span className="truncate">{t.label}</span>
              {t.badge !== undefined && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] leading-none ${
                    active ? "bg-white/25 text-white" : "bg-white/10 text-white/75"
                  }`}
                >
                  {t.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* 內容區：手機依 tab 切換顯示；桌面（lg:block）一次顯示全部 */}
      <div className={tab === "overview" ? "mt-5 block lg:mt-0" : "hidden lg:block"}>
        {overviewSlot}
        {heatmapCard}
      </div>

      <div className={tab === "races" ? "mt-5 block lg:mt-0" : "hidden lg:block"}>
        {racesSlot}
      </div>

      <div className={tab === "hyrox" ? "mt-5 block lg:mt-0" : "hidden lg:block"}>
        <div className="mb-3 flex items-center gap-2 text-xs text-white/55 lg:hidden">
          <Flame size={14} className="text-vital-bright" aria-hidden />
          <span>戶外 HYROX 場次與個人完賽提交</span>
        </div>
        {hyroxSlot}
      </div>

      <div className={tab === "records" ? "mt-5 block lg:mt-0" : "hidden lg:block"}>
        {recordsSlot}
      </div>
    </div>
  );
}
