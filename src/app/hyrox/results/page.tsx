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
import { Clock3, LogIn, Medal, Trophy } from "lucide-react";
import { getCurrentProfile } from "@/lib/supabase/server";
import {
  getHyroxDivisions,
  getHyroxResultsBoard,
  getHyroxStationLeaderboard,
  getMyHyroxResults,
} from "@/lib/queries";
import { StationBoard } from "@/components/hyrox/StationBoard";
import { ChipScroller } from "@/components/hyrox/ChipScroller";
import { MyHyroxSubmissions } from "@/components/hyrox/MyHyroxSubmissions";
// 純格式化函式：必須來自非 "use client" 模組，否則 server 呼叫會拋錯
import { formatFinish } from "@/lib/hyrox-format";
import { divisionEn } from "@/lib/hyrox-division-en";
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
  searchParams: Promise<{ d?: string | string[]; s?: string | string[]; ok?: string | string[] }>;
}) {
  const params = await searchParams;
  const dParam = Array.isArray(params.d) ? params.d[0] : params.d;
  const sParam = Array.isArray(params.s) ? params.s[0] : params.s;
  const okParam = Array.isArray(params.ok) ? params.ok[0] : params.ok;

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
  const myResults = profile ? await getMyHyroxResults(profile.id) : [];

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
   *   Wave 1（2026-12-08）三個連動 bug 的修正口徑：
   *     ① 卡片筆數＝**這一站**的各組別分段筆數（stationDivisionCounts），
   *        不再用 12 組別加總的 stationAll 當分母 → 卡片上的數字點進去就看得到
   *     ② 預設視角＝該站「全部組別」（?s= 或 ?d=all&s=）——正式資料只有
   *        men_open 帶分段，沿用總完賽榜的預設組別必然「此站暫無資料」
   *     ③ 只有使用者明確帶了合法 ?d=<組別> 才鎖定該組別；?d= 不再優先於站榜自身邏輯
   */
  const stationCounts = new Map<string, number>();
  for (const row of stationAll) {
    stationCounts.set(row.station_code, (stationCounts.get(row.station_code) ?? 0) + 1);
  }

  const activeStation = HYROX_STATIONS.find((s) => s.code === sParam) ?? null;
  const stationRows = activeStation
    ? stationAll.filter((row) => row.station_code === activeStation.code)
    : [];

  /** 該站各組別的分段筆數（＝卡片筆數口徑，點進去看的就是這個數） */
  const stationDivisionCounts = new Map<string, number>();
  for (const row of stationRows) {
    stationDivisionCounts.set(
      row.division_code,
      (stationDivisionCounts.get(row.division_code) ?? 0) + 1
    );
  }

  /** 使用者明確指定的合法組別（?d=all、沒帶 ?d=、或組別不存在 → null） */
  const explicitDivision = divisions.find((x) => x.code === dParam) ?? null;
  /** 站榜視角：有合法組別才鎖定，否則全部組別 */
  const stationDivision = activeStation ? explicitDivision : null;

  /**
   * 站榜列：跨組別時必須自己重算名次。
   * DB 的 rank 是 dense_rank() 分區 (station_code, division_code)，
   * 全部組別混在一起直接沿用會出現好幾個第 1 名；這裡按 seconds 重算
   * 「同秒同名次」（1,2,2,4）。排序鍵：秒數 → 組別 → 公開代號（穩定）。
   * 回傳新物件、不改動 cache() 取回的列（同 request 內會被其它地方重用）。
   */
  const stationBoard = (() => {
    if (!activeStation) return [];
    const source = stationDivision
      ? stationRows.filter((row) => row.division_code === stationDivision.code)
      : stationRows;
    const sorted = source.slice().sort(
      (a, b) =>
        a.seconds - b.seconds ||
        a.division_label.localeCompare(b.division_label) ||
        (a.public_code || a.result_id).localeCompare(b.public_code || b.result_id)
    );
    let lastSeconds: number | null = null;
    let lastRank = 0;
    return sorted.map((row, index) => {
      if (row.seconds !== lastSeconds) {
        lastRank = index + 1;
        lastSeconds = row.seconds;
      }
      return { ...row, rank: lastRank };
    });
  })();

  /**
   * 總完賽榜連結：?d= 是有效組別才帶上；?d=all 或沒帶 → 裸網址（頁面自己挑預設組別）。
   * 站別 pill 的「再點一次取消」也共用這條。
   */
  const totalHref = explicitDivision
    ? `/hyrox/results?d=${explicitDivision.code}`
    : "/hyrox/results";

  /**
   * 切換站別：
   *   · 單項榜且已選定組別 → 保留該組別（?d=men_open&s=…）
   *   · 其餘（總完賽榜、全部組別）→ ?d=all&s=…（保證看得到排名）
   */
  const stationHref = (code: string) =>
    stationDivision
      ? `/hyrox/results?d=${stationDivision.code}&s=${code}`
      : `/hyrox/results?d=all&s=${code}`;

  /** 類別卡片的筆數口徑：單項榜用「該站」、總完賽榜用「該組別」 */
  const chipCount = (code: string) =>
    activeStation ? (stationDivisionCounts.get(code) ?? 0) : (countByDivision.get(code) ?? 0);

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

          {/* 主 CTA（2026-12-02 拆頁）：放首屏，390 也要看得到；桌機靠左同一顆 */}
          <div className="mt-6">
            <Link
              href={profile ? "/hyrox/submit" : "/login?next=/hyrox/submit"}
              className="btn-base btn-vital btn-slab inline-flex min-h-12 w-full items-center justify-center gap-2 sm:w-auto sm:px-6"
            >
              {profile ? <Clock3 size={16} /> : <LogIn size={16} />}
              {profile ? "提交完賽成績" : "登入後提交"}
            </Link>
          </div>
        </div>
      </section>

      {/* 提交成功後的既有提示（?ok=1 → 表單已導回本頁） */}
      {okParam === "1" && (
        <div className="pub-pad container-msw pt-6">
          <div
            role="status"
            className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200"
          >
            已提交，等待後台確認。
          </div>
        </div>
      )}

      {/* B-19：登入會員且有提交紀錄時顯示狀態與退回原因 */}
      {profile && myResults.length > 0 && (
        <section className="container-msw mt-6">
          <MyHyroxSubmissions initialItems={myResults} />
        </section>
      )}

      {/* ===== 統一篩選控制台（比賽類別 ＋ 總完賽榜／8 站單項榜） =====
          桌面直接展開為整齊格線（零橫向捲軸），手機則為無捲軸觸控橫滑＋左右漸層提示；
          所有選項皆為純 `<Link>`（無 JS 亦可切換）。 */}
      <section className="container-msw mt-2">
        <div className="card-dark space-y-5 p-4 md:p-5">
          {/* 1) 比賽類別（12 組別） */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-white/50">
                比賽類別
              </p>
              <span className="text-[11px] text-white/35 md:hidden">
                左右滑動切換組別
              </span>
              <span className="hidden text-[11px] text-white/35 md:inline">
                共 {divisions.length} 個組別 · 點選篩選
              </span>
            </div>

            <ChipScroller label="比賽類別" variant="divisions">
              {/* 單項榜才插入「全部組別」：這裡的筆數與下方榜體同一口徑 */}
              {activeStation && (
                <DivisionChip
                  label="全部組別"
                  en="All Divisions"
                  href={`/hyrox/results?d=all&s=${activeStation.code}`}
                  count={stationRows.length}
                  isActive={stationDivision === null}
                  ariaLabel={`全部組別，${stationRows.length} 筆分段成績`}
                />
              )}
              {divisions.map((dv) => (
                <DivisionChip
                  key={dv.code}
                  label={dv.label}
                  en={divisionEn(dv.code, dv.label)}
                  href={
                    activeStation
                      ? `/hyrox/results?d=${dv.code}&s=${activeStation.code}`
                      : `/hyrox/results?d=${dv.code}`
                  }
                  count={chipCount(dv.code)}
                  isActive={
                    activeStation
                      ? stationDivision?.code === dv.code
                      : active?.code === dv.code
                  }
                  ariaLabel={`${dv.label}，${chipCount(dv.code)} 筆${
                    activeStation ? "分段" : "已確認"
                  }成績`}
                />
              ))}
            </ChipScroller>
          </div>

          {/* 2) 總完賽榜 / 8 站單項榜 */}
          <div className="space-y-2.5 border-t border-white/10 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-white/50">
                  8 站單項榜
                </p>
                <Link
                  href={totalHref}
                  aria-current={!activeStation ? "true" : undefined}
                  className={`inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition ${
                    !activeStation
                      ? "border-vital/80 bg-vital text-white"
                      : "border-white/15 bg-white/[0.04] text-white/70 hover:border-white/35 hover:text-white"
                  }`}
                >
                  <Trophy size={12} aria-hidden />
                  總完賽榜
                </Link>
              </div>
              <span className="text-[11px] text-white/40">
                {activeStation
                  ? `目前查看：${activeStation.en} ${activeStation.zh}`
                  : "點任一站點查看單站排名"}
              </span>
            </div>

            <ChipScroller label="8 站榜" variant="stations">
              {HYROX_STATIONS.map((station) => {
                const isActive = activeStation?.code === station.code;
                const count = stationCounts.get(station.code) ?? 0;
                const idxLabel = String(station.order).padStart(2, "0");
                return (
                  <Link
                    key={station.code}
                    href={isActive ? totalHref : stationHref(station.code)}
                    aria-current={isActive ? "true" : undefined}
                    aria-label={`${station.en} ${station.zh}，${count} 筆成績`}
                    className={`hyrox-filter-pill group flex min-h-12 shrink-0 flex-col justify-between rounded-xl border px-3 py-2 text-left transition md:min-w-0 ${
                      isActive
                        ? "border-vital/80 bg-vital/15 text-white shadow-[0_8px_24px_-12px_rgba(227,0,27,0.75)]"
                        : count > 0
                          ? "border-white/12 bg-white/[0.03] text-white/85 hover:border-white/30 hover:bg-white/[0.06] hover:text-white"
                          : "border-white/[0.07] bg-white/[0.015] text-white/50 hover:border-white/20 hover:bg-white/[0.04] hover:text-white/80"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-baseline gap-1.5">
                        <span
                          aria-hidden
                          className={`tnum text-[10px] font-bold ${
                            isActive ? "text-vital-bright" : "text-white/30"
                          }`}
                        >
                          {idxLabel}
                        </span>
                        <span className="truncate text-xs font-bold tracking-tight sm:text-sm">
                          {station.en}
                        </span>
                      </span>
                      <span
                        aria-hidden
                        className={`tnum shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-bold leading-none ${
                          isActive
                            ? "bg-vital text-white"
                            : count > 0
                              ? "bg-vital/15 text-vital-bright"
                              : "bg-white/[0.06] text-white/30"
                        }`}
                      >
                        {count}
                      </span>
                    </div>
                    <span
                      className={`mt-0.5 truncate text-[11px] ${
                        isActive ? "text-white/80" : "text-white/45 group-hover:text-white/65"
                      }`}
                    >
                      {station.zh}
                    </span>
                  </Link>
                );
              })}
            </ChipScroller>
          </div>
        </div>
      </section>

      <div className="container-msw mt-8">
        {/* ===== 榜體（左 2/3） =====
            選了站別 → 站榜；否則 → 完賽榜（原本的內容一行不動） */}
        <section className="min-w-0">
          {activeStation ? (
            <StationBoard
              station={activeStation}
              divisionLabel={stationDivision?.label ?? null}
              rows={stationBoard}
              totalStationCount={stationRows.length}
              allDivisionsHref={`/hyrox/results?d=all&s=${activeStation.code}`}
            />
          ) : (
            <>
          {active && (
            <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--line-hairline-strong)] pb-4">
              <h2 className="text-2xl font-black tracking-tight md:text-3xl">
                {active.label}{" "}
                {divisionEn(active.code, active.label) && (
                  <span className="mt-0.5 block text-sm font-semibold text-white/45">
                    {divisionEn(active.code, active.label)}
                  </span>
                )}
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
              {/* 前 3 名頒獎台（B-03：手機 <640px 單欄滿寬避免裁字；sm+ 維持 3 欄金／銀／銅頒獎台） */}
              {podium.length > 0 && (
                <ul className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end">
                  {podium.map((row, i) => {
                    const s = PODIUM_STYLES[i];
                    const isFirst = i === 0;
                    return (
                      <li
                        key={row.public_code || row.id}
                        style={{ animationDelay: `${i * 60}ms` }}
                        className={`card-dark podium-in relative flex min-w-0 flex-col overflow-hidden p-4 ${s.border} ${s.order} ${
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
                        <p className="stat-figure tnum mt-2 break-words text-xl font-black text-white md:text-2xl">
                          {formatFinish(row.finish_seconds)}
                        </p>
                        <RaceShort row={row} />
                        <div className="mt-2">
                          <ExtraMetricsLine row={row} />
                        </div>
                        {/* 頒獎台階：桌面 3 欄保留高度層次；手機單欄縮小以免過度拉長 */}
                        <div
                          className={`mt-3 flex items-center justify-center h-12 sm:h-auto ${s.stageHeight} ${s.stage}`}
                        >
                          <span
                            aria-hidden
                            className={`stat-figure tnum leading-none text-2xl sm:text-[inherit] ${s.number}`}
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
                      <ExtraMetricsLine row={row} indent />
                    </li>
                  ))}
                </ol>
              )}
            </>
          )}
            </>
          )}
        </section>

      </div>

    </div>
  );
}

/**
 * 比賽類別卡片（單張 chip）。抽出來是為了讓「全部組別」卡與 12 個組別卡
 * 共用同一套樣式／aria 約定——兩邊各抄一份遲早會漂移（Wave 1 新增全部組別卡）。
 */
function DivisionChip({
  label,
  en,
  href,
  count,
  isActive,
  ariaLabel,
}: {
  label: string;
  en?: string | null;
  href: string;
  count: number;
  isActive: boolean;
  ariaLabel: string;
}) {
  return (
    <Link
      href={href}
      aria-current={isActive ? "true" : undefined}
      aria-label={ariaLabel}
      className={`hyrox-filter-pill group flex min-h-12 shrink-0 flex-col justify-between rounded-xl border px-3 py-2 text-left transition md:min-w-0 ${
        isActive
          ? "border-vital/80 bg-vital/15 text-white shadow-[0_8px_24px_-12px_rgba(227,0,27,0.75)]"
          : count > 0
            ? "border-white/12 bg-white/[0.03] text-white/85 hover:border-white/30 hover:bg-white/[0.06] hover:text-white"
            : "border-white/[0.07] bg-white/[0.015] text-white/50 hover:border-white/20 hover:bg-white/[0.04] hover:text-white/80"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-bold leading-snug">{label}</span>
        <span
          aria-hidden
          className={`tnum shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-bold leading-none ${
            isActive
              ? "bg-vital text-white"
              : count > 0
                ? "bg-vital/15 text-vital-bright"
                : "bg-white/[0.06] text-white/30"
          }`}
        >
          {count}
        </span>
      </div>
      {en && (
        <span
          className={`mt-0.5 truncate text-[10px] font-medium tracking-wide ${
            isActive ? "text-white/75" : "text-white/35 group-hover:text-white/55"
          }`}
        >
          {en}
        </span>
      )}
    </Link>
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
/**
 * ISSUE-86：排名／時間構成／配速。
 * 這些是會員自填、管理員核實的數字——**只顯示，不當排序依據**
 * （榜單排序一律用 finish_seconds，避免自填排名變成可操作的排序鍵）。
 * 沒有資料時整段不渲染，不留空行。
 */
function ExtraMetricsLine({
  row,
  indent = false,
}: {
  row: {
    extra_metrics?: Record<string, number> | null;
    age_group?: string | null;
    finish_seconds?: number | null;
  };
  indent?: boolean;
}) {
  const m = row.extra_metrics ?? {};

  /*
   * H-02（2026-12-11）：分段相加必須對得上總時間才公開。
   *
   * 實際案例：女子雙人 Pro 冠軍 finish 01:27:01，
   * 但 extra_metrics 的跑步 01:22:36 ＋ 站點 00:51:48 ＋ Roxzone 00:10:04
   * ＝ 02:24:28，相差 57 分鐘——同一張榜上自相矛盾。
   * 這些數字是會員自填、管理員核實，程式不應該替它「選一個對的」，
   * 但也不應該把對不上的分段當成事實公開。
   *
   * 規則：分段合計與 finish_seconds 相差超過 max(120 秒, 5%) → 不顯示分段，
   * 只保留排名／配速（那兩個與總時間一致）。資料修正後自動恢復顯示。
   */
  const running = Number(m.running_seconds ?? 0);
  const functional = Number(m.functional_seconds ?? 0);
  const roxzone = Number(m.roxzone_seconds ?? 0);
  const segmentSum = running + functional + roxzone;
  const finish = Number(row.finish_seconds ?? 0);
  const segmentsReconciled =
    segmentSum <= 0 ||
    finish <= 0 ||
    Math.abs(segmentSum - finish) <= Math.max(120, finish * 0.05);

  const parts: string[] = [];
  if (m.ov_rank) parts.push(`總排名 ${m.ov_rank}`);
  if (m.ag_rank) parts.push(`組別排名 ${m.ag_rank}`);
  if (m.avg_pace_seconds_per_km) {
    const s = m.avg_pace_seconds_per_km;
    parts.push(`配速 ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}/km`);
  }
  if (segmentsReconciled) {
    if (m.running_seconds) parts.push(`跑步 ${formatFinish(m.running_seconds)}`);
    if (m.functional_seconds) parts.push(`站點 ${formatFinish(m.functional_seconds)}`);
    if (m.roxzone_seconds) parts.push(`Roxzone ${formatFinish(m.roxzone_seconds)}`);
  }
  if (parts.length === 0 && !row.age_group) return null;

  return (
    <p
      className={`${
        indent ? "w-full basis-full pl-12 text-[11px] text-white/45" : "text-[11px] leading-relaxed text-white/55"
      } tnum break-words`}
    >
      {[row.age_group ? `組別 ${row.age_group}` : null, ...parts]
        .filter(Boolean)
        .join(" · ")}
    </p>
  );
}

function BoardName({
  row,
  big = false,
}: {
  row: {
    display_name: string | null;
    athlete_name?: string | null;
    team_name: string | null;
    team_size: number;
    teammates: string[];
  };
  big?: boolean;
}) {
  // B-04 & B-18：團隊組同時呈現第 1 名運動員（athlete_name）與所有隊友，且支援無隊名（team_name 選填）
  if (row.team_size > 1) {
    const lead = row.athlete_name?.trim() || row.display_name?.trim() || null;
    const members = [lead, ...row.teammates.map((n) => n.trim())].filter(
      (v, idx, arr): v is string => !!v && arr.indexOf(v) === idx
    );
    if (row.team_name?.trim()) {
      return (
        <div className="min-w-0">
          <p
            className={`min-w-0 break-words font-bold text-white ${big ? "mt-3 text-lg" : "text-sm"}`}
          >
            {row.team_name.trim()}
          </p>
          {members.length > 0 && (
            <p className="mt-0.5 min-w-0 break-words text-xs text-white/55">
              {members.join("・")}
            </p>
          )}
        </div>
      );
    }
    return (
      <p
        className={`min-w-0 break-words font-bold text-white ${big ? "mt-3 text-lg" : "text-sm"}`}
      >
        {members.join("・") || "團隊"}
      </p>
    );
  }
  return (
    <p
      className={`min-w-0 break-words font-bold text-white ${big ? "mt-3 text-lg" : "text-sm"}`}
    >
      {/*
        ISSUE-85：代人提交時要顯示真實運動員姓名，不是提交帳號。
        有 athlete_name 就用它；舊資料沒有才退回 display_name。
      */}
      {row.athlete_name?.trim() || row.display_name || "會員"}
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
