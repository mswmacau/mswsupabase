/**
 * 班表日曆的型別與純函式。
 *
 * 為什麼放在 `components/schedule/` 而不是 `src/lib/`：
 *   本次改動的檔案邊界只到 `src/app/events/**` 與 `src/components/schedule/**`，
 *   另一位工程師同時在改 `src/lib/queries.ts` / `src/lib/types.ts`（後台 /admin/schedule），
 *   所以格式化與日期計算全部留在這個目錄，不新增 `src/lib/*` 共用檔。
 *
 * 這個檔案同時被 Server Component（page.tsx）與 Client Component（日曆）import，
 * 因此**不可**加 "use client"，也不可 import 任何只在瀏覽器可用的東西。
 *
 * 時區：全站以 Asia/Macau 為準。伺服器（Vercel）跑 UTC，
 * 所以「今天」一律用 Intl 指定時區算，不接受 `new Date().getDate()` 這種本地時區寫法。
 * 日期運算則統一用 Date.UTC + getUTC*，避免機器時區影響加減天數。
 */

import type { TrainingSessionRow } from "@/lib/types";
import {
  SCHEDULE_NEUTRAL_HEX,
  SCHEDULE_RACE_HEX,
  resolveScheduleColorHex,
} from "@/lib/schedule-colors";

/**
 * 月曆上一筆資料的種類。
 *
 *   class  —— 班表堂（training_sessions）
 *   hyrox  —— HYROX 付費場（events，series='hyrox'）
 *   race   —— 賽事（events，series='race'）：站主要求「廣州 HYROX 比賽也擺落日曆」，
 *             只顯示、**不給報名**，點進去才在 /races/[slug] 報名。
 *
 * 新增 kind 只影響「顏色與徽章怎麼畫」，不得改變 class / hyrox 的既有行為。
 */
export type ScheduleKind = "class" | "hyrox" | "race";
export type ScheduleStatus = "open" | "closed" | "cancelled";

/** 面板上的行動呼籲（由 Server Component 決定，Client 只負責畫） */
export interface ScheduleCta {
  label: string;
  href: string;
}

/** 日曆上的一場（班表堂或 HYROX 付費場次），已攤平成前端要的形狀 */
export interface ScheduleSessionView {
  id: string;
  /**
   * 對外短網址代稱（events.slug；plan-20270101 §3.2）。
   * 只有 race／hyrox 場次先有值；未有 slug（SQL 未貼或未設）→ null／undefined，呼叫端 fallback `id`。
   */
  slug?: string | null;
  kind: ScheduleKind;
  /** 課程名（班表堂：class_name ?? title） */
  title: string;
  /** 'YYYY-MM-DD' */
  date: string;
  /** 'HH:MM'，舊資料可能沒有 */
  startTime: string | null;
  endTime: string | null;
  /** blue / green / amber / teal / violet / orange …，未知回灰 */
  colorKey: string | null;
  coachName: string | null;
  location: string | null;
  capacity: number | null;
  status: ScheduleStatus;
  /** HYROX 付費場次 = true */
  paid: boolean;
  feeCents: number | null;
  /** 無 CTA（例如已取消）＝ null */
  cta: ScheduleCta | null;
}

export interface ScheduleDay {
  /** 'YYYY-MM-DD' */
  date: string;
  /** 非本月的前後補格 = false（不顯示外月場次） */
  inMonth: boolean;
  isToday: boolean;
  sessions: ScheduleSessionView[];
}

const MACAU_TZ = "Asia/Macau";

/** 星期一開始的星期代號（0 = 週一） */
export const WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"] as const;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Date.UTC 組出來的日期 → 'YYYY-MM-DD'（不經本地時區） */
function toISODate(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** 澳門時區的今天，'YYYY-MM-DD'。伺服器在 UTC 也不會差一天。 */
export function macauTodayISO(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: MACAU_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const pick = (type: "year" | "month" | "day") =>
    parts.find((p) => p.type === type)?.value ?? "";

  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

/** 'YYYY-MM-DD' → 0 = 週一 … 6 = 週日（ISO-8601 順序，與資料庫的 isodow 一致） */
export function isoWeekdayIndex(iso: string): number {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return 0;
  return (d.getUTCDay() + 6) % 7;
}

/** 時間欄位排序鍵：沒有時間的排最後，不要因此把場次排到最前面被誤讀成凌晨 */
function timeKey(t: string | null): string {
  return t ?? "99:99";
}

/**
 * 同日場次排序：時間升冪 → 同時間付費場次優先（視覺上更顯眼）→ 名稱。
 */
export function sortSessionViews(
  list: ScheduleSessionView[]
): ScheduleSessionView[] {
  return [...list].sort((a, b) => {
    const at = timeKey(a.startTime);
    const bt = timeKey(b.startTime);
    if (at !== bt) return at < bt ? -1 : 1;
    if (a.paid !== b.paid) return a.paid ? -1 : 1;
    return a.title.localeCompare(b.title, "zh-Hant");
  });
}

/**
 * 產生整個月的日曆格：週一起始、7 欄、前後補齊成 7 的倍數。
 * 補格（inMonth=false）一律不掛場次 —— 外月的堂屬於外月，混進來會讓
 * 「本月共 N 堂」與實際看到的 pill 數量對不上。
 */
export function buildMonthDays(args: {
  year: number;
  month: number;
  sessions: ScheduleSessionView[];
  todayISO: string;
}): ScheduleDay[] {
  const { year, month, sessions, todayISO } = args;

  const firstOfMonth = new Date(Date.UTC(year, month - 1, 1));
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lead = isoWeekdayIndex(toISODate(firstOfMonth));
  const totalCells = Math.ceil((lead + daysInMonth) / 7) * 7;

  const byDate = new Map<string, ScheduleSessionView[]>();
  for (const session of sessions) {
    const bucket = byDate.get(session.date);
    if (bucket) bucket.push(session);
    else byDate.set(session.date, [session]);
  }

  const days: ScheduleDay[] = [];
  for (let i = 0; i < totalCells; i += 1) {
    const d = new Date(Date.UTC(year, month - 1, 1 - lead + i));
    const date = toISODate(d);
    const inMonth =
      d.getUTCFullYear() === year && d.getUTCMonth() === month - 1;
    days.push({
      date,
      inMonth,
      isToday: inMonth && date === todayISO,
      sessions: inMonth ? sortSessionViews(byDate.get(date) ?? []) : [],
    });
  }

  return days;
}

/** '2026 年 11 月' */
export function formatMonthTitle(year: number, month: number): string {
  return `${year} 年 ${month} 月`;
}

/** '11 月 2 日' */
export function formatDayShort(iso: string): string {
  const month = Number(iso.slice(5, 7));
  const day = Number(iso.slice(8, 10));
  if (!Number.isFinite(month) || !Number.isFinite(day)) return iso;
  return `${month} 月 ${day} 日`;
}

/** '11 月 2 日（星期一）' */
export function formatDayLong(iso: string): string {
  const weekday = WEEKDAY_LABELS[isoWeekdayIndex(iso)];
  return `${formatDayShort(iso)}（星期${weekday}）`;
}

/**
 * 課程色票鍵 → hex。
 * 資料庫的 `training_classes.color_key` 是自由字串，所以認不得的一律回灰，
 * 不要 throw、也不要在 UI 上出現 undefined。
 *
 * ⚠️ 這組色值必須與後台「顏色圖例」的色塊完全一致（客戶指定色）：
 *    blue #378ADD / green #639922 / amber #EF9F27 /
 *    teal #1D9E75 / violet #534AB7 / orange #F9761F
 * 前台手機格子只畫顏色短條、不寫字，色差一眼就看得出來，
 * 所以圖例色塊與短條都走這一個函式，不要另開一套 hex。
 */
export const NEUTRAL_HEX = SCHEDULE_NEUTRAL_HEX;

/** 已取消的顏色條／色塊統一用灰（日曆、圖例、詳情面板共用同一支） */
export const CANCELLED_HEX = "#6b7280";

/**
 * 賽事（kind = "race"）固定用洋紅（#D946EF），刻意與 14 種課程色票區分開。
 * ⚠️ 顏色不是唯一區分手段：日曆格與 pill 上一定同時有「比賽」文字徽章。
 */
export const RACE_HEX = SCHEDULE_RACE_HEX;

/** 賽事在圖例與徽章上的文字 */
export const RACE_LABEL = "比賽";

/**
 * HYROX 戶外活動（kind = "hyrox"）在月曆／面板／日期頁的固定徽章文字
 * （plan-20270101 §2.4 定案，站主原話「字樣可沿用」＝沿用課程名 `Hyrox (Outdoor)`）。
 *
 * ⚠️ 顏色沿用付費橙（`PAID_HEX`，見 `sessionAccentHex`），唔另開顏色；
 *   「Hyrox (Outdoor)」徽章同「付費」小標**並存**，不是取代。
 */
export const HYROX_OUTDOOR_LABEL = "Hyrox (Outdoor)";

/** 月曆格仔收合／窄格用嘅短版（cell 只有 ~100px，全名會撐爆 pill） */
export const HYROX_OUTDOOR_LABEL_SHORT = "HYROX";

export function colorHex(key: string | null): string {
  return resolveScheduleColorHex(key);
}

/**
 * 付費場次固定用橙，刻意不吃 class_color_key —— 讓「要付錢」這件事一眼看得出來。
 * 值與圖例的「戶外付費」同色：手機上看圖例解釋橙＝戶外付費，日曆上的橙條就是同一種。
 */
export const PAID_HEX = "#F9761F";

/**
 * 一場在日曆／面板上的代表色（顏色短條、左側色條、菱形色塊共用）。
 *
 * 優先序：已取消（灰）→ 付費場（橙）→ 賽事（洋紅）→ 課程色票。
 * 之所以集中成一支，是因為 ScheduleCalendar 與 SessionDetailPanel 原本各有一份
 * 幾乎相同的實作；加了第三種 kind 之後再各寫一次，遲早會有一邊忘記更新，
 * 出現「日曆上是洋紅、面板上卻是灰」的不一致。
 */
export function sessionAccentHex(session: ScheduleSessionView): string {
  if (session.status === "cancelled") return CANCELLED_HEX;
  if (session.paid) return PAID_HEX;
  if (session.kind === "race") return RACE_HEX;
  return colorHex(session.colorKey);
}

/** 場次相對「今天」的位置 */
export type SessionPhase = "past" | "today" | "future";

/**
 * 場次日期相對今天的位置。
 *
 * 只用 'YYYY-MM-DD' 字串比較（字典序 = 時間序），**不碰 Date**：
 * `todayISO` 一律由 Server Component 用 `macauTodayISO()` 算好傳進來。
 * 若在 client 讀 `new Date()`，瀏覽器時區（例如使用者在倫敦）會讓
 * 11/12 的場次在澳門已經是「已結束」時仍顯示「可報名」。
 */
export function sessionPhase(dateISO: string, todayISO: string): SessionPhase {
  if (!dateISO || !todayISO) return "future";
  if (dateISO < todayISO) return "past";
  if (dateISO === todayISO) return "today";
  return "future";
}

/**
 * 場次狀態 → 面板徽章文字。
 *
 * `phase` 是「相對今天的時間位置」，不是資料庫狀態：日期已過的場次即使
 * status 仍是 open，也不能寫「可報名」——點進去只會看到活動已完結的頁面。
 *
 * `kind` 只影響賽事（"race"）：賽事在月曆上**不提供報名**（站主原話「只係冇得報名
 * 而已」），所以文案不能出現「可報名」這種暗示可即時報名的字眼。
 * class / hyrox 的分支維持原樣，逐字未動。
 */
export function statusText(
  status: ScheduleStatus,
  phase: SessionPhase = "future",
  kind: ScheduleKind = "class"
): string {
  if (status === "cancelled") return "已取消";
  if (kind === "race") {
    if (phase === "past") return "已結束";
    if (phase === "today") return "今日舉行";
    if (status === "closed") return "報名已截止";
    return "即將舉行";
  }
  if (status === "closed") return "已滿";
  if (phase === "past") return "已結束";
  if (phase === "today") return "今天";
  return "可報名";
}

/** 徽章配色：已取消／已結束灰、今天 vital、已滿琥珀、可報名翠綠 */
export function statusBadgeClass(
  status: ScheduleStatus,
  phase: SessionPhase = "future"
): string {
  if (status === "cancelled" || phase === "past") {
    return "border-white/20 bg-white/5 text-white/60";
  }
  if (phase === "today") return "border-vital/50 bg-vital/15 text-vital-bright";
  if (status === "closed") return "border-amber-500/40 bg-amber-500/10 text-amber-300";
  return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300";
}

/**
 * 班表列（`training_sessions` + 課程 join）→ 日曆要的視圖。
 *
 * 給首頁「本月場次」用（那個區塊只需要「點下去有東西」）。
 * `/events` 有自己的一份，因為它還要疊 HYROX 付費場次、依「已結束／未登入／
 * 已登入」給不同 CTA；首頁不做那些分支，所以 CTA 一律指向日期頁。
 *
 * 課程名：`class_name ?? title` —— 舊資料（class_id 為 null）沒有課程名，
 * 退回場次標題，不要顯示空白。
 * 場地：`location_override ?? location` —— 管理員可以在「這一場」臨時改場地。
 */
export function sessionRowToView(
  row: TrainingSessionRow,
  todayISO: string
): ScheduleSessionView {
  const cancelled = row.status === "cancelled";
  const past = sessionPhase(row.session_date, todayISO) === "past";
  return {
    id: row.id,
    kind: "class",
    title: row.class_name ?? row.title,
    date: row.session_date,
    startTime: row.start_time ? row.start_time.slice(0, 5) : null,
    endTime: row.end_time ? row.end_time.slice(0, 5) : null,
    colorKey: row.class_color_key,
    coachName: row.coach_name,
    location: row.location_override ?? row.location,
    capacity: row.capacity,
    status: row.status,
    paid: false,
    feeCents: null,
    cta: cancelled
      ? null
      : { label: past ? "看當日場次" : "看當日場次與報名", href: `/training/${row.session_date}` },
  };
}
