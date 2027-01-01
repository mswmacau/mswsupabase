/**
 * src/app/admin/events/race-admin-data.ts — 賽事後台（?tab=races）的伺服器資料層
 *
 * Owner：方砚（frontend-engineer）
 *
 * 【為什麼直接查 Supabase，而不是打一支 API】
 * 管理端只有寫入端點（POST /api/admin/races、PATCH/DELETE、duplicate、categories、
 * registrations），**沒有 GET 列表端點**（/api/admin/races 的 GET 是 405）。
 * 所以列表資料由伺服器元件直接查，寫入仍一律走既有 API（快取失效與稽核都在那裡）。
 *
 * 【降級是硬規則】
 * 站主把 SQL 貼進 Supabase 的時機不一定，程式碼可能比資料庫先上線。
 *   · migration-races.sql §4 的四個檢視（race_summary / race_category_summary /
 *     race_logistics）可能不存在。
 *   · migration-20261221a（§10.3／§12）的三個新欄（photographer_note／source_url／
 *     source_name）、race_categories.division_code、race_summary.photographer_people
 *     亦可能未存在 → 每支查詢各退一次（剝走新欄重試），唔可以一失敗就當成空資料。
 * 這裡每一支查詢都「回空值 + 一行 server log」，不 throw、不整頁 500：
 *   · events / race_categories 讀不到 → 列表空（表一定存在，因為 series 欄位已上線）
 *   · 彙總檢視讀不到 → summaryAvailable=false，UI 顯示「—」而不是 0
 *     （0 會被誤讀成「真的沒有人報名」，這是比缺資料更糟的假象）
 *   · supervisor 數字缺失（未貼 a 檔）→ photographer_people = null → UI 顯示「—」。
 */

import { createClient } from "@/lib/supabase/server";
import {
  toRaceStatus,
  type AdminRace,
  type AdminRaceCategory,
  type RaceCategoryCount,
  type RaceRosterEntry,
  type RaceRosterPerson,
  type RaceSummaryNumbers,
} from "./race-types";

/** 與 src/lib/races.ts 的 RACE_COLUMNS 一致；明確列出，不用 select("*") */
const RACE_COLUMNS =
  "id,title,subtitle,body,event_date,end_date,start_time,end_time,location,capacity," +
  "registration_url,registration_note,cover_path,status,sort_order,fee_cents," +
  "album_url,album_label,promo_on_home,promo_note,registration_deadline," +
  "logistics_note,created_at,updated_at," +
  "photographer_note,source_url,source_name,slug";

/** a 檔已貼、但 slug（migration-20270101）未貼時的中間降級清單（只少 slug 一欄） */
const RACE_COLUMNS_NO_SLUG =
  "id,title,subtitle,body,event_date,end_date,start_time,end_time,location,capacity," +
  "registration_url,registration_note,cover_path,status,sort_order,fee_cents," +
  "album_url,album_label,promo_on_home,promo_note,registration_deadline," +
  "logistics_note,created_at,updated_at," +
  "photographer_note,source_url,source_name";

/** a 檔未貼時的降級清單（＝原 25 欄，唔含 photographer_note／source_url／source_name／slug） */
const RACE_COLUMNS_LEGACY =
  "id,title,subtitle,body,event_date,end_date,start_time,end_time,location,capacity," +
  "registration_url,registration_note,cover_path,status,sort_order,fee_cents," +
  "album_url,album_label,promo_on_home,promo_note,registration_deadline," +
  "logistics_note,created_at,updated_at";

/** 後台一次最多列幾場（超過就該做分頁了，但 200 場對單一站主足夠） */
const RACE_LIMIT = 200;
/** 組別一次最多抓幾列（一場賽事通常 5–30 個組別） */
const CATEGORY_LIMIT = 1000;
/** 彙總檢視一次最多抓幾列（與 RACE_LIMIT 同步） */
const SUMMARY_LIMIT = 500;
/** 日期×組別明細一次最多抓幾列（200 場 × 30 組別已是上限的餘裕） */
const CATEGORY_SUMMARY_LIMIT = 2000;
/** 後台賽事詳細名單一次最多抓幾筆有效報名與參賽項次 */
const ROSTER_LIMIT = 2000;
const ROSTER_ENTRY_LIMIT = 4000;

type RaceRow = Omit<
  AdminRace,
  "categories" | "summary" | "categoryCounts" | "roster" | "photographerFieldAvailable"
>;

type RawRosterReg = {
  id: string;
  event_id: string;
  user_id: string;
  full_name: string;
  phone: string;
  gender: "male" | "female" | null;
  status: string;
  payment_status: string;
  member_note: string | null;
  created_at: string;
  needs_photographer?: boolean | null;
};

type RawRosterEntry = {
  id: string;
  registration_id: string;
  category_id: string;
  teammate_names: string | null;
};

type RawProfileName = {
  id: string;
  display_name: string | null;
};

type SummaryRow = {
  event_id: string;
  registrations: number | null;
  entries: number | null;
  bus_seats: number | null;
  lodging_people: number | null;
  lodging_nights: number | null;
  /** a 檔新增；舊檢視讀唔到時 undefined */
  photographer_people?: number | null;
};

type LogisticsRow = {
  event_id: string;
  bus_people: number | null;
};

type CategoryCountRow = {
  event_id: string;
  day: string;
  category_id: string;
  name: string;
  registrations: number | null;
  entries: number | null;
};

function num(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** 欄位／檢視不存在（42703／PGRST204／42P01／PGRST205）→ 需要降級重試 */
function isMissingSchema(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = String((error as { code?: unknown }).code ?? "");
  if (code === "42703" || code === "PGRST204" || code === "42P01" || code === "PGRST205") {
    return true;
  }
  const message = String((error as { message?: unknown }).message ?? "");
  return /column .* does not exist|could not find the .*column|does not exist|schema cache/i.test(
    message
  );
}

/**
 * 取回全部賽事（含 draft / archived）、每個賽事的組別、彙總數字與日期×組別明細。
 *
 * 呼叫端是 `/admin/events?tab=races` 的伺服器元件（force-dynamic，不快取），
 * 所以剛存檔／剛刪組別，重整即可看到最新結果。
 */
export async function getAdminRaces(): Promise<{
  races: AdminRace[];
  summaryAvailable: boolean;
}> {
  const supabase = await createClient();
  if (!supabase) return { races: [], summaryAvailable: false };

  /* ── 1. 賽事本體（a 檔未貼 → 退 LEGACY 清單重試一次）──────────────── */
  const readRaces = (cols: string) =>
    supabase
      .from("events")
      .select(cols)
      .eq("series", "race")
      .order("event_date", { ascending: false })
      .limit(RACE_LIMIT);

  let raceRes = await readRaces(RACE_COLUMNS);
  let racesDegraded = false;
  let slugDegraded = false;
  if (raceRes.error && isMissingSchema(raceRes.error)) {
    // a 檔已貼、slug（migration-20270101）未貼 → 只剝走 slug（保留 photographer_note 等欄值）
    raceRes = await readRaces(RACE_COLUMNS_NO_SLUG);
    if (raceRes.error && isMissingSchema(raceRes.error)) {
      // a 檔都未貼 → 退 LEGACY 清單
      raceRes = await readRaces(RACE_COLUMNS_LEGACY);
      racesDegraded = !raceRes.error;
    } else {
      slugDegraded = !raceRes.error;
    }
  }
  const { data: raceData, error: raceErr } = raceRes;

  if (raceErr) {
    console.warn("[admin-races] 賽事列表讀取失敗：", raceErr.message);
    return { races: [], summaryAvailable: false };
  }
  if (racesDegraded) {
    console.warn(
      "[admin-races] 賽事新欄（photographer_note／source_url／source_name／slug）讀取失敗，已用 LEGACY 清單（請確認已執行 migration-20261221a-race-extras.sql）"
    );
  } else if (slugDegraded) {
    console.warn(
      "[admin-races] events.slug 讀取失敗（後台「網址代稱」欄暫時唔顯示），已用不含 slug 的清單（請確認已執行 migration-20270101-events-slug.sql）"
    );
  }

  const rows = (raceData as unknown as RaceRow[]) ?? [];
  if (rows.length === 0) return { races: [], summaryAvailable: true };

  const ids = rows.map((r) => r.id);

  /* ── 2. 組別（一次批次查詢，避免 N+1；division_code 未存在 → 退一次）── */
  const readCategories = (cols: string) =>
    supabase
      .from("race_categories")
      .select(cols)
      .in("event_id", ids)
      .order("day", { ascending: true })
      .order("sort_order", { ascending: true })
      .limit(CATEGORY_LIMIT);

  let catRes = await readCategories(
    "id,event_id,day,name,team_size,fee_cents,sort_order,division_code"
  );
  if (catRes.error && isMissingSchema(catRes.error)) {
    catRes = await readCategories(
      "id,event_id,day,name,team_size,fee_cents,sort_order"
    );
  }
  if (catRes.error) console.warn("[admin-races] 組別讀取失敗：", catRes.error.message);
  const categories = (
    ((catRes.data as unknown as AdminRaceCategory[]) ?? []).map((c) => ({
      ...c,
      division_code: c.division_code ?? null,
    }))
  );

  /* ── 3. 彙總數字（檢視；缺檢視 → summary 一律 null）──────────
        race_summary.photographer_people 係 a 檔新欄：讀唔到 → 退原 7 欄，
        該格回 null（UI 顯示「—」，唔顯示假 0）。 */
  const readSummary = (cols: string) =>
    supabase.from("race_summary").select(cols).limit(SUMMARY_LIMIT);

  let sumRes = await readSummary(
    "event_id,registrations,entries,bus_seats,lodging_people,lodging_nights,photographer_people"
  );
  let photographerPeopleAvailable = !sumRes.error;
  if (sumRes.error && isMissingSchema(sumRes.error)) {
    sumRes = await readSummary(
      "event_id,registrations,entries,bus_seats,lodging_people,lodging_nights"
    );
    photographerPeopleAvailable = false;
  }
  const { data: sumData, error: sumErr } = sumRes;

  const summaryAvailable = !sumErr;
  if (sumErr) {
    console.warn(
      "[admin-races] race_summary 讀取失敗（列表改為不顯示人數，請確認已執行 supabase/migration-races.sql）：",
      sumErr.message
    );
  } else if (!photographerPeopleAvailable) {
    console.warn(
      "[admin-races] race_summary.photographer_people 讀取失敗，統計格改顯示「—」（請確認已執行 migration-20261221a-race-extras.sql）"
    );
  }

  const summaryMap = new Map<string, SummaryRow>();
  for (const row of (sumData as unknown as SummaryRow[]) ?? []) {
    summaryMap.set(row.event_id, row);
  }

  /* ── 4. 需巴士人數（race_logistics 才有；缺檢視 → 0）────────── */
  const { data: logData, error: logErr } = await supabase
    .from("race_logistics")
    .select("event_id,bus_people")
    .limit(SUMMARY_LIMIT);

  if (logErr) console.warn("[admin-races] race_logistics 讀取失敗：", logErr.message);
  const busPeopleMap = new Map<string, number>();
  for (const row of (logData as unknown as LogisticsRow[]) ?? []) {
    busPeopleMap.set(row.event_id, num(row.bus_people));
  }

  /* ── 5. 日期×組別明細（left join，0 人的組別也會出現）──────── */
  const { data: countData, error: countErr } = await supabase
    .from("race_category_summary")
    .select("event_id,day,category_id,name,registrations,entries")
    .limit(CATEGORY_SUMMARY_LIMIT);

  if (countErr) {
    console.warn("[admin-races] race_category_summary 讀取失敗：", countErr.message);
  }
  const countRows = (countData as unknown as CategoryCountRow[]) ?? [];

  /* ── 5b. 有效報名名單明細（不含 cancelled，供後台直接看姓名與攝影服務）─ */
  const ROSTER_BASE_COLS =
    "id,event_id,user_id,full_name,phone,gender,status,payment_status,member_note,created_at";
  const readRoster = (cols: string) =>
    supabase
      .from("race_registrations")
      .select(cols)
      .in("event_id", ids)
      .neq("status", "cancelled")
      .order("created_at", { ascending: true })
      .limit(ROSTER_LIMIT);

  let rosterRes = await readRoster(`${ROSTER_BASE_COLS},needs_photographer`);
  let rosterHasPhotoField = !rosterRes.error;
  if (rosterRes.error && isMissingSchema(rosterRes.error)) {
    rosterRes = await readRoster(ROSTER_BASE_COLS);
    rosterHasPhotoField = false;
  }
  if (rosterRes.error) {
    console.warn("[admin-races] 報名明細讀取失敗：", rosterRes.error.message);
  }
  const rawRosterRegs = (rosterRes.data as unknown as RawRosterReg[]) ?? [];

  /* 批次讀取參賽項次與會員顯示名稱（不做 N+1） */
  const regIds = rawRosterRegs.map((r) => r.id);
  const userIds = Array.from(new Set(rawRosterRegs.map((r) => r.user_id).filter(Boolean)));

  const [rosterEntriesRes, profilesRes] = await Promise.all([
    regIds.length > 0
      ? supabase
          .from("race_entries")
          .select("id,registration_id,category_id,teammate_names")
          .in("registration_id", regIds)
          .limit(ROSTER_ENTRY_LIMIT)
      : Promise.resolve({ data: [] as RawRosterEntry[], error: null }),
    userIds.length > 0
      ? supabase.from("profiles").select("id,display_name").in("id", userIds).limit(ROSTER_LIMIT)
      : Promise.resolve({ data: [] as RawProfileName[], error: null }),
  ]);

  if (rosterEntriesRes.error) {
    console.warn("[admin-races] 參賽項次讀取失敗：", rosterEntriesRes.error.message);
  }
  if (profilesRes.error) {
    console.warn("[admin-races] 會員顯示名讀取失敗（降級略過）：", profilesRes.error.message);
  }

  const profileNameMap = new Map<string, string | null>();
  for (const p of (profilesRes.data as unknown as RawProfileName[]) ?? []) {
    profileNameMap.set(p.id, p.display_name ?? null);
  }

  const catLookup = new Map<string, { day: string; name: string }>();
  for (const c of categories) {
    catLookup.set(c.id, { day: c.day, name: c.name });
  }
  for (const c of countRows) {
    if (!catLookup.has(c.category_id)) {
      catLookup.set(c.category_id, { day: c.day, name: c.name });
    }
  }

  const entriesByReg = new Map<string, RaceRosterEntry[]>();
  for (const e of (rosterEntriesRes.data as unknown as RawRosterEntry[]) ?? []) {
    const meta = catLookup.get(e.category_id);
    const list = entriesByReg.get(e.registration_id) ?? [];
    list.push({
      id: e.id,
      category_id: e.category_id,
      day: meta?.day ?? null,
      category_name: meta?.name ?? null,
      teammate_names: e.teammate_names ?? null,
    });
    entriesByReg.set(e.registration_id, list);
  }

  const rosterByEvent = new Map<string, RaceRosterPerson[]>();
  for (const r of rawRosterRegs) {
    const list = rosterByEvent.get(r.event_id) ?? [];
    list.push({
      id: r.id,
      full_name: r.full_name,
      display_name: profileNameMap.get(r.user_id) ?? null,
      phone: r.phone,
      gender: r.gender ?? null,
      needs_photographer:
        rosterHasPhotoField && typeof r.needs_photographer === "boolean"
          ? r.needs_photographer
          : null,
      status: r.status,
      payment_status: r.payment_status,
      member_note: r.member_note ?? null,
      created_at: r.created_at,
      entries: entriesByReg.get(r.id) ?? [],
    });
    rosterByEvent.set(r.event_id, list);
  }

  /* ── 6. 組裝 ─────────────────────────────────────────────── */
  const catByEvent = new Map<string, AdminRaceCategory[]>();
  for (const c of categories) {
    const list = catByEvent.get(c.event_id) ?? [];
    list.push(c);
    catByEvent.set(c.event_id, list);
  }

  const countByEvent = new Map<string, RaceCategoryCount[]>();
  for (const c of countRows) {
    const list = countByEvent.get(c.event_id) ?? [];
    list.push({
      category_id: c.category_id,
      day: c.day,
      name: c.name,
      registrations: num(c.registrations),
      entries: num(c.entries),
    });
    countByEvent.set(c.event_id, list);
  }

  const races: AdminRace[] = rows.map((row) => {
    const s = summaryMap.get(row.id);
    const summary: RaceSummaryNumbers | null = s
      ? {
          registrations: num(s.registrations),
          entries: num(s.entries),
          bus_people: busPeopleMap.get(row.id) ?? 0,
          bus_seats: num(s.bus_seats),
          lodging_people: num(s.lodging_people),
          lodging_nights: num(s.lodging_nights),
          // a 檔新欄：未貼 → null（UI 顯示「—」，唔可以寫 0）
          photographer_people:
            photographerPeopleAvailable && typeof s.photographer_people === "number"
              ? s.photographer_people
              : null,
        }
      : null;

    return {
      ...row,
      promo_on_home: Boolean(row.promo_on_home),
      // LEGACY 路徑回傳列冇呢三欄 → 正規化成 null（表單用 ?? "" 預填）
      photographer_note: row.photographer_note ?? null,
      source_url: row.source_url ?? null,
      source_name: row.source_name ?? null,
      categories: catByEvent.get(row.id) ?? [],
      summary,
      categoryCounts: (countByEvent.get(row.id) ?? []).sort((a, b) =>
        a.day === b.day ? a.name.localeCompare(b.name) : a.day < b.day ? -1 : 1
      ),
      roster: rosterByEvent.get(row.id) ?? [],
      photographerFieldAvailable: rosterHasPhotoField || photographerPeopleAvailable,
    };
  });

  return { races, summaryAvailable };
}

/** 澳門時區位移後的 YYYY-MM-DD（daysOffset 可為負數，例如 -7 表示 7 天前） */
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

/**
 * 後台首頁 `/admin`「當期焦點」專用：
 * 只挑出「進行中（open／closed）且未過比賽結束日後 7 天」的當期賽事。
 *
 * 賽事完結超過 7 天、或切到「相片模式（photos）」／「已下架（archived）」／「草稿（draft）」
 * 就會自動從 `/admin` 首頁退場，不佔用日常工作台版面；全部歷史資料與名單仍永久保留在
 * `/admin/events?tab=races`（左側選單「賽事報名統計」）。
 */
export async function getAdminHomeRaceOverview(): Promise<{
  races: AdminRace[];
  summaryAvailable: boolean;
}> {
  const { races, summaryAvailable } = await getAdminRaces();
  const statusRank: Record<string, number> = {
    open: 0,
    closed: 1,
  };
  const retireBefore = macauDateOffset(-7);

  const featured = races
    .filter((r) => {
      const st = toRaceStatus(r.status);
      if (st !== "open" && st !== "closed") return false;
      const lastDay = r.end_date && r.end_date >= r.event_date ? r.end_date : r.event_date;
      return lastDay >= retireBefore;
    })
    .sort((a, b) => {
      const ra = statusRank[toRaceStatus(a.status)] ?? 9;
      const rb = statusRank[toRaceStatus(b.status)] ?? 9;
      if (ra !== rb) return ra - rb;
      // 同狀態：有報名的在前，其次比賽日期較近的在前
      const ca = a.roster?.length ?? 0;
      const cb = b.roster?.length ?? 0;
      if (ca > 0 !== cb > 0) return cb > 0 ? 1 : -1;
      return a.event_date < b.event_date ? -1 : a.event_date > b.event_date ? 1 : 0;
    });

  return { races: featured, summaryAvailable };
}
