import Link from "next/link";
import { getAdminAccess } from "@/app/admin/_components/adminAccess";
import { AdminDeniedCard } from "@/app/admin/_components/AdminDeniedCard";
import { MODULE_LABELS, canView } from "@/components/adminModules";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "數據分析・活動與 HYROX" };
export const dynamic = "force-dynamic";

/**
 * /admin/analytics/detail — 活動名單分析 ＋ HYROX 完賽明細
 *
 * 為什麼另開一頁而不是塞進 AnalyticsDashboard：
 *   那支元件已 1200+ 行，站主明言「公開後會升級數據分析頁」，
 *   先以獨立頁承載新區塊，升級時再把區塊搬進主儀表板，避免現在就動大手術。
 *
 * 資料來源（migration-20261202-analytics-roster-hyrox.sql）：
 *   analytics_event_roster(p_limit)  → 每場活動的人數／來源／付款分佈
 *   analytics_hyrox_detail(p_months) → 提交→核准漏斗、類別分佈、按月趨勢
 *
 * 兩支 RPC 未貼時會回錯誤 → 本頁顯示「尚未啟用」提示，不會 500。
 */

type RosterRow = {
  event_id: string;
  title: string;
  event_date: string | null;
  fee_cents: number | null;
  total: number;
  via_event: number;
  via_session: number;
  both: number;
  paid: number;
  pending_payment: number;
  waived: number;
  no_payment: number;
  session_approved: number;
};

type HyroxDetail = {
  months: number;
  totals: {
    submitted: number;
    approved: number;
    pending: number;
    rejected: number;
    approval_rate: number | null;
    with_athlete_name: number;
    with_splits: number;
    with_extra_metrics: number;
  };
  by_division: { code: string; label: string; count: number; approved: number }[];
  by_month: { month: string; submitted: number; approved: number }[];
};

function isMissingRpcError(
  err: { code?: string; message?: string } | null | undefined
): boolean {
  if (!err) return false;
  if (err.code === "PGRST202" || err.code === "42883") return true;
  const msg = (err.message ?? "").toLowerCase();
  return msg.includes("could not find the function") || msg.includes("does not exist");
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isHyroxDetail(data: unknown): data is HyroxDetail {
  if (!isObject(data)) return false;
  const totals = data.totals;
  if (!isObject(totals)) return false;
  return (
    typeof totals.submitted === "number" &&
    typeof totals.approved === "number" &&
    typeof totals.pending === "number" &&
    typeof totals.rejected === "number" &&
    Array.isArray(data.by_division) &&
    Array.isArray(data.by_month)
  );
}

function pct(part: number, total: number): string {
  if (!total) return "—";
  return `${Math.round((part / total) * 100)}%`;
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="border border-white/10 bg-white/[0.02] px-4 py-3">
      <div className="text-xs text-white/45">{label}</div>
      <div className="mt-1 text-xl font-bold text-white">{value}</div>
      {hint && <div className="mt-0.5 text-[11px] text-white/40">{hint}</div>}
    </div>
  );
}

export default async function AnalyticsDetailPage() {
  const access = await getAdminAccess();
  if (!canView(access, "analytics")) {
    return <AdminDeniedCard moduleLabel={MODULE_LABELS.analytics} />;
  }

  const supabase = await createClient();
  if (!supabase) {
    return (
      <div className="min-w-0 space-y-6">
        <h2 className="text-2xl font-bold">活動與 HYROX 明細</h2>
        <p className="text-sm text-white/60">資料庫未設定，無法讀取分析資料。</p>
      </div>
    );
  }

  const [rosterRes, hyroxRes] = await Promise.all([
    supabase.rpc("analytics_event_roster", { p_limit: 20 }),
    supabase.rpc("analytics_hyrox_detail", { p_months: 12 }),
  ]);

  const roster =
    !rosterRes.error && Array.isArray(rosterRes.data)
      ? (rosterRes.data as RosterRow[])
      : null;
  const rosterMissing = isMissingRpcError(rosterRes.error);

  const hyrox =
    !hyroxRes.error && isHyroxDetail(hyroxRes.data)
      ? hyroxRes.data
      : null;
  const hyroxMissing = isMissingRpcError(hyroxRes.error);

  return (
    <div className="min-w-0 space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold">活動與 HYROX 明細</h2>
          <p className="mt-1 text-sm text-white/55">
            活動報名／班表報名合併後的人數與付款分佈；HYROX 提交到核准的漏斗。
          </p>
        </div>
        <Link
          href="/admin/analytics"
          className="text-sm text-white/60 underline underline-offset-4 hover:text-white"
        >
          返回數據分析
        </Link>
      </div>

      {/* ── 活動名單 ── */}
      <section className="space-y-3">
        <h3 className="text-lg font-bold text-white">活動名單</h3>
        {roster === null ? (
          rosterMissing ? (
            <p className="border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
              <code>analytics_event_roster</code> 尚未啟用：請先執行
              <code className="mx-1">supabase/migration-20261202-analytics-roster-hyrox.sql</code>
            </p>
          ) : (
            <p className="border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
              活動名單暫時讀不到，請稍後重試或聯絡技術人員。
            </p>
          )
        ) : roster.length === 0 ? (
          <p className="text-sm text-white/50">目前沒有可統計的活動。</p>
        ) : (
          <div className="overflow-x-auto border border-white/10">
            <table className="w-full min-w-[860px] text-sm">
              <thead className="bg-white/[0.04] text-left text-xs text-white/50">
                <tr>
                  <th className="px-4 py-3 font-medium">活動</th>
                  <th className="px-4 py-3 font-medium">日期</th>
                  <th className="px-4 py-3 font-medium">報名</th>
                  <th className="px-4 py-3 font-medium">活動／班表</th>
                  <th className="px-4 py-3 font-medium">已付款</th>
                  <th className="px-4 py-3 font-medium">待付款</th>
                  <th className="px-4 py-3 font-medium">無付款紀錄</th>
                  <th className="px-4 py-3 font-medium">簽到核准</th>
                </tr>
              </thead>
              <tbody>
                {roster.map((r) => (
                  <tr key={r.event_id} className="border-t border-white/10">
                    <td className="px-4 py-3 font-semibold text-white">{r.title}</td>
                    <td className="px-4 py-3 text-white/55">{r.event_date ?? "—"}</td>
                    <td className="px-4 py-3 text-white">{r.total}</td>
                    <td className="px-4 py-3 text-white/60">
                      {r.via_event}／{r.via_session}
                      {r.both > 0 && (
                        <span className="ml-1 text-[11px] text-white/35">（兩者 {r.both}）</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-emerald-300">
                      {r.paid}
                      <span className="ml-1 text-[11px] text-white/35">
                        {pct(r.paid, r.total)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-amber-300">{r.pending_payment}</td>
                    <td className="px-4 py-3 text-white/45">{r.no_payment}</td>
                    <td className="px-4 py-3 text-white/60">{r.session_approved}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* ── HYROX 明細 ── */}
      <section className="space-y-4">
        <h3 className="text-lg font-bold text-white">HYROX 完賽明細（近 12 個月）</h3>
        {hyrox === null ? (
          hyroxMissing ? (
            <p className="border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
              <code>analytics_hyrox_detail</code> 尚未啟用：請先執行
              <code className="mx-1">supabase/migration-20261202-analytics-roster-hyrox.sql</code>
            </p>
          ) : (
            <p className="border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
              HYROX 完賽明細暫時讀不到，請稍後重試或聯絡技術人員。
            </p>
          )
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Stat label="提交總數" value={String(hyrox.totals.submitted)} />
              <Stat
                label="已核准"
                value={String(hyrox.totals.approved)}
                hint={`核准率 ${hyrox.totals.approval_rate == null ? "—" : `${Math.round(hyrox.totals.approval_rate * 100)}%`}（未計待審）`}
              />
              <Stat label="待審核" value={String(hyrox.totals.pending)} />
              <Stat label="已駁回" value={String(hyrox.totals.rejected)} />
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <Stat
                label="有填運動員姓名"
                value={`${hyrox.totals.with_athlete_name}`}
                hint={pct(hyrox.totals.with_athlete_name, hyrox.totals.submitted)}
              />
              <Stat
                label="有分段時間"
                value={`${hyrox.totals.with_splits}`}
                hint={pct(hyrox.totals.with_splits, hyrox.totals.submitted)}
              />
              <Stat
                label="有名次／配速"
                value={`${hyrox.totals.with_extra_metrics}`}
                hint={pct(hyrox.totals.with_extra_metrics, hyrox.totals.submitted)}
              />
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <div className="overflow-x-auto border border-white/10">
                <table className="w-full text-sm">
                  <caption className="bg-white/[0.04] px-4 py-2 text-left text-xs text-white/50">
                    類別分佈
                  </caption>
                  <thead className="text-left text-xs text-white/40">
                    <tr>
                      <th className="px-4 py-2 font-medium">類別</th>
                      <th className="px-4 py-2 font-medium">提交</th>
                      <th className="px-4 py-2 font-medium">核准</th>
                    </tr>
                  </thead>
                  <tbody>
                    {hyrox.by_division.map((d) => (
                      <tr key={d.code} className="border-t border-white/10">
                        <td className="px-4 py-2 text-white/75">{d.label}</td>
                        <td className="px-4 py-2 text-white">{d.count}</td>
                        <td className="px-4 py-2 text-white/60">{d.approved}</td>
                      </tr>
                    ))}
                    {hyrox.by_division.length === 0 && (
                      <tr>
                        <td colSpan={3} className="px-4 py-6 text-center text-white/40">
                          期間內沒有成績
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="overflow-x-auto border border-white/10">
                <table className="w-full text-sm">
                  <caption className="bg-white/[0.04] px-4 py-2 text-left text-xs text-white/50">
                    按月趨勢
                  </caption>
                  <thead className="text-left text-xs text-white/40">
                    <tr>
                      <th className="px-4 py-2 font-medium">月份</th>
                      <th className="px-4 py-2 font-medium">提交</th>
                      <th className="px-4 py-2 font-medium">核准</th>
                    </tr>
                  </thead>
                  <tbody>
                    {hyrox.by_month.map((m) => (
                      <tr key={m.month} className="border-t border-white/10">
                        <td className="px-4 py-2 text-white/75">{m.month}</td>
                        <td className="px-4 py-2 text-white">{m.submitted}</td>
                        <td className="px-4 py-2 text-white/60">{m.approved}</td>
                      </tr>
                    ))}
                    {hyrox.by_month.length === 0 && (
                      <tr>
                        <td colSpan={3} className="px-4 py-6 text-center text-white/40">
                          期間內沒有成績
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
