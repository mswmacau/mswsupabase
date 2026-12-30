"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, ExternalLink, Flag } from "lucide-react";
import {
  RACE_STATUS_META,
  raceDateRange,
  toRaceStatus,
  type AdminRace,
} from "../events/race-types";
import { RaceStatsPanel } from "../events/RaceStatsPanel";

/**
 * 後台首頁 `/admin` 的「賽事報名與攝影服務統計」區塊
 *
 * 目的：管理員登入後台一進門就立刻看到香港 HYROX 等進行中賽事的
 * 「報名了哪個組別（含詳細姓名與隊友）」與「需要攝影服務名單（含同人多項重複）」，
 * 不必層層點擊「活動 → 賽事 → 看名單 → 匯出 CSV」。
 */
export function AdminHomeRacesSection({ races }: { races: AdminRace[] }) {
  const [selectedId, setSelectedId] = useState<string>(races[0]?.id ?? "");

  if (races.length === 0) {
    return (
      <section aria-labelledby="home-races-heading">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 id="home-races-heading" className="text-base font-bold">
            賽事報名與攝影服務統計
          </h3>
          <Link
            href="/admin/events?tab=races"
            className="text-xs font-semibold text-white/70 underline underline-offset-2 hover:text-white"
          >
            前往賽事管理
          </Link>
        </div>
        <div className="mt-3 rounded-xl border border-dashed border-white/15 px-4 py-6 text-center text-sm text-white/60">
          目前沒有進行中的公開賽事。
        </div>
      </section>
    );
  }

  const activeRace = races.find((r) => r.id === selectedId) ?? races[0];
  const badge = RACE_STATUS_META[toRaceStatus(activeRace.status)];

  return (
    <section
      aria-labelledby="home-races-heading"
      data-admin-home-races
      className="space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3
            id="home-races-heading"
            className="flex items-center gap-2 text-base font-bold"
          >
            <Flag size={16} className="text-vital-bright" aria-hidden />
            賽事報名與攝影服務統計
          </h3>
          <span className="text-xs text-white/50">
            一進後台直接查看詳細名單（免匯出 CSV）
          </span>
        </div>

        <Link
          href="/admin/events?tab=races"
          className="inline-flex items-center gap-1 text-xs font-semibold text-white/70 underline underline-offset-2 hover:text-white"
        >
          全部賽事管理 <ArrowRight size={13} aria-hidden />
        </Link>
      </div>

      {/* 多場進行中賽事時的快速切換列 */}
      {races.length > 1 && (
        <div
          role="group"
          aria-label="選擇要檢視的賽事"
          className="flex flex-wrap gap-2"
        >
          {races.map((race) => {
            const isSelected = race.id === activeRace.id;
            const people = race.roster?.length ?? race.summary?.registrations ?? 0;
            return (
              <button
                key={race.id}
                type="button"
                onClick={() => setSelectedId(race.id)}
                aria-pressed={isSelected}
                className={`inline-flex min-h-11 items-center gap-2 rounded-xl border px-3.5 text-xs font-semibold transition ${
                  isSelected
                    ? "border-cobalt bg-cobalt/20 text-white"
                    : "border-white/15 bg-ink-soft text-white/70 hover:border-white/35 hover:text-white"
                }`}
              >
                <span className="truncate">{race.title}</span>
                <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[11px] tabular-nums text-white/85">
                  {people} 人
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* 當前賽事詳細統計卡 */}
      <div className="card-dark space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ink-line pb-3.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="break-words text-base font-bold text-white">
                {activeRace.title}
              </h4>
              <span
                className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${badge.cls}`}
              >
                {badge.label}
              </span>
            </div>
            <p className="mt-1 text-xs text-white/60">
              {raceDateRange(activeRace.event_date, activeRace.end_date)}
              {activeRace.location ? ` · ${activeRace.location}` : ""}
              {` · ${activeRace.categories.length} 個組別`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/admin/events?tab=races&roster=${activeRace.id}`}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-cobalt/50 bg-cobalt/15 px-3 text-xs font-semibold text-blue-100 transition hover:bg-cobalt/25"
            >
              開完整名單與審核 <ExternalLink size={13} aria-hidden />
            </Link>
          </div>
        </div>

        <RaceStatsPanel race={activeRace} compact />
      </div>
    </section>
  );
}
