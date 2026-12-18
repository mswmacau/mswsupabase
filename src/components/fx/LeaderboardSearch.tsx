"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  CalendarDays,
  ChevronDown,
  Medal,
  Search,
  Trophy,
} from "lucide-react";
import type { LeaderRow } from "@/lib/types";
import { formatKm } from "@/lib/utils";

/** 名次以「原始榜單」為準：搜尋過濾唔會重新排名，只係篩走唔啱嘅行 */
interface RankedRow {
  row: LeaderRow;
  rank: number;
}

interface Props {
  /** 月份切換器嘅月份（YYYY-MM，由新到舊） */
  months: string[];
  activeMonth: string;
  /** 已 format 好嘅月份標題（例如 "2026 年 9 月"） */
  monthLabel: string;
  monthly: LeaderRow[];
  allTime: LeaderRow[];
  goalKm: number;
  /** 上月名次對照表：public_code → 名次（1 起）。上月無資料時傳空物件 */
  prevRanks: Record<string, number | undefined>;
  /** 上月係咪有資料：false 時全部顯示「–」，唔好判成 NEW */
  prevAvailable: boolean;
}

/**
 * P1-A：把顯示名稱壓成 4 碼 base36。
 * 只為 DOM id／React key 而生，**不參與任何查詢**、不代表任何會員身分。
 * 必須是純函式（唔可以用 Math.random / Date），否則 SSR 與 CSR 會算出唔同值，
 * React 會報 hydration mismatch。
 */
function nameHash(name: string): string {
  let h = 5381;
  for (let i = 0; i < name.length; i += 1) {
    h = ((h * 33) ^ name.charCodeAt(i)) >>> 0;
  }
  return h.toString(36).slice(-4);
}

/**
 * P1-A：產生穩定的 DOM id。
 * 由「排名序號 + 顯示名稱摘要」組成，**完全不含任何會員識別碼**。
 * 改動前這裡是「`alltime-detail-` + 會員 UUID」——
 * 等於把會員的 auth UUID 寫進 HTML，任何匿名訪客都能撈。
 */
function rowDomId(
  prefix: "rank-detail" | "alltime-detail",
  rank: number,
  name: string
): string {
  return `${prefix}-${rank}-${nameHash(name)}`;
}

/**
 * F-L3：算排名變化。
 * - 上月完全無資料 → "none"（顯示 –）
 * - 上月有資料但搵唔到呢個人 → "new"（顯示 NEW）
 * - 名次一樣 → "same"（顯示 –）
 * - 其餘 → delta（上月名次 - 今月名次，正數 = 上升）
 *
 * 第一參數是排行榜的公開代號 public_code（md5 前 8 碼），不是 auth UUID。
 */
function rankChange(
  publicCode: string,
  rank: number,
  prevAvailable: boolean,
  prevRanks: Record<string, number | undefined>
): number | "none" | "same" | "new" {
  if (!prevAvailable) return "none";
  const prev = prevRanks[publicCode];
  if (prev === undefined) return "new";
  const delta = prev - rank;
  return delta === 0 ? "same" : delta;
}

/**
 * 排行榜互動區：月份 sticky 列 + 搜尋會員（F-L1）+ 月度榜 + 累積總榜。
 * 全部係 client component，但仍然會 SSR，所以關掉 JS 內容照出。
 */
export function LeaderboardSearch({
  months,
  activeMonth,
  monthLabel,
  monthly,
  allTime,
  goalKm,
  prevRanks,
  prevAvailable,
}: Props) {
  const [query, setQuery] = useState("");
  const searchId = useId();
  const q = query.trim().toLowerCase();

  /* 390 寬時月份 chips 要橫向捲動才放得下 6 個月，
   * 捲動起點在 1 月會令當前月份藏在畫面外——掛載／換月時把作用中的 chip 置中。
   * 只改水平捲動量，不用 scrollIntoView（會連頁面一起捲）。 */
  const chipWrapRef = useRef<HTMLDivElement>(null);
  const activeChipRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    const wrap = chipWrapRef.current;
    const chip = activeChipRef.current;
    if (!wrap || !chip) return;
    wrap.scrollLeft = chip.offsetLeft - (wrap.clientWidth - chip.offsetWidth) / 2;
  }, [activeMonth]);

  const monthlyRanked = useMemo<RankedRow[]>(
    () => monthly.map((row, i) => ({ row, rank: i + 1 })),
    [monthly]
  );
  const allTimeRanked = useMemo<RankedRow[]>(
    () => allTime.map((row, i) => ({ row, rank: i + 1 })),
    [allTime]
  );

  const filteredMonthly = q
    ? monthlyRanked.filter((r) => r.row.name.toLowerCase().includes(q))
    : monthlyRanked;
  const filteredAllTime = q
    ? allTimeRanked.filter((r) => r.row.name.toLowerCase().includes(q))
    : allTimeRanked;

  const [podium1, podium2, podium3, ...rest] = filteredMonthly;

  return (
    <>
      {/* ============ 月份切換 + 搜尋（sticky 層疊） ============ */}
      <div className="sticky top-16 z-30 border-b border-white/10 glass md:top-20">
        <div className="container-msw flex items-center gap-2 py-0.5 md:gap-4 md:py-3">
          <span className="hidden shrink-0 items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.22em] text-white/50 sm:flex">
            <CalendarDays size={14} />
            月份
          </span>
          {/* 手機：chips 自己捲（保留搜尋框留在畫面上）；桌面：不捲，靠搜尋框的 ml-auto 靠右 */}
          <div
            ref={chipWrapRef}
            className="flex min-w-0 flex-1 gap-2 overflow-x-auto md:flex-none md:overflow-visible"
          >
            {months.map((mm) => {
              const active = mm === activeMonth;
              return (
                <Link
                  key={mm}
                  href={`/leaderboard?m=${mm}`}
                  ref={active ? activeChipRef : undefined}
                  aria-current={active ? "page" : undefined}
                  className={`stat-figure inline-flex min-h-11 shrink-0 items-center px-3 text-sm transition md:px-4 ${
                    active
                      ? "slab bg-vital text-white"
                      : "text-white/60 hover:text-white"
                  }`}
                >
                  {mm.replace("-", ".")}
                </Link>
              );
            })}
          </div>

          {/* F-L1：搜尋會員（同一條 sticky bar，唔改 ?m= 邏輯） */}
          <div className="relative ml-auto shrink-0">
            <label htmlFor={searchId} className="sr-only">
              搜尋會員
            </label>
            <Search
              size={14}
              aria-hidden
              className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-white/50 sm:left-3"
            />
            <input
              id={searchId}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜尋會員"
              className="field w-28 py-2 pl-8 pr-2 text-xs min-h-11 sm:w-44 sm:pl-9 sm:pr-3 sm:text-sm lg:w-56"
            />
          </div>
        </div>
      </div>

      {/* ============ 月度里程榜：前三名 podium + ledger ============ */}
      <section className="container-msw section-pad">
        <div className="flex flex-wrap items-end justify-between gap-6 border-b border-white/10 pb-8">
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-white/55 tnum">
              Monthly · {monthLabel}
            </p>
            <h2 className="display-xl mt-1.5">
              每月累積<mark className="run-mark">跑步</mark>排行榜
            </h2>
          </div>
          <span className="text-[11px] font-semibold uppercase tracking-[0.22em] text-white/45">
            目標 {goalKm} km
          </span>
        </div>

        {monthly.length ? (
          <>
            {/* 無搜尋結果：只出提示，podium 唔會出現 */}
            {!filteredMonthly.length ? (
              <NoResult />
            ) : (
              <>
                {/* 前三名：金銀銅頒獎台（#1 居中、台階最高） */}
                <LeaderPodium
                  rows={[podium1, podium2, podium3].filter((r): r is RankedRow =>
                    Boolean(r)
                  )}
                  goalKm={goalKm}
                  prevAvailable={prevAvailable}
                  prevRanks={prevRanks}
                />

                {/* 第 4 名之後：節奏式 ledger 排版 */}
                {rest.length > 0 && (
                  <div className="mt-12 overflow-x-auto">
                    <table className="ledger min-w-[600px]">
                      <thead>
                        <tr>
                          <th className="w-24">名次</th>
                          <th>會員</th>
                          <th className="w-40">達標進度</th>
                          <th className="w-32 text-right">里程</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rest.map((r) => (
                          <RankRow
                            key={rowDomId("rank-detail", r.rank, r.row.name)}
                            row={r.row}
                            rank={r.rank}
                            goalKm={goalKm}
                            change={rankChange(
                              r.row.public_code,
                              r.rank,
                              prevAvailable,
                              prevRanks
                            )}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </>
        ) : (
          <div className="mt-10 border-y border-white/10 px-6 py-16 text-center">
            <Medal size={30} className="mx-auto text-white/40" />
            <p className="mt-4 text-sm text-white/70">
              本月尚無已確認紀錄，成為第一位上榜者！
            </p>
            <Link href="/run" className="btn-base btn-vital btn-slab mt-6">
              上傳跑步紀錄 <ArrowRight size={17} />
            </Link>
          </div>
        )}
      </section>

      {/* ============ 累積總榜：透明層次，與月度榜區分 ============ */}
      <section className="relative border-y border-ink-line bg-ink-soft">
        <div className="noise-overlay" />
        <div className="container-msw section-pad relative">
          <div className="flex flex-wrap items-end justify-between gap-6 border-b border-white/10 pb-8">
            <div>
              <h2 className="display-xl mt-5">累積總榜</h2>
            </div>
            <span className="text-[11px] font-semibold uppercase tracking-[0.22em] text-white/45">
              總里程 / 積分
            </span>
          </div>

          {allTime.length ? (
            filteredAllTime.length ? (
              <>
                {/* 前三名：同一套金銀銅頒獎台（總榜沒有進度條與升降標記） */}
                <LeaderPodium rows={filteredAllTime.slice(0, 3)} />
                {filteredAllTime.length > 3 && (
                  <div className="stagger mt-12 grid gap-px sm:grid-cols-2">
                    {filteredAllTime.slice(3).map((r) => (
                      <AllTimeRow
                        key={rowDomId("alltime-detail", r.rank, r.row.name)}
                        row={r.row}
                        rank={r.rank}
                      />
                    ))}
                  </div>
                )}
              </>
            ) : (
              <NoResult />
            )
          ) : (
            <div className="mt-10 border-y border-white/10 px-6 py-16 text-center text-sm text-white/70">
              尚無資料。
            </div>
          )}
        </div>
      </section>
    </>
  );
}

/** 空結果提示（Brief F-L1：顯示「搵唔到會員」） */
function NoResult() {
  return (
    <div className="mt-10 border-y border-white/10 px-6 py-14 text-center">
      <Search size={26} className="mx-auto text-white/40" />
      <p className="mt-4 text-sm text-white/70">搵唔到會員</p>
    </div>
  );
}

/** F-L3：排名升降標記 */
function ChangeMark({ change }: { change: number | "none" | "same" | "new" }) {
  if (change === "new") {
    return (
      <span className="stat-figure inline-flex items-center border border-vital/50 bg-vital/15 px-2 py-0.5 text-[10px] uppercase tracking-[0.16em] text-vital-bright">
        NEW
      </span>
    );
  }

  if (change === "none" || change === "same") {
    return (
      <span className="inline-flex min-w-[1.5rem] justify-center text-[11px] text-white/40">
        <span aria-hidden>–</span>
        <span className="sr-only">
          {change === "none" ? "上月無排名資料" : "排名無變化"}
        </span>
      </span>
    );
  }

  const up = change > 0;
  return (
    <span
      className={`stat-figure inline-flex min-w-[1.5rem] items-center justify-center gap-0.5 text-[11px] ${
        up ? "text-emerald-300" : "text-red-300"
      }`}
    >
      <span aria-hidden>{up ? "↑" : "↓"}</span>
      {Math.abs(change)}
      <span className="sr-only">
        {up ? `上升 ${Math.abs(change)} 名` : `下降 ${Math.abs(change)} 名`}
      </span>
    </span>
  );
}

/** F-L2：只用現有欄位 runs / points / total_km */
function RowDetail({
  row,
  id,
  open,
}: {
  row: LeaderRow;
  id: string;
  open: boolean;
}) {
  const items = [
    { label: "提交", value: String(row.runs), unit: "次" },
    { label: "積分", value: String(row.points), unit: "" },
    { label: "里程", value: formatKm(row.total_km), unit: "km" },
  ];

  return (
    <div
      id={id}
      // 收起時用 max-height 0 + overflow hidden 做 transition；內容照樣喺 DOM 入面
      className={`overflow-hidden transition-[max-height] duration-300 ${
        open ? "max-h-40" : "max-h-0"
      }`}
    >
      <dl className="grid grid-cols-3 gap-4 border-l-2 border-vital px-4 pb-5 pt-3 sm:max-w-xs">
        {items.map((it) => (
          <div key={it.label}>
            <dt className="text-[10px] font-semibold uppercase tracking-[0.22em] text-white/45">
              {it.label}
            </dt>
            <dd className="mt-1 flex items-baseline gap-1">
              <span className="stat-figure text-xl text-white">
                {it.value}
              </span>
              {it.unit && (
                <span className="text-accent-blue text-[10px] font-semibold uppercase tracking-[0.22em]">
                  {it.unit}
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * 前三名：金銀銅頒獎台（站主要求「頭三位用金銀銅色、更醒目更大的台階」）。
 *
 * 版面
 *  · 三欄不換行，第 1 名居中（DOM 順序仍是 1→2→3，用 order 只調視覺，讀屏照名次唸）
 *  · 台階高：桌面 96／76／64，手機 86／68／58
 *  · 名次數字：桌面 56／44／36px，手機等比縮小（390 三欄各約 110px，56px 會擠爆）
 *  · 顏色一律用 globals.css 的 --color-gold／silver／bronze，不寫死 hex
 *
 * 內容沿用原本 PodiumCard 的欄位（顯示名、里程、積分、次數、升降、進度），
 * 沒有新增任何文字；`goalKm` 不傳（總榜）時就不顯示進度條。
 */
const PODIUM_META = {
  1: {
    color: "var(--color-gold)",
    block: "h-[86px] md:h-[96px]",
    num: "text-[34px] md:text-[56px]",
    order: "order-2",
  },
  2: {
    color: "var(--color-silver)",
    block: "h-[68px] md:h-[76px]",
    num: "text-[28px] md:text-[44px]",
    order: "order-1",
  },
  3: {
    color: "var(--color-bronze)",
    block: "h-[58px] md:h-[64px]",
    num: "text-[24px] md:text-[36px]",
    order: "order-3",
  },
} as const;

function LeaderPodium({
  rows,
  goalKm,
  prevAvailable,
  prevRanks,
}: {
  rows: RankedRow[];
  /** 有傳才顯示達標進度（月榜）；總榜不傳 */
  goalKm?: number;
  prevAvailable?: boolean;
  prevRanks?: Record<string, number | undefined>;
}) {
  if (!rows.length) return null;
  const ordered = [...rows].sort((a, b) => a.rank - b.rank);

  /*
   * 不足 3 筆時置中，不留空位：
   *   1 人 → 單欄置中（不到半屏寬，不會變成貼左的孤兒卡）
   *   2 人 → 兩欄置中（第 2 名在左、第 1 名在右，與頒獎台慣例一致）
   *   3 人 → 三欄，第 1 名居中（order 只調視覺，DOM 仍是 1→2→3）
   */
  const count = ordered.length;
  const gridClass =
    count >= 3
      ? "grid-cols-3"
      : count === 2
        ? "mx-auto max-w-md grid-cols-2"
        : "mx-auto max-w-[240px] grid-cols-1";

  return (
    <div className={`stagger mt-12 grid items-end gap-3 md:gap-5 ${gridClass}`}>
      {ordered.map((r) => {
        const meta = PODIUM_META[(r.rank as 1 | 2 | 3) ?? 1] ?? PODIUM_META[3];
        const pct =
          goalKm && goalKm > 0
            ? Math.min(100, (r.row.total_km / goalKm) * 100)
            : null;
        const showChange =
          typeof prevAvailable === "boolean" && prevRanks !== undefined;

        return (
          <article
            key={rowDomId("rank-detail", r.rank, r.row.name)}
            className={`flex min-w-0 flex-col ${meta.order}`}
          >
            <div className="min-w-0 text-center">
              {showChange && (
                <div className="mb-2 flex justify-center">
                  <ChangeMark
                    change={rankChange(
                      r.row.public_code,
                      r.rank,
                      prevAvailable as boolean,
                      prevRanks as Record<string, number | undefined>
                    )}
                  />
                </div>
              )}

              <h3 className="truncate text-sm font-black tracking-tight md:text-lg">
                {r.row.name}
              </h3>

              <div className="mt-1 flex items-baseline justify-center gap-1">
                <span className="stat-figure text-2xl leading-none md:text-4xl">
                  {formatKm(r.row.total_km)}
                </span>
                <span className="text-accent-blue text-[9px] font-semibold uppercase tracking-[0.18em] md:text-[10px]">
                  km
                </span>
              </div>

              <div className="mt-1 text-[9px] font-semibold uppercase tracking-[0.14em] text-white/50 md:text-[10px]">
                {r.row.runs} 次提交 · {r.row.points} 積分
              </div>

              {pct !== null && (
                <div className="mt-2">
                  <div className="meter">
                    <div className="meter-fill" style={{ width: `${pct}%` }} />
                  </div>
                  <div className="mt-1 flex justify-between text-[9px] font-semibold uppercase tracking-[0.14em] text-white/45">
                    <span>進度</span>
                    <span className="tnum">{Math.round(pct)}%</span>
                  </div>
                </div>
              )}
            </div>

            {/* 台階 */}
            <div
              className={`mt-3 flex ${meta.block} items-center justify-center border-x border-t`}
              style={{
                borderColor: `color-mix(in srgb, ${meta.color} 75%, transparent)`,
                background: `linear-gradient(180deg, color-mix(in srgb, ${meta.color} 42%, transparent), rgba(255,255,255,0.03))`,
              }}
            >
              <span
                className={`rank-figure leading-none ${meta.num}`}
                style={{ color: meta.color }}
              >
                {String(r.rank).padStart(2, "0")}
              </span>
            </div>
          </article>
        );
      })}
    </div>
  );
}

/** 第 4 名之後：ledger 行（F-L2：可展開明細） */
function RankRow({
  row,
  rank,
  goalKm,
  change,
}: {
  row: LeaderRow;
  rank: number;
  goalKm: number;
  change: number | "none" | "same" | "new";
}) {
  const [open, setOpen] = useState(false);
  const detailId = rowDomId("rank-detail", rank, row.name);
  const pct = goalKm > 0 ? Math.min(100, (row.total_km / goalKm) * 100) : 0;

  return (
    <>
      <tr className="row-em">
        <td>
          <span className="rank-figure text-2xl text-white/30">
            {String(rank).padStart(2, "0")}
          </span>
        </td>
        <td className="min-w-0">
          <div className="flex items-center gap-3">
            <button
              type="button"
              aria-expanded={open}
              aria-controls={detailId}
              onClick={() => setOpen((v) => !v)}
              className="flex min-w-0 flex-1 items-center gap-3 text-left"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{row.name}</span>
                <span className="mt-0.5 block text-[11px] font-semibold uppercase tracking-[0.16em] text-white/45">
                  {row.runs} 次提交 · {row.points} 積分
                </span>
              </span>
              <ChevronDown
                size={16}
                aria-hidden
                className={`flex-none text-white/50 transition-transform duration-300 ${
                  open ? "-rotate-180" : ""
                }`}
              />
            </button>
            <span className="flex-none">
              <ChangeMark change={change} />
            </span>
          </div>
        </td>
        <td>
          <div className="meter max-w-[150px]">
            <div className="meter-fill" style={{ width: `${pct}%` }} />
          </div>
          <div className="tnum mt-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-white/45">
            {Math.round(pct)}%
          </div>
        </td>
        <td className="text-right">
          <span className="stat-figure text-xl text-white">
            {formatKm(row.total_km)}
          </span>
          <span className="text-accent-blue ml-1 text-[11px] font-semibold uppercase tracking-[0.22em]">
            km
          </span>
        </td>
      </tr>
      <tr>
        <td colSpan={4} className="p-0">
          <RowDetail row={row} id={detailId} open={open} />
        </td>
      </tr>
    </>
  );
}

/** 累積總榜行（F-L2：可展開明細） */
function AllTimeRow({ row, rank }: { row: LeaderRow; rank: number }) {
  const [open, setOpen] = useState(false);
  const detailId = rowDomId("alltime-detail", rank, row.name);

  return (
    <div className="group row-em flex flex-col border-b border-white/10 py-5 pr-4 transition-colors duration-500 hover:bg-white/[0.03]">
      <div className="flex items-center gap-5">
        <span className="rank-figure w-14 shrink-0 text-4xl text-white/25 md:text-5xl">
          {String(rank).padStart(2, "0")}
        </span>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={detailId}
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">{row.name}</span>
            <span className="mt-1 block text-[11px] font-semibold uppercase tracking-[0.18em] text-white/50">
              {row.runs} 次提交 · {row.points} 積分
            </span>
          </span>
          <ChevronDown
            size={16}
            aria-hidden
            className={`flex-none text-white/50 transition-transform duration-300 ${
              open ? "-rotate-180" : ""
            }`}
          />
        </button>
        <div className="shrink-0 text-right">
          <div className="stat-figure text-2xl text-white md:text-3xl">
            {formatKm(row.total_km)}
          </div>
          <div className="text-accent-blue text-[11px] font-semibold uppercase tracking-[0.22em]">
            km
          </div>
        </div>
      </div>
      <RowDetail row={row} id={detailId} open={open} />
    </div>
  );
}
