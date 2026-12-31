"use client";

import { useMemo, useState } from "react";
import { Camera, Download, Flag, Phone, Search, Users, X } from "lucide-react";
import {
  RACE_GENDER_LABEL,
  RACE_PAYMENT_STATUS_LABEL,
  RACE_REG_STATUS_META,
  buildRaceBreakdown,
  extraDisplayName,
  raceDayLabel,
  type AdminRace,
} from "./race-types";

type ViewTab = "all" | "photographer" | "categories";
type PhotoSort = "person" | "day";

/** MM/DD 短日期（例：2027-01-07 → 01/07） */
function shortMd(day: string | null): string {
  if (!day || day.length < 10) return "";
  return `${day.slice(5, 7)}/${day.slice(8, 10)}`;
}

/**
 * 賽事報名與攝影服務統計面板（精簡版）
 *
 * · 攝影名單預設「按人集中排列（含重複展開）」，同一人報多項直接並列在同一張卡下，
 *   一眼確認總人數、總項次與每人各報哪幾項；亦可切換「按日期組別」檢視。
 * · 電話號碼一律為純文字（可選取複製，不設 tel: 連結，避免手機誤觸撥號）。
 * · 提供「CSV 含重複（同人集中）」與「CSV 按人（每人一列）」一鍵下載。
 */
export function RaceStatsPanel({
  race,
  compact = false,
}: {
  race: AdminRace;
  compact?: boolean;
}) {
  const [viewTab, setViewTab] = useState<ViewTab>("all");
  const [photoSort, setPhotoSort] = useState<PhotoSort>("person");
  const [showEmptyCategories, setShowEmptyCategories] = useState(false);
  const [query, setQuery] = useState("");

  const breakdown = useMemo(() => buildRaceBreakdown(race), [race]);
  const needle = query.trim().toLowerCase();

  /** 攝影名單：按人分組（同人多項排在前，方便一眼看每人報幾項與所有重複項目） */
  const filteredPhotoPeople = useMemo(() => {
    const base = [...breakdown.photographerPeopleList].sort((a, b) => {
      if (a.entries.length !== b.entries.length) {
        return b.entries.length - a.entries.length;
      }
      const da = a.entries[0]?.day ?? "9999-99-99";
      const db = b.entries[0]?.day ?? "9999-99-99";
      if (da !== db) return da < db ? -1 : 1;
      return a.full_name.localeCompare(b.full_name, "zh-Hant");
    });

    if (!needle) return base;
    return base.filter((person) =>
      matchesText(needle, [
        person.full_name,
        person.display_name,
        person.phone,
        person.member_note,
        ...person.entries.flatMap((e) => [e.category_name, e.teammate_names]),
      ])
    );
  }, [breakdown.photographerPeopleList, needle]);

  /** 攝影名單：按日期×組別逐筆排序（方便賽日按時間線對照） */
  const filteredPhotoByDay = useMemo(() => {
    if (!needle) return breakdown.photographerItems;
    return breakdown.photographerItems.filter((item) =>
      matchesText(needle, [
        item.fullName,
        item.displayName,
        item.phone,
        item.categoryName,
        item.teammateNames,
        item.memberNote,
      ])
    );
  }, [breakdown.photographerItems, needle]);

  const emptyCategoryCount = useMemo(
    () =>
      breakdown.dayGroups.reduce(
        (sum, d) =>
          sum + d.categories.filter((c) => c.participants.length === 0).length,
        0
      ),
    [breakdown.dayGroups]
  );

  const filteredDayGroups = useMemo(() => {
    return breakdown.dayGroups
      .map((dayGroup) => {
        const categories = dayGroup.categories
          .map((cat) => {
            if (!needle) return cat;
            const catHit = cat.name.toLowerCase().includes(needle);
            const matchedParticipants = catHit
              ? cat.participants
              : cat.participants.filter((p) =>
                  matchesText(needle, [
                    p.fullName,
                    p.displayName,
                    p.phone,
                    p.teammateNames,
                    p.memberNote,
                  ])
                );
            return {
              ...cat,
              participants: matchedParticipants,
              photographerCount: matchedParticipants.filter(
                (p) => p.needsPhotographer
              ).length,
              _catHit: catHit,
            };
          })
          .filter((cat) => {
            if (needle) {
              const catHit = "_catHit" in cat && Boolean(cat._catHit);
              return (
                cat.participants.length > 0 || (catHit && showEmptyCategories)
              );
            }
            return showEmptyCategories || cat.participants.length > 0;
          });

        return {
          ...dayGroup,
          categories,
          totalEntries: categories.reduce(
            (s, c) => s + c.participants.length,
            0
          ),
          photographerEntries: categories.reduce(
            (s, c) => s + c.photographerCount,
            0
          ),
        };
      })
      .filter((dayGroup) => dayGroup.categories.length > 0);
  }, [breakdown.dayGroups, needle, showEmptyCategories]);

  const showPhotoSection = viewTab === "all" || viewTab === "photographer";
  const showCategorySection = viewTab === "all" || viewTab === "categories";

  return (
    <div
      data-race-stats-panel={race.id}
      className={compact ? "space-y-3" : "space-y-4"}
    >
      {/* ===== 1. 精簡 3 格數字 ===== */}
      <div className="grid grid-cols-3 gap-2">
        <StatTile
          icon={<Users size={13} className="text-blue-300" aria-hidden />}
          label="人數"
          value={`${breakdown.uniquePeople}`}
          sub="去重"
        />
        <StatTile
          icon={<Flag size={13} className="text-emerald-300" aria-hidden />}
          label="組別項次"
          value={`${breakdown.totalEntries}`}
          sub="含重複"
        />
        <StatTile
          icon={<Camera size={13} className="text-amber-300" aria-hidden />}
          label="攝影項次"
          value={
            breakdown.photographerSupported
              ? `${breakdown.photographerEntries}`
              : "—"
          }
          sub={
            breakdown.photographerSupported
              ? `${breakdown.photographerPeople} 人`
              : "未啟用"
          }
          accent={
            breakdown.photographerSupported &&
            breakdown.photographerEntries > 0
          }
        />
      </div>

      {/* ===== 2. 切換 + 搜尋 ===== */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div
          role="group"
          aria-label="名單檢視切換"
          className="flex flex-wrap items-center gap-1.5"
        >
          <TabPill
            active={viewTab === "all"}
            onClick={() => setViewTab("all")}
            label="全部"
          />
          <TabPill
            active={viewTab === "photographer"}
            onClick={() => setViewTab("photographer")}
            label={`攝影 ${
              breakdown.photographerSupported ? breakdown.photographerEntries : "—"
            }`}
          />
          <TabPill
            active={viewTab === "categories"}
            onClick={() => setViewTab("categories")}
            label={`組別 ${breakdown.totalEntries}`}
          />
        </div>

        <div className="relative w-full sm:w-60">
          <Search
            size={14}
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-white/40"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜尋姓名、隊友、組別…"
            aria-label="搜尋報名姓名、隊友或組別"
            className="min-h-10 w-full rounded-lg border border-white/15 bg-ink pl-8 pr-8 text-xs text-white placeholder:text-white/40 focus:border-cobalt focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="清除搜尋"
              className="absolute top-1/2 right-1 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-white/55 hover:bg-white/10 hover:text-white"
            >
              <X size={13} aria-hidden />
            </button>
          )}
        </div>
      </div>

      {/* ===== 3. 攝影名單 ===== */}
      {showPhotoSection && (
        <section
          data-race-photographer-section
          className="rounded-xl border border-amber-500/30 bg-amber-500/[0.04] p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="flex items-center gap-1.5 text-sm font-bold text-amber-100">
              <Camera size={14} className="shrink-0 text-amber-300" aria-hidden />
              <span>攝影名單</span>
              {breakdown.photographerSupported && (
                <span className="text-xs font-semibold tabular-nums text-amber-200/85">
                  {breakdown.photographerPeople} 人 · {breakdown.photographerEntries} 項
                </span>
              )}
            </h4>

            <div className="flex flex-wrap items-center gap-1.5">
              {breakdown.photographerSupported &&
                breakdown.photographerEntries > 0 && (
                  <div
                    role="group"
                    aria-label="攝影名單排序"
                    className="inline-flex rounded-lg border border-white/15 bg-ink/80 p-0.5 text-[11px]"
                  >
                    <button
                      type="button"
                      onClick={() => setPhotoSort("person")}
                      className={`min-h-8 rounded-md px-2 font-semibold transition ${
                        photoSort === "person"
                          ? "bg-amber-500/25 text-amber-100"
                          : "text-white/60 hover:text-white"
                      }`}
                    >
                      同人集中
                    </button>
                    <button
                      type="button"
                      onClick={() => setPhotoSort("day")}
                      className={`min-h-8 rounded-md px-2 font-semibold transition ${
                        photoSort === "day"
                          ? "bg-amber-500/25 text-amber-100"
                          : "text-white/60 hover:text-white"
                      }`}
                    >
                      按日期
                    </button>
                  </div>
                )}

              <a
                href={`/api/admin/races/${race.id}/registrations/export?type=photographer-entries${
                  photoSort === "day" ? "&sort=day" : ""
                }`}
                download
                data-act="export-photographer-entries"
                className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-amber-400/45 bg-amber-500/15 px-2.5 text-xs font-semibold text-amber-100 transition hover:bg-amber-500/25"
              >
                <Download size={12} aria-hidden />{" "}
                {photoSort === "day" ? "CSV 按日期" : "CSV 同人集中"}
              </a>
              <a
                href={`/api/admin/races/${race.id}/registrations/export?type=photographer`}
                download
                data-act="export-photographer-people"
                className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-white/15 bg-ink/60 px-2.5 text-xs font-semibold text-white/70 transition hover:border-white/35 hover:text-white"
              >
                <Download size={12} aria-hidden /> CSV 按人
              </a>
            </div>
          </div>

          {!breakdown.photographerSupported ? (
            <p className="mt-2.5 text-xs text-amber-200/80">
              攝影欄位未啟用（需執行 migration-20261221a）。
            </p>
          ) : photoSort === "person" ? (
            filteredPhotoPeople.length === 0 ? (
              <p className="mt-2.5 py-4 text-center text-xs text-white/50">
                {needle ? "找不到符合的攝影名單" : "尚無人勾選攝影服務"}
              </p>
            ) : (
              <ul className="mt-2.5 divide-y divide-white/[0.08] rounded-lg border border-white/10 bg-ink/75">
                {filteredPhotoPeople.map((person, idx) => {
                  const nickname = extraDisplayName(
                    person.full_name,
                    person.display_name
                  );
                  const alertStatus = importantStatusLabel(
                    person.status,
                    person.payment_status
                  );
                  const count = person.entries.length;
                  return (
                    <li
                      key={person.id}
                      data-photo-person-row
                      className="px-3 py-2.5"
                    >
                      {/* 人員標頭（姓名、性別、共幾項、純文字電話） */}
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="w-5 shrink-0 text-xs font-bold tabular-nums text-amber-300/80">
                          {idx + 1}
                        </span>
                        <span className="break-words text-sm font-bold text-white">
                          {person.full_name}
                        </span>
                        {nickname && (
                          <span className="text-xs text-white/45">
                            ({nickname})
                          </span>
                        )}
                        {person.gender && (
                          <span className="text-[11px] text-white/50">
                            {RACE_GENDER_LABEL[person.gender] ?? person.gender}
                          </span>
                        )}
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${
                            count > 1
                              ? "bg-amber-500/20 text-amber-200"
                              : "bg-white/10 text-white/70"
                          }`}
                        >
                          {count > 1 ? `共 ${count} 項` : "1 項"}
                        </span>
                        <span className="inline-flex select-all items-center gap-1 text-xs tabular-nums text-white/60">
                          <Phone size={10} aria-hidden className="shrink-0" />
                          {person.phone}
                        </span>
                        {alertStatus && (
                          <span className="text-[11px] text-amber-200/80">
                            · {alertStatus}
                          </span>
                        )}
                      </div>

                      {/* 此人的所有攝影參賽項目（左側直接顯示日期、右側為組別與隊友） */}
                      <div className="mt-1.5 space-y-1 pl-7">
                        {person.entries.length === 0 ? (
                          <p className="text-xs text-white/40">未選組別</p>
                        ) : (
                          person.entries.map((entry) => (
                            <div
                              key={entry.id}
                              data-photo-entry-row
                              className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs"
                            >
                              {entry.day && (
                                <span className="w-11 shrink-0 font-mono text-xs tabular-nums text-amber-200/85">
                                  {shortMd(entry.day)}
                                </span>
                              )}
                              <span className="rounded-md bg-cobalt/20 px-2 py-0.5 font-semibold text-blue-100">
                                {entry.category_name ?? "組別已刪"}
                              </span>
                              {entry.teammate_names && (
                                <span className="break-words text-white/75">
                                  隊友：{entry.teammate_names}
                                </span>
                              )}
                            </div>
                          ))
                        )}
                        {person.member_note && (
                          <p className="text-xs break-words text-white/45">
                            備註：{person.member_note}
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )
          ) : filteredPhotoByDay.length === 0 ? (
            <p className="mt-2.5 py-4 text-center text-xs text-white/50">
              {needle ? "找不到符合的攝影名單" : "尚無人勾選攝影服務"}
            </p>
          ) : (
            <ul className="mt-2.5 divide-y divide-white/[0.07] rounded-lg border border-white/10 bg-ink/75">
              {filteredPhotoByDay.map((item, idx) => {
                const nickname = extraDisplayName(
                  item.fullName,
                  item.displayName
                );
                const alertStatus = importantStatusLabel(
                  item.status,
                  item.paymentStatus
                );
                return (
                  <li
                    key={item.key}
                    data-photo-entry-row
                    className="px-3 py-2"
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="w-5 shrink-0 text-xs font-bold tabular-nums text-amber-300/80">
                        {idx + 1}
                      </span>
                      <span className="rounded-md bg-cobalt/20 px-2 py-0.5 text-xs font-semibold text-blue-100">
                        {item.day ? `${shortMd(item.day)} ` : ""}
                        {item.categoryName}
                      </span>
                      <span className="break-words text-sm font-semibold text-white">
                        {item.fullName}
                      </span>
                      {nickname && (
                        <span className="text-xs text-white/45">
                          ({nickname})
                        </span>
                      )}
                      {item.gender && (
                        <span className="text-[11px] text-white/50">
                          {RACE_GENDER_LABEL[item.gender] ?? item.gender}
                        </span>
                      )}
                      {item.personEntryCount > 1 && (
                        <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-amber-200">
                          {item.personEntryIndex}/{item.personEntryCount}
                        </span>
                      )}
                      {alertStatus && (
                        <span className="text-[11px] text-amber-200/80">
                          · {alertStatus}
                        </span>
                      )}
                    </div>

                    <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-7 text-xs text-white/55">
                      <span className="inline-flex select-all items-center gap-1 tabular-nums">
                        <Phone size={10} aria-hidden className="shrink-0" />
                        {item.phone}
                      </span>
                      {item.teammateNames && (
                        <span className="break-words text-white/75">
                          隊友：{item.teammateNames}
                        </span>
                      )}
                      {item.memberNote && (
                        <span className="break-words text-white/45">
                          備註：{item.memberNote}
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* ===== 4. 各組別名單 ===== */}
      {showCategorySection && (
        <section
          data-race-categories-section
          className="rounded-xl border border-ink-line bg-ink-soft/70 p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="flex items-center gap-1.5 text-sm font-bold text-white">
              <Flag size={14} className="shrink-0 text-emerald-300" aria-hidden />
              <span>各組別名單</span>
              <span className="text-xs font-semibold tabular-nums text-white/60">
                {breakdown.totalEntries} 項 · {breakdown.uniquePeople} 人
              </span>
            </h4>

            <div className="flex flex-wrap items-center gap-2">
              <a
                href={`/api/admin/races/${race.id}/registrations/export?type=entries`}
                download
                data-act="export-all-entries"
                className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-white/15 bg-ink/60 px-2.5 text-xs font-semibold text-white/75 transition hover:border-white/35 hover:text-white"
              >
                <Download size={12} aria-hidden /> CSV 含重複
              </a>
              {emptyCategoryCount > 0 && (
                <label className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-white/15 bg-ink/60 px-2.5 text-xs text-white/70">
                  <input
                    type="checkbox"
                    checked={showEmptyCategories}
                    onChange={(e) => setShowEmptyCategories(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[var(--color-vital)]"
                  />
                  0 人組別 ({emptyCategoryCount})
                </label>
              )}
            </div>
          </div>

          {filteredDayGroups.length === 0 ? (
            <p className="mt-2.5 py-5 text-center text-xs text-white/50">
              {needle ? "找不到符合的組別或姓名" : "目前還沒有人報名"}
            </p>
          ) : (
            <div className="mt-2.5 space-y-2.5">
              {filteredDayGroups.map((dayGroup) => (
                <div
                  key={dayGroup.day}
                  className="rounded-lg border border-white/10 bg-ink/70 p-2.5"
                >
                  <div className="mb-2 flex items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-white/85">
                      {dayGroup.day.includes("-")
                        ? raceDayLabel(dayGroup.day)
                        : dayGroup.day}
                    </span>
                    <span className="tabular-nums text-white/50">
                      {dayGroup.totalEntries} 項
                      {breakdown.photographerSupported &&
                      dayGroup.photographerEntries > 0
                        ? ` · 📷 ${dayGroup.photographerEntries}`
                        : ""}
                    </span>
                  </div>

                  <div className="space-y-2">
                    {dayGroup.categories.map((cat) => (
                      <div
                        key={cat.categoryId}
                        data-race-category-card={cat.categoryId}
                        className="rounded-lg border border-white/[0.08] bg-ink-soft/80 px-3 py-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-bold text-white">
                            {cat.name}
                          </span>
                          <span className="flex items-center gap-2 text-xs tabular-nums">
                            <span className="text-white/75">
                              {cat.participants.length} 項
                            </span>
                            {breakdown.photographerSupported &&
                              cat.photographerCount > 0 && (
                                <span className="inline-flex items-center gap-1 text-amber-300">
                                  <Camera size={11} aria-hidden />
                                  {cat.photographerCount}
                                </span>
                              )}
                          </span>
                        </div>

                        {cat.participants.length === 0 ? (
                          <p className="mt-1 text-xs text-white/35">無報名</p>
                        ) : (
                          <ul className="mt-1.5 divide-y divide-white/[0.06]">
                            {cat.participants.map((p, idx) => {
                              const nickname = extraDisplayName(
                                p.fullName,
                                p.displayName
                              );
                              const alertStatus = importantStatusLabel(
                                p.status,
                                p.paymentStatus
                              );
                              return (
                                <li
                                  key={p.entryId}
                                  className="py-1.5 first:pt-1 last:pb-0"
                                >
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                                    <span className="text-xs tabular-nums text-white/40">
                                      {idx + 1}.
                                    </span>
                                    <span className="break-words font-semibold text-white/95">
                                      {p.fullName}
                                    </span>
                                    {nickname && (
                                      <span className="text-xs text-white/45">
                                        ({nickname})
                                      </span>
                                    )}
                                    {p.gender && (
                                      <span className="text-[11px] text-white/50">
                                        {RACE_GENDER_LABEL[p.gender] ?? p.gender}
                                      </span>
                                    )}
                                    {p.needsPhotographer && (
                                      <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-amber-200">
                                        <Camera size={10} aria-hidden /> 攝影
                                      </span>
                                    )}
                                    {p.personEntryCount > 1 && (
                                      <span className="text-[11px] text-white/45">
                                        {p.personEntryCount}項
                                      </span>
                                    )}
                                    {alertStatus && (
                                      <span className="text-[11px] text-amber-200/80">
                                        · {alertStatus}
                                      </span>
                                    )}
                                  </div>

                                  <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-4 text-xs text-white/55">
                                    <span className="inline-flex select-all items-center gap-1 tabular-nums">
                                      <Phone
                                        size={10}
                                        aria-hidden
                                        className="shrink-0"
                                      />
                                      {p.phone}
                                    </span>
                                    {p.teammateNames && (
                                      <span className="break-words text-white/75">
                                        隊友：{p.teammateNames}
                                      </span>
                                    )}
                                    {p.memberNote && (
                                      <span className="break-words text-white/45">
                                        備註：{p.memberNote}
                                      </span>
                                    )}
                                  </div>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

/** 只在異常／待處理付款狀態時顯示提醒字，避免每列都堆滿「待確認」「免付款」標籤 */
function importantStatusLabel(
  status: string,
  paymentStatus: string
): string | null {
  const parts: string[] = [];
  if (status === "needs_info") {
    parts.push(RACE_REG_STATUS_META.needs_info.label);
  }
  if (paymentStatus === "pending" || paymentStatus === "rejected") {
    parts.push(RACE_PAYMENT_STATUS_LABEL[paymentStatus] ?? paymentStatus);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

function StatTile({
  icon,
  label,
  value,
  sub,
  accent = false,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub: string;
  accent?: boolean;
}) {
  return (
    <div
      className={`rounded-xl border px-3 py-2.5 ${
        accent
          ? "border-amber-500/40 bg-amber-500/[0.08]"
          : "border-ink-line bg-ink-soft"
      }`}
    >
      <div className="flex items-center gap-1 text-[11px] text-white/60">
        {icon}
        <span className="truncate">{label}</span>
      </div>
      <div className="mt-1 flex items-baseline gap-1.5">
        <span className="text-xl font-black leading-none tabular-nums text-white">
          {value}
        </span>
        <span className="truncate text-[11px] text-white/50">{sub}</span>
      </div>
    </div>
  );
}

function TabPill({
  active,
  onClick,
  label,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`inline-flex min-h-10 items-center rounded-lg border px-3 text-xs font-semibold transition ${
        active
          ? "border-vital bg-vital text-white"
          : "border-white/15 bg-ink-soft text-white/75 hover:border-white/35 hover:text-white"
      }`}
    >
      {label}
    </button>
  );
}

function matchesText(
  needle: string,
  values: Array<string | null | undefined>
): boolean {
  return values.some(
    (v) => typeof v === "string" && v.toLowerCase().includes(needle)
  );
}
