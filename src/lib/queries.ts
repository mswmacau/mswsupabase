import { cache } from "react";
import { unstable_cache } from "next/cache";
import { createClient } from "./supabase/server";
import { RULES } from "./config";
import { anonClient } from "./supabase/anon";
// 站榜檢視是否存在（migration-20261129-station-splits.sql 未貼時回空榜，不 500）
import {
  hasColumn,
  hasHyroxProofPurgedAt,
  hasHyroxPublicExtraMetrics,
  hasHyroxStationLeaderboard,
} from "./schema-probe";
import { coerceTheme, DEFAULT_THEME, type SiteTheme } from "./theme";
import { coerceSeo, DEFAULT_SEO, type SiteSeo } from "./seo";
import {
  DEFAULT_BLOCKS,
  DEFAULT_CONTACT,
  DEFAULT_CONTENT,
  DEFAULT_NAV,
  DEFAULT_PAGES,
  coerceBlocks,
  coerceContact,
  coerceContent,
  coerceNav,
  coercePages,
  type SiteBlocks,
  type SiteContact,
  type SiteContent,
  type SiteNav,
  type SitePages,
} from "./content";
import {
  draftSection,
  getDraftOverride,
  type DraftSectionKey,
} from "./draft";
import { addMonths, currentMonth, monthLabel, todayISO } from "./utils";
import { isUuid } from "./api";
import type { AdminModule, ModuleAccess } from "./admin-guard";
// 賽事月曆查詢共用 races.ts 的快取 tag（後台寫入端以同一個字串 revalidateTag）。
// races.ts 沒有反向 import queries.ts，不構成循環依賴。
import { RACES_TAG } from "./races";
import type {
  Coupon,
  Event,
  EventPhoto,
  HyroxDivision,
  HyroxEvent,
  HyroxPastEvent,
  HyroxRace,
  HyroxRegistration,
  HyroxResultBoardRow,
  HyroxStationLeaderboardRow,
  LeaderRow,
  MonthlyStat,
  MyHyroxResultRow,
  NextSessionInfo,
  PointTransaction,
  Profile,
  RunSubmission,
  ScheduleLegendItem,
  SiteStats,
  TrainingCategory,
  TrainingCheckin,
  TrainingClass,
  TrainingMonth,
  TrainingSession,
  TrainingSessionRow,
} from "./types";

const EMPTY_STATS: SiteStats = {
  members: 0,
  total_km: 0,
  total_runs: 0,
  total_sessions: 0,
};

/** 全站統計（首頁數字） */
export async function getSiteStats(): Promise<SiteStats> {
  const supabase = await createClient();
  if (!supabase) return EMPTY_STATS;

  const { data, error } = await supabase.from("site_stats").select("*").maybeSingle();
  if (error || !data) return EMPTY_STATS;

  return {
    members: Number(data.members ?? 0),
    total_km: Number(data.total_km ?? 0),
    total_runs: Number(data.total_runs ?? 0),
    total_sessions: Number(data.total_sessions ?? 0),
  };
}

/** 即將到來的訓練場次 */
export async function getUpcomingSessions(limit = 4): Promise<TrainingSession[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  /*
   * ISSUE-27：原本用 toISOString()（UTC）取日，澳門時間 00:00–08:00 之間
   * 會少算一天，昨天的場次殘留在「即將到來」清單裡。改用專案的 todayISO()。
   */
  const today = todayISO();
  const { data } = await supabase
    .from("training_sessions")
    .select("*")
    .gte("session_date", today)
    .order("session_date", { ascending: true })
    .limit(limit);

  return (data as TrainingSession[]) ?? [];
}

/** 全部訓練場次（含歷史） */
export async function getAllSessions(limit = 60): Promise<TrainingSession[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  const { data } = await supabase
    .from("training_sessions")
    .select("*")
    .order("session_date", { ascending: false })
    .limit(limit);

  return (data as TrainingSession[]) ?? [];
}

/* ── 定期訓練班表（月曆）────────────────────────────────────────────────
 * 資料來源：supabase/migration-training-schedule.sql
 *   training_classes（課程）｜training_rules（週期規則）｜training_sessions（場次）
 *
 * 時區一律 Asia/Macau：DB 內 session_date 是 date、start_time 是 time，
 * 兩者都是「澳門本地牆上時間」的語意（生成器用 at time zone 'Asia/Macau' 產生
 * starts_at/ends_at），因此前台只要直接組合字串即可，不必再做時區換算，
 * 也不會因為伺服器在 UTC 而位移一天。
 *
 * 快取：anonClient（不含 cookie，避免整頁被迫轉動態）+ unstable_cache
 *       （tag `training-schedule`、60 秒）。寫入端（api/admin/training/*）以
 *       revalidateTag(TRAINING_SCHEDULE_TAG) 立即失效。
 *       註：unstable_cache 的 cache key 由 keyParts + 序列化後的參數組成
 *       （next/dist/server/web/spec-extension/unstable-cache.js 的 invocationKey），
 *       所以不同 year/month 不會共用同一筆快取。
 * ──────────────────────────────────────────────────────────────────── */

/** 班表快取 tag；revalidateTag 必須用同一個字串 */
export const TRAINING_SCHEDULE_TAG = "training-schedule";

/**
 * 該月第一天與最後一天（YYYY-MM-DD）。
 * 參數非法回 null（呼叫端自行決定 fallback），不拋錯——
 * 避免後台亂傳 year=0 / month=13 時讓整個頁面 500。
 */
export function trainingMonthRange(
  year: number,
  month: number
): { from: string; to: string } | null {
  if (!Number.isInteger(year) || year < 2024 || year > 2100) return null;
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;

  const mm = String(month).padStart(2, "0");
  // Date.UTC(year, month, 0) = 該月最後一天（month 為 1-based，故傳 month 剛好是下月 0 日）
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    from: `${year}-${mm}-01`,
    to: `${year}-${mm}-${String(lastDay).padStart(2, "0")}`,
  };
}

/** 月曆查詢的欄位（課程以別名 class 內嵌，回傳後攤平） */
const MONTH_SELECT =
  "id, session_date, start_time, end_time, class_id, title, location, location_override, coach_name, capacity, status, note, class:training_classes(name, color_key, category)";

type MonthRow = {
  id: string;
  session_date: string;
  start_time: string | null;
  end_time: string | null;
  class_id: string | null;
  title: string;
  location: string;
  location_override: string | null;
  coach_name: string | null;
  capacity: number;
  status: "open" | "closed" | "cancelled";
  note: string | null;
  class: {
    name: string | null;
    color_key: string | null;
    category: TrainingCategory | null;
  } | null;
};

/**
 * 某年某月的所有訓練場次（含課程名稱、顏色、教練、場地、狀態），
 * 依 session_date、start_time 升冪排序。
 *
 * 同日同時段可以有多堂（不同課程／場地／教練），所以排序第二鍵是 start_time，
 * 第三鍵用 id 保證順序穩定（同一時間多堂時不會每次呼叫都換位置）。
 */
export const getMonthSchedule = unstable_cache(
  cache(async (year: number, month: number): Promise<TrainingSessionRow[]> => {
    const range = trainingMonthRange(year, month);
    if (!range) return [];

    const supabase = anonClient();
    if (!supabase) return [];

    const { data, error } = await supabase
      .from("training_sessions")
      .select(MONTH_SELECT)
      .gte("session_date", range.from)
      .lte("session_date", range.to)
      .order("session_date", { ascending: true })
      .order("start_time", { ascending: true, nullsFirst: true })
      .order("id", { ascending: true });

    if (error || !data) return [];

    return (data as unknown as MonthRow[]).map((row) => ({
      id: row.id,
      session_date: row.session_date,
      start_time: row.start_time,
      end_time: row.end_time,
      class_id: row.class_id,
      title: row.title,
      location: row.location,
      location_override: row.location_override,
      coach_name: row.coach_name,
      capacity: row.capacity,
      status: row.status,
      note: row.note,
      class_name: row.class?.name ?? null,
      class_color_key: row.class?.color_key ?? null,
      class_category: row.class?.category ?? null,
    }));
  }),
  ["training-schedule-month"],
  { tags: [TRAINING_SCHEDULE_TAG], revalidate: 60 }
);

/** 啟用中的課程（前台日曆的圖例／篩選用） */
export const getTrainingClasses = unstable_cache(
  cache(async (): Promise<TrainingClass[]> => {
    const supabase = anonClient();
    if (!supabase) return [];

    const { data, error } = await supabase
      .from("training_classes")
      .select(
        "id, slug, name, category, color_key, duration_min, capacity, coach_name, location, description, is_active, sort_order, created_at"
      )
      .eq("is_active", true)
      .order("sort_order", { ascending: true })
      .order("name", { ascending: true });

    if (error || !data) return [];
    return data as TrainingClass[];
  }),
  ["training-classes-active"],
  { tags: [TRAINING_SCHEDULE_TAG], revalidate: 60 }
);

/* ── 月份發布與自動上架（migration-training-months.sql）──────────────────
 * 客戶語義：「到 12 月 1 日自動上架 12 月、同步下架 11 月」。
 * 沒有 cron：可見性由 DB 的 is_month_visible() 在「讀取時」比較 now()，
 * 前台再自己比一次 publish_at 當第二道保險。
 *
 * 為什麼用 anonClient：RLS 的 sessions_select_visible 已經擋掉
 * 未發布／未到時間的月份，這裡直接吃 RLS 的結果，不必在應用層重寫一次規則。
 *
 * 快取時效：unstable_cache 60 秒 TTL 意味著「每月 1 日 00:00 到點」與
 * 「後台按發布」最多延遲 60 秒生效（後台發布會 revalidateTag 立即失效，
 * 時間到點那一瞬間靠 TTL 自然過期）。刻意不改成 force-dynamic：
 * 為了一個月一次的 60 秒誤差放棄整頁快取不划算。
 * ──────────────────────────────────────────────────────────────────── */

/** training_months 的讀取列 */
type MonthPublishRow = {
  year: number;
  month: number;
  status: "draft" | "published";
  publish_at: string | null;
};

/**
 * 該月生效時間的預設值：該月 1 日 00:00（Asia/Macau）。
 * 與 SQL 的 `(make_date(year, month, 1)::timestamp at time zone 'Asia/Macau')` 等效。
 *
 * 註：同名邏輯在 api/admin/training/_shared.ts 也有一份（monthStartISO）。
 * 刻意不從 queries.ts 反向 import `src/app/**`：那會把 Route Handler 拉進
 * client bundle 的模組圖。三行重複比錯誤的依賴方向划算。
 */
function monthStartMacauISO(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}-01T00:00:00+08:00`;
}

/** 生效時間是否已到（解析失敗視為未到，寧可少顯示也不要提前洩漏） */
function isEffective(row: MonthPublishRow): boolean {
  const at = row.publish_at ?? monthStartMacauISO(row.year, row.month);
  const ts = new Date(at).getTime();
  return Number.isFinite(ts) && ts <= Date.now();
}

/**
 * 已發布且已到生效時間的月份清單（前台月份切換器用）。
 * 依年月升冪 —— 前台可直接把最後一個當「當月」。
 */
export const getAvailableMonths = unstable_cache(
  cache(async (): Promise<TrainingMonth[]> => {
    const supabase = anonClient();
    if (!supabase) return [];

    const { data, error } = await supabase
      .from("training_months")
      .select("year, month, status, publish_at")
      .eq("status", "published")
      .order("year", { ascending: true })
      .order("month", { ascending: true });

    if (error || !data) return [];

    return (data as MonthPublishRow[])
      .filter(isEffective)
      .map((row) => ({
        year: row.year,
        month: row.month,
        status: row.status,
        publish_at: row.publish_at,
      }));
  }),
  ["training-months-available"],
  { tags: [TRAINING_SCHEDULE_TAG], revalidate: 60 }
);

/**
 * 某年某月的班表（含 cancelled 場次，供前台標示「這堂取消」）＋該月發布狀態。
 *
 * 回 null 的三種情況（前台據此顯示「本月班表尚未公布」）：
 *   1. 參數非法，或該月沒有 training_months 列（從未建立）
 *   2. 該月不是 published（RLS 也會讓 anon 讀不到這一列，這裡是第二道保險）
 *   3. 已發布但生效時間還沒到（客戶預先發布未來月份的情況）
 */
export const getScheduleMonth = unstable_cache(
  cache(
    async (
      year: number,
      month: number
    ): Promise<{ month: TrainingMonth; sessions: TrainingSessionRow[] } | null> => {
      const range = trainingMonthRange(year, month);
      if (!range) return null;

      const supabase = anonClient();
      if (!supabase) return null;

      const { data: monthData, error: monthError } = await supabase
        .from("training_months")
        .select("year, month, status, publish_at")
        .eq("year", year)
        .eq("month", month)
        .maybeSingle();

      if (monthError || !monthData) return null;

      const pub = monthData as MonthPublishRow;
      if (pub.status !== "published" || !isEffective(pub)) return null;

      const { data, error } = await supabase
        .from("training_sessions")
        .select(MONTH_SELECT)
        .gte("session_date", range.from)
        .lte("session_date", range.to)
        .order("session_date", { ascending: true })
        .order("start_time", { ascending: true, nullsFirst: true })
        .order("id", { ascending: true });

      if (error || !data) return null;

      const sessions: TrainingSessionRow[] = (data as unknown as MonthRow[]).map((row) => ({
        id: row.id,
        session_date: row.session_date,
        start_time: row.start_time,
        end_time: row.end_time,
        class_id: row.class_id,
        title: row.title,
        location: row.location,
        location_override: row.location_override,
        coach_name: row.coach_name,
        capacity: row.capacity,
        status: row.status,
        note: row.note,
        class_name: row.class?.name ?? null,
        class_color_key: row.class?.color_key ?? null,
        class_category: row.class?.category ?? null,
      }));

      return {
        month: {
          year,
          month,
          status: "published",
          publish_at: pub.publish_at,
          sessions_count: sessions.length,
        },
        sessions,
      };
    }
  ),
  ["training-schedule-published-month"],
  { tags: [TRAINING_SCHEDULE_TAG], revalidate: 60 }
);

/** getNextSession() 查詢列的內部形狀（課程名以別名 class 內嵌，回傳後攤平） */
type NextSessionRowRaw = {
  id: string;
  session_date: string;
  start_time: string | null;
  end_time: string | null;
  title: string;
  coach_name: string | null;
  location: string;
  location_override: string | null;
  class: { name: string | null } | null;
};

/**
 * 未來最近一場定期訓練（首頁「下一場定期訓練」卡片、頁尾徽章用）。
 *
 * 「所屬月份已發布」這一條由 RLS 的 sessions_select_visible + is_month_visible()
 * 保證——anonClient 讀不到未發布／未到生效時間的月份，所以查詢端不必再
 * join training_months 自己比一次（重寫規則只會多一份會走鐘的判斷）。
 *
 * 排除 cancelled：取消的課不該被當成「下一場」顯示給會員報名。
 * 排序第二鍵 start_time、第三鍵 id：同一日多堂時順序穩定，不會每次呼叫都換人。
 *
 * 「今天」必須用 utils 的 todayISO()（澳門時區）；用 new Date().toISOString()
 * 會在澳門時間凌晨 0–8 點取到前一天，把昨天的場次當成下一場。
 */
export const getNextSession = unstable_cache(
  cache(async (): Promise<NextSessionInfo | null> => {
    const supabase = anonClient();
    if (!supabase) return null;

    const { data, error } = await supabase
      .from("training_sessions")
      .select(
        "id, session_date, start_time, end_time, title, coach_name, location, location_override, class:training_classes(name)"
      )
      .gte("session_date", todayISO())
      .neq("status", "cancelled")
      .order("session_date", { ascending: true })
      .order("start_time", { ascending: true, nullsFirst: true })
      .order("id", { ascending: true })
      .limit(1);

    logQueryError("getNextSession", error);
    if (error) return null;

    const row = (data as unknown as NextSessionRowRaw[] | null)?.[0];
    if (!row) return null;

    return {
      id: row.id,
      session_date: row.session_date,
      start_time: row.start_time,
      end_time: row.end_time,
      title: row.title,
      class_name: row.class?.name ?? null,
      coach_name: row.coach_name,
      location: row.location_override ?? row.location,
    };
  }),
  ["next-session"],
  { tags: [TRAINING_SCHEDULE_TAG], revalidate: 60 }
);

/**
 * 前台日曆的色彩圖例（只回啟用中的，已依 sort_order 排序）。
 *
 * 客戶原話：「如果看不到，上方可以說明顏色所代表的活動，並且後台同步」
 * 手機日曆格子放不下課名，改用顏色短條，這份資料就是「顏色 → 活動」的解釋。
 *
 * 讀不到（migration 未執行 / Supabase 未設定 / 網路錯誤）一律回空陣列，
 * **不 throw** —— 前台的反應是「整段圖例不顯示」，日曆照常可用，
 * 不能因為少一張圖例表就讓 /events 掛掉。
 */
export const getScheduleLegend = unstable_cache(
  cache(async (): Promise<ScheduleLegendItem[]> => {
    const supabase = anonClient();
    if (!supabase) return [];

    const { data, error } = await supabase
      .from("schedule_legend")
      .select("color_key, label, sort_order")
      .eq("is_active", true)
      .order("sort_order", { ascending: true })
      .order("color_key", { ascending: true });

    if (error || !data) return [];

    return (data as ScheduleLegendItem[]).map((row) => ({
      color_key: row.color_key,
      label: row.label,
      sort_order: row.sort_order,
    }));
  }),
  ["schedule-legend"],
  { tags: [TRAINING_SCHEDULE_TAG], revalidate: 60 }
);

/**
 * 日期頁（`/training/[date]`）用的一場：月曆列 + 座位用量。
 *
 * `taken` / `remaining` 為 null 代表「讀不到報名數」（migration-session-seats.sql
 * 還沒執行、或查詢失敗）。前台據此降級成只顯示總名額，**不顯示 0**——
 * 把「不知道」畫成「0 人已報名」就是假資料。
 */
export interface DatedSessionRow extends TrainingSessionRow {
  /** 已報名人數（不含 rejected）；null = 讀不到 */
  taken: number | null;
  /** 剩餘名額；null = 讀不到（或 capacity 為 null） */
  remaining: number | null;
}

/** `YYYY-MM-DD` 且必須是真實存在的日期（擋掉 2026-13-32、2026-02-30） */
export function isRealISODate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (year < 2024 || year > 2100) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  // Date.UTC(year, month, 0) = 該月最後一天；逐段比對，不靠 Date 自動進位
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= lastDay;
}

/**
 * 日期加減天數（純字串進、純字串出，不經本地時區）。
 * 檔尾另有一個同名私有版本（後台月份進度用），行為等價；
 * 這一個導出給前台日期頁的前後日導覽用。
 */
export function shiftISODate(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * 某一天的已發布場次（`/training/[date]` 日期頁）。
 *
 * 「只有已發布月份看得到」由 RLS 的 `sessions_select_visible` +
 * `is_month_visible()` 保證（anonClient 讀不到未發布／未到生效時間的月份），
 * 所以這裡不 join `training_months` 自己再判斷一次——重寫規則只會多一份會走鐘的邏輯。
 *
 * 過濾條件刻意與 `/training` 一致（見 `src/app/training/page.tsx` 的
 * `upcoming`）：`status !== "cancelled"`。已取消的場次不進日期頁，
 * 否則會出現「有一場但按不到報名」的卡片；取消資訊仍在 /events 月曆上標示。
 *
 * 排序與 `getMonthSchedule` 相同（時間升冪 → id 穩定），
 * 讓月曆 pill 順序與日期頁卡片順序一致。
 *
 * 座位用量：另查 `session_seats` 檢視（只有彙總數字，不含任何會員資料）。
 * 檢視不存在時（migration-session-seats.sql 未執行）該查詢失敗，
 * `taken` / `remaining` 一律留 null，前台降級顯示「名額 N 人」。
 */
export const getSessionsByDate = unstable_cache(
  cache(async (date: string): Promise<DatedSessionRow[]> => {
    if (!isRealISODate(date)) return [];

    const supabase = anonClient();
    if (!supabase) return [];

    const { data, error } = await supabase
      .from("training_sessions")
      .select(MONTH_SELECT)
      .eq("session_date", date)
      .neq("status", "cancelled")
      .order("start_time", { ascending: true, nullsFirst: true })
      .order("id", { ascending: true });

    if (error || !data) return [];

    const sessions: TrainingSessionRow[] = (data as unknown as MonthRow[]).map((row) => ({
      id: row.id,
      session_date: row.session_date,
      start_time: row.start_time,
      end_time: row.end_time,
      class_id: row.class_id,
      title: row.title,
      location: row.location,
      location_override: row.location_override,
      coach_name: row.coach_name,
      capacity: row.capacity,
      status: row.status,
      note: row.note,
      class_name: row.class?.name ?? null,
      class_color_key: row.class?.color_key ?? null,
      class_category: row.class?.category ?? null,
    }));

    if (sessions.length === 0) return [];

    // 座位用量（可選）。失敗不外拋，整批當作「讀不到」。
    const takenBySession = new Map<string, number>();
    const { data: seatRows, error: seatError } = await supabase
      .from("session_seats")
      .select("session_id, taken")
      .in(
        "session_id",
        sessions.map((s) => s.id)
      );
    if (!seatError && seatRows) {
      for (const row of seatRows as { session_id: string; taken: number | string }[]) {
        takenBySession.set(row.session_id, Number(row.taken ?? 0));
      }
    }

    return sessions.map((session) => {
      const taken = takenBySession.get(session.id) ?? null;
      const capacity = Number.isFinite(session.capacity) ? session.capacity : null;
      return {
        ...session,
        taken,
        remaining:
          taken !== null && capacity !== null
            ? Math.max(capacity - taken, 0)
            : null,
      };
    });
  }),
  ["training-sessions-by-date"],
  { tags: [TRAINING_SCHEDULE_TAG], revalidate: 60 }
);

/** getClassNamesByColor() 的分組結果：色票鍵 → 課程名（去重、已排序） */
export type ClassNamesByColor = Record<string, string[]>;

/**
 * 色票鍵 → 課程名清單（前台日曆圖例用）。
 *
 * 為什麼圖例以「課程名」為準，而不是後台手填的 label：
 *   站主反應「圖例顯示跑步／力量，看不出實際上是哪一堂課」。後台的
 *   `schedule_legend.label` 是一組顏色給一個通稱（例如 amber =「HYROX 專項」），
 *   但同一種顏色底下其實有 Hyrox (Foundation)／Hyrox (Power)／Hyrox (Engine)
 *   三個課程，通稱等於沒解釋到顏色。所以改成以 `training_classes.name` 為準。
 *
 * `label` 仍然有用：某個顏色在 `training_classes` 找不到任何課程時（後台只建了
 * 圖例、還沒建課程，或該色課程全被停用），前台退回落標籤，避免出現「有顏色、
 * 沒有字」的空白項——這條降級路徑就是後台 `LegendEditor` 不用改的原因。
 *
 * 分組規則：
 *   - 只收 `is_active = true` 且 `color_key` 非 null 的課程（停用課程不該出現在圖例）
 *   - key 一律 trim + toLowerCase，與前台 `colorHex()` 的容錯一致
 *   - 同名去重（同一顏色可能有兩筆同名的課程資料）
 *   - 值以 localeCompare(zh-Hant) 排序，輸出穩定，不會每次 render 換順序
 *
 * 讀不到（migration 未執行 / Supabase 未設定 / 網路錯誤）一律回空物件，
 * **不 throw** —— 理由同 getScheduleLegend：少一張圖例不能讓 /events 掛掉，
 * 呼叫端拿到空物件就走 `label` 降級路徑。
 */
export const getClassNamesByColor = unstable_cache(
  cache(async (): Promise<ClassNamesByColor> => {
    const supabase = anonClient();
    if (!supabase) return {};

    const { data, error } = await supabase
      .from("training_classes")
      .select("name, color_key")
      .eq("is_active", true)
      .not("color_key", "is", null)
      .order("name", { ascending: true });

    if (error || !data) return {};

    const byColor: ClassNamesByColor = {};
    for (const row of data as { name: string | null; color_key: string | null }[]) {
      const key = (row.color_key ?? "").trim().toLowerCase();
      const name = (row.name ?? "").trim();
      if (!key || !name) continue;
      const bucket = byColor[key] ?? (byColor[key] = []);
      if (!bucket.includes(name)) bucket.push(name);
    }

    for (const key of Object.keys(byColor)) {
      byColor[key].sort((a, b) => a.localeCompare(b, "zh-Hant"));
    }

    return byColor;
  }),
  ["training-class-names-by-color"],
  { tags: [TRAINING_SCHEDULE_TAG], revalidate: 60 }
);

/* ── 積分規則（ISSUE-16 後半）────────────────────────────────
 * 前台顯示的積分數字一律以 DB 為準：後台改「簽到分／每公里／月目標」後，
 * 會員中心與相關頁面跟著變，不需要重新部署。
 *
 * 為什麼不直接讀 app_settings：那張表的 RLS 只讓 anon 讀 8 個內容鍵，
 * 會員（authenticated 但非 admin）也讀不到積分規則。
 * 所以改讀 public_point_rules()（SECURITY DEFINER，只回公開數字）。
 *
 * 讀不到（函式未部署／DB 掛）→ 回落 src/lib/config.ts 的 RULES，
 * 與改動前的顯示完全一致，不會空白。
 */
export type PointRules = {
  checkinPoints: number;
  pointsPerKm: number;
  monthlyGoalKm: number;
  monthlyBonus: number;
  eventBonus: number;
  /** ISSUE-72：付費活動（HYROX）確認付款後的獎勵分 */
  paidEventBonus: number;
  /** ISSUE-40：每日登入分（無連續加碼時的基本值） */
  dailyLoginPoints: number;
};

export const POINT_RULES_TAG = "point-rules";

export const getPointRules = unstable_cache(
  cache(async (): Promise<PointRules> => {
    const fallback: PointRules = {
      checkinPoints: RULES.CHECKIN_POINTS,
      pointsPerKm: RULES.POINTS_PER_KM,
      monthlyGoalKm: RULES.MONTHLY_GOAL_KM,
      monthlyBonus: RULES.MONTHLY_BONUS_POINTS,
      eventBonus: 50,
      paidEventBonus: 30,
      dailyLoginPoints: 10,
    };

    const supabase = anonClient();
    if (!supabase) return fallback;

    const { data, error } = await supabase.rpc("public_point_rules");
    if (error || !data || typeof data !== "object") return fallback;

    const d = data as Record<string, unknown>;
    const num = (v: unknown, dft: number) => {
      const n = Number(v);
      return Number.isFinite(n) ? n : dft;
    };

    return {
      checkinPoints: num(d.checkin_points, fallback.checkinPoints),
      pointsPerKm: num(d.points_per_km, fallback.pointsPerKm),
      monthlyGoalKm: num(d.monthly_goal_km, fallback.monthlyGoalKm),
      monthlyBonus: num(d.monthly_bonus, fallback.monthlyBonus),
      eventBonus: num(d.event_bonus, fallback.eventBonus),
      paidEventBonus: num(d.paid_event_bonus, fallback.paidEventBonus),
      dailyLoginPoints: num(d.daily_login, fallback.dailyLoginPoints),
    };
  }),
  ["point-rules"],
  { tags: [POINT_RULES_TAG], revalidate: 60 }
);

/** getSiteTheme() 的 cache tag；revalidateTag 必須用同一個字串（see api/admin/site-settings） */
export const SITE_THEME_TAG = "site-theme";
/* ── 站點內容五鍵（T-3；播種見 supabase/migration-site-content.sql）──
 * 管理端路由 api/admin/site-* 寫入後以 revalidateTag 失效同名快取；
 * 前台讀取（getSiteContent 等）由方硯接線時補，此處只放 tag 常數，
 * 兩邊必須用同一個字串，否則改了後台前台不會更新。 */
export const SITE_CONTENT_TAG = "site-content";
export const SITE_NAV_TAG = "site-nav";
export const SITE_CONTACT_TAG = "site-contact";
export const SITE_PAGES_TAG = "site-pages";
export const SITE_BLOCKS_TAG = "site-blocks";
export const SITE_SEO_TAG = "site-seo";

/**
 * 網站主題（单次 columns read）
 *
 * Q2：用不含 cookie 的匿名客戶端 + unstable_cache（60 秒、tag `site-theme`），
 *     讓 root layout 與後台設定頁在同一請求內只打一次 DB。
 *     註：依 SPEC §8.2 R1 的事前決策，若 unstable_cache 在 Next 16.3 行為異常
 *     則退回 React.cache()（只做同請求去重），不得自創其他快取機制。
 */
export const getSiteTheme = unstable_cache(
  cache(async (): Promise<SiteTheme> => {
    const supabase = anonClient();
    if (!supabase) return DEFAULT_THEME;

    const { data, error } = await supabase
      .from("app_settings")
      .select("value")
      .eq("key", "site_theme")
      .maybeSingle();

    if (error || !data) return DEFAULT_THEME;

    return coerceTheme(data.value);
  }),
  ["site-theme"],
  { tags: [SITE_THEME_TAG], revalidate: 60 }
);

/* ── 站點內容五鍵的前台讀取（T-4/T-5/T-6/T-19/T-20 接線）─────────────
 * 模式完全复刻 getSiteTheme：不含 cookie 的 anonClient + unstable_cache
 * （60 秒 + 同名 tag），DB 無值／無 Supabase → 回落 DEFAULT_*——
 * DEFAULT_* 逐字等於原有硬編碼，所以沙箱（無 Supabase）渲染與基線一致。
 * 寫入端（api/admin/site-*）以 revalidateTag 失效同名字快取。 */

/* ── T-16 草稿預覽：請求作用域覆蓋（機制詳見 src/lib/draft.ts）───────
 * 六個站點內容 getter 一律改為「外層包裝 + 內層原路徑」兩層：
 *   - 外層 withDraftOverride()：預覽模式（管理員 + Next draft mode）時回
 *     草稿袋對應分區的值（coerce 後）；
 *   - 內層 *Cached：原 unstable_cache 函數一字未動，非預覽請求走的
 *     就是這條路——與 T-16 上線前的行為逐字一致。
 * 覆蓋檢查在 unstable_cache 之外，預覽請求不會把草稿值寫進跨請求快取。 */
async function withDraftOverride<T>(
  key: DraftSectionKey,
  coerce: (input: unknown) => T,
  fallback: () => Promise<T>
): Promise<T> {
  const draft = await getDraftOverride();
  const section = draftSection(draft, key);
  if (section !== undefined) return coerce(section);
  return fallback();
}

/** 首頁 + 關於我們文案（site_content）── DB 讀取原路徑（T-16 起由下方包裝呼叫） */
const getSiteContentCached = unstable_cache(
  cache(async (): Promise<SiteContent> => {
    const supabase = anonClient();
    if (!supabase) return DEFAULT_CONTENT;

    const { data, error } = await supabase
      .from("app_settings")
      .select("value")
      .eq("key", "site_content")
      .maybeSingle();

    if (error || !data) return DEFAULT_CONTENT;

    return coerceContent(data.value);
  }),
  ["site-content"],
  { tags: [SITE_CONTENT_TAG], revalidate: 60 }
);

/**
 * 首頁 + 關於我們文案（site_content）。
 * T-16：預覽模式回草稿袋的 content；其餘情況走原 unstable_cache 路徑
 * （無草稿時行為與上線前逐字一致）。
 */
export async function getSiteContent(): Promise<SiteContent> {
  return withDraftOverride("content", coerceContent, getSiteContentCached);
}

/** 導覽選單（site_nav；陣列順序即顯示順序，visible=false 不顯示）── DB 讀取原路徑 */
const getSiteNavCached = unstable_cache(
  cache(async (): Promise<SiteNav> => {
    const supabase = anonClient();
    if (!supabase) return DEFAULT_NAV;

    const { data, error } = await supabase
      .from("app_settings")
      .select("value")
      .eq("key", "site_nav")
      .maybeSingle();

    if (error || !data) return DEFAULT_NAV;

    return coerceNav(data.value);
  }),
  ["site-nav"],
  { tags: [SITE_NAV_TAG], revalidate: 60 }
);

/**
 * 導覽選單（site_nav）。
 * T-16：預覽模式回草稿袋的 nav；其餘情況走原 unstable_cache 路徑。
 */
export async function getSiteNav(): Promise<SiteNav> {
  return withDraftOverride("nav", coerceNav, getSiteNavCached);
}

/** 頁尾聯絡四欄 + 品牌宣言四行（site_contact）── DB 讀取原路徑 */
const getSiteContactCached = unstable_cache(
  cache(async (): Promise<SiteContact> => {
    const supabase = anonClient();
    if (!supabase) return DEFAULT_CONTACT;

    const { data, error } = await supabase
      .from("app_settings")
      .select("value")
      .eq("key", "site_contact")
      .maybeSingle();

    if (error || !data) return DEFAULT_CONTACT;

    return coerceContact(data.value);
  }),
  ["site-contact"],
  { tags: [SITE_CONTACT_TAG], revalidate: 60 }
);

/**
 * 頁尾聯絡四欄 + 品牌宣言四行（site_contact）。
 * T-16：預覽模式回草稿袋的 contact；其餘情況走原 unstable_cache 路徑。
 */
export async function getSiteContact(): Promise<SiteContact> {
  return withDraftOverride("contact", coerceContact, getSiteContactCached);
}

/** 九個前台頁面的標題／說明／CTA／空狀態／表單標籤（site_pages）── DB 讀取原路徑 */
const getSitePagesCached = unstable_cache(
  cache(async (): Promise<SitePages> => {
    const supabase = anonClient();
    if (!supabase) return DEFAULT_PAGES;

    const { data, error } = await supabase
      .from("app_settings")
      .select("value")
      .eq("key", "site_pages")
      .maybeSingle();

    if (error || !data) return DEFAULT_PAGES;

    return coercePages(data.value);
  }),
  ["site-pages"],
  { tags: [SITE_PAGES_TAG], revalidate: 60 }
);

/**
 * 九個前台頁面的標題／說明／CTA／空狀態／表單標籤（site_pages）。
 * T-16：預覽模式回草稿袋的 pages；其餘情況走原 unstable_cache 路徑。
 */
export async function getSitePages(): Promise<SitePages> {
  return withDraftOverride("pages", coercePages, getSitePagesCached);
}

/** 首頁區塊顯隱與排序（site_blocks）── DB 讀取原路徑 */
const getSiteBlocksCached = unstable_cache(
  cache(async (): Promise<SiteBlocks> => {
    const supabase = anonClient();
    if (!supabase) return DEFAULT_BLOCKS;

    const { data, error } = await supabase
      .from("app_settings")
      .select("value")
      .eq("key", "site_blocks")
      .maybeSingle();

    if (error || !data) return DEFAULT_BLOCKS;

    return coerceBlocks(data.value);
  }),
  ["site-blocks"],
  { tags: [SITE_BLOCKS_TAG], revalidate: 60 }
);

/**
 * 首頁區塊顯隱與排序（site_blocks）。
 * T-16：預覽模式回草稿袋的 blocks；其餘情況走原 unstable_cache 路徑。
 */
export async function getSiteBlocks(): Promise<SiteBlocks> {
  return withDraftOverride("blocks", coerceBlocks, getSiteBlocksCached);
}

/** SEO metadata（site_seo；layout.tsx 的 generateMetadata 由方硯接線，T-12 前端部分）── DB 讀取原路徑 */
const getSiteSeoCached = unstable_cache(
  cache(async (): Promise<SiteSeo> => {
    const supabase = anonClient();
    if (!supabase) return DEFAULT_SEO;

    const { data, error } = await supabase
      .from("app_settings")
      .select("value")
      .eq("key", "site_seo")
      .maybeSingle();

    if (error || !data) return DEFAULT_SEO;

    return coerceSeo(data.value);
  }),
  ["site-seo"],
  { tags: [SITE_SEO_TAG], revalidate: 60 }
);

/**
 * SEO metadata（site_seo）。
 * T-16：預覽模式回草稿袋的 seo；其餘情況走原 unstable_cache 路徑
 * （layout 的 generateMetadata 在無草稿時行為不變）。
 */
export async function getSiteSeo(): Promise<SiteSeo> {
  return withDraftOverride("seo", coerceSeo, getSiteSeoCached);
}

/**
 * ── 前台公開查詢的快取版本 ──
 *
 * 首頁 / 活動 / 排行榜 / 訓練頁每次載入都會打 Supabase，但呢啲資料
 * 人人睇到嘅都一樣。用不含 cookie 的 anonClient + unstable_cache 包一層，
 * 60 秒內重複訪問唔使再打 DB，大幅縮短 TTFB。
 * （個人化查詢如 getCurrentProfile 照舊每次即時查；後台 admin/* 繼續用
 * 原本無快取嘅版本，確保審核睇到即時資料。）
 */

/** 全站統計（快取 120 秒，首頁用） */
export function getCachedSiteStats(): Promise<SiteStats> {
  return unstable_cache(
    cache(async (): Promise<SiteStats> => {
      const supabase = anonClient();
      if (!supabase) return EMPTY_STATS;
      const { data, error } = await supabase.from("site_stats").select("*").maybeSingle();
      if (error || !data) return EMPTY_STATS;
      return {
        members: Number(data.members ?? 0),
        total_km: Number(data.total_km ?? 0),
        total_runs: Number(data.total_runs ?? 0),
        total_sessions: Number(data.total_sessions ?? 0),
      };
    }),
    ["site-stats"],
    { revalidate: 120 }
  )();
}

/** 即將到來的訓練場次（快取 60 秒，首頁用） */
export function getCachedUpcomingSessions(limit = 4): Promise<TrainingSession[]> {
  return unstable_cache(
    cache(async (): Promise<TrainingSession[]> => {
      const supabase = anonClient();
      if (!supabase) return [];
      // ISSUE-27：同上，快取版也要用澳門日期
      const today = todayISO();
      const { data } = await supabase
        .from("training_sessions")
        .select("*")
        .gte("session_date", today)
        .order("session_date", { ascending: true })
        .limit(limit);
      return (data as TrainingSession[]) ?? [];
    }),
    ["upcoming-sessions", String(limit)],
    { revalidate: 60, tags: [TRAINING_SCHEDULE_TAG] }
  )();
}

/**
 * 全部訓練場次（快取 60 秒，前台訓練頁用）
 *
 * ISSUE-64：原本是「desc + limit 60」——場次一多，被丟掉的是**最舊的**，
 * 而前台只顯示「今天起」的場次，所以被丟掉的其實永遠是過期的，暫時無害。
 * 但一旦「未來場次」超過 60 場，這個排序會先保住最遠的未來、丟掉最近的，
 * 那就會出現「本週場次不見了」。所以改成：
 *   · 只取今天（澳門）起的場次 → 60 筆全用在未來，不會被歷史吃掉
 *   · 上限拉到 200，並在呼叫端用 `hasMore` 判斷是否還有更多
 */
export function getCachedAllSessions(limit = 200): Promise<TrainingSession[]> {
  return unstable_cache(
    cache(async (): Promise<TrainingSession[]> => {
      const supabase = anonClient();
      if (!supabase) return [];
      const { data } = await supabase
        .from("training_sessions")
        .select("*")
        .gte("session_date", todayISO())
        .order("session_date", { ascending: true })
        .limit(limit);
      return (data as TrainingSession[]) ?? [];
    }),
    ["all-sessions", String(limit)],
    { revalidate: 60, tags: [TRAINING_SCHEDULE_TAG] }
  )();
}

/**
 * 已上架活動的快取 tag。
 * 寫入端（POST / PATCH / DELETE /api/admin/events）必須 revalidateTag 這個字串，
 * 否則管理員發布完，前台 /events 的「近期活動」區塊最多要等 60 秒才出現
 * ——那正是「發布了但沒生效」的成因之一。
 */
export const PUBLISHED_EVENTS_TAG = "published-events";

/**
 * 已上架、且尚未過期的一般活動（前台 /events「近期活動」區塊用；快取 60 秒）。
 *
 * 篩選口徑：
 *   · status = 'published' 且 event_date >= 今天（口徑同 /api/event-registrations）
 *   · 排除 HYROX（series = 'hyrox'）—— HYROX 由 getCachedHyroxEvents 與 /hyrox 承接
 *
 * ⚠️ 為什麼一定要用 `.or("series.is.null,series.neq.hyrox")`：
 *   一般活動的 `series` 是 NULL，而 PostgREST 的 `.neq()` 產生的 `series <> 'hyrox'`
 *   對 NULL 求值為 NULL → 這些列會被整批濾掉。實測過，用 `.neq()` 會回 0 筆。
 */
export function getCachedPublishedEvents(limit = 50): Promise<Event[]> {
  return unstable_cache(
    cache(async (): Promise<Event[]> => {
      const supabase = anonClient();
      if (!supabase) return [];
      const { data } = await supabase
        .from("events")
        .select("*")
        .eq("status", "published")
        .gte("event_date", todayISO())
        .or("series.is.null,series.neq.hyrox")
        .order("event_date", { ascending: true })
        .order("sort_order", { ascending: false })
        .limit(limit);
      return (data as Event[]) ?? [];
    }),
    [PUBLISHED_EVENTS_TAG, String(limit)],
    { tags: [PUBLISHED_EVENTS_TAG], revalidate: 60 }
  )();
}

/* =============================================================
 * 付費活動（HYROX）— migration-paid-events-1.sql
 *
 * 篩選口徑：events.series = 'hyrox'（一般活動 series is null，不受影響）。
 * 快取紀律（照 getCachedPublishedEvents 的做法）：
 *   · 只含 published 的查詢 → anonClient + unstable_cache（60 秒 + tag）
 *   · 任何可能含 draft / archived 的查詢 → **不快取**，走帶 cookie 的
 *     createClient()（RLS 決定管理員看得到全部、會員只看得到 published），
 *     否則後台剛存的草稿要等 60 秒才看得到，而且會把草稿內容寫進
 *     跨請求快取（等於外洩）。
 * 寫入端（api/admin/hyrox/events）以 revalidateTag(HYROX_EVENTS_TAG) 失效快取。
 * ============================================================= */

/** HYROX 場次列表的快取 tag（寫入端必須用同一個字串） */
export const HYROX_EVENTS_TAG = "hyrox-events";

/**
 * HYROX 場次需要的欄位（與契約 GET /api/admin/hyrox/events 一致）。
 *
 * registration_config 由 migration-20261208-hyrox-form-builder.sql 新增：
 * PostgREST 只要 select 碰到不存在的欄位就整支 400（42703），
 * 所以用 hasColumn 探測，未貼 migration 時退回不含該欄的 select，
 * 前台／後台都照舊運作（只是讀不到表單設定 → 前端自動用預設三步）。
 */
const HYROX_EVENT_BASE_COLUMNS =
  "id,title,subtitle,body,event_date,end_date,start_time,end_time,location," +
  "capacity,fee_cents,payment_qr_path,payment_phone,payment_note,status,sort_order,cover_path,series";

/** 相簿欄位（migration-races.sql 加在 events；2026-12-17 HYROX 相片回顧嵌入用） */
const HYROX_ALBUM_COLUMNS = "album_url,album_label";

/** 網址代稱格式（對齊 DB CHECK events_slug_fmt 與 src/proxy.ts 的 SLUG_RE；2–60 字） */
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * 本 instance 內實際可用的 events select 字串。
 *
 * 三個選配欄位群各自探測，未貼對應 migration 時自動略過：
 *   · registration_config → migration-20261208-hyrox-form-builder.sql
 *   · album_url / album_label → migration-races.sql（2026-12-17 起 HYROX 也用）
 *   · slug → migration-20270101-events-slug.sql（2027-01-01 slug 化）
 * 這樣無論客戶貼到哪一支，前台／後台都不會 42703 整支 400。
 */
async function hyroxEventColumns(): Promise<string> {
  const [hasConfig, hasAlbum, hasSlug] = await Promise.all([
    hasColumn("events", "registration_config"),
    hasColumn("events", "album_url"),
    hasColumn("events", "slug"),
  ]);
  let cols = HYROX_EVENT_BASE_COLUMNS;
  if (hasConfig) cols += ",registration_config";
  if (hasAlbum) cols += `,${HYROX_ALBUM_COLUMNS}`;
  if (hasSlug) cols += ",slug";
  return cols;
}

/** 前台：已上架的 HYROX 場次（快取 60 秒；event_date 升冪、null 排前） */
function getCachedHyroxEvents(): Promise<HyroxEvent[]> {
  return unstable_cache(
    cache(async (): Promise<HyroxEvent[]> => {
      const supabase = anonClient();
      if (!supabase) return [];
      const { data, error } = await supabase
        .from("events")
        .select(await hyroxEventColumns())
        .eq("series", "hyrox")
        .eq("status", "published")
        .order("event_date", { ascending: true, nullsFirst: true })
        .order("sort_order", { ascending: false })
        .limit(50);
      logQueryError("getCachedHyroxEvents", error);
      return (data as unknown as HyroxEvent[]) ?? [];
    }),
    ["hyrox-events"],
    { tags: [HYROX_EVENTS_TAG], revalidate: 60 }
  )();
}

/**
 * HYROX 場次列表。
 *
 * @param opts.includeArchived
 *   false（預設，前台）：只回 published，走快取。
 *   true（後台）：回全部（draft / published / archived），**不快取**，
 *   排序為「published 優先 → event_date 升冪（null 排前）→ sort_order 降冪」。
 *   依 status 排序在 PostgREST 做不到自訂優先序，故在 JS 內排。
 */
export async function getHyroxEvents(
  opts: { includeArchived?: boolean } = {}
): Promise<HyroxEvent[]> {
  if (!opts.includeArchived) return getCachedHyroxEvents();

  const supabase = await createClient();
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("events")
    .select(await hyroxEventColumns())
    .eq("series", "hyrox")
    .limit(200);

  logQueryError("getHyroxEvents(includeArchived)", error);

  const rank: Record<string, number> = { published: 0, draft: 1, archived: 2 };
  return ((data as unknown as HyroxEvent[]) ?? []).sort((a, b) => {
    const byStatus = (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
    if (byStatus !== 0) return byStatus;
    // null（日期待定）排最前
    const ad = a.event_date ?? "";
    const bd = b.event_date ?? "";
    if (ad !== bd) return ad < bd ? -1 : 1;
    return (b.sort_order ?? 0) - (a.sort_order ?? 0);
  });
}

/**
 * 單場 HYROX 場次（published 或 archived；快取 60 秒，依 id 分鍵）。
 *
 * 【為什麼放行 archived】往期場次要能在詳情頁 /hyrox/[id] 展示回顧相片，
 * 所以已結束（archived）的場次也必須讀得到。draft 仍然回 null
 * （草稿不對外，也避免前台用猜的 id 撈到未上架內容）。
 * 匿名讀 archived 需搭配 supabase/migration-hyrox-photos.sql §3 的
 * events_select_archived_public 政策，否則 anon 一樣看不到。
 *
 * 【2027-01-01 slug 化】同時收 uuid（`.eq("id")`）同 slug（`.eq("slug")`）：
 *   · 合法 uuid → 用 id 查（舊連結永遠有效）
 *   · 其他字串且符合 slug 格式（小寫英數＋單一連字號、2–60 字）→ 用 slug 查
 *   · 兩者皆非 → 回 null（唔送進 Postgres，避免 22P02）
 *   slug 欄未貼（migration-20270101 未跑）→ slug 查詢 42703 → 回 null，uuid 照常。
 */
export async function getHyroxEventBySlugOrId(
  idOrSlug: string
): Promise<HyroxEvent | null> {
  const key = (idOrSlug ?? "").trim();
  const byId = isUuid(key);
  if (!byId && !(key.length >= 2 && key.length <= 60 && SLUG_RE.test(key))) return null;

  return unstable_cache(
    cache(async (): Promise<HyroxEvent | null> => {
      const supabase = anonClient();
      if (!supabase) return null;
      const { data, error } = await supabase
        .from("events")
        .select(await hyroxEventColumns())
        .eq(byId ? "id" : "slug", key)
        .eq("series", "hyrox")
        .in("status", ["published", "archived"])
        .maybeSingle();
      logQueryError("getHyroxEventBySlugOrId", error);
      return (data as unknown as HyroxEvent) ?? null;
    }),
    ["hyrox-event", key],
    { tags: [HYROX_EVENTS_TAG], revalidate: 60 }
  )();
}

/** 舊名（相容；同 getHyroxEventBySlugOrId，一樣收 uuid 或 slug） */
export const getHyroxEventById = getHyroxEventBySlugOrId;

/* =============================================================
 * 賽事（events，series='race'）→ /events 月曆
 *
 * 站主原話：「即將喺 11 月 20 至 22 日舉行嘅廣州 HYROX 比賽，亦請你擺落日曆度，
 * 只係冇得報名而已。」→ /events 的月曆除了課堂（training_sessions）與
 * HYROX 付費場（series='hyrox'），還要疊上賽事（series='race'）。
 *
 * 【為什麼另開查詢，不改 getHyroxEvents / getCachedPublishedEvents】
 *   · getHyroxEvents 的 `.eq("series","hyrox")` 是付費場的月曆行為，動它等於
 *     同時改變 /hyrox 的既有語意。
 *   · getCachedPublishedEvents 刻意排除 HYROX（`.or("series.is.null,series.neq.hyrox")`），
 *     而且只回「已發布的一般活動」，賽事的 status 是 open/closed/photos，本來就不在裡面。
 *   所以這裡只**新增**，既有查詢一行不動。
 *
 * 【可見性】anon 只讀得到 series='race' 且 status in ('open','closed','photos')
 *   （supabase/migration-races.sql §6 的 events_select_race_public 政策）。
 *   查詢仍顯式列 status：RLS 是第二道防線，不把它當唯一防線。
 *   draft / archived 任何情況下都不會出現在月曆。
 *
 * 【只 select 既有欄位】end_date / fee_cents 都在 base schema（見 types.ts 的
 *   RaceEvent），刻意不碰 migration-races.sql 才新增的 6 個欄位，
 *   這樣 SQL 尚未執行時這兩個查詢不會整支降級。
 *
 * 【快取】tag 一律用 RACES_TAG（= "races"），與 src/lib/races.ts 及後台
 *   src/app/api/admin/races/** 的 revalidateTag 同值，否則後台改完賽事
 *   月曆要等 60 秒才更新。
 * ============================================================= */

/** 月曆用的一場賽事（events，series='race'）。只列月曆需要的欄位。 */
export interface CalendarRaceRow {
  id: string;
  title: string;
  /** 開始日 YYYY-MM-DD（查詢已保證非 null） */
  event_date: string;
  /** 結束日；多日賽事才有值 */
  end_date: string | null;
  start_time: string | null;
  end_time: string | null;
  location: string | null;
  fee_cents: number | null;
  /** 'open' | 'closed' | 'photos'（draft / archived 由 RLS 與查詢條件擋掉） */
  status: string;
  /** 網址代稱（migration-20270101-events-slug.sql；未貼／未設 → null 或 undefined） */
  slug?: string | null;
}

/** 賽事月曆查詢的欄位（base schema 既有欄位；slug 由 hasColumn 探測後再拼） */
const RACE_CALENDAR_BASE_COLUMNS =
  "id,title,event_date,end_date,start_time,end_time,location,fee_cents,status";

/** 賽事月曆查詢實際可用欄位（migration-20270101 未貼 → 唔加 slug，查詢唔會 42703） */
async function raceCalendarColumns(): Promise<string> {
  const hasSlug = await hasColumn("events", "slug");
  return hasSlug ? `${RACE_CALENDAR_BASE_COLUMNS},slug` : RACE_CALENDAR_BASE_COLUMNS;
}

/**
 * 某年某月要畫在月曆上的賽事。
 *
 * 【跨月賽事】查詢條件刻意只寫 `event_date <= 該月最後一天`，再在 JS 內用
 *   `(end_date ?? event_date) >= 該月第一天` 過濾。若寫成
 *   `.gte("event_date", 該月第一天)`，11/30 起 12/2 結束的賽事就會從 12 月消失
 *   —— 那正是這次要修的「跨月看不到」情況。
 *
 * 參數非法或讀不到一律回空陣列，**不 throw**：少一場賽事不能讓 /events 500。
 */
export const getRaceEventsForMonth = unstable_cache(
  cache(async (year: number, month: number): Promise<CalendarRaceRow[]> => {
    const range = trainingMonthRange(year, month);
    if (!range) return [];

    const supabase = anonClient();
    if (!supabase) return [];

    const { data, error } = await supabase
      .from("events")
      .select(await raceCalendarColumns())
      .eq("series", "race")
      .in("status", ["open", "closed", "photos"])
      .not("event_date", "is", null)
      .lte("event_date", range.to)
      .order("event_date", { ascending: true })
      .order("id", { ascending: true });

    logQueryError("getRaceEventsForMonth", error);
    if (error || !data) return [];

    return (data as unknown as CalendarRaceRow[]).filter((row) => {
      // end_date 早於 event_date 的髒資料視為單日賽事，不要讓它「消失」
      const lastDay =
        row.end_date && row.end_date > row.event_date
          ? row.end_date
          : row.event_date;
      return lastDay >= range.from;
    });
  }),
  ["race-events-for-month"],
  { tags: [RACES_TAG], revalidate: 60 }
);

/**
 * 有賽事的月份清單（`/events` 月份切換器用）。
 *
 * 為什麼需要它：月份切換器原本只走 `getAvailableMonths()`（= 已發布班表的月份）。
 * 12 月班表還沒發布時，切換器上根本沒有 12 月可點，即使 12/05 有一場賽事
 * 也永遠看不到。把「有賽事的月份」併進去，使用者才切得到（詳見 /events 的
 * display 計算）。
 *
 * 回傳已展開多日賽事跨月的情況（11/30–12/2 → 同時回 2026-11 與 2026-12），
 * 依 year → month 升冪排序。
 */
export const getRaceCalendarMonths = unstable_cache(
  cache(async (): Promise<{ year: number; month: number }[]> => {
    const supabase = anonClient();
    if (!supabase) return [];

    const { data, error } = await supabase
      .from("events")
      .select("event_date,end_date")
      .eq("series", "race")
      .in("status", ["open", "closed", "photos"])
      .not("event_date", "is", null)
      .order("event_date", { ascending: true })
      .limit(300);

    logQueryError("getRaceCalendarMonths", error);
    if (error || !data) return [];

    const keys = new Set<string>();
    for (const row of data as {
      event_date: string | null;
      end_date: string | null;
    }[]) {
      const start = row.event_date;
      if (!start || start.length < 7) continue;
      const end = row.end_date && row.end_date > start ? row.end_date : start;

      let year = Number(start.slice(0, 4));
      let month = Number(start.slice(5, 7));
      const endYear = Number(end.slice(0, 4));
      const endMonth = Number(end.slice(5, 7));
      if (
        !Number.isInteger(year) ||
        !Number.isInteger(month) ||
        !Number.isInteger(endYear) ||
        !Number.isInteger(endMonth)
      ) {
        continue;
      }

      // 逐月推進，含頭含尾。上限 36 個月只是防資料異常造成無限迴圈。
      for (let i = 0; i < 36; i += 1) {
        keys.add(`${year}-${String(month).padStart(2, "0")}`);
        if (year === endYear && month === endMonth) break;
        if (year > endYear || (year === endYear && month > endMonth)) break;
        month += 1;
        if (month > 12) {
          month = 1;
          year += 1;
        }
      }
    }

    return [...keys]
      .sort()
      .map((key) => ({
        year: Number(key.slice(0, 4)),
        month: Number(key.slice(5, 7)),
      }));
  }),
  ["race-calendar-months"],
  { tags: [RACES_TAG], revalidate: 60 }
);

/* =============================================================
 * HYROX 往期場次回顧相片 — supabase/migration-hyrox-photos.sql
 *
 * 前台資料（往期區塊與單場詳情頁）人人看到的一樣，照 getCachedHyroxEvents
 * 的做法走 anonClient + unstable_cache（60 秒 + tag）。
 * 寫入端（api/admin/hyrox/photos）以 revalidateTag 同時失效
 * HYROX_EVENTS_TAG 與 HYROX_PHOTOS_TAG——兩支快取都標了這兩個 tag，
 * 所以新增／刪除一張相片，往期列表的 photo_count 也會跟著更新。
 * ============================================================= */

/** HYROX 相片列表的快取 tag（寫入端必須用同一個字串） */
export const HYROX_PHOTOS_TAG = "hyrox-photos";

/** 單場相片（依 sort_order 升冪、再依建立時間）；查詢失敗回空陣列，頁面照常渲染 */
export async function getEventPhotos(eventId: string): Promise<EventPhoto[]> {
  // 非 uuid 直接回 []：不讓 Postgres 22P02 變成 500（同 getHyroxEventById 口徑）
  if (!isUuid(eventId)) return [];

  return unstable_cache(
    cache(async (): Promise<EventPhoto[]> => {
      const supabase = anonClient();
      if (!supabase) return [];
      const { data, error } = await supabase
        .from("event_photos")
        .select("id,event_id,path,caption,sort_order")
        .eq("event_id", eventId)
        .order("sort_order", { ascending: true })
        .order("created_at", { ascending: true })
        .limit(200);
      logQueryError("getEventPhotos", error);
      if (error) return [];
      return ((data as EventPhoto[]) ?? []).map((p) => ({
        id: p.id,
        event_id: p.event_id,
        path: p.path,
        caption: p.caption ?? null,
        sort_order: Number(p.sort_order ?? 0),
      }));
    }),
    ["event-photos", eventId],
    { tags: [HYROX_PHOTOS_TAG, HYROX_EVENTS_TAG], revalidate: 60 }
  )();
}

/**
 * 往期場次（series='hyrox'），event_date 降冪（最近結束的排最前；
 * 日期待定的排最後），並帶每場的相片數 photo_count。
 *
 * 【2026-12-17 站主要求「完賽翌日自動轉往期」】
 * 往期 = 已下架（archived）**或**「已上架（published）但 event_date 已過今日」。
 * 以前只認 status='archived'，場次完賽後要人手在後台按「下架」才會轉往期，
 * 12/16 場次 12/17 當日就兩邊都不見（不在下一場、不在往期）。
 * 現在走日期判斷：event_date < 今日（澳門時區）即自動列入往期，
 * 後台仍然可以手動「下架」提前歸檔，兩種都收。
 * 「下一場」由 pickNextEvent() 只挑 event_date >= 今日，不會重複顯示。
 *
 * photo_count 用 PostgREST 的內嵌聚合 event_photos(count) 一次取回，
 * 不需要 N+1 查詢；攤平時對任何異常形狀（缺欄位、null、非陣列）都回 0，
 * 保證回傳結構穩定（key 一定存在，只是值是 0）。
 */
export async function getHyroxPastEvents(): Promise<HyroxPastEvent[]> {
  return unstable_cache(
    cache(async (): Promise<HyroxPastEvent[]> => {
      const supabase = anonClient();
      if (!supabase) return [];
      const today = todayISO();
      const { data, error } = await supabase
        .from("events")
        .select(`${await hyroxEventColumns()},photos:event_photos(count)`)
        .eq("series", "hyrox")
        .or(`status.eq.archived,and(status.eq.published,event_date.lt.${today})`)
        .order("event_date", { ascending: false, nullsFirst: false })
        .order("sort_order", { ascending: false })
        .limit(50);
      logQueryError("getHyroxPastEvents", error);
      if (error) return [];

      type PastRow = HyroxEvent & { photos?: { count: number }[] | null };
      return ((data as unknown as PastRow[]) ?? [])
        .map((row) => {
          const { photos, ...event } = row;
          const count = Array.isArray(photos) ? Number(photos[0]?.count ?? 0) : 0;
          return {
            ...(event as HyroxEvent),
            photo_count: Number.isFinite(count) && count > 0 ? count : 0,
          };
        })
        /*
         * M-01（2026-12-11）：往期回顧不收「空殼」場次。
         *
         * 舊行為把所有 archived 都列出來，連已下架的測試場次
         * 「長長長長長長長」都掛在 /hyrox 底部公開展示。
         * 判斷「空殼」用三個訊號：沒有相片、沒有日期、沒有文案。
         * 三者全空 = 沒有任何可看的內容，只可能是測試／誤建的場次。
         * 只要有一項有內容（例如 11/11 那場：有日期、有簡介、有地點）
         * 就照常保留，不會因為「相片未上傳」而被藏起來。
         */
        .filter((event) => {
          const hasPhotos = event.photo_count > 0;
          const hasDate = Boolean(event.event_date);
          const hasText = Boolean(
            (event.subtitle ?? "").trim() || (event.body ?? "").trim()
          );
          return hasPhotos || hasDate || hasText;
        });
    }),
    ["hyrox-past-events"],
    { tags: [HYROX_EVENTS_TAG, HYROX_PHOTOS_TAG], revalidate: 60 }
  )();
}

/**
 * P1-A 部署順序保險：排行榜 view 的新欄位叫 `public_code`
 * （= substr(md5(profiles.id::text), 1, 8)，見 supabase/migration-leaderboard-no-id.sql）。
 * 若客戶還沒跑那支 migration，查 `public_code` 會拿到 42703「欄位不存在」，
 * 這時用顯示名稱的 djb2 摘要頂替 ——
 * 目的只有一個：**SQL 還沒跑時榜單不要變成空白**。
 * 正常情況（已跑 migration）永遠不會走到這條路；
 * 一旦看到這行 warning，就代表該去跑那支 SQL 了。
 */
function legacyPublicCode(name: string): string {
  let h = 5381;
  for (let i = 0; i < name.length; i += 1) {
    h = ((h * 33) ^ name.charCodeAt(i)) >>> 0;
  }
  return h.toString(36).slice(-8);
}

/** 排行榜 view 的原始列（新舊 view 共用；新 view 才有 public_code） */
type LeaderboardRawRow = {
  public_code?: string | null;
  period_month?: string | null;
  display_name: string | null;
  points: number | null;
  total_km: number | string | null;
  runs?: number | string | null;
};

/** 把 view 的原始列轉成前端用的 LeaderRow（PUBLIC 型別見 types.ts） */
function toLeaderRows(rows: LeaderboardRawRow[]): LeaderRow[] {
  return rows.map((d) => ({
    public_code: d.public_code || legacyPublicCode(d.display_name ?? "匿名會員"),
    name: d.display_name ?? "匿名會員",
    total_km: Number(d.total_km),
    runs: Number(d.runs ?? 0),
    points: Number(d.points ?? 0),
  }));
}

/** 月度排行榜（快取 60 秒，首頁 + 排行榜頁用） */
export function getCachedMonthlyLeaderboard(
  month: string,
  limit = 10
): Promise<LeaderRow[]> {
  return unstable_cache(
    cache(async (): Promise<LeaderRow[]> => {
      const supabase = anonClient();
      if (!supabase) return [];
      const { data, error } = await supabase
        .from("monthly_leaderboard")
        .select("public_code, period_month, total_km, runs, display_name, points")
        .eq("period_month", month)
        .order("total_km", { ascending: false })
        .limit(limit);
      if (!error) return toLeaderRows((data as LeaderboardRawRow[]) ?? []);

      console.warn(
        "[leaderboard] monthly_leaderboard.public_code 不存在，改用顯示名稱摘要（請執行 supabase/migration-leaderboard-no-id.sql）：",
        error.message
      );
      const legacy = await supabase
        .from("monthly_leaderboard")
        .select("period_month, total_km, runs, display_name, points")
        .eq("period_month", month)
        .order("total_km", { ascending: false })
        .limit(limit);
      return legacy.error
        ? []
        : toLeaderRows((legacy.data as LeaderboardRawRow[]) ?? []);
    }),
    ["monthly-leaderboard", month, String(limit)],
    { revalidate: 60 }
  )();
}

/**
 * 總排行榜（快取 60 秒，排行榜頁用）。
 *
 * M-06／M-07（2026-12-11）：
 *   · 舊版 select 沒有 runs，view 也沒有這個欄位 → 每一列都顯示「0 次提交」。
 *     現在優先讀 view 的 runs（migration-20261211-leaderboard-runs.sql）；
 *     migration 未貼時退回不含 runs 的查詢，畫面照常，只是次數顯示 0。
 *   · 預設上限由 20 提高到 500：現有 25 位會員，舊上限讓後 5 名完全
 *     不出現在總榜，搜尋也搜不到。
 */
export function getCachedAllTimeLeaderboard(limit = 500): Promise<LeaderRow[]> {
  return unstable_cache(
    cache(async (): Promise<LeaderRow[]> => {
      const supabase = anonClient();
      if (!supabase) return [];
      const ordered = () =>
        supabase
          .from("public_leaderboard")
          .select("*")
          .order("total_km", { ascending: false })
          .order("points", { ascending: false })
          .limit(limit);

      // ① 新 view（public_code + runs）
      const full = await supabase
        .from("public_leaderboard")
        .select("public_code, display_name, points, total_km, runs")
        .order("total_km", { ascending: false })
        .order("points", { ascending: false })
        .limit(limit);
      if (!full.error) return toLeaderRows((full.data as LeaderboardRawRow[]) ?? []);

      // ② 有 public_code 但未有 runs（leaderboard-runs migration 未貼）
      const noRuns = await supabase
        .from("public_leaderboard")
        .select("public_code, display_name, points, total_km")
        .order("total_km", { ascending: false })
        .order("points", { ascending: false })
        .limit(limit);
      if (!noRuns.error) {
        console.warn(
          "[leaderboard] public_leaderboard.runs 不存在，次數顯示 0（請執行 supabase/migration-20261211-leaderboard-runs.sql）"
        );
        return toLeaderRows((noRuns.data as LeaderboardRawRow[]) ?? []);
      }

      // ③ 最舊 view：連 public_code 都沒有
      console.warn(
        "[leaderboard] public_leaderboard.public_code 不存在，改用顯示名稱摘要（請執行 supabase/migration-leaderboard-no-id.sql）：",
        noRuns.error.message
      );
      const legacy = await ordered();
      return legacy.error
        ? []
        : toLeaderRows((legacy.data as LeaderboardRawRow[]) ?? []);
    }),
    ["all-time-leaderboard", String(limit)],
    { revalidate: 60 }
  )();
}

/** 前台：已上架且尚未過期的活動（單次查詢上限 50 筆，Q6） */
export async function getPublishedEvents(limit = 50): Promise<Event[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  const { data } = await supabase
    .from("events")
    .select("*")
    .eq("status", "published")
    .gte("event_date", todayISO())
    .order("event_date", { ascending: true })
    .order("sort_order", { ascending: false })
    .limit(limit);

  return (data as Event[]) ?? [];
}

/** 後台：全部活動（含 draft）；includeArchived=false 時排除已下架 */
export async function getAdminEvents(includeArchived = false): Promise<Event[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  let query = supabase
    .from("events")
    .select("*")
    // 2026-11-23：排除賽事（series='race'）——它們在「賽事」分頁管理，
    // 出現在一般活動表單只會被誤改狀態（photos→published 之類）。
    // 用 or(...) 是因為 PostgREST 的 neq 對 NULL 不成立：series 為 NULL 的
    // 一般活動必須保留（見 migration-races.sql 的既有教訓）。
    .or("series.is.null,series.neq.race")
    .order("event_date", { ascending: false })
    .limit(200);

  if (!includeArchived) query = query.neq("status", "archived");

  const { data } = await query;
  return (data as Event[]) ?? [];
}

/** 月度排行榜（依當月已確認公里數） */
export async function getMonthlyLeaderboard(
  month: string = currentMonth(),
  limit = 10
): Promise<LeaderRow[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  // Q3：改用 monthly_leaderboard view（Schema R6 §3），一次拿到統計 + 暱稱 + 積分
  const { data, error } = await supabase
    .from("monthly_leaderboard")
    .select("public_code, period_month, total_km, runs, display_name, points")
    .eq("period_month", month)
    .order("total_km", { ascending: false })
    .limit(limit);

  if (!error) return toLeaderRows((data as LeaderboardRawRow[]) ?? []);

  // P1-A 部署順序保險（說明見 legacyPublicCode）
  console.warn(
    "[leaderboard] monthly_leaderboard.public_code 不存在，改用顯示名稱摘要（請執行 supabase/migration-leaderboard-no-id.sql）：",
    error.message
  );
  const legacy = await supabase
    .from("monthly_leaderboard")
    .select("period_month, total_km, runs, display_name, points")
    .eq("period_month", month)
    .order("total_km", { ascending: false })
    .limit(limit);
  return legacy.error
    ? []
    : toLeaderRows((legacy.data as LeaderboardRawRow[]) ?? []);
}

/** 總排行榜（依累積總公里數 + 積分） */
export async function getAllTimeLeaderboard(limit = 20): Promise<LeaderRow[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("public_leaderboard")
    .select("public_code, display_name, points, total_km")
    .order("total_km", { ascending: false })
    .order("points", { ascending: false })
    .limit(limit);

  if (!error) return toLeaderRows((data as LeaderboardRawRow[]) ?? []);

  // P1-A 部署順序保險（說明見 legacyPublicCode）
  console.warn(
    "[leaderboard] public_leaderboard.public_code 不存在，改用顯示名稱摘要（請執行 supabase/migration-leaderboard-no-id.sql）：",
    error.message
  );
  const legacy = await supabase
    .from("public_leaderboard")
    .select("display_name, points, total_km")
    .order("total_km", { ascending: false })
    .order("points", { ascending: false })
    .limit(limit);
  return legacy.error
    ? []
    : toLeaderRows((legacy.data as LeaderboardRawRow[]) ?? []);
}

/** 某會員某月的累積（只計已確認） */
export async function getUserMonthKm(
  userId: string,
  month: string = currentMonth()
): Promise<{ km: number; runs: number; pendingKm: number }> {
  const supabase = await createClient();
  if (!supabase)
    return { km: 0, runs: 0, pendingKm: 0 };

  const { data } = await supabase
    .from("run_submissions")
    .select("km, status")
    .eq("user_id", userId)
    .eq("period_month", month);

  const rows = (data ?? []) as { km: number; status: string }[];
  const approved = rows.filter((r) => r.status === "approved");
  const pending = rows.filter((r) => r.status === "pending");

  return {
    km: approved.reduce((s, r) => s + Number(r.km), 0),
    runs: approved.length,
    pendingKm: pending.reduce((s, r) => s + Number(r.km), 0),
  };
}

/** 會員自己的提交紀錄 */
export async function getUserSubmissions(
  userId: string,
  limit = 50
): Promise<RunSubmission[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  const { data } = await supabase
    .from("run_submissions")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(limit);

  const rows = (data as RunSubmission[]) ?? [];
  return await attachImageUrls(rows);
}

/** 為提交紀錄產生可讀的圖片網址（私有 bucket 用 signed URL） */
export async function attachImageUrls(
  rows: RunSubmission[]
): Promise<RunSubmission[]> {
  const supabase = await createClient();
  if (!supabase || !rows.length) return rows;

  const paths = rows.map((r) => r.image_path).filter(Boolean);
  if (!paths.length) return rows;

  const { data } = await supabase.storage
    .from("run-screenshots")
    .createSignedUrls(paths, 60 * 60);

  const urlMap = new Map<string, string>();
  (data ?? []).forEach((item) => {
    if (item.path && item.signedUrl) urlMap.set(item.path, item.signedUrl);
  });

  return rows.map((r) => ({ ...r, image_url: urlMap.get(r.image_path) ?? null }));
}

/** 會員的優惠券 */
export async function getUserCoupons(userId: string): Promise<Coupon[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  const { data } = await supabase
    .from("coupons")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(500);

  return (data as Coupon[]) ?? [];
}

/** 會員的積分明細 */
export async function getUserPoints(
  userId: string,
  limit = 30
): Promise<PointTransaction[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  const { data } = await supabase
    .from("point_transactions")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(limit);

  return (data as PointTransaction[]) ?? [];
}

/** 會員的訓練紀錄 */
export async function getUserCheckins(
  userId: string,
  limit = 30
): Promise<TrainingCheckin[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  const { data } = await supabase
    .from("training_checkins")
    .select("*, session:training_sessions(*)")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(limit);

  return (data as unknown as TrainingCheckin[]) ?? [];
}

/**
 * 會員自己已報名的活動 id 集合（T-26；/events 的「已報名」狀態）。
 * RLS：event_reg_select_own_or_admin——只讀得到自己的列。
 * 查詢失敗回空陣列（頁面照常渲染，只是全部顯示「站內報名」按鈕）；
 * 開發模式下印出錯誤，避免靜默失敗。
 */
export async function getMyEventRegistrations(userId: string): Promise<string[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("event_registrations")
    .select("event_id")
    .eq("user_id", userId)
    // cancel_requested 仍算已報名（管理員未批准前不應從「已報名」消失）
    .in("status", ["registered", "cancel_requested"])
    .limit(500);

  logQueryError("getMyEventRegistrations", error);
  return ((data as { event_id: string }[]) ?? []).map((r) => r.event_id);
}

/**
 * 會員自己的 HYROX 報名（含付款狀態／審核備註／報名表三題），給 /dashboard 顯示。
 *
 * 不快取（個人化資料）。RLS 的 event_reg_select_own_or_admin 已限制只能讀自己的列，
 * 這裡再帶 user_id 條件，雙重把關。
 * 付款截圖只回 path、不回 URL：會員端不需要看自己的截圖，也避免簽出多餘的連結。
 */
/**
 * 會員自己報名紀錄的欄位。
 *
 * 後三欄（selected_tier_id / selected_tier_label / custom_answers）由
 * migration-20261208-hyrox-form-builder.sql 新增；未貼時 select 會整支 400（42703），
 * 所以先用已登入的 client 探測一次（見 hasColumnForServer），缺欄就退回舊欄位清單，
 * 舊會員頁照常運作——不會因為 migration 還沒貼就整頁掛掉。
 */
const MY_HYROX_REG_LEADING_COLUMNS =
  "id,event_id,user_id,status,payment_status,payment_proof_path," +
  "payment_amount_cents,group_pref,weekly_freq,longest_run,";
const MY_HYROX_REG_TIER_COLUMNS =
  "selected_tier_id,selected_tier_label,custom_answers,";
/** 證明圖片已過保留期清除的時間（migration-20261219-storage-retention.sql） */
const MY_HYROX_REG_PURGED_COLUMNS = "proof_purged_at,";
const MY_HYROX_REG_TRAILING_COLUMNS =
  "disclaimer_accepted_at,reviewed_by,reviewed_at,admin_note,created_at," +
  "event:events(id,title,series,event_date,end_date,start_time,location," +
  "fee_cents,payment_phone,payment_note,status,cover_path)";

type ServerSupabase = NonNullable<Awaited<ReturnType<typeof createClient>>>;

/**
 * 用「呼叫端自己的 client」探測某表某欄是否存在（schema-probe 的 authed 版）。
 *
 * 為什麼不能直接用 schema-probe 的 hasColumn：那支用 anon client，
 * event_registrations 的可見性由 RLS／表層授權決定，anon 問不出真答案；
 * 已登入會員對自己的列有 SELECT，`select(column).limit(0)` 就能分辨：
 *   欄位不存在 → 42703／PGRST204；欄位存在 → 200 + 空陣列（limit 0 不取列）。
 * 任何其他錯誤一律當「現在不能用這一欄」，安靜退回舊 select，絕不 throw。
 * 快取：true 永久、false 60 秒（站主貼完 migration 不必等重新部署）。
 */
const authedColumnCache = new Map<
  string,
  { promise: Promise<boolean>; expiresAt: number }
>();

function hasColumnForServer(
  supabase: ServerSupabase,
  table: "event_registrations",
  column: "selected_tier_id" | "proof_purged_at"
): Promise<boolean> {
  const key = `${table}.${column}.authed`;
  const hit = authedColumnCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.promise;

  const pending = (async (): Promise<boolean> => {
    try {
      const { error } = await supabase.from(table).select(column).limit(0);
      if (!error) return true;
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? String((error as { code?: unknown }).code ?? "")
          : "";
      if (code !== "42703" && code !== "PGRST204") {
        console.warn(
          `[queries] ${table}(${column}) 探測失敗（當作不存在）：`,
          (error as { message?: unknown }).message
        );
      }
      return false;
    } catch (err) {
      console.warn(`[queries] ${table}(${column}) 探測例外：`, err);
      return false;
    }
  })();

  authedColumnCache.set(key, { promise: pending, expiresAt: Number.POSITIVE_INFINITY });
  void pending.then((exists) => {
    authedColumnCache.set(key, {
      promise: pending,
      expiresAt: exists ? Number.POSITIVE_INFINITY : Date.now() + 60_000,
    });
  });

  return pending;
}

export async function getMyHyroxRegistrations(
  userId: string
): Promise<HyroxRegistration[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  const [hasTierColumns, hasPurged] = await Promise.all([
    hasColumnForServer(supabase, "event_registrations", "selected_tier_id"),
    // migration-20261219-storage-retention.sql 未貼 → 不選 proof_purged_at（唔好 42703）
    hasColumnForServer(supabase, "event_registrations", "proof_purged_at"),
  ]);
  const columns =
    MY_HYROX_REG_LEADING_COLUMNS +
    (hasTierColumns ? MY_HYROX_REG_TIER_COLUMNS : "") +
    (hasPurged ? MY_HYROX_REG_PURGED_COLUMNS : "") +
    MY_HYROX_REG_TRAILING_COLUMNS;

  const { data, error } = await supabase
    .from("event_registrations")
    .select(columns)
    .eq("user_id", userId)
    // cancel_requested 仍佔名額、仍是會員的報名，不可從清單消失
    .in("status", ["registered", "cancel_requested"])
    .order("created_at", { ascending: false })
    .limit(50);

  logQueryError("getMyHyroxRegistrations", error);

  // 同一支查詢會連免費活動的報名一起取回；HYROX 頁只列系列場次
  return ((data as unknown as HyroxRegistration[]) ?? []).filter(
    (r) => r.event?.series === "hyrox"
  );
}

/* ================= 後台查詢 ================= */
/**
 * 注意：run_submissions 有兩條指向 profiles 的外鍵（user_id / reviewed_by），
 * training_checkins 也有兩條（user_id / confirmed_by）。
 * PostgREST 必須用 `!外鍵約束名` 明確指定，否則會回 PGRST201 歧義錯誤。
 */
const RUN_PROFILE = "profile:profiles!run_submissions_user_id_fkey(id, display_name, avatar_url)";
const CHECKIN_PROFILE = "profile:profiles!training_checkins_user_id_fkey(id, display_name)";

/** 開發模式下把被吞掉的查詢錯誤印出來，避免又出現「頁面空白但沒報錯」 */
function logQueryError(where: string, error: { message: string } | null) {
  if (error && process.env.NODE_ENV !== "production") {
    console.error(`[queries] ${where} failed:`, error.message);
  }
}

export async function getPendingSubmissions(): Promise<RunSubmission[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("run_submissions")
    .select(`*, ${RUN_PROFILE}`)
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(200);

  logQueryError("getPendingSubmissions", error);
  return await attachImageUrls((data as unknown as RunSubmission[]) ?? []);
}

export async function getSubmissionsByStatus(
  status: "pending" | "approved" | "rejected",
  limit = 100
): Promise<RunSubmission[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("run_submissions")
    .select(`*, ${RUN_PROFILE}`)
    .eq("status", status)
    .order("created_at", { ascending: false })
    .limit(limit);

  logQueryError("getSubmissionsByStatus", error);
  return await attachImageUrls((data as unknown as RunSubmission[]) ?? []);
}

/**
 * 每公里積分（app_settings.points_per_km；DB 內建預設 1）。
 *
 * 為什麼需要：核准跑步提交的二次確認必須對管理員講清楚「會加幾分」
 * （P1-1 防誤按）。這個值後台可調（見 migration-points-r1-2-earn.sql 的
 * setting_num('points_per_km', 1)），所以不能在前端寫死 1，
 * 否則二次確認顯示的數字與實際加分不一致 —— 「按之前知道後果」正是它的意義。
 *
 * 讀不到（未設定／查詢失敗／未配置 Supabase）一律回 1：與 DB 預設值一致，
 * 寧可保守也不謊報。刻意不加 unstable_cache：admin 頁面是 force-dynamic，
 * 而且管理員剛改完規則就該看到新值。
 */
export async function getPointsPerKm(): Promise<number> {
  try {
    const supabase = await createClient();
    if (!supabase) return 1;

    const { data, error } = await supabase
      .from("app_settings")
      .select("value")
      .eq("key", "points_per_km")
      .maybeSingle();

    if (error || !data) return 1;

    const raw = (data as { value: unknown }).value;
    const n = typeof raw === "number" ? raw : Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : 1;
  } catch {
    return 1;
  }
}

export async function getPendingCheckins(): Promise<TrainingCheckin[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("training_checkins")
    .select(`*, session:training_sessions(*), ${CHECKIN_PROFILE}`)
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(200);

  logQueryError("getPendingCheckins", error);
  return (data as unknown as TrainingCheckin[]) ?? [];
}

/** 全部會員（後台手動發券用） */
export async function getAllMembers(): Promise<
  { id: string; display_name: string | null }[]
> {
  const supabase = await createClient();
  if (!supabase) return [];

  const { data } = await supabase
    .from("profiles")
    .select("id, display_name")
    .order("created_at", { ascending: true })
    .limit(500);

  return (data as { id: string; display_name: string | null }[]) ?? [];
}

export interface QualifiedRow {
  user_id: string;
  name: string | null;
  email: string | null;
  total_km: number;
  runs: number;
  has_coupon: boolean;
}

/** 後台：某月達標名單（≥300km） */
export async function getQualifiedList(
  month: string = currentMonth()
): Promise<QualifiedRow[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  const { data, error } = await supabase.rpc("monthly_qualified_list", {
    p_month: month,
  });
  if (error || !data) return [];

  return ((data as unknown as QualifiedRow[]) ?? []).map((r) => ({
    ...r,
    total_km: Number(r.total_km),
    runs: Number(r.runs),
  }));
}

/** 後台：某月所有人的累積（含未達標，供參考） */
export async function getMonthOverview(month: string = currentMonth()) {
  const supabase = await createClient();
  if (!supabase) return [];

  const { data } = await supabase
    .from("monthly_running_stats")
    .select("user_id, period_month, total_km, runs")
    .eq("period_month", month)
    .order("total_km", { ascending: false })
    .limit(200);

  const rows = (data as MonthlyStat[]) ?? [];
  if (!rows.length) return [];

  const ids = rows.map((r) => r.user_id);
  const { data: profiles } = await supabase
    .from("profiles")
    .select("id, display_name")
    .in("id", ids);
  const pmap = new Map<string, string>(
    ((profiles as Profile[]) ?? []).map((p) => [p.id, p.display_name ?? "匿名"])
  );

  return rows.map((r) => ({ ...r, name: pmap.get(r.user_id) ?? "匿名" }));
}

export async function getAllCoupons(limit = 200): Promise<Coupon[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  const { data } = await supabase
    .from("coupons")
    // 2026-09-25 修復：coupons 有兩個 FK 指向 profiles（user_id、redeemed_by），
    // 不加 hint 會觸發 PGRST201「more than one relationship」導致整表查回空陣列，
    // 後台總覽顯示 3 張、列表卻顯示 0 張。明確指定走 user_id 的 FK。
    .select("*, profile:profiles!coupons_user_id_fkey(id, display_name)")
    .order("created_at", { ascending: false })
    .limit(limit);

  return (data as unknown as Coupon[]) ?? [];
}

export async function getAdminCounts() {
  const supabase = await createClient();
  if (!supabase)
    return { pendingRuns: 0, pendingCheckins: 0, coupons: 0, members: 0 };

  const [{ count: pendingRuns }, { count: pendingCheckins }, { count: coupons }, { count: members }] =
    await Promise.all([
      supabase
        .from("run_submissions")
        .select("*", { count: "exact", head: true })
        .eq("status", "pending"),
      supabase
        .from("training_checkins")
        .select("*", { count: "exact", head: true })
        .eq("status", "pending"),
      supabase
        .from("coupons")
        .select("*", { count: "exact", head: true })
        .eq("status", "active"),
      supabase.from("profiles").select("*", { count: "exact", head: true }),
    ]);

  return {
    pendingRuns: pendingRuns ?? 0,
    pendingCheckins: pendingCheckins ?? 0,
    coupons: coupons ?? 0,
    members: members ?? 0,
  };
}

export { monthLabel };

/* =============================================================
   教練資料（2026-09-29）
   ⚠️ 需先執行 supabase/migration-coaches.sql 建立 coaches 表
   ============================================================= */

export interface Coach {
  id: string;
  name: string;
  specialty: string | null;
  bio: string | null;
  photo_path: string | null;
  /**
   * 教練頭像（1:1，前台 /coaches 頭像群以圓形顯示）。
   * migration-20261218-coach-avatar.sql 新增；未跑 migration 時一律 null（前台回退姓氏首字圓）。
   * 教練卡照片（3:4）仍用 photo_path，兩者獨立。
   */
  avatar_path: string | null;
  sort_order: number;
  is_visible: boolean;
}

/**
 * 前台用：只取 is_visible = true 的教練，依 sort_order 排序。
 * 用 anonClient（RLS 的 coaches_select_public 政策保證只讀得到已顯示的）。
 * 若表尚未建立或查詢失敗，回傳空陣列（頁面會顯示「待補充」而不會壞掉）。
 *
 * avatar_path 由 migration-20261218-coach-avatar.sql 新增：PostgREST 只要 select
 * 碰到不存在的欄位就整支 400（42703），所以先用 hasColumn 探測，未跑 migration 時
 * 退回不含該欄的舊 select、avatar_path 一律 null（前台自動顯示姓氏首字圓）。
 * coaches 以 anonClient 讀（coaches_select_public 准 anon 讀已顯示列），
 * 而欄位存在性在 PostgREST 解析階段就判斷，故 anon 探測有效。
 * 負面答案快取 60 秒 ＋ 本查詢 unstable_cache 60 秒：站主貼完 SQL 最多 120 秒自動生效。
 */
export function getVisibleCoaches(limit = 50): Promise<Coach[]> {
  return unstable_cache(
    cache(async (): Promise<Coach[]> => {
      const supabase = anonClient();
      if (!supabase) return [];
      const hasAvatar = await hasColumn("coaches", "avatar_path");
      const cols = hasAvatar
        ? "id, name, specialty, bio, photo_path, avatar_path, sort_order, is_visible"
        : "id, name, specialty, bio, photo_path, sort_order, is_visible";
      const { data, error } = await supabase
        .from("coaches")
        .select(cols)
        .eq("is_visible", true)
        .order("sort_order", { ascending: true })
        .order("created_at", { ascending: true })
        .limit(limit);
      if (error || !data?.length) return [];
      // select 字串是變數（依 hasAvatar 二選一），型別推導不到欄位形狀 → 同本站既有慣例經 unknown 轉型
      return (data as unknown as Coach[]).map((c) => ({
        id: c.id,
        name: c.name,
        specialty: c.specialty ?? null,
        bio: c.bio ?? null,
        photo_path: c.photo_path ?? null,
        avatar_path: hasAvatar ? (c.avatar_path ?? null) : null,
        sort_order: Number(c.sort_order ?? 0),
        is_visible: true,
      }));
    }),
    ["visible-coaches", String(limit)],
    { revalidate: 60 }
  )();
}

/* ── 後台「今日工作台」唯讀查詢（IA 重整第一階段 20261114）─────────────
 *
 * 全部唯讀：不改任何表、不呼叫任何寫入 API、不動 RLS。
 * 每個數字都回 `number | null`，語意刻意分成兩種：
 *   null → 「查詢失敗」，畫面顯示「—」
 *   0    → 「查了，真的是 0」
 * 這個區分是整頁的前提。首頁若把失敗畫成 0，管理員會以為「今天沒事」，
 * 而實際上只是查詢掛掉——那比空白更危險。
 *
 * 為什麼不用 unstable_cache：後台資料要「重新整理就看到最新」，
 * 管理員剛審完一筆就跑回首頁，看到舊數字會以為沒生效。
 * ──────────────────────────────────────────────────────────────────── */

/** 計數結果 → number | null（error 或 count 為 null 一律視為「不知道」） */
function countOrNull(result: {
  count: number | null;
  error: { message?: string } | null;
}): number | null {
  if (result.error) {
    if (process.env.NODE_ENV !== "production") {
      console.error("[admin-workbench] count failed:", result.error.message);
    }
    return null;
  }
  return result.count ?? null;
}

/** 'YYYY-MM' → { year, month }；格式不對回 null */
function monthParts(month: string): { year: number; month: number } | null {
  const matched = /^(\d{4})-(\d{2})$/.exec(month);
  if (!matched) return null;
  return { year: Number(matched[1]), month: Number(matched[2]) };
}

/** 「等你處理」五張卡的數字 */
export interface AdminTodoCounts {
  pendingRuns: number | null;
  pendingCheckins: number | null;
  pendingRedemptions: number | null;
  pendingHyroxPayments: number | null;
  /** 待審核的完賽成績（hyrox_results.status='pending'）。
   *  migration 未跑時表不存在 → null（徽章顯示「–」，與其他分頁同處理）。 */
  pendingHyroxResults: number | null;
}

/**
 * 首頁區塊 1「等你處理」：五個待辦數字。
 *
 * 狀態值域（寫死在五支查詢裡，改了要同步 schema）：
 *   run_submissions.status      pending | approved | rejected
 *   training_checkins.status    pending | approved | rejected
 *   reward_redemptions.status   pending_approval | pending | completed | cancelled
 *   event_registrations         payment_status = pending_review 且 status = registered
 *   hyrox_results.status        pending | approved | rejected
 */
/**
 * 會員申請待核數（2026-12-14）：班表／HYROX 取消申請 + 成績修改待核。
 *
 * 為什麼獨立一支而不併入 getAdminTodoCounts：
 *   這三張表的取消／待核欄位由 migration-20261214 新增；未貼時
 *   `.eq('status','cancel_requested')` 與 `.not('pending_edit','is',null)`
 *   都會出錯。這裡回 null 讓分頁標籤顯示「—」（不顯示 0，避免
 *   「今天沒事」的錯誤安心感），其他待辦數字不受影響。
 */
export async function getMemberRequestCounts(): Promise<{
  cancellations: number | null;
  edits: number | null;
  total: number | null;
}> {
  const supabase = await createClient();
  if (!supabase) return { cancellations: null, edits: null, total: null };

  const [training, events, edits] = await Promise.all([
    supabase
      .from("training_checkins")
      .select("id", { count: "exact", head: true })
      .eq("status", "cancel_requested"),
    supabase
      .from("event_registrations")
      .select("id", { count: "exact", head: true })
      .eq("status", "cancel_requested"),
    supabase
      .from("hyrox_results")
      .select("id", { count: "exact", head: true })
      .not("pending_edit", "is", null),
  ]);

  const cancellations =
    training.error || events.error
      ? null
      : (training.count ?? 0) + (events.count ?? 0);
  const editCount = edits.error ? null : (edits.count ?? 0);

  return {
    cancellations,
    edits: editCount,
    total:
      cancellations === null || editCount === null ? null : cancellations + editCount,
  };
}

export async function getAdminTodoCounts(): Promise<AdminTodoCounts> {
  const supabase = await createClient();
  if (!supabase) {
    return {
      pendingRuns: null,
      pendingCheckins: null,
      pendingRedemptions: null,
      pendingHyroxPayments: null,
      pendingHyroxResults: null,
    };
  }

  const [runs, checkins, redemptions, hyrox, hyroxResults] = await Promise.all([
    supabase
      .from("run_submissions")
      .select("id", { count: "exact", head: true })
      .eq("status", "pending"),
    supabase
      .from("training_checkins")
      .select("id", { count: "exact", head: true })
      .eq("status", "pending"),
    supabase
      .from("reward_redemptions")
      .select("id", { count: "exact", head: true })
      .eq("status", "pending_approval"),
    supabase
      .from("event_registrations")
      .select("id", { count: "exact", head: true })
      .eq("status", "registered")
      .eq("payment_status", "pending_review"),
    supabase
      .from("hyrox_results")
      .select("id", { count: "exact", head: true })
      .eq("status", "pending"),
  ]);

  return {
    pendingRuns: countOrNull(runs),
    pendingCheckins: countOrNull(checkins),
    pendingRedemptions: countOrNull(redemptions),
    pendingHyroxPayments: countOrNull(hyrox),
    // 完賽成績表不存在（migration 未跑）是預期狀態不是 bug：
    // 靜默回 null（不走 countOrNull——那個會在 dev 模式印 console.error，
    // 這裡的降級要求是零 console 輸出），徽章顯示「–」。
    pendingHyroxResults: hyroxResults.error ? null : (hyroxResults.count ?? null),
  };
}

/** 首頁區塊 2 的單場資料 */
export interface AdminUpcomingSession {
  id: string;
  session_date: string;
  start_time: string | null;
  end_time: string | null;
  title: string;
  location: string | null;
  location_override: string | null;
  capacity: number;
  status: "open" | "closed" | "cancelled";
  class_name: string | null;
  color_key: string | null;
  /** 已報名＝該場簽到紀錄中非 rejected 的筆數（DB 沒有獨立報名表，見下方註釋） */
  registered: number;
  /** 已簽到＝status = approved 的筆數 */
  checked_in: number;
}

type UpcomingRow = {
  id: string;
  session_date: string;
  start_time: string | null;
  end_time: string | null;
  title: string;
  location: string | null;
  location_override: string | null;
  capacity: number;
  status: "open" | "closed" | "cancelled";
  class: { name: string | null; color_key: string | null } | null;
};

/**
 * 首頁區塊 2「今日與未來 3 天場次」。
 *
 * 「已報名／已簽到」的來源：本專案沒有獨立的報名表，會員按下報名就是
 * 在 training_checkins 插一列（status 預設 pending，管理員確認後 approved）。
 * 所以「已報名」= 非 rejected 的簽到列，「已簽到」= approved 的簽到列。
 * 兩者都取，是為了讓首頁的數字能對得上 /admin/schedule 的「已簽 N／名額」。
 *
 * 簽到筆數用「一次 .in() 查回全部再在記憶體統計」，避免每場一次查詢的 N+1。
 */
export async function getAdminUpcomingSessions(
  days = 3
): Promise<{ ok: boolean; rows: AdminUpcomingSession[] }> {
  const supabase = await createClient();
  if (!supabase) return { ok: false, rows: [] };

  const from = todayISO();
  const to = shiftISODate(from, days);

  const { data, error } = await supabase
    .from("training_sessions")
    .select(
      "id, session_date, start_time, end_time, title, location, location_override, capacity, status, class:training_classes(name, color_key)"
    )
    .gte("session_date", from)
    .lte("session_date", to)
    .order("session_date", { ascending: true })
    .order("start_time", { ascending: true })
    .order("id", { ascending: true });

  if (error || !data) {
    if (process.env.NODE_ENV !== "production") {
      console.error("[admin-workbench] sessions failed:", error?.message);
    }
    return { ok: false, rows: [] };
  }

  const rows = data as unknown as UpcomingRow[];
  if (!rows.length) return { ok: true, rows: [] };

  const ids = rows.map((r) => r.id);
  const { data: checkinData, error: checkinError } = await supabase
    .from("training_checkins")
    .select("session_id, status")
    .in("session_id", ids);

  // 簽到統計失敗不讓整個區塊變成「讀不到」：場次本身是好的，只是人數不知道 → 0/0 會誤導，
  // 所以標成 -1 讓畫面顯示「—」。
  const checkinsKnown = !checkinError;
  const registeredMap = new Map<string, number>();
  const approvedMap = new Map<string, number>();
  if (checkinsKnown) {
    for (const row of (checkinData ?? []) as {
      session_id: string;
      status: string;
    }[]) {
      if (row.status !== "rejected" && row.status !== "cancelled") {
        registeredMap.set(
          row.session_id,
          (registeredMap.get(row.session_id) ?? 0) + 1
        );
      }
      if (row.status === "approved") {
        approvedMap.set(
          row.session_id,
          (approvedMap.get(row.session_id) ?? 0) + 1
        );
      }
    }
  }

  return {
    ok: true,
    rows: rows.map((row) => {
      const cls = Array.isArray(row.class) ? row.class[0] ?? null : row.class;
      return {
        id: row.id,
        session_date: row.session_date,
        start_time: row.start_time,
        end_time: row.end_time,
        title: row.title,
        location: row.location,
        location_override: row.location_override,
        capacity: Number(row.capacity ?? 0),
        status: row.status,
        class_name: cls?.name ?? null,
        color_key: cls?.color_key ?? null,
        registered: checkinsKnown ? registeredMap.get(row.id) ?? 0 : -1,
        checked_in: checkinsKnown ? approvedMap.get(row.id) ?? 0 : -1,
      };
    }),
  };
}

/** 某個月班表的發布狀態；missing = training_months 沒有這一列（從未建立） */
export type AdminMonthPublishState =
  | "published"
  | "draft"
  | "missing"
  | null;

/** 首頁區塊 4「本月進度」 */
export interface AdminMonthProgress {
  ok: boolean;
  month: string;
  monthText: string;
  sessionCount: number | null;
  publishState: AdminMonthPublishState;
  nextMonth: string;
  nextMonthText: string;
  nextSessionCount: number | null;
  nextState: AdminMonthPublishState;
}

/**
 * 首頁區塊 4「本月進度」：本月／下月的場次數與發布狀態。
 *
 * `training_months` 是 (year, month) 複合主鍵、status in ('draft','published')。
 * **該月沒有列就是 missing（未建立）**，不能當成 draft——這兩件事對管理員
 * 的意義完全不同（「還沒排」vs「排好了但沒發布」）。
 */
export async function getAdminMonthProgress(): Promise<AdminMonthProgress> {
  const month = currentMonth();
  const nextMonth = addMonths(month, 1);
  const base: AdminMonthProgress = {
    ok: false,
    month,
    monthText: monthLabel(month),
    sessionCount: null,
    publishState: null,
    nextMonth,
    nextMonthText: monthLabel(nextMonth),
    nextSessionCount: null,
    nextState: null,
  };

  const supabase = await createClient();
  if (!supabase) return base;

  const curParts = monthParts(month);
  const nextParts = monthParts(nextMonth);
  if (!curParts || !nextParts) return base;

  const curRange = trainingMonthRange(curParts.year, curParts.month);
  const nextRange = trainingMonthRange(nextParts.year, nextParts.month);

  const [curMonthRow, nextMonthRow, curSessions, nextSessions] =
    await Promise.all([
      supabase
        .from("training_months")
        .select("status")
        .eq("year", curParts.year)
        .eq("month", curParts.month)
        .maybeSingle(),
      supabase
        .from("training_months")
        .select("status")
        .eq("year", nextParts.year)
        .eq("month", nextParts.month)
        .maybeSingle(),
      curRange
        ? supabase
            .from("training_sessions")
            .select("id", { count: "exact", head: true })
            .gte("session_date", curRange.from)
            .lte("session_date", curRange.to)
        : Promise.resolve({ count: null, error: null }),
      nextRange
        ? supabase
            .from("training_sessions")
            .select("id", { count: "exact", head: true })
            .gte("session_date", nextRange.from)
            .lte("session_date", nextRange.to)
        : Promise.resolve({ count: null, error: null }),
    ]);

  const publishState: AdminMonthPublishState = curMonthRow.error
    ? null
    : (curMonthRow.data?.status as "draft" | "published" | undefined) ?? "missing";
  const nextState: AdminMonthPublishState = nextMonthRow.error
    ? null
    : (nextMonthRow.data?.status as "draft" | "published" | undefined) ?? "missing";

  return {
    ok: !curMonthRow.error && !nextMonthRow.error,
    month,
    monthText: monthLabel(month),
    sessionCount: countOrNull(curSessions),
    publishState,
    nextMonth,
    nextMonthText: monthLabel(nextMonth),
    nextSessionCount: countOrNull(nextSessions),
    nextState,
  };
}

/** 首頁區塊 4「需要你決定」的單一條目 */
export interface AdminDecisionItem {
  key: string;
  text: string;
  href: string;
  tone: "warn" | "info";
}

/**
 * 首頁區塊 4「需要你決定」：只放「管理員不做，會員就會卡住」的事。
 *
 * 現階段三條規則（全部沿用既有欄位，沒有新增功能）：
 *   1. 本月班表不是 published → 會員看不到本月課表
 *   2. 下月班表 missing / draft  → 月底前不處理，下個月就沒課表
 *   3. HYROX 場次已上架但 payment_qr_path 為 null → 會員無法付款
 *
 * 「班表狀態」由呼叫端傳入（頁面已經為了區塊 4 查過一次），避免同一頁
 * 對同一張表查兩次；本函式自己只多查一支 HYROX 收款碼計數。
 */
export async function getAdminDecisions(
  progress: AdminMonthProgress
): Promise<{ ok: boolean; items: AdminDecisionItem[] }> {
  const supabase = await createClient();
  if (!supabase) return { ok: false, items: [] };

  const { count: hyroxMissingQr, error: hyroxError } = await supabase
    .from("events")
    .select("id", { count: "exact", head: true })
    .eq("series", "hyrox")
    .eq("status", "published")
    .is("payment_qr_path", null);

  const items: AdminDecisionItem[] = [];

  if (progress.ok) {
    if (progress.publishState === "draft") {
      items.push({
        key: "month-draft",
        text: `${progress.monthText}班表還是草稿，會員看不到本月課表`,
        href: "/admin/schedule",
        tone: "warn",
      });
    } else if (progress.publishState === "missing") {
      items.push({
        key: "month-missing",
        text: `${progress.monthText}班表還沒建立`,
        href: "/admin/schedule",
        tone: "warn",
      });
    }

    if (progress.nextState === "missing") {
      items.push({
        key: "next-missing",
        text: `${progress.nextMonthText}班表還沒建立，月底前要排好並發布`,
        href: "/admin/schedule",
        tone: "warn",
      });
    } else if (progress.nextState === "draft") {
      items.push({
        key: "next-draft",
        text: `${progress.nextMonthText}班表還是草稿，尚未發布`,
        href: "/admin/schedule",
        tone: "warn",
      });
    }
  }

  if (!hyroxError && (hyroxMissingQr ?? 0) > 0) {
    items.push({
      key: "hyrox-qr",
      text: `${hyroxMissingQr} 場 HYROX 場次未上傳收款碼，會員無法付款`,
      href: "/admin/hyrox",
      tone: "warn",
    });
  }

  // 「需要你決定」是行動清單：班表狀態讀不到時整區塊顯示「暫時無法判斷」，
  // 而不是把「讀不到」演成「沒事」。HYROX 那條失敗不影響班表那幾條。
  return { ok: progress.ok && !hyroxError, items };
}

/** 首頁區塊 5 的單筆稽核列 */
export interface AdminRecentAuditRow {
  id: string;
  created_at: string;
  module: string;
  action: string;
  summary: string;
  profile: { id: string; display_name: string | null } | null;
  /**
   * 操作者顯示名稱（由 profile.display_name 攤平）。
   * 前端要顯示「誰操作」時直接讀這個欄位，不必自己挖 profile。
   * 帳號已被刪除（actor_id → null）時為 null → 顯示「（已刪除帳號）」。
   */
  actor_name: string | null;
}

/**
 * 首頁區塊 5「最近操作」：admin_audit_log 最近 N 筆。
 *
 * module / action 一律顯示**原始字串**，不在此改名：
 * 稽核日誌是「誰在何時改了什麼」的唯一憑證，歷史紀錄的語意靠這些字串，
 * 改名等於改寫歷史（見 docs/後台資訊架構重整方案 §5 不要動清單 1、2）。
 */
export async function getRecentAuditLog(
  limit = 5
): Promise<{ ok: boolean; rows: AdminRecentAuditRow[] }> {
  const supabase = await createClient();
  if (!supabase) return { ok: false, rows: [] };

  const { data, error } = await supabase
    .from("admin_audit_log")
    .select("id, created_at, module, action, summary, profile:profiles(id, display_name)")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error || !data) {
    if (process.env.NODE_ENV !== "production") {
      console.error("[admin-workbench] audit failed:", error?.message);
    }
    return { ok: false, rows: [] };
  }

  return {
    ok: true,
    rows: (data as unknown as AdminRecentAuditRow[]).map((row) => ({
      ...row,
      // 攤平出 actor_name：前端顯示「誰操作」不必自己挖 profile
      actor_name: row.profile?.display_name ?? null,
    })),
  };
}

/* =============================================================
 * 兩級管理員：我的模組權限（側欄用）
 *
 * 契約：supabase/migration-admin-levels.sql §5.5 admin_my_access()
 *   一次回 13 個模組的 'full' | 'read' | 'none'。
 *
 * 【降級（硬要求）】
 * 函式不存在（migration 未跑）或任何查詢異常 → 依 role 判斷：
 *   role='admin' → 全部 'full'（＝舊行為，不鎖死站主）
 *   其他         → 全部 'none'
 * 永不拋錯：側欄渲染不可以因為分級系統故障而整頁掛掉。
 * ============================================================= */

/** 後台 13 個模組（順序與 SQL 的 unnest 陣列一致） */
const ADMIN_MODULE_KEYS: readonly AdminModule[] = [
  "analytics",
  "schedule",
  "events",
  "members",
  "review",
  "points",
  "rewards",
  "commerce",
  "content",
  "slides",
  "coaches",
  "theme",
  "audit",
  // errors（20261211）：錯誤記錄 /admin/errors；第二級 read、第一級 full
  "errors",
] as const;

/** 13 個模組填同一個值（保證回傳的鍵齊全，不是 Partial） */
function buildAccess(value: ModuleAccess): Record<AdminModule, ModuleAccess> {
  const out = {} as Record<AdminModule, ModuleAccess>;
  for (const key of ADMIN_MODULE_KEYS) out[key] = value;
  return out;
}

/**
 * 當前登入者的模組權限（側欄／唯讀標記用）。
 * 這個函式刻意不快取：權限隨時可能被第一級調整。
 */
export async function getMyAdminAccess(): Promise<Record<AdminModule, ModuleAccess>> {
  try {
    const supabase = await createClient();
    if (!supabase) return buildAccess("none");

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return buildAccess("none");

    // 一次 RPC 拿 13 個模組（逐個呼叫會多 12 次往返）
    const { data, error } = await supabase.rpc("admin_my_access");
    if (!error && data && typeof data === "object" && !Array.isArray(data)) {
      const raw = data as Record<string, unknown>;
      const out = buildAccess("none");
      for (const key of ADMIN_MODULE_KEYS) {
        const value = String(raw[key] ?? "").toLowerCase();
        if (value === "full" || value === "read" || value === "none") {
          out[key] = value;
        }
      }
      return out;
    }

    // fallback：函式不存在／出錯 → 舊行為（admin 全開、其他人全關）
    const { data: profile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle();

    return (profile as { role?: string | null } | null)?.role === "admin"
      ? buildAccess("full")
      : buildAccess("none");
  } catch {
    return buildAccess("none");
  }
}

/**
 * 首頁底部的兩顆虛榮數字（累積里程、會員數）。
 *
 * 為什麼不沿用 `getSiteStats()` + `getAdminCounts()`：
 * 那兩支在查詢失敗時回 `EMPTY_STATS` / `{ members: 0 }`——失敗被畫成 0，
 * 而 0 公里、0 位會員在畫面上讀起來像「資料被清空」或「還沒有人用」，
 * 都不是事實。這裡改成 `number | null`，失敗顯示「—」。
 */
export async function getAdminQuickStats(): Promise<{
  totalKm: number | null;
  members: number | null;
}> {
  const supabase = await createClient();
  if (!supabase) return { totalKm: null, members: null };

  const [statsResult, membersResult] = await Promise.all([
    supabase.from("site_stats").select("total_km").maybeSingle(),
    supabase.from("profiles").select("id", { count: "exact", head: true }),
  ]);

  const totalKm =
    statsResult.error || statsResult.data?.total_km == null
      ? null
      : Number(statsResult.data.total_km);

  return { totalKm, members: countOrNull(membersResult) };
}

/* =============================================================
 * HYROX 完賽排行榜 — supabase/migration-hyrox-results.sql
 *
 * 三個查詢的共同紀律（方案 §1.5-⑥ 的降級硬要求）：
 *   migration 未跑時（表不存在，PostgREST 回 PGRST205 / 42P01 系列），
 *   一律回 []，不拋錯、不 console.error/warn——完賽榜是「有則顯示」的
 *   加值內容，不能因為它沒上架就讓 /hyrox 或 /admin 掛掉。
 *   （logQueryError 只在開發模式印，production 靜默，這裡連它都不用：
 *    表不存在是預期狀態不是 bug，印出來只會製造噪音。）
 * ============================================================= */

/** 完賽榜的快取 tag（核可/拒絕端點 revalidateTag 用同一個字串） */
export const HYROX_RESULTS_TAG = "hyrox-results";

/** 類別參考表的快取 tag（站主在後台改類別後 60 秒內生效） */
export const HYROX_DIVISIONS_TAG = "hyrox-divisions";

/**
 * 比賽類別清單（只有 is_active，依 sort_order）。
 * 公開榜 chips 與提交表單的類別選擇卡都用這一份。
 */
export const getHyroxDivisions = unstable_cache(
  cache(async (): Promise<HyroxDivision[]> => {
    try {
      const supabase = anonClient();
      if (!supabase) return [];
      const { data } = await supabase
        .from("hyrox_divisions")
        .select("code,label,team_size,sort_order,is_active")
        .eq("is_active", true)
        .order("sort_order", { ascending: true })
        .order("code", { ascending: true })
        .limit(50);
      return ((data as unknown as HyroxDivision[]) ?? []).map((d) => ({
        code: d.code,
        label: d.label,
        team_size: Number(d.team_size ?? 1),
        sort_order: Number(d.sort_order ?? 0),
        is_active: d.is_active !== false,
      }));
    } catch {
      return [];
    }
  }),
  ["hyrox-divisions"],
  { tags: [HYROX_DIVISIONS_TAG], revalidate: 60 }
);

/* -------------------------------------------------------------
 * 賽事主檔（migration-20261129-races.sql）
 * ------------------------------------------------------------- */

/** 賽事主檔的快取 tag（後台 CRUD 後由 /api/admin/hyrox/races 失效） */
export const HYROX_RACES_TAG = "hyrox-races";

/**
 * 賽事下拉清單（只回 status='active'，依 held_on 新到舊）。
 *
 * 表還沒建（migration 未貼）時回 []：表單據此自動回退「自由文字賽事名」，
 * 不會因為下拉資料拿不到就讓會員交不了成績（與 divisions 的降級紀律相同）。
 *
 * 排序：held_on 新到舊（站主填的多是最近的賽事）→ 同名時按 name。
 * 上限 200：HYROX 一年十幾場，200 足夠好幾年；超過時下拉本來也不好用。
 */
export const getHyroxRaces = unstable_cache(
  cache(async (): Promise<HyroxRace[]> => {
    try {
      const supabase = anonClient();
      if (!supabase) return [];
      const { data } = await supabase
        .from("hyrox_races")
        .select("id,name,city,held_on,held_until,season")
        .eq("status", "active")
        .order("held_on", { ascending: false })
        .order("name", { ascending: true })
        .limit(200);

      return ((data as unknown as HyroxRace[]) ?? []).map((r) => ({
        id: String(r.id ?? ""),
        name: String(r.name ?? ""),
        city: typeof r.city === "string" && r.city ? r.city : null,
        held_on: String(r.held_on ?? ""),
        held_until: typeof r.held_until === "string" ? r.held_until : null,
        season: typeof r.season === "string" && r.season ? r.season : null,
      }));
    } catch {
      return [];
    }
  }),
  ["hyrox-races"],
  { tags: [HYROX_RACES_TAG], revalidate: 60 }
);

/**
 * 公開榜（hyrox_results_public 檢視；匿名可讀，欄位白名單見 migration §3）。
 *
 * @param division 類別代碼（如 "men_open"）；空字串 = 全部類別一起回
 *   （給「沒指定 ?d= 時的預設顯示」或之後的跨類別用途）。
 *   排序：finish_seconds 升冪 → id 升冪（同秒時順序穩定，不會每次刷新跳位）。
 */
export const getHyroxResultsBoard = unstable_cache(
  cache(async (division: string): Promise<HyroxResultBoardRow[]> => {
    try {
      const supabase = anonClient();
      if (!supabase) return [];
      /*
       * ISSUE-85／ISSUE-86：這支查詢原本沒撈 athlete_name／age_group／extra_metrics，
       * 但榜單頁會讀 row.athlete_name——結果永遠是 undefined、回落 display_name，
       * 而且不會報錯（沉默的錯）。一併補齊，並用探測決定 extra_metrics 要不要撈
       * （公開檢視未更新時整支查詢會 400，不能硬寫）。
       */
      const withMetrics = await hasHyroxPublicExtraMetrics(supabase);
      const columns =
        "id,division_code,division_label,team_size,race_name,race_date," +
        "finish_seconds,team_name,teammates,display_name,public_code," +
        "athlete_name,age_group" +
        (withMetrics ? ",extra_metrics" : "");

      let query = supabase
        .from("hyrox_results_public")
        .select(columns)
        .order("finish_seconds", { ascending: true })
        .order("id", { ascending: true })
        .limit(500);
      if (division) query = query.eq("division_code", division);
      const { data } = await query;
      return ((data as unknown as HyroxResultBoardRow[]) ?? []).map((r) => ({
        ...r,
        team_size: Number(r.team_size ?? 1),
        finish_seconds: Number(r.finish_seconds ?? 0),
        // jsonb 經 PostgREST 已是陣列；防禦形狀異常（理論上不會發生）
        teammates: Array.isArray(r.teammates) ? r.teammates : [],
      }));
    } catch {
      return [];
    }
  }),
  ["hyrox-results-board"],
  { tags: [HYROX_RESULTS_TAG], revalidate: 60 }
);

/**
 * 會員自己的完賽提交（含 pending/approved/rejected 與審核備註）。
 * 走帶 cookie 的 createClient（RLS 只放行本人的列）；刻意不快取——
 * 提交後刪除／被核可的狀態要即時反映，個人資料也不該進跨請求快取。
 */
export async function getMyHyroxResults(userId: string): Promise<MyHyroxResultRow[]> {
  try {
    const supabase = await createClient();
    if (!supabase) return [];

    // migration-20261219-storage-retention.sql 未貼 → 不選 proof_purged_at（唔好 42703）
    const supportsPurged = await hasHyroxProofPurgedAt(supabase);

    const { data } = await supabase
      .from("hyrox_results")
      .select(
        "id,division_code,race_name,race_date,finish_seconds,team_name," +
          "teammates,note,status,admin_note,created_at," +
          (supportsPurged ? "proof_purged_at," : "") +
          "division:hyrox_divisions(label)"
      )
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(50);

    return ((data as unknown as Array<MyHyroxResultRow & { division?: { label: string | null } | null }>) ?? [])
      .map((row) => ({
        id: row.id,
        division_code: row.division_code,
        division_label: row.division?.label ?? row.division_code,
        race_name: row.race_name,
        race_date: row.race_date,
        finish_seconds: Number(row.finish_seconds ?? 0),
        team_name: row.team_name ?? null,
        teammates: Array.isArray(row.teammates) ? row.teammates : [],
        note: row.note ?? null,
        status: row.status,
        admin_note: row.admin_note ?? null,
        created_at: row.created_at,
        // migration 未跑 → null（唔會 undefined）
        proof_purged_at: supportsPurged ? ((row as { proof_purged_at?: string | null }).proof_purged_at ?? null) : null,
      }));
  } catch {
    return [];
  }
}

/**
 * 站榜（8 站分段；hyrox_station_leaderboard 檢視，2026-11-29）。
 *
 * @param station 站別代碼（如 "skierg"）；空字串＝全部站別一起回
 *                （頁面一次取回、自己按 pill 篩選，省掉 8 次往返）。
 *
 * 為什麼只用 React `cache()`、不掛 unstable_cache：
 *   unstable_cache 的 key 是模組載入時固定的字串，帶參數的查詢若共用同一個
 *   key，不同站別會互相蓋掉（本站既有的完賽榜查詢就有這個隱患）。
 *   站榜一次只有幾百列、頁面本來就是 force-dynamic，用 per-request 去重
 *   足夠，而且核可／改分段後不必等 60 秒快取過期。
 *
 * 降級（工單 §三-4）：檢視不存在（migration 未貼）→ 回 []，不 500。
 *   先問 hasRelation 再查，避免每次渲染都在 log 留下一行 404。
 */
export const getHyroxStationLeaderboard = cache(
  async (station = ""): Promise<HyroxStationLeaderboardRow[]> => {
    try {
      if (!(await hasHyroxStationLeaderboard())) return [];
      const supabase = anonClient();
      if (!supabase) return [];

      let query = supabase
        .from("hyrox_station_leaderboard")
        .select(
          "result_id,station_code,station_label,station_order,division_code," +
            "division_label,race_name,race_date,seconds,rank,display_name,public_code,athlete_name"
        )
        .order("station_order", { ascending: true })
        .order("rank", { ascending: true })
        .limit(2000);

      if (station) query = query.eq("station_code", station);

      const { data } = await query;
      return ((data as unknown as HyroxStationLeaderboardRow[]) ?? []).map((row) => ({
        ...row,
        station_order: Number(row.station_order ?? 0),
        seconds: Number(row.seconds ?? 0),
        rank: Number(row.rank ?? 0),
        public_code: row.public_code ?? "",
      }));
    } catch {
      return [];
    }
  }
);
