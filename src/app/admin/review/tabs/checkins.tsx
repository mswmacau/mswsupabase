import Link from "next/link";
import { getPendingCheckins } from "@/lib/queries";
import { CheckinCard } from "../../_components/CheckinCard";
import { getPointRules } from "@/lib/queries";

/**
 * /admin/review?tab=checkins — 待審核中心的「簽到」分頁（Server Component）
 *
 * 重用：卡片 `CheckinCard`（與 /admin/checkins 同一支），動作
 * `CheckinReviewActions` → `/api/admin/review-checkin`（+簽到分＋活動出席分，值讀 DB）。
 * 沒有新邏輯。
 *
 * 2026-12-11：站主回報「按完確認紀錄就消失、看不到名單」。
 * 本頁只列 pending 是正確的（待審核中心），但必須給一個去處：
 * 右上角加「報名名單」連結到 /admin/schedule/roster（三種狀態都保留、可匯出 CSV）。
 */
export default async function CheckinsTab() {
  const [items, rules] = await Promise.all([getPendingCheckins(), getPointRules()]);

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="min-w-0 flex-1 text-sm leading-relaxed text-white/70">
          確認後會員獲得簽到 {rules.checkinPoints} 分＋活動出席 {rules.eventBonus} 分（合共 {rules.checkinPoints + rules.eventBonus} 分），駁回則不發分。
        </p>
        <div className="flex shrink-0 items-baseline gap-3">
          <Link
            href="/admin/schedule/roster"
            className="text-xs font-semibold text-blue-200 transition hover:text-blue-100"
          >
            報名名單（含已確認）→
          </Link>
          <p className="text-xs text-white/60">待確認 {items.length} 筆</p>
        </div>
      </div>

      {items.length ? (
        <div className="space-y-3">
          {items.map((c) => (
            <CheckinCard key={c.id} checkin={c} />
          ))}
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-white/15 px-4 py-14 text-center">
          <p className="text-sm font-semibold text-white/75">目前沒有待確認的簽到</p>
          <p className="mt-1 text-xs text-white/50">
            會員在班表報名並現場簽到後，會出現在這裡。
          </p>
          <p className="mt-3 text-xs text-white/55">
            已確認過的報名不會消失——
            <Link
              href="/admin/schedule/roster"
              className="font-semibold text-blue-200 underline decoration-white/25 underline-offset-2 hover:text-blue-100"
            >
              到「班表 → 報名名單」
            </Link>
            查看全部（可匯出 CSV）。
          </p>
        </div>
      )}
    </div>
  );
}
