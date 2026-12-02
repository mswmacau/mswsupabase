/**
 * src/components/hyrox/StationBoard.tsx — 8 站站榜的榜體（server component）
 *
 * 為什麼獨立成一支（而不是寫在 page.tsx 裡）：
 *   ① Next 的 page 檔只准預設匯出，榜體要能被「版面量測用的臨時頁」單獨渲染
 *      就必須是獨立模組（2026-11-29 工單 §七-1 要求站榜有／無資料都要截圖）；
 *   ② 站榜的呈現規則（兩列式斷點、金銀銅、空狀態）日後可能被別的頁面重用。
 *
 * 資料來自 public.hyrox_station_leaderboard（rank 已由 DB 的 dense_rank
 * 分區 (station_code, division_code) 算好），這裡只負責呈現：
 *   · sm 起：名次／會員／組別／該站時間／賽事日期 五欄表格
 *   · 390 / 375：縮成「名次＋會員／時間」兩列式清單（表格在窄螢幕必然溢出）
 *   · 前三名沿用頒獎台的金／銀／銅（同一組 --color-* 變數）
 *   · 無資料 → 「此站暫無資料」（工單 §五-5 凍結字串，逐字不改）
 *
 * Owner：方砚（frontend-engineer）
 */

import { Trophy } from "lucide-react";
import { formatDate } from "@/lib/utils";
import { formatStationTime } from "@/lib/hyrox-stations";
import { divisionEn } from "@/lib/hyrox-division-en";
import type { HyroxStationLeaderboardRow } from "@/lib/types";

/** 站榜前三名沿用頒獎台金／銀／銅；第 4 名起用弱色 */
function stationRankClass(rank: number): string {
  if (rank === 1) return "text-gold";
  if (rank === 2) return "text-silver";
  if (rank === 3) return "text-bronze";
  return "text-white/35";
}

export function StationBoard({
  station,
  divisionLabel,
  rows,
}: {
  station: { code: string; en: string; zh: string };
  divisionLabel: string | null;
  rows: HyroxStationLeaderboardRow[];
}) {
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--line-hairline-strong)] pb-4">
        <h2 className="min-w-0 break-words text-2xl font-black tracking-tight md:text-3xl">
          {station.en}
          <span className="ml-2 text-base font-bold text-white/45">{station.zh}</span>
        </h2>
        <span className="text-xs text-white/45">
          {divisionLabel ? `${divisionLabel} · ` : ""}共 {rows.length} 筆成績
        </span>
      </div>

      {rows.length === 0 ? (
        <div className="mt-6 card-dark border-dashed p-8 text-center">
          <Trophy size={26} className="mx-auto text-white/35" />
          <p className="mt-4 text-sm leading-relaxed text-white/70">此站暫無資料</p>
        </div>
      ) : (
        <>
          <table className="mt-4 hidden w-full table-fixed border-collapse sm:table">
            <caption className="sr-only">
              {station.en} {station.zh} 站榜
            </caption>
            <thead>
              <tr className="border-b border-[var(--line-fine)] text-left text-[11px] uppercase tracking-[0.18em] text-white/40">
                <th scope="col" className="w-14 py-2 font-bold">名次</th>
                <th scope="col" className="py-2 font-bold">會員</th>
                <th scope="col" className="w-32 py-2 font-bold">組別</th>
                <th scope="col" className="w-24 py-2 text-right font-bold">該站時間</th>
                <th scope="col" className="w-28 py-2 text-right font-bold">賽事日期</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={`${row.public_code || row.result_id}-${row.race_date}-${row.rank}`}
                  className="h-14 border-b border-[var(--color-ink-line)]"
                >
                  <td className={`tnum py-3 text-sm font-bold ${stationRankClass(row.rank)}`}>
                    {row.rank}
                  </td>
                  <td className="min-w-0 py-3 pr-3 text-sm font-bold text-white">
                    <span className="block truncate">{row.athlete_name?.trim() || row.display_name || "會員"}</span>
                  </td>
                  <td className="py-3 pr-3 text-sm text-white/60">
                    <span className="block truncate">{row.division_label}</span>
                    {divisionEn(row.division_code, row.division_label) && (
                      <span className="block truncate text-[11px] text-white/35">
                        {divisionEn(row.division_code, row.division_label)}
                      </span>
                    )}
                  </td>
                  <td className="tnum py-3 text-right text-sm font-bold text-white">
                    {formatStationTime(row.seconds)}
                  </td>
                  <td className="py-3 text-right text-sm text-white/60">
                    {formatDate(row.race_date)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <ul className="mt-4 divide-y divide-[var(--line-fine)] border-t border-[var(--line-fine)] sm:hidden">
            {rows.map((row) => (
              <li
                key={`${row.public_code || row.result_id}-${row.race_date}-${row.rank}`}
                className="min-h-[56px] border-b border-[var(--color-ink-line)] py-3"
              >
                <div className="flex items-center gap-3">
                  <span
                    className={`tnum w-6 flex-none text-right text-sm font-bold ${stationRankClass(row.rank)}`}
                  >
                    {row.rank}
                  </span>
                  <span className="min-w-0 flex-1 break-words text-sm font-bold text-white">
                    {row.athlete_name?.trim() || row.display_name || "會員"}
                  </span>
                  <span className="tnum flex-none text-sm font-bold text-white">
                    {formatStationTime(row.seconds)}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between gap-3 pl-9 text-xs text-white/45">
                  <span className="min-w-0 truncate">
                    {row.division_label}
                    {divisionEn(row.division_code, row.division_label) && (
                      <span className="ml-1.5 text-white/35">
                        {divisionEn(row.division_code, row.division_label)}
                      </span>
                    )}
                  </span>
                  <span className="flex-none">{formatDate(row.race_date)}</span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
