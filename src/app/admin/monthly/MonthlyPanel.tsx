import Link from "next/link";
import { PartyPopper } from "lucide-react";
import { MonthlyIssueForm } from "./MonthlyIssueForm";
import { getMonthOverview, getQualifiedList } from "@/lib/queries";
import { getPointRules } from "@/lib/queries";
import { currentMonth, monthLabel, recentMonths } from "@/lib/utils";

/**
 * 月度達標名單與發券（Server Component）。
 *
 * IA 第二階段：`/admin/monthly` 與 `/admin/points?tab=monthly` 共用這一支，
 * 避免兩處各寫一份 `getQualifiedList` / `getMonthOverview` 與那一張里程表。
 * 內容與樣式是從 monthly/page.tsx 原封不動搬過來的。
 *
 * 月份用 `?m=YYYY-MM`（合併頁與舊頁都吃同一個參數名，
 * 所以舊書籤 `/admin/monthly?m=2026-10` 轉到新頁時月份不會掉）。
 */
export async function MonthlyPanel({ month }: { month: string }) {
  // ISSUE-02/16：月目標與月達標獎一律讀 DB，避免顯示值與實際發放值漂移
  const rules = await getPointRules();
  const [qualified, overview] = await Promise.all([
    getQualifiedList(month),
    getMonthOverview(month),
  ]);

  const months = recentMonths(6);

  return (
    <div className="space-y-8">
      <div>
        <p className="text-sm text-white/70">
          當月累積達 {rules.monthlyGoalKm} 公里（僅計已確認）的會員會出現在這裡。
          達標時系統會自動發券並 +{rules.monthlyBonus} 分（同一會員同一月份只發一次）。下方只列出達標會員與里程，沒有手動補發按鈕。
        </p>

        <div className="mt-4 flex flex-wrap gap-2">
          {months.map((mm) => (
            <Link
              key={mm}
              href={`/admin/points?tab=monthly&m=${mm}`}
              aria-current={mm === month ? "page" : undefined}
              className={`inline-flex min-h-11 items-center rounded-full border px-3.5 text-xs font-semibold transition sm:min-h-9 ${
                mm === month
                  ? "border-vital bg-vital text-white"
                  : "border-white/15 text-white/75 hover:border-white/40 hover:text-white"
              }`}
            >
              {monthLabel(mm)}
            </Link>
          ))}
        </div>
      </div>

      {qualified.length ? (
        <MonthlyIssueForm
          month={month}
          rows={qualified.map((r) => ({
            user_id: r.user_id,
            name: r.name,
            email: r.email,
            total_km: r.total_km,
            runs: r.runs,
            has_coupon: r.has_coupon,
          }))}
        />
      ) : (
        <div className="rounded-xl border border-dashed border-white/15 px-4 py-14 text-center">
          <PartyPopper size={30} className="mx-auto text-white/60" />
          <p className="mt-4 text-sm text-white/70">
            {monthLabel(month)}尚無會員達標（≥ {rules.monthlyGoalKm} km）。
          </p>
        </div>
      )}

      {/* 全部會員累積 */}
      <div>
        <h3 className="text-lg font-bold">{monthLabel(month)}全體累積里程</h3>
        <div className="mt-4 overflow-x-auto rounded-xl border border-ink-line">
          {overview.length ? (
            <table className="w-full min-w-[420px] text-sm">
              <caption className="sr-only">
                {monthLabel(month)}全體會員累積里程，共 {overview.length} 位
              </caption>
              <thead>
                <tr className="border-b border-ink-line text-left text-xs uppercase tracking-[0.14em] text-white/70">
                  <th scope="col" className="py-3 pl-4 pr-4">會員</th>
                  <th scope="col" className="py-3 pr-4">累積里程</th>
                  <th scope="col" className="py-3 pr-4">提交次數</th>
                  <th scope="col" className="py-3 pr-4">距離達標</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-line">
                {overview.map((r) => (
                  <tr key={r.user_id}>
                    <td className="py-3.5 pl-4 pr-4 font-semibold">{r.name}</td>
                    <td className="py-3.5 pr-4 font-bold text-blue-300">
                      {Number(r.total_km).toFixed(1)} km
                    </td>
                    <td className="py-3.5 pr-4 text-white/75">{r.runs}</td>
                    <td className="py-3.5 pr-4 text-white/75">
                      {Number(r.total_km) >= rules.monthlyGoalKm
                        ? "已達標"
                        : `還差 ${(rules.monthlyGoalKm - Number(r.total_km)).toFixed(1)} km`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="px-4 py-12 text-center text-sm text-white/70">
              本月尚無任何已確認紀錄。
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** 'YYYY-MM' 參數驗證：格式不對就用當月（沿用 HEAD 的規則） */
export function resolveMonth(raw: string | undefined): string {
  return raw && /^\d{4}-\d{2}$/.test(raw) ? raw : currentMonth();
}
