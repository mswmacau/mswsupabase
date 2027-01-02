"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { CalendarDays, Download, Eye, EyeOff, List, Loader2 } from "lucide-react";
import { SessionDetailPanel } from "./SessionDetailPanel";
import { ScheduleLegend } from "./ScheduleLegend";
import { exportScheduleCalendarPng } from "./export-calendar-image";
import {
  PAID_HEX,
  RACE_HEX,
  RACE_LABEL,
  HYROX_OUTDOOR_LABEL,
  HYROX_OUTDOOR_LABEL_SHORT,
  WEEKDAY_LABELS,
  formatDayLong,
  formatDayShort,
  formatMonthTitle,
  sessionAccentHex,
  type ScheduleDay,
  type ScheduleSessionView,
} from "./schedule-utils";
import type { ScheduleLegendItem } from "@/lib/types";
import { getScheduleColorLabel, scheduleColorOrder } from "@/lib/schedule-colors";

/** 桌面每格最多顯示幾個 pill，其餘收成 +N */
const MAX_PILLS_DESKTOP = 3;
/** 平板 pill 更窄，只放 2 個 */
const MAX_PILLS_TABLET = 2;
/** 手機每格最多畫幾條顏色短條，其餘收成 +N */
const MAX_BARS_MOBILE = 3;

/**
 * 班表日曆 —— **同一套月曆，三個斷點三種密度**。
 *
 * 客戶原話：「不要週檢視，要用月曆放進手機（現況），如果看不到，上方可以說明
 * 顏色所代表的活動，並且後台同步」
 *
 * 2026-11-23 站主再指示：「手機介面要沿用電腦介面的日曆，即是之前的，請改回
 * 並同時優化顯示」—— 手機**回到月曆 grid**（不再用逐日議程清單），
 * 代價是格子窄，所以手機格子用「日期數字 + 顏色短條 + 賽事單字徽章」表達，
 * 完整場次名由日期頁 `/training/[date]` 承接（點格子即進入）。
 *
 *   手機（<768）      7 欄 × 5–6 列 grid，每格約 51px 寬：
 *                     日期數字 + 最多 3 條顏色短條 + `+N`；
 *                     有賽事的日子在日期旁加一個「賽」字徽章（不只靠顏色）。
 *   平板（768–1023）  同一張 grid，pill 只顯示時間 + 課名，最多 2 個，超過 +N。
 *   桌面（≥1024）     pill 顯示 `19:00 街健基礎力量`，最多 3 個，超過 +N。
 *
 * 顏色圖例（`ScheduleLegend`）在三個斷點都顯示：手機格子沒有課名，
 * 圖例是使用者「看懂顏色」的唯一途徑，所以不能只在桌面出現。
 *
 * 點擊行為三個斷點一致：整格是 `/training/[date]` 的連結（只有賽事的日子連到
 * `/races/[id]`），日期頁有完整場次、名額與報名入口，可加書籤／分享。
 *
 * 場次資料（含 HYROX 付費場次）由 Server Component 攤平成 ScheduleSessionView 後傳入，
 * 這裡只管畫與互動，不碰資料庫、不做日期計算以外的業務判斷。
 */
export function ScheduleCalendar({
  year,
  month,
  days,
  legend,
  classesByColor,
  todayISO,
  compact = false,
  headingSuffix = "班表",
  headingLevel = "h3",
  monthNav,
}: {
  year: number;
  month: number;
  days: ScheduleDay[];
  /** 顏色圖例（後台可編輯）；空陣列 = 整段不顯示 */
  legend: ScheduleLegendItem[];
  /** 色票鍵 → 課程名（getClassNamesByColor）；圖例文字以課程名為準，缺色才退 label */
  classesByColor?: Record<string, string[]>;
  /** Asia/Macau 的今天（server 算好傳入），詳情面板據此判斷已結束／今天／可報名 */
  todayISO: string;
  /**
   * 精簡模式（首頁「本月場次」區塊）：手機隱藏圖例全文，只留月曆格 + 顏色短條。
   * 桌面上仍顯示完整圖例，所以同一個元件兩種密度。
   */
  compact?: boolean;
  /**
   * 標題尾字，預設「班表」。
   * `/events` 在「該月只有賽事、班表還沒發布」時傳「賽事」，
   * 因為那時的月曆上真的一堂課都沒有，寫「班表」是錯的。
   * 首頁在「該月完全沒有已發布班表」（例如只有 HYROX 場次的月份）時傳空字串，
   * 避免出現「2026 年 12 月班表」這種語意不實的標題。
   */
  headingSuffix?: string;
  /**
   * 月曆標題層級，預設 `"h3"`（首頁區塊已有 h2，維持既有層級）；
   * `/events` 月曆前無 h2，傳 `"h2"` 避免跳級。
   */
  headingLevel?: "h2" | "h3";
  /**
   * 標題右側的月份切換（上一月／下一月）。
   *
   * 由呼叫端（Server Component）組好 `<Link>`／`disabled <button>` 再傳進來，
   * 本元件只負責排版——它是 "use client"，不該知道路由長什麼樣。
   * **optional**：`/events` 不傳，行為與改動前完全一致（它自己的切換器在
   * 月曆上方，不需要第二份）。
   */
  monthNav?: ReactNode;
}) {
  /** 第二層：哪一場被打開（有值時開單場詳情面板） */
  const [selected, setSelected] = useState<ScheduleSessionView | null>(null);
  /** 檢視模式：月曆（預設）｜清單（手機／桌面一鍵查看整月逐日完整課名與報名入口） */
  const [viewMode, setViewMode] = useState<"calendar" | "list">("calendar");
  /** 展開全部：打開後手機與桌面每一格都顯示完整顏色＋文字名稱（不收成色條或 +N） */
  const [showAll, setShowAll] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportDone, setExportDone] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const HeadingTag = headingLevel;

  const hasAnySession = days.some((day) => day.inMonth && day.sessions.length > 0);

  /** 這個月有沒有賽事：決定要不要在圖例裡補一項「比賽」 */
  const hasRaceDay = days.some(
    (day) => day.inMonth && day.sessions.some((s) => s.kind === "race")
  );

  /**
   * 圖例 = （有賽事時）一項「比賽」＋ 後台維護的課程色票 ＋
   *        任何在 training_classes 已啟用但尚未寫進舊 6 色 schedule_legend 表的新色。
   * 這樣管理員把新課程設成正紅／冰青／檸檬黃等新色後，前台月曆與輸出圖片會即時自動出現對應圖例，
   * 無須手動改 DB 表。
   */
  const legendItems: ScheduleLegendItem[] = (() => {
    const seen = new Set<string>();
    const out: ScheduleLegendItem[] = [];

    if (hasRaceDay) {
      out.push({ color_key: "race", label: RACE_LABEL, sort_order: -1 });
      seen.add("race");
    }

    for (const item of legend) {
      const k = (item.color_key ?? "").trim().toLowerCase();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(item);
    }

    if (classesByColor) {
      const extraKeys = Object.keys(classesByColor)
        .filter((k) => !seen.has(k) && (classesByColor[k]?.length ?? 0) > 0)
        .sort((a, b) => scheduleColorOrder(a) - scheduleColorOrder(b));
      for (const k of extraKeys) {
        seen.add(k);
        out.push({
          color_key: k,
          label: classesByColor[k]?.join("／") || getScheduleColorLabel(k),
          sort_order: 100 + scheduleColorOrder(k),
        });
      }
    }

    return out;
  })();

  function openSession(session: ScheduleSessionView) {
    setSelected(session);
  }

  function closePanel() {
    setSelected(null);
  }

  async function handleExportImage() {
    if (exporting) return;
    setExporting(true);
    setExportError(null);
    setExportDone(false);
    try {
      await exportScheduleCalendarPng({
        year,
        month,
        headingSuffix,
        days,
        legend: legendItems,
        classesByColor,
      });
      setExportDone(true);
      setTimeout(() => setExportDone(false), 2600);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : "圖片輸出失敗，請稍後再試。");
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* 標題 + 月份切換（首頁才有 monthNav）：切換鈕貼在標題右側，
            不佔用右邊操作鈕的空間。 */}
        <div className="flex min-w-0 items-center gap-2">
          <HeadingTag className="text-lg font-black tracking-tight text-white md:text-xl">
            {formatMonthTitle(year, month)}
            {headingSuffix}
          </HeadingTag>
          {monthNav}
        </div>

        {/* 右側操作列：月曆／清單切換 ＋ 顯示全部 ＋ 輸出整月圖片（手機與桌面皆可用） */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="班表檢視方式"
            className="inline-flex rounded-lg border border-white/15 bg-white/[0.03] p-0.5"
          >
            <button
              type="button"
              data-act="calendar-view-grid"
              aria-pressed={viewMode === "calendar"}
              onClick={() => setViewMode("calendar")}
              className={`inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-md px-3 text-xs font-semibold transition md:min-h-8 md:px-2.5 ${
                viewMode === "calendar"
                  ? "bg-vital text-white"
                  : "text-white/65 hover:text-white"
              }`}
            >
              <CalendarDays size={13} aria-hidden />
              月曆
            </button>
            <button
              type="button"
              data-act="calendar-view-list"
              aria-pressed={viewMode === "list"}
              onClick={() => setViewMode("list")}
              className={`inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-md px-3 text-xs font-semibold transition md:min-h-8 md:px-2.5 ${
                viewMode === "list"
                  ? "bg-vital text-white"
                  : "text-white/65 hover:text-white"
              }`}
            >
              <List size={13} aria-hidden />
              清單
            </button>
          </div>

          {viewMode === "calendar" && (
            <button
              type="button"
              data-act="toggle-calendar-all"
              aria-pressed={showAll}
              onClick={() => setShowAll((v) => !v)}
              className={`inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition md:min-h-9 ${
                showAll
                  ? "border-vital/60 bg-vital/20 text-white"
                  : "border-white/20 bg-white/[0.04] text-white/85 hover:border-white/40 hover:bg-white/[0.08]"
              }`}
            >
              {showAll ? (
                <>
                  <EyeOff size={14} aria-hidden />
                  收合色條
                </>
              ) : (
                <>
                  <Eye size={14} aria-hidden />
                  顯示全部
                </>
              )}
            </button>
          )}

          <button
            type="button"
            data-act="export-calendar-png"
            disabled={exporting}
            onClick={() => void handleExportImage()}
            className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-lg border border-white/20 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-white/85 transition hover:border-white/40 hover:bg-white/[0.08] disabled:opacity-50 md:min-h-9"
          >
            {exporting ? (
              <>
                <Loader2 size={14} className="animate-spin" aria-hidden />
                產生圖片中…
              </>
            ) : exportDone ? (
              <>
                <Download size={14} aria-hidden className="text-emerald-300" />
                已下載月曆圖
              </>
            ) : (
              <>
                <Download size={14} aria-hidden />
                輸出整月圖片
              </>
            )}
          </button>

          {/* 舊的分類小提示：桌面展開空間充裕時順便保留 */}
          <div className="hidden items-center gap-4 pl-2 text-[11px] text-white/50 xl:flex">
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-2 w-[3px] bg-white/50" />
              班表堂次
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden
                className="h-2 w-[3px]"
                style={{ backgroundColor: PAID_HEX }}
              />
              <span style={{ color: PAID_HEX }}>付費場次</span>
            </span>
            {hasRaceDay && (
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden
                  className="h-2 w-[3px]"
                  style={{ backgroundColor: RACE_HEX }}
                />
                <span style={{ color: RACE_HEX }}>{RACE_LABEL}</span>
              </span>
            )}
          </div>
        </div>
      </div>

      {exportError && (
        <p role="alert" className="mt-2 text-xs text-red-300">
          {exportError}
        </p>
      )}

      {/* 顏色圖例：標題列下方、格子上方，手機與桌面都顯示。
          legend 為空（migration 未執行）時整段不 render，不留空行。
          compact（首頁版）預設在手機隱藏圖例全文；但按下「顯示全部」時一律打開。 */}
      {legendItems.length > 0 && (
        <div className={`mt-4 ${compact && !showAll ? "hidden md:block" : ""}`}>
          <ScheduleLegend items={legendItems} classesByColor={classesByColor} />
        </div>
      )}

      {!hasAnySession && (
        <p className="mt-4 border border-dashed border-white/15 bg-white/[0.02] px-4 py-3 text-sm text-white/60">
          本月暫無場次，班表更新後會出現在這裡。
        </p>
      )}

      {viewMode === "calendar" && showAll && (
        <p className="mt-3 text-xs text-white/55 md:hidden">
          已展開整月完整課名與顏色；可左右滑動查看 7 日，或按「輸出整月圖片」直接存檔分享。
        </p>
      )}

      {/* ================= 清單檢視（App 級速查：手機／桌面直接看完整日期、課名、時間與報名入口） ================= */}
      {viewMode === "list" ? (
        <div className="mt-5 space-y-3" data-calendar-list>
          {days
            .filter((day) => day.inMonth && day.sessions.length > 0)
            .map((day) => (
              <div
                key={day.date}
                className={`overflow-hidden rounded-xl border ${
                  day.isToday
                    ? "border-cobalt-bright/60 bg-cobalt/[0.08]"
                    : "border-white/10 bg-ink-soft/60"
                }`}
              >
                <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-white/[0.03] px-3.5 py-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-white">
                      {formatDayLong(day.date)}
                    </span>
                    {day.isToday && (
                      <span className="rounded bg-vital/20 px-1.5 py-0.5 text-[10px] font-bold text-vital-bright">
                        今天
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-white/45">
                    {day.sessions.length} 場
                  </span>
                </div>
                <ul className="divide-y divide-white/[0.07]">
                  {day.sessions.map((session) => {
                    const accent = sessionAccentHex(session);
                    const cancelled = session.status === "cancelled";
                    const time =
                      session.startTime && session.endTime
                        ? `${session.startTime}–${session.endTime}`
                        : session.startTime ?? (session.kind === "race" ? "全天" : "待定");
                    const href =
                      session.cta?.href ??
                      (session.kind === "race"
                        ? // 對外連結用 slug（無 slug → fallback id；plan-20270101 §2.5）
                          `/races/${session.slug ?? session.id}`
                        : `/training/${day.date}`);
                    return (
                      <li
                        key={`${session.kind}-${session.id}-${session.date}`}
                        className="flex flex-wrap items-center gap-3 px-3.5 py-3"
                      >
                        <span
                          aria-hidden
                          className="h-9 w-1 shrink-0 rounded-full"
                          style={{ backgroundColor: accent }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-semibold tabular-nums text-white/65">
                              {time}
                            </span>
                            <span
                              className={`text-sm font-bold ${
                                cancelled
                                  ? "text-white/40 line-through"
                                  : "text-white"
                              }`}
                            >
                              {session.title}
                            </span>
                            {session.kind === "race" && !cancelled && (
                              <span
                                className="rounded px-1.5 py-0.5 text-[10px] font-bold text-white"
                                style={{
                                  backgroundColor: `color-mix(in srgb, ${accent} 32%, transparent)`,
                                }}
                              >
                                {RACE_LABEL}
                              </span>
                            )}
                            {/* HYROX 戶外活動固定徽章（plan-20270101 §2.4）；容器已有 flex-wrap，
                                窄屏會自動換行，不會撐爆。 */}
                            {session.kind === "hyrox" && !cancelled && (
                              <span
                                className="rounded px-1.5 py-0.5 text-[10px] font-bold text-white"
                                style={{
                                  backgroundColor: `color-mix(in srgb, ${accent} 32%, transparent)`,
                                }}
                              >
                                {HYROX_OUTDOOR_LABEL}
                              </span>
                            )}
                            {session.paid && !cancelled && (
                              <span
                                className="rounded px-1.5 py-0.5 text-[10px] font-bold text-white"
                                style={{
                                  backgroundColor: `color-mix(in srgb, ${accent} 32%, transparent)`,
                                }}
                              >
                                付費
                              </span>
                            )}
                          </div>
                          {(session.location || session.coachName) && (
                            <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-white/55">
                              {session.coachName && <span>教練 {session.coachName}</span>}
                              {session.location && <span>場地 {session.location}</span>}
                            </p>
                          )}
                        </div>
                        <Link
                          href={href}
                          className="inline-flex min-h-11 shrink-0 items-center rounded-lg border border-white/20 bg-white/[0.04] px-3 text-xs font-semibold text-white/85 transition hover:border-vital/60 hover:bg-vital/15 hover:text-white md:min-h-10"
                        >
                          {session.cta?.label ?? "查看詳情"}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
        </div>
      ) : (
      <div className={`mt-5 min-w-0 ${showAll ? "overflow-x-auto pb-2" : ""}`}>
        <div
          className={`grid grid-cols-7 border-l border-t border-white/10 ${
            showAll ? "min-w-[700px] md:min-w-0" : "min-w-0"
          }`}
          role="group"
          /* 與 h3 用同一個後綴，避免「標題寫 2026 年 12 月、報讀器卻念 12 月班表」。
             headingSuffix 為空字串（首頁的無班表月份）時改用「場次」這種中性的說法。 */
          aria-label={`${formatMonthTitle(year, month)}${headingSuffix || "場次"}`}
        >
          {WEEKDAY_LABELS.map((label) => (
            <div
              key={label}
              className="min-w-0 border-b border-r border-white/10 bg-white/[0.03] py-1.5 text-center text-[10px] font-semibold uppercase tracking-[0.08em] text-white/45 md:py-2 md:text-[11px] md:tracking-[0.18em]"
            >
              {showAll ? (
                <span>週{label}</span>
              ) : (
                <>
                  <span aria-hidden className="md:hidden">
                    {label}
                  </span>
                  <span className="hidden md:inline">週{label}</span>
                </>
              )}
            </div>
          ))}

          {days.map((day) => {
            /** 手機短條最多 3 條，其餘用 +N 表示 */
            const extraBars = Math.max(day.sessions.length - MAX_BARS_MOBILE, 0);

            const firstRace = day.sessions.find((s) => s.kind === "race") ?? null;
            const hasRace = firstRace !== null;
            const raceOnly =
              firstRace !== null && day.sessions.every((s) => s.kind === "race");

            const cellHref =
              raceOnly && firstRace
                ? // 對外連結用 slug（無 slug → fallback id；plan-20270101 §2.5）
                  `/races/${firstRace.slug ?? firstRace.id}`
                : `/training/${day.date}`;
            const cellLabel =
              raceOnly && firstRace
                ? `${formatDayShort(day.date)}，比賽：${firstRace.title}，點擊看賽事`
                : day.sessions.length > 0
                  ? `${formatDayShort(day.date)}，${day.sessions.length} 個場次${
                      hasRace ? "，含比賽" : ""
                    }，點擊看當日場次`
                  : `${formatDayShort(day.date)}，當日無場次，點擊查看`;

            return (
              <div
                key={day.date}
                className={`relative min-w-0 overflow-hidden border-b border-r border-white/10 ${
                  showAll
                    ? "min-h-[108px] p-1.5 lg:min-h-[132px] lg:p-2"
                    : "min-h-[64px] p-1 md:min-h-[92px] md:p-1.5 lg:min-h-[126px] lg:p-2"
                } ${
                  day.isToday
                    ? "bg-cobalt/[0.14] ring-1 ring-inset ring-cobalt-bright/60"
                    : day.inMonth
                      ? "bg-ink-soft/40"
                      : "bg-transparent"
                }`}
              >
                {day.inMonth && (
                  <Link
                    href={cellHref}
                    aria-label={cellLabel}
                    className="absolute inset-0 z-10 cursor-pointer transition-colors hover:bg-white/[0.04] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-vital-bright"
                  />
                )}

                <div className="flex items-baseline justify-between gap-1">
                  <span
                    className={`text-[13px] font-bold leading-none tabular-nums md:text-[11px] ${
                      day.isToday
                        ? "text-vital-bright"
                        : day.inMonth
                          ? "text-white/70"
                          : "text-white/25"
                    }`}
                  >
                    {Number(day.date.slice(8, 10))}
                  </span>
                  {!showAll && hasRace && day.inMonth && (
                    <span
                      aria-hidden
                      className="ml-auto shrink-0 rounded-[2px] px-[2px] text-[9px] font-black leading-[12px] md:hidden"
                      style={{ backgroundColor: RACE_HEX, color: "#0f0f0f" }}
                    >
                      賽
                    </span>
                  )}
                  {day.isToday && (
                    <span
                      className={`text-[9px] font-semibold uppercase tracking-[0.16em] text-vital-bright ${
                        showAll ? "inline" : "hidden md:inline"
                      }`}
                    >
                      今天
                    </span>
                  )}
                </div>

                {showAll ? (
                  /* ---------- 顯示全部模式：手機與桌面一律展開全部場次＋完整文字 ---------- */
                  <div className="pointer-events-none relative z-20 mt-1.5 min-w-0 space-y-1">
                    {day.sessions.map((session) => (
                      <SessionPill
                        key={`${session.kind}-${session.id}-${session.date}`}
                        session={session}
                        expanded
                        onSelect={openSession}
                      />
                    ))}
                  </div>
                ) : (
                  <>
                    {/* ---------- 手機：顏色短條，最多 3 條 + N ---------- */}
                    <div className="mt-[3px] space-y-[2px] md:hidden" aria-hidden>
                      {day.sessions.slice(0, MAX_BARS_MOBILE).map((session) => (
                        <span
                          key={`${session.kind}-${session.id}-${session.date}`}
                          className="block h-[5px] w-full rounded-[1px]"
                          style={{
                            backgroundColor: sessionAccentHex(session),
                            opacity: session.status === "cancelled" ? 0.35 : 1,
                          }}
                        />
                      ))}
                      {extraBars > 0 && (
                        <span className="block text-[9px] font-semibold leading-none text-white/45">
                          +{extraBars}
                        </span>
                      )}
                    </div>

                    {/* ---------- 平板：compact pill，最多 2 個 ---------- */}
                    <div className="pointer-events-none relative z-20 mt-1.5 hidden min-w-0 space-y-1 md:block lg:hidden">
                      {day.sessions.slice(0, MAX_PILLS_TABLET).map((session) => (
                        <SessionPill
                          key={`${session.kind}-${session.id}-${session.date}`}
                          session={session}
                          compact
                          onSelect={openSession}
                        />
                      ))}
                      {day.sessions.length > MAX_PILLS_TABLET && (
                        <Link
                          href={`/training/${day.date}`}
                          aria-label={`還有 ${
                            day.sessions.length - MAX_PILLS_TABLET
                          } 個場次，點擊看當日全部場次`}
                          className="pointer-events-auto block w-full cursor-pointer pl-1 text-left text-[10px] font-semibold text-white/45 transition hover:text-white"
                        >
                          +{day.sessions.length - MAX_PILLS_TABLET}
                        </Link>
                      )}
                    </div>

                    {/* ---------- 桌面：完整 pill，最多 3 個 ---------- */}
                    <div className="pointer-events-none relative z-20 mt-1.5 hidden min-w-0 space-y-1 lg:block">
                      {day.sessions.slice(0, MAX_PILLS_DESKTOP).map((session) => (
                        <SessionPill
                          key={`${session.kind}-${session.id}-${session.date}`}
                          session={session}
                          onSelect={openSession}
                        />
                      ))}
                      {day.sessions.length > MAX_PILLS_DESKTOP && (
                        <Link
                          href={`/training/${day.date}`}
                          aria-label={`還有 ${
                            day.sessions.length - MAX_PILLS_DESKTOP
                          } 個場次，點擊看當日全部場次`}
                          className="pointer-events-auto block w-full cursor-pointer pl-1.5 text-left text-[10px] font-semibold text-white/45 transition hover:text-white"
                        >
                          +{day.sessions.length - MAX_PILLS_DESKTOP}
                        </Link>
                      )}
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
      )}

      {/* 面板只剩「單場詳情」一種模式：當日清單已由 `/training/[date]` 承接，
          點格子是換頁而不是開面板（面板關掉後什麼都不留，也不能分享）。 */}
      <SessionDetailPanel
        day={null}
        session={selected}
        todayISO={todayISO}
        onSelectSession={setSelected}
        onBack={() => setSelected(null)}
        onClose={closePanel}
      />
    </div>
  );
}


/**
 * 一個場次 pill：時間 + 課程名，左側顏色條依 class_color_key；
 * 付費場次整體轉橙並帶「付費」小標；已取消加刪除線並灰化（但仍可點開看原因）；
 * 賽事（kind="race"）轉洋紅並帶「比賽」文字徽章（顏色不是唯一區分手段）。
 *
 * `compact` 給平板用：字縮一級、去掉「付費／已取消」小標（那兩個字在這個
 * 寬度會把課名擠掉），但仍保留左側色條與刪除線，狀態不會因此看不出來。
 * 賽事的徽章在 compact 下縮成單字「賽」——完全拿掉的話，平板就只能靠顏色
 * 分辨「課堂 / 比賽」，違反色盲可及性。
 */
function SessionPill({
  session,
  compact = false,
  expanded = false,
  onSelect,
}: {
  session: ScheduleSessionView;
  compact?: boolean;
  expanded?: boolean;
  onSelect: (session: ScheduleSessionView) => void;
}) {
  const cancelled = session.status === "cancelled";
  const isRace = session.kind === "race";
  const isHyrox = session.kind === "hyrox";
  const accent = sessionAccentHex(session);
  const time = session.startTime ?? (isRace ? "全天" : "待定");

  return (
    <button
      type="button"
      onClick={() => onSelect(session)}
      aria-label={`${formatDayShort(session.date)} ${time} ${session.title}${
        isRace ? "，比賽" : ""
      }${isHyrox ? `，${HYROX_OUTDOOR_LABEL}` : ""}${
        session.paid ? "，付費場次" : ""
      }${cancelled ? "，已取消" : ""}`}
      className={`pointer-events-auto flex w-full min-w-0 cursor-pointer text-left transition hover:bg-white/[0.07] ${
        expanded
          ? "flex-col items-start gap-0.5 rounded-[2px] px-1.5 py-1"
          : compact
            ? "items-center gap-1.5 py-[2px] pl-1 pr-0.5"
            : "items-center gap-1.5 py-[3px] pl-1.5 pr-1"
      }`}
      style={{
        backgroundColor: cancelled
          ? "color-mix(in srgb, #9ca3af 8%, transparent)"
          : `color-mix(in srgb, ${accent} 18%, transparent)`,
        borderLeft: `3px solid ${accent}`,
      }}
    >
      {expanded ? (
        <>
          <span className="flex w-full flex-wrap items-center justify-between gap-1 text-[10px] leading-tight">
            <span
              className={`font-mono tabular-nums ${
                cancelled ? "text-white/35 line-through" : "text-white/70"
              }`}
            >
              {time}
            </span>
            {isRace && !cancelled && (
              <span
                className="shrink-0 rounded px-1 text-[9px] font-bold"
                style={{
                  backgroundColor: `color-mix(in srgb, ${accent} 26%, transparent)`,
                  color: "#ffffff",
                }}
              >
                {RACE_LABEL}
              </span>
            )}
            {/* 展開態（顯示全部模式）格仔仍然窄 → 徽章可換行，唔會壓住標題 */}
            {isHyrox && !cancelled && (
              <span
                className="shrink-0 rounded px-1 text-[9px] font-bold"
                style={{
                  backgroundColor: `color-mix(in srgb, ${accent} 26%, transparent)`,
                  color: "#ffffff",
                }}
              >
                {HYROX_OUTDOOR_LABEL}
              </span>
            )}
            {session.paid && !cancelled && (
              <span
                className="shrink-0 rounded px-1 text-[9px] font-bold"
                style={{
                  backgroundColor: `color-mix(in srgb, ${accent} 26%, transparent)`,
                  color: "#ffffff",
                }}
              >
                付費
              </span>
            )}
            {cancelled && (
              <span className="shrink-0 text-[9px] text-white/40">已取消</span>
            )}
          </span>
          <span
            className={`w-full break-words text-[11px] font-semibold leading-[1.3] ${
              cancelled ? "text-white/40 line-through" : "text-white"
            }`}
          >
            {session.title}
          </span>
        </>
      ) : (
        <>
          <span
            className={`min-w-0 flex-1 truncate leading-[1.4] ${
              compact ? "text-[10px]" : "text-[11px]"
            } ${cancelled ? "text-white/40 line-through" : "text-white/85"}`}
          >
            <span className="tabular-nums">{time}</span> {session.title}
          </span>
          {isRace && !cancelled && (
            <span
              className="shrink-0 text-[9px] font-bold leading-none"
              style={{ color: accent }}
            >
              {compact ? "賽" : RACE_LABEL}
            </span>
          )}
          {/* 收合態格仔最窄（~100px），用短版「HYROX」；compact（平板）同樣保留，
              同賽事「賽」一致——色盲使用者唔可以只靠顏色分。 */}
          {isHyrox && !cancelled && (
            <span
              className="shrink-0 text-[9px] font-bold leading-none"
              style={{ color: accent }}
            >
              {HYROX_OUTDOOR_LABEL_SHORT}
            </span>
          )}
          {!compact && session.paid && !cancelled && (
            <span
              className="shrink-0 text-[9px] font-bold leading-none"
              style={{ color: accent }}
            >
              付費
            </span>
          )}
          {!compact && cancelled && (
            <span className="shrink-0 text-[9px] leading-none text-white/40">已取消</span>
          )}
        </>
      )}
    </button>
  );
}
