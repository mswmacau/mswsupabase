import { RULES } from "./config";

/**
 * 以澳門時間（Asia/Macau，UTC+8，全年無日光節約）計算今天的 YYYY-MM-DD。
 *
 * 為什麼不能直接 new Date().toISOString().slice(0,10)：
 * UTC 換日在澳門晚間 8 點發生，直接用 UTC 會讓澳門晚上 8 點後
 * 「今天」變成明天，活動列表因此提早一天消失（見 SPEC §0.5）。
 * 驗收：UTC 2026-09-30T17:00Z 必須回傳 "2026-10-01"。
 */
const MACAU_OFFSET_MS = 8 * 60 * 60 * 1000;

/**
 * 把某一時刻位移到澳門時區（UTC+8，全年無日光節約）；之後一律用 getUTC* 取值。
 *
 * 為什麼要這樣做：本檔所有日期輸出都可能同時在兩個時區執行——
 * Server Component 在 Vercel（UTC）渲染，Client Component 在瀏覽器
 * （Asia/Macau，UTC+8）hydrate。若用 getFullYear()/getMonth()/getDate()
 * 這些「執行環境本地時區」getter，同一筆時間在兩邊會算出不同日期，
 * 造成會員端日期差一天，並觸發 React hydration mismatch（#418）。
 * 位移後改用 getUTC* 取值，輸出就與執行環境時區完全無關。
 */
function toMacau(d: Date): Date {
  return new Date(d.getTime() + MACAU_OFFSET_MS);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function todayISO(d: Date = new Date()): string {
  return toMacau(d).toISOString().slice(0, 10);
}

/**
 * 以澳門時區判斷活動／場次是否已「開始」（H-01）。
 *
 * 為什麼不能只用 event_date < today：
 *   12/16 當日 09:00 開場，但日期比較在 12/16 23:59 之前都算「未過期」，
 *   結果活動開始後仍可報名付款（收錯錢、名額已滿仍收人）。
 *
 * 規則（與 isSessionEnded 對稱，同一套澳門時區位移）：
 *   · 日期早於今日            → 已開始（true）
 *   · 日期晚於今日            → 未開始（false）
 *   · 今日且 start_time 有值  → 現在時刻 >= 開始時間 即視為已開始
 *   · 今日但沒有 start_time   → 無法判斷，維持 false（當日仍可報名）
 *
 * 純函式、不依賴執行環境時區：伺服器（UTC）與瀏覽器（UTC+8）結果一致。
 */
export function isEventStarted(
  eventDate: string | null | undefined,
  startTime?: string | null,
  d: Date = new Date()
): boolean {
  if (!eventDate) return false;
  const t = toMacau(d);
  const today = t.toISOString().slice(0, 10);
  if (eventDate < today) return true;
  if (eventDate > today) return false;
  const start = shortTime(startTime);
  if (!start) return false;
  const nowHHMM = `${pad2(t.getUTCHours())}:${pad2(t.getUTCMinutes())}`;
  return start <= nowHHMM;
}

/** 以澳門時區判斷某場次是否已結束（日期早於今日，或今日且已過結束時間） */
export function isSessionEnded(
  sessionDate: string,
  endTime?: string | null,
  d: Date = new Date()
): boolean {
  const t = toMacau(d);
  const today = t.toISOString().slice(0, 10);
  if (sessionDate < today) return true;
  if (sessionDate > today) return false;
  const end = shortTime(endTime);
  if (!end) return false;
  const nowHHMM = `${pad2(t.getUTCHours())}:${pad2(t.getUTCMinutes())}`;
  return end <= nowHHMM;
}


/** 目前月份 key，格式 'YYYY-MM'（以澳門時區為準） */
export function currentMonth(d: Date = new Date()): string {
  const t = toMacau(d);
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}`;
}

/** 'YYYY-MM' → '2026 年 9 月' */
export function monthLabel(month: string): string {
  const [y, m] = month.split("-");
  return `${y} 年 ${Number(m)} 月`;
}

/** 產生最近 n 個月的 key（含本月），由新到舊 */
export function recentMonths(n = 6, from: Date = new Date()): string[] {
  const base = currentMonth(from);
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(addMonths(base, -i));
  return out;
}

/** 月份加減：純整數運算，不受執行環境時區影響 */
export function addMonths(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const idx = y * 12 + (m - 1) + delta;
  const ny = Math.floor(idx / 12);
  return `${ny}-${pad2(idx - ny * 12 + 1)}`;
}

/** 該月還剩幾天（用來顯示挑戰倒數，以澳門時區為準） */
export function daysLeftInMonth(d: Date = new Date()): number {
  const t = toMacau(d);
  const last = new Date(
    Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)
  ).getUTCDate();
  return last - t.getUTCDate();
}

export function formatKm(v: number | string | null | undefined): string {
  const n = Number(v ?? 0);
  return Number.isInteger(n) ? n.toString() : n.toFixed(1);
}

/** 時間戳 → 'YYYY/MM/DD'（以澳門時區為準，不受執行環境時區影響） */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const t = toMacau(d);
  return `${t.getUTCFullYear()}/${pad2(t.getUTCMonth() + 1)}/${pad2(
    t.getUTCDate()
  )}`;
}

/** 時間戳 → 'YYYY/MM/DD HH:mm'（以澳門時區為準，不受執行環境時區影響） */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const t = toMacau(d);
  const date = `${t.getUTCFullYear()}/${pad2(t.getUTCMonth() + 1)}/${pad2(
    t.getUTCDate()
  )}`;
  return `${date} ${pad2(t.getUTCHours())}:${pad2(t.getUTCMinutes())}`;
}

/*
 * ISSUE-59（2026-12-03）：已刪除 nextTrainingDate()。
 * 它是零呼叫者的死碼，而且用本地時區的 getDay()/getDate()——在 UTC 伺服器上
 * 會與「澳門的星期一」差一日。留著只會引誘下一個人用錯。
 */

export function weekdayLabel(d: Date | string): string {
  /*
   * L-05（2026-12-11）：純日期字串先走 weekdayLabelOfDate（Date.UTC + getUTCDay），
   * 不再讓 `new Date('2026-12-16')` 的 UTC 午夜在 UTC-x 環境被解讀成前一天。
   * 只有帶時間的 ISO 字串或 Date 物件才用本地 getDay()（那時兩邊一致）。
   */
  if (typeof d === "string") {
    const fromDateOnly = weekdayLabelOfDate(d);
    if (fromDateOnly) return fromDateOnly;
  }
  const date = typeof d === "string" ? new Date(d) : d;
  if (Number.isNaN(date.getTime())) return "";
  return ["日", "一", "二", "三", "四", "五", "六"][date.getDay()];
}

/**
 * 'YYYY-MM-DD' → '六'（只回單一字，呼叫端自己寫「週」）。
 *
 * 為什麼不能直接用 weekdayLabel('2026-11-14')：
 * 它走 `new Date(str).getDay()`，純日期字串會被當成 UTC 午夜，在 UTC-x 的
 * 執行環境（例如美洲的 CI／瀏覽器）取到的其實是前一天，星期就錯一天。
 * 這裡改用 Date.UTC + getUTCDay，與執行環境時區完全無關。
 * 解析失敗（格式不對、空字串）回 ""，呼叫端自然不顯示星期。
 */
export function weekdayLabelOfDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? "").trim());
  if (!m) return "";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return ["日", "一", "二", "三", "四", "五", "六"][d.getUTCDay()];
}

/** 'HH:MM:SS' / 'HH:MM' → 'HH:MM'；null／空字串回 ''（方便直接做 falsy 判斷） */
export function shortTime(value: string | null | undefined): string {
  const s = String(value ?? "").trim();
  return s.slice(0, 5);
}

/**
 * 時段文字：'19:00–20:30'。缺一邊就退化成單邊（'19:00'），兩邊都空回 ''。
 *
 * 資料來源是 training_sessions.start_time / end_time（Postgres time，帶秒），
 * 這裡統一轉成 HH:MM；回空字串讓呼叫端自己決定顯示「時間待公布」還是整塊隱藏。
 */
export function formatTimeRange(
  start: string | null | undefined,
  end: string | null | undefined
): string {
  const s = shortTime(start);
  const e = shortTime(end);
  if (s && e) return `${s}–${e}`;
  return s || e || "";
}

export const STATUS_META: Record<
  string,
  { label: string; className: string }
> = {
  pending: {
    label: "待確認",
    className: "bg-amber-500/15 text-amber-300 border-amber-500/40",
  },
  approved: {
    label: "已確認",
    className: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40",
  },
  rejected: {
    label: "已駁回",
    className: "bg-red-500/15 text-red-300 border-red-500/40",
  },
  active: {
    label: "可使用",
    className: "bg-cobalt/20 text-blue-300 border-cobalt/50",
  },
  used: {
    label: "已使用",
    className: "bg-white/10 text-neutral-400 border-white/20",
  },
  expired: {
    label: "已過期",
    className: "bg-white/10 text-neutral-500 border-white/15",
  },
  open: {
    label: "開放報名",
    className: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40",
  },
  closed: {
    label: "已截止",
    className: "bg-white/10 text-neutral-400 border-white/20",
  },
  cancelled: {
    label: "已取消",
    className: "bg-red-500/15 text-red-300 border-red-500/40",
  },
};

export function statusMeta(status: string) {
  return STATUS_META[status] ?? {
    label: status,
    className: "bg-white/10 text-neutral-300 border-white/20",
  };
}
