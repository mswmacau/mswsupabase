/**
 * src/app/hyrox/results/page.tsx — HYROX 完賽排行榜（F-01 / F-03）
 *
 * Server Component（§1.5-⑤：公開榜無 API）：
 *   · 類別 chips   → getHyroxDivisions()（anon＋60s 快取）
 *   · 榜體         → getHyroxResultsBoard(division)（anon＋60s 快取，只讀
 *                    hyrox_results_public 檢視——欄位白名單，無 user_id／電話／email）
 *   · 我的提交     → getMyHyroxResults(profile.id)（帶 cookie，只回本人）
 *
 * 頁面決策 §1.6（390 基準）：
 *   · chips 是 `?d=<code>` 連結（無 JS 可切換；不做成 JS tab）
 *   · 榜體不做橫向滾動表格：前 3 名大卡 ＋ 第 4 名起清單行（行高 ≥44px）
 *   · 隊伍列：隊名主文字、隊友名第二行小字（Q-2 已拍板：隊友姓名顯示）
 *   · 1440：左 2/3 榜體、右 1/3 粘性卡（我的提交＋提交 CTA）
 *
 * 降級（§1.5-⑥）：migration 未跑時三個查詢都回 [] →
 *   無 chips、榜體顯示空狀態卡（§5-8 凍結文案），絕不出 500。
 *
 * 文案：§5 凍結清單逐字（頁標題／空狀態／我的提交標題…），不得改寫。
 */

import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Clock3, LogIn, Medal, Trophy } from "lucide-react";
import { getCurrentProfile } from "@/lib/supabase/server";
import {
  getHyroxDivisions,
  getHyroxResultsBoard,
  getHyroxStationLeaderboard,
  getMyHyroxResults,
} from "@/lib/queries";
import { ResultSubmitForm } from "@/components/hyrox/ResultSubmitForm";
import { StationBoard } from "@/components/hyrox/StationBoard";
import { ChipScroller } from "@/components/hyrox/ChipScroller";
import {
  MyHyroxResults,
  type MyResultRow,
} from "@/components/hyrox/MyHyroxResults";
// 純格式化函式：必須來自非 "use client" 模組，否則 server 呼叫會拋錯
import { formatFinish } from "@/lib/hyrox-format";
import { HYROX_STATIONS } from "@/lib/hyrox-stations";
import "../../public-ui.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  // §5-1 凍結文案
  title: "HYROX 完賽排行榜",
  description:
    "按比賽類別查看會員的 HYROX 完賽成績；同類別內時間最快者在前。",
};

export default async function HyroxResultsPage({
  searchParams,
}: {
  searchParams: Promise<{ d?: string | string[]; s?: string | string[] }>;
}) {
  const params = await searchParams;
  const dParam = Array.isArray(params.d) ? params.d[0] : params.d;
  const sParam = Array.isArray(params.s) ? params.s[0] : params.s;

  const divisions = await getHyroxDivisions();

  /**
   * 一次抓「全部類別」的已核可成績（同一支查詢、同一個 cache tag
   * hyrox-results，60 秒），用途有三：
   *   1. chips 上的筆數（每類別已確認幾筆）
   *   2. 沒帶 ?d= 時，預設挑「有資料」的類別（優化 M3）
   *   3. 選定類別的榜體（直接 filter，排序已由查詢層保證）
   * 只在這裡查一次，避免「先猜類別再查該類別」造成兩次查詢。
   */
  const [profile, allRows, stationAll] = await Promise.all([
    getCurrentProfile(),
    getHyroxResultsBoard(""),
    // 8 站榜：一次取回全部站別（8 站 × 幾百列），頁面自己按 pill 篩選；
    // 檢視不存在（migration 未貼）時回 []，不會 500（工單 §三-4）
    getHyroxStationLeaderboard(""),
  ]);

  /** 每類別已核可筆數 */
  const countByDivision = new Map<string, number>();
  for (const row of allRows) {
    countByDivision.set(row.division_code, (countByDivision.get(row.division_code) ?? 0) + 1);
  }

  /**
   * 預設類別：?d= 合法就用它；否則挑**已核可成績最多**的類別
   * （並列時按 divisions 的 sort_order，divisions 本身已排序）；
   * 全部為空 → 退回第一個（維持原本行為）。
   */
  const busiest =
    divisions.length > 0
      ? divisions.reduce((best, cur) =>
          (countByDivision.get(cur.code) ?? 0) > (countByDivision.get(best.code) ?? 0)
            ? cur
            : best
        )
      : null;
  const active =
    divisions.find((x) => x.code === dParam) ?? busiest ?? divisions[0] ?? null;

  const board = active
    ? allRows.filter((row) => row.division_code === active.code)
    : [];

  /* ===== 8 站榜（2026-11-29；?s=<station>）=====
   *   · rank 在 DB 是 dense_rank() 分區 (station_code, division_code)
   *     → 榜體必須鎖定一個組別，否則同一站會出現重複名次
   *   · 沒帶 ?d= 時，挑「這一站資料最多的組別」，而不是沿用完賽榜的預設
   *     （否則常出現「此站暫無資料」而其實別的組別有成績）
   */
  const stationCounts = new Map<string, number>();
  for (const row of stationAll) {
    stationCounts.set(row.station_code, (stationCounts.get(row.station_code) ?? 0) + 1);
  }

  const activeStation = HYROX_STATIONS.find((s) => s.code === sParam) ?? null;
  const stationRows = activeStation
    ? stationAll.filter((row) => row.station_code === activeStation.code)
    : [];

  const stationDivisionCounts = new Map<string, number>();
  for (const row of stationRows) {
    stationDivisionCounts.set(
      row.division_code,
      (stationDivisionCounts.get(row.division_code) ?? 0) + 1
    );
  }
  const busiestStationDivision =
    divisions.length > 0
      ? divisions.reduce((best, cur) =>
          (stationDivisionCounts.get(cur.code) ?? 0) > (stationDivisionCounts.get(best.code) ?? 0)
            ? cur
            : best
        )
      : null;

  const stationDivision = activeStation
    ? (divisions.find((x) => x.code === dParam) ?? busiestStationDivision ?? active)
    : null;

  const stationBoard = activeStation
    ? stationRows
        .filter((row) => row.division_code === stationDivision?.code)
        .slice()
        .sort((a, b) => a.rank - b.rank || a.seconds - b.seconds)
    : [];

  /** 切換站別時保留目前的組別（?d=），沒有就交給頁面自己挑 */
  const stationHref = (code: string) => {
    const d = active?.code ?? dParam;
    return d ? `/hyrox/results?d=${d}&s=${code}` : `/hyrox/results?s=${code}`;
  };

  const mine: MyResultRow[] = profile
    ? await getMyHyroxResults(profile.id)
    : [];

  const podium = board.slice(0, 3);
  const rest = board.slice(3);

  return (
    <div className="pub-shell pb-16 pt-20 md:pb-20 md:pt-24">
      {/* ===== Hero（§5-1 凍結文案） ===== */}
      <section className="relative overflow-hidden">
        <div className="grid-lines absolute inset-0" />
        <div className="noise-overlay" />
        <div
          className="pointer-events-none absolute -right-[18%] -top-[40%] h-[520px] w-[520px] rounded-full blur-[130px]"
          style={{
            background:
              "radial-gradient(circle, color-mix(in srgb, var(--color-vital) 65%, transparent), transparent 66%)",
            opacity: 0.32,
          }}
        />

        <div className="container-msw relative z-10 pb-8 pt-8 md:pb-14 md:pt-12">
          <p className="eyebrow">HYROX Results</p>
          <h1 className="display-xl mt-6 break-words">
            <span className="block text-white">HYROX</span>
            <span className="mt-1 block text-vital-bright">完賽排行榜</span>
          </h1>
          <p className="mt-5 max-w-xl break-words text-sm leading-relaxed text-white/65 md:text-base">
            同類別內時間最快者在前；成績經後台核對截圖後才會上榜。
          </p>
        </div>
      </section>

      {/* ===== 類別 chips（橫向滑動；無 JS 也可切換的 ?d= 連結） ===== */}
      <section className="container-msw">
        {/* ChipScroller：390 上用 ?d= 直入時把當前類別捲進畫面（純增強，無 JS 不影響） */}
        <ChipScroller>
          {divisions.map((dv) => {
            const isActive = active?.code === dv.code;
            const count = countByDivision.get(dv.code) ?? 0;
            return (
              <Link
                key={dv.code}
                href={`/hyrox/results?d=${dv.code}`}
                aria-current={isActive ? "true" : undefined}
                aria-label={`${dv.label}，${count} 筆已確認成績`}
                className={`stat-figure flex min-h-11 shrink-0 items-center gap-1.5 px-4 py-2.5 text-sm transition ${
                  isActive
                    ? "slab bg-vital text-white"
                    : "text-white/60 hover:text-white"
                }`}
              >
                {dv.label}
                {/* 該類別已核可筆數（新文案格式，站主已授權「照建議」）：
                    0 筆用弱色，避免八個 chips 全部搶眼 */}
                <span
                  aria-hidden
                  className={`tnum text-xs font-bold ${
                    isActive
                      ? "text-white/80"
                      : count > 0
                        ? "text-vital-bright"
                        : "text-white/30"
                  }`}
                >
                  {count}
                </span>
              </Link>
            );
          })}
        </ChipScroller>
      </section>

      {/* ===== 8 站榜：8 個 pill（一次顯示一站；?s= 連結，無 JS 可切換） =====
          站名用 anon 可讀的白名單（src/lib/hyrox-stations.ts），不從 DB 撈，
          所以檢視還沒建時 pill 照樣在，點下去顯示「此站暫無資料」而不是空白。 */}
      <section className="container-msw mt-5">
        <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-white/40">
          8 站榜
        </p>
        <ChipScroller label="8 站榜">
          {HYROX_STATIONS.map((station) => {
            const isActive = activeStation?.code === station.code;
            const count = stationCounts.get(station.code) ?? 0;
            const offHref = stationDivision?.code
              ? `/hyrox/results?d=${stationDivision.code}`
              : "/hyrox/results";
            return (
              <Link
                key={station.code}
                href={isActive ? offHref : stationHref(station.code)}
                aria-current={isActive ? "true" : undefined}
                aria-label={`${station.en} ${station.zh}，${count} 筆成績`}
                className={`flex min-h-11 shrink-0 items-center gap-1.5 px-3 py-2.5 text-sm transition ${
                  isActive ? "slab bg-vital text-white" : "text-white/60 hover:text-white"
                }`}
              >
                <span className="font-semibold">{station.en}</span>
                <span
                  className={`text-[11px] ${isActive ? "text-white/75" : "text-white/40"}`}
                >
                  {station.zh}
                </span>
                <span
                  aria-hidden
                  className={`tnum text-xs font-bold ${
                    isActive
                      ? "text-white/80"
                      : count > 0
                        ? "text-vital-bright"
                        : "text-white/30"
                  }`}
                >
                  {count}
                </span>
              </Link>
            );
          })}
        </ChipScroller>
      </section>

      <div className="container-msw mt-8 grid gap-8 lg:grid-cols-3 lg:gap-10">
        {/* ===== 榜體（左 2/3） =====
            選了站別 → 站榜；否則 → 完賽榜（原本的內容一行不動） */}
        <section className="min-w-0 lg:col-span-2">
          {activeStation ? (
            <StationBoard
              station={activeStation}
              divisionLabel={stationDivision?.label ?? null}
              rows={stationBoard}
            />
          ) : (
            <>
          {active && (
            <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--line-hairline-strong)] pb-4">
              <h2 className="text-2xl font-black tracking-tight md:text-3xl">
                {active.label}
              </h2>
              <span className="text-xs text-white/45">
                共 {board.length} 筆已確認成績
              </span>
            </div>
          )}

          {board.length === 0 ? (
            // §5-8 凍結文案（類別未上架時 active=null，同樣走這張卡）
            <div className="mt-6 card-dark border-dashed p-8 text-center">
              <Trophy size={26} className="mx-auto text-white/35" />
              <p className="mt-4 text-sm leading-relaxed text-white/70">
                這個類別暫時沒有已確認的完賽成績。提交你的成績，經後台確認後就會上榜。
              </p>
            </div>
          ) : (
            <>
              {/* 前 3 名頒獎台（金／銀／銅；桌面第 1 名居中，台階底端對齊） */}
              {podium.length > 0 && (
                <ul className="mt-6 grid grid-cols-3 items-end gap-2 sm:gap-3">
                  {podium.map((row, i) => {
                    const s = PODIUM_STYLES[i];
                    const isFirst = i === 0;
                    return (
                      <li
                        key={row.public_code || row.id}
                        style={{ animationDelay: `${i * 60}ms` }}
                        className={`card-dark podium-in relative flex min-w-0 flex-col overflow-hidden p-2.5 sm:p-3.5 md:p-4 ${s.border} ${s.order} ${
                          isFirst
                            ? "podium-glow transition-transform duration-300 hover:scale-[1.02]"
                            : ""
                        }`}
                      >
                        {isFirst && (
                          <div
                            className={`pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r ${s.hairline}`}
                          />
                        )}
                        <p className="flex min-w-0 items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.18em] text-white/45">
                          {isFirst ? (
                            <Trophy size={12} className="text-gold" />
                          ) : (
                            <Medal size={12} />
                          )}
                          第 {i + 1} 名
                        </p>
                        <BoardName row={row} big />
                        {/* 時間字級在手機縮小：375 時三欄每格內容寬僅 ≈86px，
                            text-2xl 的 HH:MM:SS 會超出而被 overflow-hidden 裁掉 */}
                        <p className="stat-figure tnum mt-2 break-words text-base font-black text-white sm:text-xl md:text-2xl">
                          {formatFinish(row.finish_seconds)}
                        </p>
                        <RaceShort row={row} />
                        {/* 頒獎台階：下段色塊。高度固定，內容區高度由內容決定，
                            不會被台階擠掉；數字僅裝飾（名次已在上方文字） */}
                        <div
                          className={`mt-3 flex items-center justify-center ${s.stageHeight} ${s.stage}`}
                        >
                          <span
                            aria-hidden
                            className={`stat-figure tnum leading-none ${s.number}`}
                          >
                            {i + 1}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}

              {/* 第 4 名起：清單行（行高 ≥44px）；進場延遲每列 +30ms，上限 12 列 */}
              {rest.length > 0 && (
                <ol className="mt-4 divide-y divide-[var(--line-fine)] border-t border-[var(--line-fine)]">
                  {rest.map((row, i) => (
                    <li
                      key={row.public_code || row.id}
                      style={{ animationDelay: `${Math.min(i, 12) * 30}ms` }}
                      className="board-in flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 py-3"
                    >
                      <span className="rank-figure tnum w-8 flex-none text-right text-sm font-bold text-white/35">
                        {board.indexOf(row) + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <BoardName row={row} />
                      </div>
                      <span className="stat-figure tnum flex-none text-sm font-bold text-white">
                        {formatFinish(row.finish_seconds)}
                      </span>
                      <RaceShort row={row} />
                    </li>
                  ))}
                </ol>
              )}
            </>
          )}
            </>
          )}
        </section>

        {/* ===== 右 1/3：粘性卡（我的提交＋提交 CTA）；390 時順序堆疊 =====
            已登入時這裡**不再重複列出提交清單**——清單已經在下方表單旁的粘性欄
            （見 #submit 區的 lg:col-span-4）。同一頁出現兩份完全相同的清單是雜訊，
            也讓「我的完賽提交」這個標題在同一頁出現兩次。這裡只留跳轉 CTA。 */}
        <aside className="min-w-0 lg:sticky lg:top-24 lg:col-span-1 lg:self-start">
          {profile ? (
            <div className="card-dark p-6">
              {/* §5-7 凍結文案（兩條皆為既有字串） */}
              <h2 className="text-lg font-black tracking-tight">提交完賽成績</h2>
              <a
                href="#submit"
                className="btn-base btn-vital btn-slab mt-5 min-h-11 w-full"
              >
                <Clock3 size={16} /> 提交我的完賽成績 <ArrowRight size={15} />
              </a>
            </div>
          ) : (
            <div className="card-dark p-6">
              <h2 className="text-lg font-black tracking-tight">提交完賽成績</h2>
              <p className="mt-2 break-words text-sm leading-relaxed text-white/65">
                會員提交完賽截圖與成績，經後台確認後就會上榜。
              </p>
              <Link
                href="/login?next=/hyrox/results"
                className="btn-base btn-vital btn-slab mt-5 min-h-11 w-full"
              >
                <LogIn size={16} /> 登入後提交
              </Link>
            </div>
          )}
        </aside>
      </div>

      {/* ===== 提交表提交表單（頁尾全寬；已登入才渲染） ===== */}
      {profile && (
        <section id="submit" className="pub-pad container-msw scroll-mt-24">
          <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--line-hairline-strong)] pb-4">
            <h2 className="text-2xl font-black tracking-tight md:text-3xl">
              提交完賽成績
            </h2>
            <p className="text-xs text-white/50">
              上傳完賽證明截圖，經後台核對後上榜
            </p>
          </div>
          {/* 桌面 8／4：左表單、右「我的完賽提交」摘要（粘性）。
              上方三欄 grid 維持 §1.6 決策不動；頁首那張 aside 已不列清單，
              因此全頁只有這裡一份「我的完賽提交」——沒有重複內容，也沒有
              重複的 DOM id（MyHyroxResults 本身不輸出任何 id）。 */}
          <div className="mt-6 lg:grid lg:grid-cols-12 lg:gap-8">
            <div className="min-w-0 lg:col-span-8">
              <ResultSubmitForm divisions={divisions} />
            </div>
            <div className="mt-8 min-w-0 lg:col-span-4 lg:mt-0 lg:sticky lg:top-24 lg:self-start">
              <div className="card-dark p-6">
                {/* §5-7 凍結文案 */}
                <h2 className="text-lg font-black tracking-tight">我的完賽提交</h2>
                <div className="mt-4">
                  <MyHyroxResults rows={mine} />
                </div>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

/**
 * 頒獎台三階色票（索引＝名次 1／2／3）。
 * 顏色一律走 globals.css @theme 的 --color-gold / --color-silver /
 * --color-bronze，JSX 不寫 hex；`order` 讓桌面版第 1 名居中（視覺 2／1／3），
 * 手機維持 1／2／3 的閱讀順序。台階高度：手機 86／68／58、桌面 96／76／64。
 */
const PODIUM_STYLES = [
  {
    border: "border-gold/60",
    hairline: "from-gold/70 via-gold/25 to-transparent",
    stage: "bg-gradient-to-b from-gold/35 via-gold/15 to-gold/5",
    stageHeight: "h-[86px] md:h-[96px]",
    number: "text-[3.5rem] text-gold",
    order: "md:order-2",
  },
  {
    border: "border-silver/50",
    hairline: "from-silver/70 via-silver/25 to-transparent",
    stage: "bg-gradient-to-b from-silver/30 via-silver/12 to-silver/5",
    stageHeight: "h-[68px] md:h-[76px]",
    number: "text-[2.75rem] text-silver",
    order: "md:order-1",
  },
  {
    border: "border-bronze/50",
    hairline: "from-bronze/70 via-bronze/25 to-transparent",
    stage: "bg-gradient-to-b from-bronze/30 via-bronze/12 to-bronze/5",
    stageHeight: "h-[58px] md:h-[64px]",
    number: "text-[2.5rem] text-bronze",
    order: "md:order-3",
  },
] as const;

/** 榜一列的「姓名／隊伍」顯示（Q-2 拍板：隊名主文字、隊友名第二行小字） */
function BoardName({
  row,
  big = false,
}: {
  row: {
    display_name: string | null;
    team_name: string | null;
    team_size: number;
    teammates: string[];
  };
  big?: boolean;
}) {
  if (row.team_size > 1 && row.team_name) {
    return (
      <div className="min-w-0">
        <p
          className={`min-w-0 break-words font-bold text-white ${big ? "mt-4 text-lg" : "text-sm"}`}
        >
          {row.team_name}
        </p>
        {row.teammates.length > 0 && (
          <p className="mt-0.5 min-w-0 break-words text-xs text-white/55">
            {row.teammates.join("・")}
          </p>
        )}
      </div>
    );
  }
  return (
    <p
      className={`min-w-0 break-words font-bold text-white ${big ? "mt-4 text-lg" : "text-sm"}`}
    >
      {row.display_name ?? "會員"}
    </p>
  );
}

/** 每列右側小字：賽事名稱（過長 truncate＋title）＋ 日期 MM/DD（§1.6） */
function RaceShort({ row }: { row: { race_name: string; race_date: string } }) {
  const md = row.race_date.slice(5).replace("-", "/");
  return (
    <span
      className="block min-w-0 max-w-[11rem] flex-none truncate text-xs text-white/45"
      title={`${row.race_name} · ${row.race_date}`}
    >
      {row.race_name} · {md}
    </span>
  );
}
