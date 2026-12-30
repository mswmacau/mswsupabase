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
 * 後台首頁 `/admin` 的「賽事統計」區塊（精簡直達）
 */
export function AdminHomeRacesSection({ races }: { races: AdminRace[] }) {
  const [selectedId, setSelectedId] = useState<string>(races[0]?.id ?? "");

  if (races.length === 0) {
    return (
      <section aria-labelledby="home-races-heading">
        <div className="flex items-baseline justify-between gap-2">
          <h3 id="home-races-heading" className="text-base font-bold">
            賽事統計
          </h3>
          <Link
            href="/admin/events?tab=races"
            className="text-xs font-semibold text-white/70 underline underline-offset-2 hover:text-white"
          >
            賽事管理
          </Link>
        </div>
        <div className="mt-2.5 rounded-xl border border-dashed border-white/15 px-4 py-5 text-center text-sm text-white/55">
          目前沒有進行中的公開賽事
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
      className="space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <h3
          id="home-races-heading"
          className="flex items-center gap-2 text-base font-bold"
        >
          <Flag size={15} className="text-vital-bright" aria-hidden />
          賽事統計
        </h3>
        <Link
          href="/admin/events?tab=races"
          className="inline-flex items-center gap-1 text-xs font-semibold text-white/70 underline underline-offset-2 hover:text-white"
        >
          賽事管理 <ArrowRight size={13} aria-hidden />
        </Link>
      </div>

      {races.length > 1 && (
        <div
          role="group"
          aria-label="選擇賽事"
          className="flex flex-wrap gap-1.5"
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
                className={`inline-flex min-h-10 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition ${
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

      <div className="card-dark space-y-3 p-3.5 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-line pb-2.5">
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
            </div>
            <p className="mt-0.5 text-xs text-white/55">
              {raceDateRange(activeRace.event_date, activeRace.end_date)}
              {activeRace.location ? ` · ${activeRace.location}` : ""}
            </p>
          </div>

          <Link
            href={`/admin/events?tab=races&roster=${activeRace.id}`}
            className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-cobalt/50 bg-cobalt/15 px-3 text-xs font-semibold text-blue-100 transition hover:bg-cobalt/25"
          >
            名單／審核 <ExternalLink size={12} aria-hidden />
          </Link>
        </div>

        <RaceStatsPanel race={activeRace} compact />
      </div>
    </section>
  );
}
