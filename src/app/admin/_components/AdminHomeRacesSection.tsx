"use client";

import { useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Camera,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Flag,
  Sparkles,
  Users,
} from "lucide-react";
import {
  RACE_STATUS_META,
  buildRaceBreakdown,
  raceDateRange,
  toRaceStatus,
  type AdminRace,
} from "../events/race-types";
import { RaceStatsPanel } from "../events/RaceStatsPanel";
import type { SpotlightTaskLink } from "./admin-spotlight-data";

/**
 * 後台首頁 `/admin`「當期焦點」臨時置頂區
 *
 * 設計原則：
 *   1. 不壓縮原有 `/admin` 版面：當期賽事預設為「單張精簡摘要卡（收合名單）」，
 *      需要時一鍵展開即可看詳細名單，或直接下載「CSV 含重複」。
 *   2. 自動退場：賽事完賽超過 7 天或切換為相片模式／下架後自動移出首頁；
 *      近期活動過期、錯誤清零後亦自動消失。
 *   3. 原路徑不變：所有連結均指向原本的功能分頁（`/admin/events?tab=races`、
 *      `/admin/events?tab=hyrox`、`/admin/errors` 等）。
 */
export function AdminHomeRacesSection({
  races,
  tasks = [],
}: {
  races: AdminRace[];
  tasks?: SpotlightTaskLink[];
}) {
  const [selectedId, setSelectedId] = useState<string>(races[0]?.id ?? "");
  const [expanded, setExpanded] = useState(false);

  if (races.length === 0 && tasks.length === 0) {
    return null;
  }

  const activeRace = races.find((r) => r.id === selectedId) ?? races[0] ?? null;
  const breakdown = activeRace ? buildRaceBreakdown(activeRace) : null;
  const badge = activeRace
    ? RACE_STATUS_META[toRaceStatus(activeRace.status)]
    : null;

  return (
    <section
      aria-labelledby="home-spotlight-heading"
      data-admin-home-races
      className="space-y-2.5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <h3
            id="home-spotlight-heading"
            className="flex items-center gap-1.5 text-base font-bold"
          >
            <Sparkles size={15} className="text-amber-300" aria-hidden />
            當期焦點
          </h3>
          <span className="text-xs text-white/45">
            近期工作臨時置頂，完結自動移回原分頁
          </span>
        </div>

        {activeRace && (
          <Link
            href="/admin/events?tab=races"
            className="inline-flex items-center gap-1 text-xs font-semibold text-white/70 underline underline-offset-2 hover:text-white"
          >
            賽事報名統計 <ArrowRight size={13} aria-hidden />
          </Link>
        )}
      </div>

      {/* ===== A. 當期賽事（預設收合成精簡摘要卡，點一下展開完整名單） ===== */}
      {activeRace && breakdown && badge && (
        <div className="card-dark space-y-3 p-3.5 sm:p-4">
          {races.length > 1 && (
            <div
              role="group"
              aria-label="切換當期賽事"
              className="flex flex-wrap gap-1.5 border-b border-ink-line pb-2.5"
            >
              {races.map((race) => {
                const isSelected = race.id === activeRace.id;
                const people =
                  race.roster?.length ?? race.summary?.registrations ?? 0;
                return (
                  <button
                    key={race.id}
                    type="button"
                    onClick={() => setSelectedId(race.id)}
                    aria-pressed={isSelected}
                    className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition ${
                      isSelected
                        ? "border-cobalt bg-cobalt/20 text-white"
                        : "border-white/15 bg-ink-soft text-white/70 hover:border-white/35 hover:text-white"
                    }`}
                  >
                    <span className="truncate">{race.title}</span>
                    <span className="text-[11px] tabular-nums text-white/70">
                      {people}人
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="break-words text-sm font-bold text-white sm:text-base">
                  {activeRace.title}
                </h4>
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${badge.cls}`}
                >
                  {badge.label}
                </span>
                <span className="text-xs text-white/50">
                  {raceDateRange(activeRace.event_date, activeRace.end_date)}
                </span>
              </div>

              {/* 精簡一行核心數字（未展開前已一目了然） */}
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs">
                <span className="inline-flex items-center gap-1 tabular-nums text-white/80">
                  <Users size={12} className="text-blue-300" aria-hidden />
                  <strong>{breakdown.uniquePeople}</strong> 人
                </span>
                <span className="inline-flex items-center gap-1 tabular-nums text-white/80">
                  <Flag size={12} className="text-emerald-300" aria-hidden />
                  <strong>{breakdown.totalEntries}</strong> 項次
                </span>
                <span className="inline-flex items-center gap-1 tabular-nums text-amber-200">
                  <Camera size={12} className="text-amber-300" aria-hidden />
                  {breakdown.photographerSupported ? (
                    <>
                      攝影 <strong>{breakdown.photographerEntries}</strong> 項（
                      {breakdown.photographerPeople} 人）
                    </>
                  ) : (
                    "攝影 —"
                  )}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 lg:shrink-0">
              <button
                type="button"
                data-act="toggle-home-race-roster"
                aria-expanded={expanded}
                onClick={() => setExpanded((v) => !v)}
                className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-amber-500/45 bg-amber-500/15 px-3 text-xs font-semibold text-amber-100 transition hover:bg-amber-500/25"
              >
                {expanded ? (
                  <>
                    <ChevronUp size={14} aria-hidden /> 收合名單
                  </>
                ) : (
                  <>
                    <ChevronDown size={14} aria-hidden /> 展開名單
                  </>
                )}
              </button>
              <a
                href={`/api/admin/races/${activeRace.id}/registrations/export?type=photographer-entries`}
                download
                className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-white/15 bg-ink-soft px-2.5 text-xs font-semibold text-white/80 transition hover:border-white/35 hover:text-white"
              >
                <Download size={12} aria-hidden /> CSV 含重複
              </a>
              <Link
                href={`/admin/events?tab=races&roster=${activeRace.id}`}
                className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-cobalt/45 bg-cobalt/15 px-2.5 text-xs font-semibold text-blue-100 transition hover:bg-cobalt/25"
              >
                審核 <ExternalLink size={12} aria-hidden />
              </Link>
            </div>
          </div>

          {expanded && (
            <div className="border-t border-ink-line pt-3">
              <RaceStatsPanel race={activeRace} compact />
            </div>
          )}
        </div>
      )}

      {/* ===== B. 近期活動／新任務臨時捷徑列（自動出現、過期／清零自動消失） ===== */}
      {tasks.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {tasks.map((task) => (
            <Link
              key={task.id}
              href={task.href}
              className={`group flex min-h-12 items-center justify-between gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs transition ${
                task.tone === "warn"
                  ? "border-amber-500/40 bg-amber-500/[0.08] text-amber-100 hover:bg-amber-500/15"
                  : "border-ink-line bg-ink-soft text-white/85 hover:border-cobalt/50 hover:text-white"
              }`}
            >
              <span className="flex min-w-0 items-center gap-2">
                <span
                  className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                    task.tone === "warn"
                      ? "bg-amber-500/25 text-amber-200"
                      : "bg-white/10 text-white/75"
                  }`}
                >
                  {task.tag}
                </span>
                <span className="min-w-0 truncate font-semibold">
                  {task.title}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1 text-[11px] text-white/55">
                {task.meta && <span>{task.meta}</span>}
                <ArrowRight
                  size={13}
                  className="transition group-hover:translate-x-0.5"
                  aria-hidden
                />
              </span>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
