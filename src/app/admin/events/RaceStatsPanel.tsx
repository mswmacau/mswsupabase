"use client";

import { useMemo, useState } from "react";
import {
  Camera,
  Download,
  Flag,
  Layers,
  Phone,
  Search,
  Users,
  X,
} from "lucide-react";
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
type PhotoMode = "entries" | "people";

/**
 * 賽事報名與攝影服務詳細統計面板（零 CSV 即可直接看完整姓名明細）
 *
 * 共用於：
 *   1. /admin 今日工作台（一進後台立刻看到，免層層點選）
 *   2. /admin/events?tab=races 賽事卡片展開區
 *
 * 統計口徑：
 *   · 排除 status='cancelled'（與 race_summary / race_category_summary 一致）
 *   · 一個人報名多項賽事時，各組別與攝影服務「按參賽項目」皆允許重複列出，
 *     同時在頂部數字卡並列「項次（含重疊）」與「人數（去重）」。
 */
export function RaceStatsPanel({
  race,
  compact = false,
}: {
  race: AdminRace;
  compact?: boolean;
}) {
  const [viewTab, setViewTab] = useState<ViewTab>("all");
  const [photoMode, setPhotoMode] = useState<PhotoMode>("entries");
  const [showEmptyCategories, setShowEmptyCategories] = useState(false);
  const [query, setQuery] = useState("");

  const breakdown = useMemo(() => buildRaceBreakdown(race), [race]);
  const needle = query.trim().toLowerCase();

  const filteredPhotoItems = useMemo(() => {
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

  const filteredPhotoPeople = useMemo(() => {
    if (!needle) return breakdown.photographerPeopleList;
    return breakdown.photographerPeopleList.filter((person) =>
      matchesText(needle, [
        person.full_name,
        person.display_name,
        person.phone,
        person.member_note,
        ...person.entries.flatMap((e) => [e.category_name, e.teammate_names]),
      ])
    );
  }, [breakdown.photographerPeopleList, needle]);

  const emptyCategoryCount = useMemo(
    () =>
      breakdown.dayGroups.reduce(
        (sum, d) => sum + d.categories.filter((c) => c.participants.length === 0).length,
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
              photographerCount: matchedParticipants.filter((p) => p.needsPhotographer).length,
              _catHit: catHit,
            };
          })
          .filter((cat) => {
            if (needle) {
              const catHit = "_catHit" in cat && Boolean(cat._catHit);
              return cat.participants.length > 0 || (catHit && showEmptyCategories);
            }
            return showEmptyCategories || cat.participants.length > 0;
          });

        return {
          ...dayGroup,
          categories,
          totalEntries: categories.reduce((s, c) => s + c.participants.length, 0),
          photographerEntries: categories.reduce((s, c) => s + c.photographerCount, 0),
        };
      })
      .filter((dayGroup) => dayGroup.categories.length > 0);
  }, [breakdown.dayGroups, needle, showEmptyCategories]);

  const showPhotoSection = viewTab === "all" || viewTab === "photographer";
  const showCategorySection = viewTab === "all" || viewTab === "categories";

  return (
    <div
      data-race-stats-panel={race.id}
      className={compact ? "space-y-4" : "space-y-5"}
    >
      {/* ===== 1. 頂部統計指標（並列去重人數與多項重疊項次） ===== */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        <StatTile
          icon={<Users size={15} className="text-blue-300" aria-hidden />}
          label="報名人數（去重）"
          value={`${breakdown.uniquePeople}`}
          unit="人"
          hint="不含已拒絕／取消"
        />
        <StatTile
          icon={<Flag size={15} className="text-emerald-300" aria-hidden />}
          label="賽事報名總項次（含重疊）"
          value={`${breakdown.totalEntries}`}
          unit="項"
          hint="同人報多組會分別計入"
        />
        <StatTile
          icon={<Camera size={15} className="text-amber-300" aria-hidden />}
          label="攝影收費服務（含重疊）"
          value={breakdown.photographerSupported ? `${breakdown.photographerEntries}` : "—"}
          unit={breakdown.photographerSupported ? "項" : ""}
          accent={breakdown.photographerSupported && breakdown.photographerEntries > 0}
          hint={
            breakdown.photographerSupported
              ? `共 ${breakdown.photographerPeople} 位參賽者 · 同人多項重複計入`
              : "尚未套用 migration-20261221a"
          }
        />
      </div>

      {/* ===== 2. 檢視切換 + 即時搜尋 ===== */}
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
        <div
          role="group"
          aria-label="名單檢視切換"
          className="flex flex-wrap items-center gap-1.5"
        >
          <TabPill
            active={viewTab === "all"}
            onClick={() => setViewTab("all")}
            label="全部同時看"
          />
          <TabPill
            active={viewTab === "photographer"}
            onClick={() => setViewTab("photographer")}
            label={`攝影服務名單（${
              breakdown.photographerSupported ? `${breakdown.photographerEntries} 項` : "—"
            }）`}
          />
          <TabPill
            active={viewTab === "categories"}
            onClick={() => setViewTab("categories")}
            label={`各賽事組別名單（${breakdown.totalEntries} 項）`}
          />
        </div>

        <div className="relative w-full lg:w-72">
          <Search
            size={14}
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-white/40"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜尋姓名、隊友、電話或組別…"
            aria-label="搜尋報名姓名、隊友、電話或組別"
            className="min-h-11 w-full rounded-lg border border-white/15 bg-ink pl-9 pr-9 text-xs text-white placeholder:text-white/40 focus:border-cobalt focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="清除搜尋"
              className="absolute top-1/2 right-1.5 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-white/55 hover:bg-white/10 hover:text-white"
            >
              <X size={14} aria-hidden />
            </button>
          )}
        </div>
      </div>

      {/* ===== 3. 攝影收費服務詳細名單（免匯出 CSV 直接看） ===== */}
      {showPhotoSection && (
        <section
          data-race-photographer-section
          className="rounded-xl border border-amber-500/30 bg-amber-500/[0.04] p-3.5 sm:p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-2.5">
            <div className="min-w-0">
              <h4 className="flex flex-wrap items-center gap-2 text-sm font-bold text-amber-100">
                <Camera size={15} className="shrink-0 text-amber-300" aria-hidden />
                <span>需要攝影收費服務名單</span>
                {breakdown.photographerSupported && (
                  <span className="rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-xs font-semibold tabular-nums text-amber-200">
                    {breakdown.photographerEntries} 項（{breakdown.photographerPeople} 人）
                  </span>
                )}
              </h4>
              <p className="mt-1 text-xs leading-relaxed text-white/60">
                直接顯示完整姓名與參賽組別，無需輸出 CSV。同一個人報名多項賽事（如男子單人＋四人接力）時，會按參賽項目重複列出。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {breakdown.photographerSupported && breakdown.photographerEntries > 0 && (
                <div
                  role="group"
                  aria-label="攝影名單呈現方式"
                  className="inline-flex rounded-lg border border-white/15 bg-ink/80 p-0.5 text-[11px]"
                >
                  <button
                    type="button"
                    onClick={() => setPhotoMode("entries")}
                    className={`min-h-9 rounded-md px-2.5 font-semibold transition ${
                      photoMode === "entries"
                        ? "bg-amber-500/25 text-amber-100"
                        : "text-white/60 hover:text-white"
                    }`}
                  >
                    按項目逐筆（含重疊）
                  </button>
                  <button
                    type="button"
                    onClick={() => setPhotoMode("people")}
                    className={`min-h-9 rounded-md px-2.5 font-semibold transition ${
                      photoMode === "people"
                        ? "bg-amber-500/25 text-amber-100"
                        : "text-white/60 hover:text-white"
                    }`}
                  >
                    按人彙整（去重）
                  </button>
                </div>
              )}

              <a
                href={`/api/admin/races/${race.id}/registrations/export?type=photographer`}
                download
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-white/20 bg-ink/60 px-3 text-xs font-semibold text-white/80 transition hover:border-white/40 hover:text-white"
              >
                <Download size={13} aria-hidden /> 攝影名單 CSV
              </a>
            </div>
          </div>

          {!breakdown.photographerSupported ? (
            <p className="mt-3 rounded-lg border border-dashed border-amber-500/30 px-3 py-4 text-xs text-amber-200/80">
              攝影服務欄位尚未啟用（請先執行 migration-20261221a-race-extras.sql）。
            </p>
          ) : photoMode === "entries" ? (
            filteredPhotoItems.length === 0 ? (
              <p className="mt-3 rounded-lg border border-dashed border-white/15 px-3 py-5 text-center text-xs text-white/55">
                {needle
                  ? `找不到符合「${query.trim()}」的攝影服務報名。`
                  : "目前尚無參賽者勾選攝影收費服務。"}
              </p>
            ) : (
              <ul className="mt-3 space-y-2">
                {filteredPhotoItems.map((item, idx) => {
                  const statusMeta = RACE_REG_STATUS_META[item.status] ?? {
                    label: item.status,
                    cls: "border-white/20 bg-white/5 text-white/70",
                  };
                  const nickname = extraDisplayName(item.fullName, item.displayName);
                  return (
                    <li
                      key={item.key}
                      data-photo-entry-row
                      className="rounded-lg border border-white/10 bg-ink/80 px-3 py-2.5"
                    >
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="inline-flex h-5 min-w-5 items-center justify-center rounded bg-amber-500/20 px-1.5 text-[11px] font-bold tabular-nums text-amber-200">
                          {idx + 1}
                        </span>
                        <span className="break-words text-sm font-bold text-white">
                          {item.fullName}
                        </span>
                        {nickname && (
                          <span className="text-xs text-white/55">（會員名：{nickname}）</span>
                        )}
                        {item.gender && (
                          <span className="rounded border border-white/15 px-1.5 py-0.5 text-[11px] text-white/65">
                            {RACE_GENDER_LABEL[item.gender] ?? item.gender}
                          </span>
                        )}
                        <span className="rounded-full border border-cobalt/40 bg-cobalt/15 px-2.5 py-0.5 text-xs font-semibold text-blue-100">
                          {item.day ? `${raceDayLabel(item.day)} · ` : ""}
                          {item.categoryName}
                        </span>
                        {item.personEntryCount > 1 && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-200">
                            <Layers size={11} aria-hidden />
                            同人多項（第 {item.personEntryIndex}/{item.personEntryCount} 項）
                          </span>
                        )}
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${statusMeta.cls}`}
                        >
                          {statusMeta.label}
                        </span>
                        <span className="rounded-full border border-white/15 px-2 py-0.5 text-[11px] text-white/60">
                          {RACE_PAYMENT_STATUS_LABEL[item.paymentStatus] ?? item.paymentStatus}
                        </span>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-white/65">
                        <a
                          href={`tel:${item.phone}`}
                          className="inline-flex items-center gap-1 text-white/75 underline-offset-2 hover:underline"
                        >
                          <Phone size={11} aria-hidden className="shrink-0" />
                          {item.phone}
                        </a>
                        {item.teammateNames && (
                          <span className="break-words text-white/75">
                            隊友：{item.teammateNames}
                          </span>
                        )}
                        {item.memberNote && (
                          <span className="break-words text-white/55">
                            備註：{item.memberNote}
                          </span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )
          ) : filteredPhotoPeople.length === 0 ? (
            <p className="mt-3 rounded-lg border border-dashed border-white/15 px-3 py-5 text-center text-xs text-white/55">
              {needle
                ? `找不到符合「${query.trim()}」的攝影服務報名。`
                : "目前尚無參賽者勾選攝影收費服務。"}
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {filteredPhotoPeople.map((person, idx) => {
                const statusMeta = RACE_REG_STATUS_META[person.status] ?? {
                  label: person.status,
                  cls: "border-white/20 bg-white/5 text-white/70",
                };
                const nickname = extraDisplayName(person.full_name, person.display_name);
                return (
                  <li
                    key={person.id}
                    className="rounded-lg border border-white/10 bg-ink/80 px-3 py-2.5"
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="inline-flex h-5 min-w-5 items-center justify-center rounded bg-amber-500/20 px-1.5 text-[11px] font-bold tabular-nums text-amber-200">
                        {idx + 1}
                      </span>
                      <span className="break-words text-sm font-bold text-white">
                        {person.full_name}
                      </span>
                      {nickname && (
                        <span className="text-xs text-white/55">（會員名：{nickname}）</span>
                      )}
                      {person.gender && (
                        <span className="rounded border border-white/15 px-1.5 py-0.5 text-[11px] text-white/65">
                          {RACE_GENDER_LABEL[person.gender] ?? person.gender}
                        </span>
                      )}
                      <span className="rounded-full border border-amber-400/35 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-200">
                        共 {person.entries.length} 項賽事
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${statusMeta.cls}`}
                      >
                        {statusMeta.label}
                      </span>
                      <a
                        href={`tel:${person.phone}`}
                        className="inline-flex items-center gap-1 text-xs text-white/70 underline-offset-2 hover:underline"
                      >
                        <Phone size={11} aria-hidden className="shrink-0" />
                        {person.phone}
                      </a>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs">
                      {person.entries.length === 0 ? (
                        <span className="text-white/45">（未選組別）</span>
                      ) : (
                        person.entries.map((entry) => (
                          <span
                            key={entry.id}
                            className="rounded-md border border-white/15 bg-white/[0.04] px-2 py-0.5 text-white/80"
                          >
                            {entry.day ? `${raceDayLabel(entry.day)} · ` : ""}
                            {entry.category_name ?? "（組別已刪除）"}
                            {entry.teammate_names ? `（隊友：${entry.teammate_names}）` : ""}
                          </span>
                        ))
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* ===== 4. 各日各賽事組別報名名單（詳細姓名，同人多項分別列出） ===== */}
      {showCategorySection && (
        <section
          data-race-categories-section
          className="rounded-xl border border-ink-line bg-ink-soft/70 p-3.5 sm:p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0">
              <h4 className="flex flex-wrap items-center gap-2 text-sm font-bold text-white">
                <Flag size={15} className="shrink-0 text-emerald-300" aria-hidden />
                <span>各賽事組別報名名單</span>
                <span className="rounded-full border border-white/15 bg-white/5 px-2 py-0.5 text-xs font-semibold tabular-nums text-white/75">
                  {breakdown.totalEntries} 項次（{breakdown.uniquePeople} 人）
                </span>
              </h4>
              <p className="mt-1 text-xs leading-relaxed text-white/55">
                按比賽日期與賽事組別列出所有參賽者詳細姓名與隊友；同一人報多組會分別出現在各組中。
              </p>
            </div>

            {emptyCategoryCount > 0 && (
              <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border border-white/15 bg-ink/60 px-3 text-xs text-white/75">
                <input
                  type="checkbox"
                  checked={showEmptyCategories}
                  onChange={(e) => setShowEmptyCategories(e.target.checked)}
                  className="h-4 w-4 accent-[var(--color-vital)]"
                />
                顯示 0 人組別（{emptyCategoryCount} 組）
              </label>
            )}
          </div>

          {filteredDayGroups.length === 0 ? (
            <p className="mt-3 rounded-lg border border-dashed border-white/15 px-3 py-6 text-center text-xs text-white/55">
              {needle
                ? `找不到符合「${query.trim()}」的組別或參賽者。`
                : breakdown.uniquePeople === 0
                  ? "目前這場賽事還沒有人報名。"
                  : "目前沒有符合條件的組別（可勾選上方「顯示 0 人組別」檢視全部組別）。"}
            </p>
          ) : (
            <div className="mt-3 space-y-3">
              {filteredDayGroups.map((dayGroup) => (
                <div
                  key={dayGroup.day}
                  className="rounded-xl border border-white/10 bg-ink/70 p-3"
                >
                  <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2">
                    <span className="text-xs font-bold tracking-wide text-white/90">
                      {dayGroup.day.includes("-") ? raceDayLabel(dayGroup.day) : dayGroup.day}
                    </span>
                    <span className="text-xs tabular-nums text-white/55">
                      {dayGroup.categories.length} 組 · {dayGroup.totalEntries} 項次
                      {breakdown.photographerSupported && dayGroup.photographerEntries > 0
                        ? ` · 攝影 ${dayGroup.photographerEntries} 項`
                        : ""}
                    </span>
                  </div>

                  <div className="space-y-2.5">
                    {dayGroup.categories.map((cat) => (
                      <div
                        key={cat.categoryId}
                        data-race-category-card={cat.categoryId}
                        className="rounded-lg border border-white/10 bg-ink-soft/80 p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-bold text-white">
                            {cat.name}
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums">
                            <span className="rounded-full border border-white/15 bg-white/5 px-2 py-0.5 font-semibold text-white/85">
                              {cat.participants.length} 人次
                            </span>
                            {breakdown.photographerSupported && cat.photographerCount > 0 && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 font-semibold text-amber-200">
                                <Camera size={11} aria-hidden />
                                攝影 {cat.photographerCount} 項
                              </span>
                            )}
                          </div>
                        </div>

                        {cat.participants.length === 0 ? (
                          <p className="mt-2 text-xs text-white/40">尚無人報名</p>
                        ) : (
                          <ul className="mt-2 divide-y divide-white/[0.07]">
                            {cat.participants.map((p, idx) => {
                              const statusMeta = RACE_REG_STATUS_META[p.status] ?? {
                                label: p.status,
                                cls: "border-white/20 bg-white/5 text-white/70",
                              };
                              const nickname = extraDisplayName(p.fullName, p.displayName);
                              return (
                                <li
                                  key={p.entryId}
                                  className="py-2 first:pt-1 last:pb-0"
                                >
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                    <span className="text-xs font-semibold tabular-nums text-white/40">
                                      {idx + 1}.
                                    </span>
                                    <span className="break-words text-sm font-semibold text-white/95">
                                      {p.fullName}
                                    </span>
                                    {nickname && (
                                      <span className="text-xs text-white/55">
                                        （會員名：{nickname}）
                                      </span>
                                    )}
                                    {p.gender && (
                                      <span className="rounded border border-white/15 px-1.5 py-0.5 text-[11px] text-white/60">
                                        {RACE_GENDER_LABEL[p.gender] ?? p.gender}
                                      </span>
                                    )}
                                    {p.needsPhotographer && (
                                      <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/45 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-200">
                                        <Camera size={11} aria-hidden />
                                        需攝影
                                      </span>
                                    )}
                                    {p.personEntryCount > 1 && (
                                      <span className="rounded-full border border-white/15 bg-white/5 px-2 py-0.5 text-[11px] text-white/65">
                                        共報 {p.personEntryCount} 項
                                      </span>
                                    )}
                                    <span
                                      className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${statusMeta.cls}`}
                                    >
                                      {statusMeta.label}
                                    </span>
                                    <span className="rounded-full border border-white/15 px-2 py-0.5 text-[11px] text-white/55">
                                      {RACE_PAYMENT_STATUS_LABEL[p.paymentStatus] ??
                                        p.paymentStatus}
                                    </span>
                                  </div>

                                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 pl-5 text-xs text-white/60">
                                    <a
                                      href={`tel:${p.phone}`}
                                      className="inline-flex items-center gap-1 text-white/70 underline-offset-2 hover:underline"
                                    >
                                      <Phone size={11} aria-hidden className="shrink-0" />
                                      {p.phone}
                                    </a>
                                    {p.teammateNames && (
                                      <span className="break-words text-white/75">
                                        隊友：{p.teammateNames}
                                      </span>
                                    )}
                                    {p.memberNote && (
                                      <span className="break-words text-white/50">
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

function StatTile({
  icon,
  label,
  value,
  unit,
  hint,
  accent = false,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  unit: string;
  hint: string;
  accent?: boolean;
}) {
  return (
    <div
      className={`rounded-xl border px-3.5 py-3 ${
        accent
          ? "border-amber-500/40 bg-amber-500/[0.08]"
          : "border-ink-line bg-ink-soft"
      }`}
    >
      <div className="flex items-center gap-1.5 text-xs text-white/65">
        {icon}
        <span className="truncate">{label}</span>
      </div>
      <div className="mt-1.5 text-2xl font-black leading-none tabular-nums text-white">
        {value}
        {unit && (
          <span className="ml-1 text-xs font-semibold text-white/60">{unit}</span>
        )}
      </div>
      <p className="mt-1.5 text-[11px] leading-snug text-white/50">{hint}</p>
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
      className={`inline-flex min-h-11 items-center rounded-lg border px-3 text-xs font-semibold transition ${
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
  return values.some((v) => typeof v === "string" && v.toLowerCase().includes(needle));
}
