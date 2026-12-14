/**
 * src/lib/training-roster.ts — 班表報名名單（後台）
 *
 * 【為什麼要有這一支】
 * 2026-12-11 站主回報：
 *   「會員在日曆點班表報名 → 後台看到需要確認 → 按完確定就消失，
 *     沒有像戶外活動那樣可以匯出 CSV、看不到報名人數、也看不到報名的是誰。」
 *
 * 事實核查（production 2026-12-10 資料）：
 *   · 報名寫在 public.training_checkins（status: pending → approved / rejected）
 *   · /admin/review?tab=checkins 只查 status='pending'（getPendingCheckins）
 *   · 按下確認 → status 變 approved → 從待確認清單消失
 *   · 全站沒有任何「按場次看名單」的頁面；event_roster 只收 event_id 非 null 的班次
 *   所以日常班表的報名一旦確認，後台真的無處可查。
 *
 * 本檔只做「讀」：不動資料、不發分、不寫稽核。
 * 由兩處共用：
 *   · /admin/schedule/roster（Server Component 頁面）
 *   · /api/admin/training/registrations（JSON / CSV 匯出）
 *
 * 口徑：
 *   · pending  = 待確認（會員已報名，未審核）
 *   · approved = 已確認（會發簽到分＋活動出席分）
 *   · rejected = 已駁回（不發分）
 *   · taken（佔用名額）= pending + approved —— 與 /api/training/checkins
 *     的容量檢查同一口徑（POST 時用 in ["pending","approved"] 數數）
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { trainingMonthRange } from "@/lib/queries";

/**
 * 名單狀態。
 * cancel_requested＝已申請取消、待管理員核實（仍佔名額）；
 * cancelled＝管理員已批准取消（不佔名額，紀錄保留）。
 */
export type RosterStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "cancel_requested"
  | "cancelled";

export interface RosterSession {
  id: string;
  session_date: string;
  start_time: string | null;
  end_time: string | null;
  title: string;
  class_name: string | null;
  coach_name: string | null;
  location: string | null;
  capacity: number;
  status: string;
  /** 報名統計 */
  pending: number;
  approved: number;
  rejected: number;
  /** 佔用名額 = pending + approved */
  taken: number;
  /** 剩餘名額（capacity - taken，最低 0；capacity 未設定時為 null） */
  remaining: number | null;
}

export interface RosterEntry {
  checkin_id: string;
  user_id: string;
  name: string;
  phone: string | null;
  status: RosterStatus;
  created_at: string;
  admin_note: string | null;
  session_id: string;
  session_date: string;
  start_time: string | null;
  end_time: string | null;
  session_title: string;
}

export interface RosterSessionDetail {
  session: RosterSession;
  entries: RosterEntry[];
}

const SESSION_SELECT =
  "id, session_date, start_time, end_time, title, coach_name, location, location_override, capacity, status, class:training_classes(name)";

type SessionRow = {
  id: string;
  session_date: string;
  start_time: string | null;
  end_time: string | null;
  title: string;
  coach_name: string | null;
  location: string | null;
  location_override: string | null;
  capacity: number | null;
  status: string;
  class: { name: string | null } | null;
};

type CheckinRow = {
  id: string;
  session_id: string;
  user_id: string;
  status: string;
  created_at: string;
  admin_note: string | null;
};

type ProfileRow = {
  id: string;
  display_name: string | null;
  full_name: string | null;
  phone: string | null;
};

/** PostgREST 的 in() 用 GET，id 太多會撞 URL 長度上限；分塊查 */
function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** 場次顯示名稱：優先課程主檔名稱，其次場次 title */
export function sessionName(row: {
  title: string;
  class_name: string | null;
}): string {
  return (row.class_name ?? "").trim() || row.title || "未命名場次";
}

/** "HH:MM:SS" → "HH:MM"（PG time 欄位） */
export function hhmm(time: string | null): string {
  return time ? time.slice(0, 5) : "";
}

/** 時段文字："19:00–20:30"（缺頭或缺尾時只顯示有的那端） */
export function timeRangeText(
  start: string | null,
  end: string | null
): string {
  const a = hhmm(start);
  const b = hhmm(end);
  if (a && b) return `${a}–${b}`;
  return a || b || "—";
}

function toSession(row: SessionRow): Omit<RosterSession, "pending" | "approved" | "rejected" | "taken" | "remaining"> {
  const capacity = Number(row.capacity ?? 0);
  return {
    id: row.id,
    session_date: row.session_date,
    start_time: row.start_time,
    end_time: row.end_time,
    title: row.title,
    class_name: row.class?.name ?? null,
    coach_name: row.coach_name,
    location: (row.location_override ?? row.location ?? "").trim() || null,
    capacity: Number.isFinite(capacity) ? capacity : 0,
    status: row.status,
  };
}

/** 讀某月全部場次＋每場報名統計（含 0 人場次） */
export async function loadMonthRoster(
  supabase: SupabaseClient,
  year: number,
  month: number
): Promise<RosterSession[]> {
  const range = trainingMonthRange(year, month);
  if (!range) return [];

  const { data: sessionData, error: sessionError } = await supabase
    .from("training_sessions")
    .select(SESSION_SELECT)
    .gte("session_date", range.from)
    .lte("session_date", range.to)
    .order("session_date", { ascending: true })
    .order("start_time", { ascending: true, nullsFirst: true })
    .order("id", { ascending: true });

  if (sessionError) throw new Error(sessionError.message);

  const sessionRows = (sessionData ?? []) as unknown as SessionRow[];
  if (sessionRows.length === 0) return [];

  const ids = sessionRows.map((s) => s.id);
  const counts = new Map<
    string,
    { pending: number; approved: number; rejected: number }
  >();
  for (const id of ids) counts.set(id, { pending: 0, approved: 0, rejected: 0 });

  for (const part of chunk(ids, 80)) {
    const { data: checkinData, error: checkinError } = await supabase
      .from("training_checkins")
      .select("session_id, status")
      .in("session_id", part);

    if (checkinError) throw new Error(checkinError.message);

    for (const row of (checkinData ?? []) as {
      session_id: string;
      status: string;
    }[]) {
      const cur = counts.get(row.session_id);
      if (!cur) continue;
      // 申請取消中仍佔名額（管理員批准後才變 cancelled、釋放名額）
      if (row.status === "pending" || row.status === "cancel_requested") cur.pending += 1;
      else if (row.status === "approved") cur.approved += 1;
      else if (row.status === "rejected") cur.rejected += 1;
    }
  }

  return sessionRows.map((row) => {
    const base = toSession(row);
    const c = counts.get(row.id) ?? { pending: 0, approved: 0, rejected: 0 };
    const taken = c.pending + c.approved;
    return {
      ...base,
      ...c,
      taken,
      remaining: base.capacity > 0 ? Math.max(0, base.capacity - taken) : null,
    };
  });
}

/** 讀單場場次＋全部報名名單（三種狀態都有，依報名時間升冪） */
export async function loadSessionRoster(
  supabase: SupabaseClient,
  sessionId: string
): Promise<RosterSessionDetail | null> {
  const { data: sessionData, error: sessionError } = await supabase
    .from("training_sessions")
    .select(SESSION_SELECT)
    .eq("id", sessionId)
    .maybeSingle();

  if (sessionError) throw new Error(sessionError.message);
  if (!sessionData) return null;

  const sessionRow = sessionData as unknown as SessionRow;

  const { data: checkinData, error: checkinError } = await supabase
    .from("training_checkins")
    .select("id, session_id, user_id, status, created_at, admin_note")
    .eq("session_id", sessionId)
    .order("created_at", { ascending: true });

  if (checkinError) throw new Error(checkinError.message);

  const checkins = (checkinData ?? []) as CheckinRow[];
  const profileMap = new Map<string, ProfileRow>();

  if (checkins.length > 0) {
    const userIds = Array.from(new Set(checkins.map((c) => c.user_id)));
    for (const part of chunk(userIds, 80)) {
      const { data: profileData } = await supabase
        .from("profiles")
        .select("id, display_name, full_name, phone")
        .in("id", part);
      for (const p of (profileData ?? []) as ProfileRow[]) {
        profileMap.set(p.id, p);
      }
    }
  }

  const base = toSession(sessionRow);
  const counts = { pending: 0, approved: 0, rejected: 0 };
  for (const c of checkins) {
    // 申請取消中仍佔名額；已取消（管理員批准）不計入
    if (c.status === "pending" || c.status === "cancel_requested") counts.pending += 1;
    else if (c.status === "approved") counts.approved += 1;
    else if (c.status === "rejected") counts.rejected += 1;
  }
  const taken = counts.pending + counts.approved;

  const entries: RosterEntry[] = checkins.map((c) => {
    const p = profileMap.get(c.user_id);
    const name =
      (p?.full_name ?? "").trim() ||
      (p?.display_name ?? "").trim() ||
      "（未具名會員）";
    return {
      checkin_id: c.id,
      user_id: c.user_id,
      name,
      phone: p?.phone?.trim() || null,
      status:
        c.status === "approved"
          ? "approved"
          : c.status === "rejected"
            ? "rejected"
            : c.status === "cancel_requested"
              ? "cancel_requested"
              : c.status === "cancelled"
                ? "cancelled"
                : "pending",
      created_at: c.created_at,
      admin_note: c.admin_note,
      session_id: sessionRow.id,
      session_date: sessionRow.session_date,
      start_time: sessionRow.start_time,
      end_time: sessionRow.end_time,
      session_title: sessionName({
        title: sessionRow.title,
        class_name: sessionRow.class?.name ?? null,
      }),
    };
  });

  return {
    session: {
      ...base,
      ...counts,
      taken,
      remaining:
        base.capacity > 0 ? Math.max(0, base.capacity - taken) : null,
    },
    entries,
  };
}

/**
 * 讀某月全部場次＋每個場次的完整名單（整月 CSV 匯出用）。
 * 與 loadSessionRoster 同一口徑，但只查 3 次（場次／報名／會員），不做 N+1。
 */
export async function loadMonthRosterDetails(
  supabase: SupabaseClient,
  year: number,
  month: number
): Promise<RosterSessionDetail[]> {
  const sessions = await loadMonthRoster(supabase, year, month);
  if (sessions.length === 0) return [];

  const ids = sessions.map((s) => s.id);
  const checkins: CheckinRow[] = [];
  for (const part of chunk(ids, 80)) {
    const { data, error } = await supabase
      .from("training_checkins")
      .select("id, session_id, user_id, status, created_at, admin_note")
      .in("session_id", part)
      .order("created_at", { ascending: true });
    if (error) throw new Error(error.message);
    for (const row of (data ?? []) as CheckinRow[]) checkins.push(row);
  }

  const profileMap = new Map<string, ProfileRow>();
  const userIds = Array.from(new Set(checkins.map((c) => c.user_id)));
  for (const part of chunk(userIds, 80)) {
    const { data } = await supabase
      .from("profiles")
      .select("id, display_name, full_name, phone")
      .in("id", part);
    for (const p of (data ?? []) as ProfileRow[]) {
      profileMap.set(p.id, p);
    }
  }

  const bySession = new Map<string, CheckinRow[]>();
  for (const c of checkins) {
    const list = bySession.get(c.session_id) ?? [];
    list.push(c);
    bySession.set(c.session_id, list);
  }

  return sessions.map((session) => {
    const rows = bySession.get(session.id) ?? [];
    const entries: RosterEntry[] = rows.map((c) => {
      const p = profileMap.get(c.user_id);
      const name =
        (p?.full_name ?? "").trim() ||
        (p?.display_name ?? "").trim() ||
        "（未具名會員）";
      return {
        checkin_id: c.id,
        user_id: c.user_id,
        name,
        phone: p?.phone?.trim() || null,
        status:
          c.status === "approved"
            ? "approved"
            : c.status === "rejected"
              ? "rejected"
              : c.status === "cancel_requested"
                ? "cancel_requested"
                : c.status === "cancelled"
                  ? "cancelled"
                  : "pending",
        created_at: c.created_at,
        admin_note: c.admin_note,
        session_id: session.id,
        session_date: session.session_date,
        start_time: session.start_time,
        end_time: session.end_time,
        session_title: sessionName({
          title: session.title,
          class_name: session.class_name,
        }),
      };
    });
    return { session, entries };
  });
}

/** 讀某日全部場次的名單（同日多場時一次匯出用） */
export async function loadDayRoster(
  supabase: SupabaseClient,
  date: string
): Promise<RosterSessionDetail[]> {
  const { data: sessionData, error } = await supabase
    .from("training_sessions")
    .select(SESSION_SELECT)
    .eq("session_date", date)
    .order("start_time", { ascending: true, nullsFirst: true })
    .order("id", { ascending: true });

  if (error) throw new Error(error.message);

  const rows = (sessionData ?? []) as unknown as SessionRow[];
  const out: RosterSessionDetail[] = [];
  for (const row of rows) {
    const detail = await loadSessionRoster(supabase, row.id);
    if (detail) out.push(detail);
  }
  return out;
}

/* =============================================================
 * CSV
 * ============================================================= */

const STATUS_TEXT: Record<RosterStatus, string> = {
  pending: "待確認",
  approved: "已確認",
  rejected: "已駁回",
  cancel_requested: "申請取消中",
  cancelled: "已取消",
};

export function statusText(status: RosterStatus): string {
  return STATUS_TEXT[status] ?? status;
}

/** CSV 儲存格跳脫：含逗號 / 雙引號 / 換行時用雙引號包住，內部雙引號加倍 */
function cell(value: string | number | null | undefined): string {
  let raw = value === null || value === undefined ? "" : String(value);
  /*
   * CSV 公式注入（OWASP CSV Injection）：
   * Excel／LibreOffice 開啟 CSV 時，儲存格若以 = + - @ 或前導 tab / CR
   * 開頭，會被當成公式執行（=cmd()、=HYPERLINK(...) 等）。姓名與備註
   * 都是會員或管理員可控的文字，必須先中和，再做引號跳脫。
   * 只對字串生效：數字欄位（例如負數 delta）不該被加上單引號。
   */
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(raw)) {
    raw = "'" + raw;
  }
  if (/[",\r\n]/.test(raw)) return `"${raw.replace(/"/g, '""')}"`;
  return raw;
}

/** 澳門時間 yyyy-mm-dd hh:mm（DB 存 UTC） */
function macauDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Macau",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

/**
 * 名單 → CSV 文字（不含 BOM；呼叫端加 "\uFEFF" 讓 Excel 正確辨識 UTF-8）。
 * 欄位固定，任何一場／整月都用同一份表頭，方便貼進 Excel 樞紐分析。
 */
export function buildRosterCsv(details: RosterSessionDetail[]): string {
  const header = [
    "日期",
    "時間",
    "課程",
    "教練",
    "場地",
    "姓名",
    "電話",
    "報名狀態",
    "報名時間",
    "備註",
  ];

  const lines: string[] = [header.map(cell).join(",")];

  for (const detail of details) {
    const s = detail.session;
    const coach = s.coach_name?.trim() || "";
    const location = s.location ?? "";
    if (detail.entries.length === 0) {
      lines.push(
        [
          s.session_date,
          timeRangeText(s.start_time, s.end_time),
          sessionName({ title: s.title, class_name: s.class_name }),
          coach,
          location,
          "（無人報名）",
          "",
          "",
          "",
          "",
        ]
          .map(cell)
          .join(",")
      );
      continue;
    }
    for (const e of detail.entries) {
      lines.push(
        [
          e.session_date,
          timeRangeText(e.start_time, e.end_time),
          e.session_title,
          coach,
          location,
          e.name,
          e.phone ?? "",
          statusText(e.status),
          macauDateTime(e.created_at),
          e.admin_note ?? "",
        ]
          .map(cell)
          .join(",")
      );
    }
  }

  return lines.join("\r\n");
}

/** Content-Disposition（中文檔名用 RFC 5987 的 filename*） */
export function csvDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7E]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
