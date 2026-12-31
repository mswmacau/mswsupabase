"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { CalendarDays, Flame, Route, Ticket, Trophy } from "lucide-react";

type MobileTab = "overview" | "races" | "hyrox" | "records";

/**
 * 會員中心手機版 App 級分頁座艙（< 1024px 啟用 4 格快捷鈕＋4 分頁零長捲動；
 * 桌面 ≥ 1024px 同時完整展開所有區塊，維持不對稱 Bento 視野）。
 */
export function DashboardCockpit({
  overviewSlot,
  racesSlot,
  hyroxSlot,
  recordsSlot,
  racesCount,
  couponsCount,
}: {
  overviewSlot: ReactNode;
  racesSlot: ReactNode;
  hyroxSlot: ReactNode;
  recordsSlot: ReactNode;
  racesCount: number;
  couponsCount: number;
}) {
  const [tab, setTab] = useState<MobileTab>("overview");

  const tabs: Array<{ id: MobileTab; label: string; badge?: number }> = [
    { id: "overview", label: "總覽" },
    { id: "races", label: "我的賽事", badge: racesCount > 0 ? racesCount : undefined },
    { id: "hyrox", label: "HYROX" },
    { id: "records", label: "紀錄積分" },
  ];

  return (
    <div className="mt-6 lg:mt-10">
      {/* 手機 4 格拇指快捷動作列（< lg 顯示，讓最常用動作免找免滑） */}
      <div className="grid grid-cols-4 gap-2 lg:hidden">
        <Link
          href="/run"
          className="flex min-h-[64px] flex-col items-center justify-center gap-1.5 rounded-xl border border-vital/40 bg-vital/15 px-1.5 py-2 text-center text-[11px] font-bold text-white transition active:scale-95"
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
          <span>
            優惠券{couponsCount > 0 ? `(${couponsCount})` : ""}
          </span>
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
