import { createClient } from "@/lib/supabase/server";

export interface SpotlightTaskLink {
  id: string;
  tag: string;
  title: string;
  meta?: string;
  href: string;
  tone?: "info" | "warn";
}

function macauDateOffset(daysOffset: number): string {
  const base = Date.now() + daysOffset * 86_400_000;
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Macau",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(base));
  } catch {
    return new Date(base + 8 * 3600_000).toISOString().slice(0, 10);
  }
}

function shortMd(iso: string): string {
  return iso.length >= 10 ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}` : iso;
}

/**
 * 收集 `/admin`「當期焦點」的臨時任務捷徑（全部走唯讀查詢、失敗自動降級、不改動原路徑）：
 *   1. 未來 14 天內即將舉行的已上架活動／戶外 HYROX（連回 `/admin/events` 或 `/admin/events?tab=hyrox`）
 *   2. 尚未處理的系統錯誤（> 0 才出現，連回 `/admin/errors`；清零自動消失）
 *
 * 日後有任何臨時專題或新任務需要置頂於 `/admin`，亦可直接在此新增，
 * 完成或過期後自動退場，不影響原有後台分頁與路徑。
 */
export async function getAdminSpotlightTasks({
  canViewEvents,
  canViewErrors,
}: {
  canViewEvents: boolean;
  canViewErrors: boolean;
}): Promise<SpotlightTaskLink[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  const today = macauDateOffset(0);
  const in14Days = macauDateOffset(14);

  const [eventsRes, errorsRes] = await Promise.all([
    canViewEvents
      ? supabase
          .from("events")
          .select("id, title, event_date, series")
          .eq("status", "published")
          .gte("event_date", today)
          .lte("event_date", in14Days)
          .order("event_date", { ascending: true })
          .limit(6)
      : Promise.resolve({ data: null, error: null }),
    canViewErrors
      ? supabase
          .from("error_logs")
          .select("id", { count: "exact", head: true })
          .eq("resolved", false)
      : Promise.resolve({ count: null, error: null }),
  ]);

  const items: SpotlightTaskLink[] = [];

  if (!errorsRes.error && typeof errorsRes.count === "number" && errorsRes.count > 0) {
    items.push({
      id: "unresolved-errors",
      tag: "待查",
      title: `未處理錯誤記錄（${errorsRes.count} 筆）`,
      meta: "點此前往處理",
      href: "/admin/errors",
      tone: "warn",
    });
  }

  if (!eventsRes.error && Array.isArray(eventsRes.data)) {
    const upcoming = (
      eventsRes.data as Array<{
        id: string;
        title: string;
        event_date: string;
        series: string | null;
      }>
    )
      .filter((e) => e.series !== "race")
      .slice(0, 4);

    for (const ev of upcoming) {
      const isHyrox = ev.series === "hyrox";
      items.push({
        id: `event-${ev.id}`,
        tag: isHyrox ? "近期 HYROX" : "近期活動",
        title: ev.title,
        meta: shortMd(ev.event_date),
        href: isHyrox ? "/admin/events?tab=hyrox" : "/admin/events",
        tone: "info",
      });
    }
  }

  return items;
}
