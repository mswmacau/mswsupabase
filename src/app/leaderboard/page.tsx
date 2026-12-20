import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import {
  getCachedAllTimeLeaderboard,
  getCachedMonthlyLeaderboard,
  getPointRules,
  getSitePages,
} from "@/lib/queries";
import { addMonths, currentMonth, formatKm, monthLabel, recentMonths } from "@/lib/utils";
import { LeaderboardSearch } from "@/components/fx/LeaderboardSearch";

export const dynamic = "force-dynamic";

/**
 * 「每月累積跑步排行榜」→ { lead: "每月累積", keyword: "跑步", tail: "排行榜" }；
 * 標題無「跑步」二字回 null（後台可自由改文案，無「跑步」時整句一行顯示，不破版）。
 */
function splitTitle(
  title: string
): { lead: string; keyword: string; tail: string } | null {
  const i = title.indexOf("跑步");
  if (i < 0) return null;
  return { lead: title.slice(0, i), keyword: "跑步", tail: title.slice(i + 2) };
}

export async function generateMetadata(): Promise<Metadata> {
  const pages = await getSitePages();
  return { title: pages.leaderboard.page_title };
}

export default async function LeaderboardPage({
  searchParams,
}: {
  searchParams: Promise<{ m?: string | string[] }>;
}) {
  const { m } = await searchParams;
  const rawMonth = Array.isArray(m) ? m[0] : m;
  const monthMatch =
    typeof rawMonth === "string"
      ? /^(\d{4})-(0[1-9]|1[0-2])$/.exec(rawMonth)
      : null;
  const monthYear = monthMatch ? Number(monthMatch[1]) : 0;
  const month =
    monthMatch && monthYear >= 2024 && monthYear <= 2100
      ? rawMonth!
      : currentMonth();

  // F-L3：上個月榜單重用同一個 getCachedMonthlyLeaderboard（60 秒 cache），
  // 只係傳唔同嘅 YYYY-MM，唔加新 query function、唔改 DB。
  const prevMonth = addMonths(month, -1);

  const [monthly, allTime, prevMonthly, pages, pointRules] = await Promise.all([
    getCachedMonthlyLeaderboard(month, 50),
    getCachedAllTimeLeaderboard(500),
    getCachedMonthlyLeaderboard(prevMonth, 50),
    getSitePages(),
    // ISSUE-16 殘留：月度目標改讀 DB，不再用寫死的 RULES.MONTHLY_GOAL_KM
    getPointRules(),
  ]);
  const t = pages.leaderboard;
  const titleParts = splitTitle(t.page_title);

  /** public_code → 上月名次（1 起）；public_code 是 md5 前 8 碼，不是會員 UUID */
  const prevRanks: Record<string, number> = {};
  prevMonthly.forEach((r, i) => {
    prevRanks[r.public_code] = i + 1;
  });

  const months = recentMonths(6);
  const topAllTime = allTime.length ? Number(allTime[0].total_km) : 0;

  return (
    <>
      {/* ================= HERO：巨型數字主導 ================= */}
      <section className="relative overflow-hidden border-b border-ink-line">
        <div
          className="pointer-events-none absolute -right-[16%] -top-[40%] h-[640px] w-[640px] rounded-full blur-[135px]"
          style={{
            background:
              "radial-gradient(circle, color-mix(in srgb, var(--color-cobalt) 78%, transparent), transparent 66%)",
            opacity: 0.45,
          }}
        />
        <div className="clip-notch pointer-events-none absolute -bottom-14 -left-24 h-64 w-64 bg-vital/10" />

        <div className="grid-lines absolute inset-0" />
        <div className="noise-overlay" />

        <div className="container-msw relative z-10">
          <div className="relative pb-6 pt-20 md:pb-10 md:pt-36 lg:pb-10">
            <div className="lg:pl-14">
              <span className="eyebrow">Leaderboard</span>

              {/* 2026-11 站主要求：hero 右欄「榜首大數字」整塊刪除——榜首在下方
                  榜單第一列就有，這裡是重複，還把榜單推到要下拉才看到。
                  原本在標題下方的說明改為桌面與標題同列（手機仍在標題下方），
                  文字未改。 */}
              <div className="mt-6 grid gap-6 md:gap-10 lg:grid-cols-12 lg:items-end lg:gap-8">
                <h1 className="display-xl lg:col-span-7 lg:-ml-[3vw] lg:w-[112%]">
                  {titleParts ? (
                    <>
                      {titleParts.lead && (
                        <span className="block text-white">{titleParts.lead}</span>
                      )}
                      <span className="block text-white">
                        <mark className="run-mark">{titleParts.keyword}</mark>
                        {titleParts.tail}
                      </span>
                    </>
                  ) : (
                    <span className="block text-white">{t.page_title}</span>
                  )}
                  <span aria-hidden="true" className="hero-en">
                    MONTHLY RUNNING RANKINGS
                  </span>
                </h1>

                <p className="text-base leading-relaxed text-white/70 lg:col-span-5">
                  每月重新起算：只計當月經後台確認的跑步里程。累積總榜則是會員歷來累積的總里程與積分，兩張榜分開排名。
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* 大數字三聯 */}
        <div className="relative z-10 border-t border-white/10">
          <div className="container-msw">
            <div className="grid grid-cols-3 divide-x divide-white/10">
              {[
                {
                  value: String(monthly.length).padStart(2, "0"),
                  unit: "Runners",
                  label: "本月上榜人數",
                  accent: false,
                },
                {
                  value: formatKm(topAllTime),
                  unit: "km",
                  label: "總榜榜首里程",
                  accent: false,
                },
                {
                  value: String(pointRules.monthlyGoalKm),
                  unit: "km / Month",
                  label: "月度達標目標",
                  accent: true,
                },
              ].map((f) => (
                <div key={f.label} className="py-4 pl-3 pr-2 first:pl-0 md:py-8 sm:px-8 sm:first:pl-0">
                  <div className="flex flex-wrap items-start gap-x-2 gap-y-0.5">
                    <span
                      className={`stat-figure text-3xl leading-none sm:text-5xl md:text-6xl ${
                        f.accent ? "text-vital-bright" : "text-white"
                      }`}
                    >
                      {f.value}
                    </span>
                    <span className="text-accent-blue mt-1 text-[11px] font-semibold uppercase tracking-[0.22em] sm:mt-2">
                      {f.unit}
                    </span>
                  </div>
                  <div className="mt-2 text-[11px] font-semibold uppercase tracking-[0.22em] text-white/55 md:mt-4">
                    {f.label}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ============ 月份切換（sticky）+ 搜尋會員 + 月度榜 + 累積總榜 ============
           F-L1 / F-L2 / F-L3 全部喺 LeaderboardSearch 入面（client component，照樣 SSR，
           關掉 JS 榜單內容仍然出得到） */}
      <LeaderboardSearch
        months={months}
        activeMonth={month}
        monthLabel={monthLabel(month)}
        monthly={monthly}
        allTime={allTime}
        goalKm={pointRules.monthlyGoalKm}
        prevRanks={prevRanks}
        prevAvailable={prevMonthly.length > 0}
      />

      {/* ============ 收尾：巨型宣言 ============ */}
      <section className="relative overflow-hidden">
        <div
          className="pointer-events-none absolute -bottom-64 -right-20 h-[560px] w-[560px] rounded-full blur-[130px]"
          style={{
            background:
              "radial-gradient(circle, var(--color-vital), transparent 68%)",
            opacity: 0.14,
          }}
        />
        <span
          aria-hidden
          className="display-hero text-outline pointer-events-none absolute -bottom-8 left-[-4%] select-none opacity-40"
        >
          MSW
        </span>
        <div className="container-msw section-pad relative">
          <div className="grid gap-10 lg:grid-cols-12 lg:items-end">
            <div className="lg:col-span-7">
              <h2 className="mt-6 text-4xl font-black leading-[0.98] tracking-[-0.03em] sm:text-5xl lg:text-6xl">
                下一個名字，換你上板
              </h2>
              <p className="mt-6 max-w-xl text-base leading-relaxed text-white/70">
                每月累積 {pointRules.monthlyGoalKm} 公里、每週固定訓練，積分與里程都看得見。
              </p>
              {/* ISSUE-38：榜單會排除管理員與測試帳號，公開頁要講清楚，否則會員對不上名單 */}
              <p className="mt-3 max-w-xl text-xs leading-relaxed text-white/45">
                榜單只計正式會員，管理員與測試帳號不列入排名。
              </p>
            </div>
            <div className="flex flex-col items-start gap-4 lg:col-span-5 lg:pl-10">
              <Link href="/run" className="btn-base btn-vital btn-slab">
                上傳跑步紀錄 <ArrowRight size={17} />
              </Link>
              <Link href="/training" className="btn-base btn-ghost btn-slab">
                報名訓練場次
              </Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
