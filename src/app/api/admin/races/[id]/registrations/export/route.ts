/**
 * /api/admin/races/[id]/registrations/export — 賽事名單 CSV 匯出（管理員限定）
 *
 * GET ?type=detail|photographer|summary|logistics|album-links（預設 detail）
 *   → 200 text/csv; charset=utf-8（開頭帶 UTF-8 BOM）
 *      Content-Disposition: attachment; filename="race-…csv"; filename*=UTF-8''<RFC5987>
 *      cache-control: no-store
 *
 * 【五種檔案，各有唯一用途】（§13.2；三段＝賽前統計／賽前準備／賽後回顧，只係 UI 分組）
 *   · detail（預設）：每位報名者一列（含 cancelled）。對帳、聯絡、核對付款狀態用。**本期零改動**。
 *   · photographer  ：只列 needs_photographer=true 且非 cancelled 的人。交攝影師排班用。
 *   · summary       ：按「日期 × 組別」彙總，末列總計；第 8 欄＝需要攝影收費服務人數。
 *   · logistics     ：只列「需要巴士或需要住宿」的人。直接寄給巴士公司／酒店。**保留唔擴充**。
 *   · album-links   ：主相簿＋event_album_links（零 PII）。賽後回顧用。
 *
 * 【為什麼不用前端 fetch + blob】
 *   正式做法是 <a href="…" download>：瀏覽器自己下載，iOS Safari 不會吃掉檔案、
 *   也不會把幾千列的字串塞進 JS 記憶體。所以這一支必須是「GET 就能拿檔」。
 *
 * 【四個必查安全項】
 *   · 越權：authorizeModule("events", { write: false })（未設定 400／未登入 401／非管理員 403
 *           ／events 模組 none 403）。匯出檔含姓名與電話，是全站最敏感的下載。
 *   · IDOR：id 先 isUuid，再 loadRace() 確認 series='race'；不存在或屬於別的
 *           系列一律 404（不揭露別的模組的 id）。
 *   · 參數：type 只接受 5 個列舉值（大小寫敏感），其餘一律 400 且有可讀訊息（不會 500）。
 *   · 分頁：**匯出必須自己翻頁**。名單端點單次上限 200 且超量只回 truncated:true，
 *           所以這裡直接對資料表以 range() 分批 500 列迴圈取到拿不滿一批為止
 *           （PostgREST 預設 1000 列上限之下），並有 MAX_ROWS 硬上限與迴圈保險。
 *
 * 【絕對不輸出的欄位】
 *   user_id（匯出檔會外流，uid 可反查帳號）、payment_proof_path（原始路徑給人看
 *   沒有意義，也不該讓私有桶的物件路徑外流）。付款截圖欄改成「已上載／未上載」。
 *
 * 【與後台 UI 數字一致】
 *   三個檢視（race_summary / race_category_summary / race_logistics）都排除
 *   status='cancelled'，本檔的彙總與合計同樣排除，所以 summary 的總計列
 *   與後台彙總卡片對得上。detail 則保留 cancelled 並在「狀態」欄標明，
 *   讓站主看得到「誰被拒了」。
 *
 * 【降級（migration-20261221a 未貼）】
 *   · REGISTRATION_COLUMNS 唔加 needs_photographer（加咗會令 detail／logistics／summary 一齊爆）；
 *     只有 photographer／summary 經 extraColumns 臨時加該欄。
 *   · photographer：needs_photographer 欄不存在 → fail-closed 400 中文訊息（唔出空名單）。
 *   · summary：欄不存在 → 第 8 欄標題「需要攝影收費服務（未啟用）」、每行／總計 `—`。
 *   · album-links：events.album_url／album_label 或 event_album_links 讀唔到 → 當冇 → 出
 *     「（此賽事未設定相簿連結）」一行（唔 500）。
 *
 * Owner：白客（backend-engineer）
 */

import { authorizeModule } from "@/lib/admin-guard";
import { writeAuditLog } from "@/lib/audit";
import {
  isUuid,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonNotFound,
  jsonValidation,
} from "@/lib/api";
import {
  csvCell,
  csvResponse,
  macauDateTime,
  macauStamp,
  phoneCell,
  sanitizeFilePart,
  textCell,
  toCsv,
} from "@/lib/csv-export";
import {
  RACE_NOT_FOUND_MSG,
  dbFail,
  isMissingColumnError,
  loadRace,
} from "@/app/api/admin/races/_shared";

type Ctx = { params: Promise<{ id: string }> };

/* =============================================================
 * 常數
 * ============================================================= */

/**
 * 本期 5 個 type（§13.2；順序＝白名單錯誤訊息與 UI 分組的展示次序）：
 * 賽前統計 detail／photographer／summary；賽前準備 logistics；賽後回顧 album-links。
 */
const EXPORT_TYPES = [
  "detail",
  "entries",
  "photographer",
  "photographer-entries",
  "summary",
  "logistics",
  "album-links",
] as const;
type ExportType = (typeof EXPORT_TYPES)[number];

const TYPE_LABEL: Record<ExportType, string> = {
  detail: "名單",
  entries: "全部組別明細-含重複",
  photographer: "攝影收費服務-按人",
  "photographer-entries": "攝影收費服務-按項目含重複",
  summary: "彙總",
  logistics: "交通住宿",
  "album-links": "相簿連結",
};

/** photographer 專用：淨係呢個 type 先額外選 needs_photographer（唔改 REGISTRATION_COLUMNS） */
const PHOTOGRAPHER_EXTRA = ",needs_photographer";
/** 攝影收費服務未啟用（migration-20261221a 未貼）→ fail-closed 400（§13.4 #78 逐字） */
const PHOTOGRAPHER_DISABLED_MSG =
  "需要攝影收費服務名單尚未啟用（請先執行 migration-20261221a）。";
/** summary 第 8 欄降級表頭（§13.4 #79 逐字）／未啟用時的值 */
const PHOTOGRAPHER_COLUMN = "需要攝影收費服務";
const PHOTOGRAPHER_COLUMN_OFF = "需要攝影收費服務（未啟用）";
const NOT_AVAILABLE = "—";
/** album-links 完全冇資料時嘅一行（§13.4 #80 逐字） */
const NO_ALBUM_LINKS_MSG = "（此賽事未設定相簿連結）";

/** album-links 賽事狀態（用詞對齊 RaceStatusPill：draft／published／archived 三個既有字） */
const RACE_STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  published: "已發佈",
  open: "報名中",
  closed: "報名已截止",
  photos: "相片已上載",
  archived: "已封存",
};

/** 每批抓幾列（PostgREST 預設上限 1000，留一半餘裕，避免被截斷） */
const BATCH = 500;
/** 單次匯出的列數上限（超過就截斷並在 server log 留痕，不讓一次查詢拖垮資料庫） */
const MAX_ROWS = 20000;
/** 迴圈保險：正常 40 圈就到底，這裡給 60 */
const MAX_PAGES = 60;

const REG_STATUS_LABEL: Record<string, string> = {
  submitted: "待確認",
  confirmed: "已確認",
  needs_info: "需補資料",
  cancelled: "已拒絕／取消",
};

const PAYMENT_STATUS_LABEL: Record<string, string> = {
  not_required: "免付款",
  pending: "待付款",
  approved: "已付款",
  rejected: "付款有問題",
};

const GENDER_LABEL: Record<string, string> = { male: "男", female: "女" };

/* =============================================================
 * 資料型別
 * ============================================================= */

type RawRegistration = {
  id: string;
  full_name: string;
  phone: string;
  gender: "male" | "female" | null;
  needs_bus: boolean;
  bus_seats: number;
  needs_lodging: boolean;
  lodging_people: number;
  lodging_nights: number;
  payment_proof_path: string | null;
  payment_status: string;
  status: string;
  member_note: string | null;
  admin_note: string | null;
  created_at: string;
  /** migration-20261221a（只有 photographer／summary 經 extraColumns 選；其餘 type undefined） */
  needs_photographer?: boolean | null;
};

type RawEntry = {
  id: string;
  registration_id: string;
  category_id: string;
  teammate_names: string | null;
};

type RawCategory = {
  id: string;
  day: string;
  name: string;
};

type RawAlbumLink = {
  url: string;
  label: string;
  sort_order: number;
};

/**
 * 注意：唔加 needs_photographer（一加，未貼 a 檔時 detail／logistics／summary 一齊爆）。
 * photographer／summary 經 fetchAllRegistrations 的 extraColumns 臨時加該欄。
 */
const REGISTRATION_COLUMNS =
  "id,full_name,phone,gender,needs_bus,bus_seats,needs_lodging,lodging_people," +
  "lodging_nights,payment_proof_path,payment_status,status,member_note,admin_note,created_at";

const ENTRY_COLUMNS = "id,registration_id,category_id,teammate_names";

/* =============================================================
 * 方法限制（H6：非 GET 也要回 JSON，不回空 body）
 * ============================================================= */

export function POST() {
  return jsonMethodNotAllowed();
}

export function PATCH() {
  return jsonMethodNotAllowed();
}

export function DELETE() {
  return jsonMethodNotAllowed();
}

export function PUT() {
  return jsonMethodNotAllowed();
}

/* =============================================================
 * GET
 * ============================================================= */

export async function GET(request: Request, ctx: Ctx) {
  try {
    /* ── 越權：第一行就擋 ─────────────────────────────────── */
    const auth = await authorizeModule("events", { write: false });
    if (!auth.ok) return auth.res;
    const { supabase } = auth;

    /* ── IDOR 第一道：格式 ───────────────────────────────── */
    const { id } = await ctx.params;
    const eventId = (id ?? "").trim();
    if (!isUuid(eventId)) return jsonValidation({ id: "賽事編號格式錯誤。" });

    /* ── 參數：type 只認白名單（大小寫敏感）；sort 只認 person / day ── */
    const params = new URL(request.url).searchParams;
    const rawType = (params.get("type") ?? "").trim();
    const type = (rawType === "" ? "detail" : rawType) as ExportType;
    if (!(EXPORT_TYPES as readonly string[]).includes(type)) {
      return jsonValidation({ type: `匯出類型只接受 ${EXPORT_TYPES.join("／")}。` });
    }

    const rawSort = (params.get("sort") ?? "").trim();
    const sortMode: "person" | "day" = rawSort === "day" ? "day" : "person";
    if (rawSort !== "" && rawSort !== "person" && rawSort !== "day") {
      return jsonValidation({ sort: "排序方式只接受 person／day。" });
    }

    /* ── IDOR 第二道：必須是賽事（series='race'）──────────── */
    const { row: event, error: guardErr } = await loadRace(supabase, eventId);
    if (guardErr) return dbFail("GET /api/admin/races/[id]/registrations/export guard", guardErr);
    if (!event) return jsonNotFound(RACE_NOT_FOUND_MSG);

    /* ── album-links：零 PII，自己查 album 兩欄＋event_album_links（唔碰名單）── */
    if (type === "album-links") {
      const album = await buildAlbumLinksCsv(supabase, eventId, event);
      const stamp = macauStamp(new Date());
      const zhName = `${sanitizeFilePart(event.title, "賽事")}-${TYPE_LABEL[type]}-${stamp}.csv`;
      const asciiName = `race-${type}-${stamp}.csv`;

      await writeAuditLog(
        auth.supabase,
        auth.actorId,
        "events",
        "export_registrations",
        `匯出賽事相簿連結（${event.title}）：${album.rowCount} 列`
      );

      return csvResponse({ csv: album.csv, filenameZh: zhName, filenameAscii: asciiName });
    }

    /* ── 取數：自己翻頁（分批 500 直到拿不滿一批）─────────── */
    /*
     * photographer／summary 先試帶 needs_photographer 的查詢：
     *   · photographer 失敗（a 檔未貼）→ fail-closed 400（唔出空名單，見檔頭）
     *   · summary 失敗 → 唔帶該欄再取一次，hasPhotographer=false → 第 8 欄降級「（未啟用）」＋「—」
     * detail／logistics 完全唔掂 needs_photographer（REGISTRATION_COLUMNS 冇加）。
     */
    let hasPhotographer = false;
    let regsResult: FetchResult<RawRegistration>;
    if (
      type === "photographer" ||
      type === "photographer-entries" ||
      type === "entries" ||
      type === "summary"
    ) {
      regsResult = await fetchAllRegistrations(supabase, eventId, PHOTOGRAPHER_EXTRA);
      if (regsResult.error) {
        if (isMissingColumnError(regsResult.error)) {
          if (type === "photographer" || type === "photographer-entries") {
            return jsonValidation({ type: PHOTOGRAPHER_DISABLED_MSG });
          }
          regsResult = await fetchAllRegistrations(supabase, eventId);
        } else {
          return dbFail("GET /api/admin/races/[id]/registrations/export list", regsResult.error);
        }
      } else {
        hasPhotographer = true;
      }
    } else {
      regsResult = await fetchAllRegistrations(supabase, eventId);
    }
    if (regsResult.error) {
      return dbFail("GET /api/admin/races/[id]/registrations/export list", regsResult.error);
    }
    const registrations = regsResult.rows;

    const catResult = await fetchCategories(supabase, eventId);
    if (catResult.error) {
      return dbFail("GET /api/admin/races/[id]/registrations/export categories", catResult.error);
    }
    const categories = catResult.rows;

    const entryResult = await fetchAllEntries(supabase, eventId);
    if (entryResult.error) {
      return dbFail("GET /api/admin/races/[id]/registrations/export entries", entryResult.error);
    }
    const entries = entryResult.rows;

    /* ── 組 CSV ───────────────────────────────────────────── */
    let csv: string;
    let exportedCount = registrations.length;
    if (type === "detail") {
      csv = buildDetailCsv(event, registrations, entries, categories);
    } else if (type === "entries") {
      const built = buildAllEntriesCsv(registrations, entries, categories, hasPhotographer);
      csv = built.csv;
      exportedCount = built.count;
    } else if (type === "logistics") {
      csv = buildLogisticsCsv(registrations);
    } else if (type === "photographer") {
      const built = buildPhotographerCsv(event, registrations, entries, categories);
      csv = built.csv;
      exportedCount = built.count;
    } else if (type === "photographer-entries") {
      const built = buildPhotographerEntriesCsv(
        registrations,
        entries,
        categories,
        sortMode
      );
      csv = built.csv;
      exportedCount = built.count;
    } else {
      csv = buildSummaryCsv(registrations, entries, categories, hasPhotographer);
    }

    const stamp = macauStamp(new Date());
    const typeLabel =
      type === "photographer-entries" && sortMode === "day"
        ? "攝影收費服務-按日期含重複"
        : TYPE_LABEL[type];
    const asciiSuffix =
      type === "photographer-entries" && sortMode === "day"
        ? "photographer-entries-by-day"
        : type;
    const zhName = `${sanitizeFilePart(event.title, "賽事")}-${typeLabel}-${stamp}.csv`;
    const asciiName = `race-${asciiSuffix}-${stamp}.csv`;

    // 既有 3 個 type 描述唔改；photographer 同一個模板但 N＝實際列出人數
    await writeAuditLog(
      auth.supabase,
      auth.actorId,
      "events",
      "export_registrations",
      `匯出賽事報名名單（${event.title}｜${typeLabel}）：${exportedCount} 列`
    );

    return csvResponse({ csv, filenameZh: zhName, filenameAscii: asciiName });
  } catch (err) {
    return jsonInternal("GET /api/admin/races/[id]/registrations/export", err);
  }
}

/* =============================================================
 * 取數（全部自己翻頁，不依賴呼叫端的 page／size）
 * ============================================================= */

type FetchResult<T> = { rows: T[]; error: unknown };

async function fetchAllRegistrations(
  supabase: Parameters<typeof loadRace>[0],
  eventId: string,
  extraColumns = ""
): Promise<FetchResult<RawRegistration>> {
  const out: RawRegistration[] = [];
  const columns = `${REGISTRATION_COLUMNS}${extraColumns}`;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const from = page * BATCH;
    const { data, error } = await supabase
      .from("race_registrations")
      .select(columns)
      .eq("event_id", eventId)
      // created_at 可能同秒，補 id 排序才不會有列在分頁邊界被跳過／重複
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + BATCH - 1);

    if (error) return { rows: out, error };

    const batch = (data as unknown as RawRegistration[] | null) ?? [];
    out.push(...batch);
    if (batch.length < BATCH) return { rows: out, error: null };
    if (out.length >= MAX_ROWS) {
      console.warn(
        `[api] 賽事匯出列數達上限 ${MAX_ROWS}（event ${eventId}），後續列未匯出。`
      );
      return { rows: out, error: null };
    }
  }

  return { rows: out, error: null };
}

async function fetchAllEntries(
  supabase: Parameters<typeof loadRace>[0],
  eventId: string
): Promise<FetchResult<RawEntry>> {
  const out: RawEntry[] = [];

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const from = page * BATCH;
    const { data, error } = await supabase
      .from("race_entries")
      // 用 inner join 過濾到本場賽事，避免先撈 registration_id 清單再塞 .in()
      .select(`${ENTRY_COLUMNS},race_registrations!inner(event_id)`)
      .eq("race_registrations.event_id", eventId)
      .order("id", { ascending: true })
      .range(from, from + BATCH - 1);

    if (error) return { rows: out, error };

    const batch = (data as unknown as RawEntry[] | null) ?? [];
    out.push(...batch);
    if (batch.length < BATCH) return { rows: out, error: null };
  }

  return { rows: out, error: null };
}

async function fetchCategories(
  supabase: Parameters<typeof loadRace>[0],
  eventId: string
): Promise<FetchResult<RawCategory>> {
  const { data, error } = await supabase
    .from("race_categories")
    .select("id,day,name")
    .eq("event_id", eventId)
    .order("day", { ascending: true })
    .order("name", { ascending: true })
    .limit(BATCH);

  if (error) return { rows: [], error };
  return { rows: (data as unknown as RawCategory[] | null) ?? [], error: null };
}

/* =============================================================
 * CSV 產生
 * ============================================================= */

/** YYYY-MM-DD → MM/DD（組別日期前綴，例：02/01；與後台 UI 的 raceDayLabel 同一個寫法） */
function mdOf(day: string): string {
  return `${day.slice(5, 7)}/${day.slice(8, 10)}`;
}

/** YYYY-MM-DD → YYYY/MM/DD（給人看的日期） */
function slashDate(day: string): string {
  return day.replaceAll("-", "/");
}

/** 賽事日期範圍：單日 → 2027/02/01；跨日 → 2027/02/01 – 2027/02/03 */
function dateRangeLabel(start: string, end: string | null): string {
  if (!end || end === start) return slashDate(start);
  return `${slashDate(start)} – ${slashDate(end)}`;
}

/* =============================================================
 * detail：每位報名者一列
 * ============================================================= */

function buildDetailCsv(
  event: { title: string; event_date: string; end_date: string | null },
  registrations: RawRegistration[],
  entries: RawEntry[],
  categories: RawCategory[]
): string {
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const byReg = groupEntries(entries, catMap);

  const header = [
    "日期",
    "姓名",
    "性別",
    "電話",
    "參賽項目",
    "隊友",
    "需要巴士",
    "巴士座位",
    "需要住宿",
    "住宿人數",
    "住宿晚數",
    "狀態",
    "付款狀態",
    "付款截圖",
    "備註",
    "建立時間",
  ];

  const rows: string[][] = [header];

  for (const r of registrations) {
    const list = byReg.get(r.id) ?? [];

    // 參賽項目：11/21 Men Open；11/22 Women Open（多項用全形分號）
    const items = list
      .map((e) => {
        const cat = catMap.get(e.category_id);
        if (!cat) return "（組別已刪除）";
        return `${mdOf(cat.day)} ${cat.name}`;
      })
      .join("；");

    const teammates =
      list
        .map((e) => (e.teammate_names ?? "").trim())
        .filter((s) => s !== "")
        .join("；") || "";

    // 備註：參賽者備註 + 後台備註（後台備註是站主自己寫的處理紀錄，對帳時要看）
    const noteParts: string[] = [];
    if (r.member_note && r.member_note.trim() !== "") noteParts.push(r.member_note.trim());
    if (r.admin_note && r.admin_note.trim() !== "")
      noteParts.push(`後台：${r.admin_note.trim()}`);

    rows.push([
      csvCell(dateRangeLabel(event.event_date, event.end_date)),
      csvCell(r.full_name),
      csvCell(r.gender ? (GENDER_LABEL[r.gender] ?? r.gender) : "未填"),
      phoneCell(r.phone),
      csvCell(items),
      csvCell(teammates),
      csvCell(r.needs_bus ? "是" : "否"),
      csvCell(r.needs_bus ? String(r.bus_seats ?? 0) : ""),
      csvCell(r.needs_lodging ? "是" : "否"),
      csvCell(r.needs_lodging ? String(r.lodging_people ?? 0) : ""),
      csvCell(r.needs_lodging ? String(r.lodging_nights ?? 0) : ""),
      csvCell(REG_STATUS_LABEL[r.status] ?? r.status),
      csvCell(PAYMENT_STATUS_LABEL[r.payment_status] ?? r.payment_status),
      // 只給「已上載／未上載」——私有桶物件路徑不外流
      csvCell(r.payment_proof_path ? "已上載" : "未上載"),
      csvCell(noteParts.join("｜")),
      // 建立時間強制成文字：Excel 會把 YYYY-MM-DD HH:mm 轉成日期，欄寬不足顯示 ####
      textCell(macauDateTime(r.created_at)),
    ]);
  }

  return toCsv(rows);
}

/* =============================================================
 * logistics：只列需要交通／住宿的人（直接寄給巴士公司、酒店）
 * ============================================================= */

function buildLogisticsCsv(registrations: RawRegistration[]): string {
  const rows: string[][] = [["姓名", "電話", "巴士", "住宿", "備註"]];

  let busSeats = 0;
  let lodgingPeople = 0;
  let lodgingNights = 0;

  const needLogistics = registrations
    .filter((r) => r.status !== "cancelled")
    .filter((r) => r.needs_bus || r.needs_lodging);

  for (const r of needLogistics) {
    const busText = r.needs_bus ? `${r.bus_seats ?? 0}` : "";
    const lodgingText = r.needs_lodging
      ? `${r.lodging_people ?? 0} 人 ${r.lodging_nights ?? 0} 晚`
      : "";

    if (r.needs_bus) busSeats += Number(r.bus_seats ?? 0);
    if (r.needs_lodging) {
      lodgingPeople += Number(r.lodging_people ?? 0);
      lodgingNights += Number(r.lodging_nights ?? 0);
    }

    rows.push([
      csvCell(r.full_name),
      phoneCell(r.phone),
      csvCell(busText),
      csvCell(lodgingText),
      // 對外文件只帶參賽者自己的備註，不帶站主的內部備註
      csvCell(r.member_note ?? ""),
    ]);
  }

  rows.push([
    csvCell("合計"),
    "",
    csvCell(`${busSeats} 座位`),
    csvCell(`${lodgingPeople} 人 ${lodgingNights} 晚`),
    "",
  ]);

  return toCsv(rows);
}

/* =============================================================
 * summary：日期 × 組別，末列總計
 *   §13.2.3：第 8 欄「需要攝影收費服務」（每人只計最早組別；總計列同步）。
 *   hasPhotographer=false（a 檔未貼）→ 表頭寫「（未啟用）」、每行／總計寫 `—`（唔寫 0）。
 * ============================================================= */

function buildSummaryCsv(
  registrations: RawRegistration[],
  entries: RawEntry[],
  categories: RawCategory[],
  hasPhotographer: boolean
): string {
  const alive = new Map(
    registrations.filter((r) => r.status !== "cancelled").map((r) => [r.id, r])
  );
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const byReg = groupEntries(entries, catMap);

  /**
   * 巴士／住宿是「人的需求」，不是「組別的需求」。
   * 同一個人跑兩個組別時若兩列都計，加總就會是他的兩倍。
   * 所以只計在「他最早的那個組別」那一列（見 sortedEntries），
   * 這樣各列相加 == 總計列 == 後台 race_logistics 的數字。
   */
  type Agg = {
    category: RawCategory;
    people: Set<string>;
    entries: number;
    busSeats: number;
    lodgingPeople: number;
    lodgingNights: number;
    /** 需要攝影收費服務人數（同巴士／住宿口徑：計落最早組別，每人一次） */
    photographers: number;
  };

  const aggs = new Map<string, Agg>();
  for (const c of categories) {
    aggs.set(c.id, {
      category: c,
      people: new Set<string>(),
      entries: 0,
      busSeats: 0,
      lodgingPeople: 0,
      lodgingNights: 0,
      photographers: 0,
    });
  }

  /* 每人一次：把他的巴士／住宿／攝影需求記到最早的組別上 */
  for (const [regId, reg] of alive) {
    const list = byReg.get(regId) ?? [];
    const first = list[0]; // groupEntries 已依 (day, name) 排好
    if (!first) continue;
    const agg = aggs.get(first.category_id);
    if (!agg) continue;
    if (reg.needs_bus) agg.busSeats += Number(reg.bus_seats ?? 0);
    if (reg.needs_lodging) {
      agg.lodgingPeople += Number(reg.lodging_people ?? 0);
      agg.lodgingNights += Number(reg.lodging_nights ?? 0);
    }
    if (hasPhotographer && reg.needs_photographer === true) agg.photographers += 1;
  }

  /* 人次與人數：組別層（與 race_category_summary 同口徑） */
  for (const [regId, reg] of alive) {
    const list = byReg.get(regId) ?? [];
    for (const e of list) {
      const agg = aggs.get(e.category_id);
      if (!agg) continue;
      agg.entries += 1;
      agg.people.add(reg.id);
    }
  }

  const rows: string[][] = [
    [
      "日期",
      "組別",
      "人數",
      "人次",
      "巴士座位",
      "住宿人數",
      "住宿晚數",
      hasPhotographer ? PHOTOGRAPHER_COLUMN : PHOTOGRAPHER_COLUMN_OFF,
    ],
  ];

  const ordered = Array.from(aggs.values()).sort((a, b) => {
    const da = a.category.day;
    const db = b.category.day;
    if (da !== db) return da < db ? -1 : 1;
    return a.category.name < b.category.name ? -1 : a.category.name > b.category.name ? 1 : 0;
  });

  for (const agg of ordered) {
    rows.push([
      csvCell(slashDate(agg.category.day)),
      csvCell(agg.category.name),
      csvCell(String(agg.people.size)),
      csvCell(String(agg.entries)),
      csvCell(String(agg.busSeats)),
      csvCell(String(agg.lodgingPeople)),
      csvCell(String(agg.lodgingNights)),
      csvCell(hasPhotographer ? String(agg.photographers) : NOT_AVAILABLE),
    ]);
  }

  /* 總計：人數與需求一律「去重」，所以會小於或等於各列相加（同人跑多組時） */
  let totalBusSeats = 0;
  let totalLodgingPeople = 0;
  let totalLodgingNights = 0;
  let totalPhotographers = 0;
  for (const reg of alive.values()) {
    if (reg.needs_bus) totalBusSeats += Number(reg.bus_seats ?? 0);
    if (reg.needs_lodging) {
      totalLodgingPeople += Number(reg.lodging_people ?? 0);
      totalLodgingNights += Number(reg.lodging_nights ?? 0);
    }
    if (hasPhotographer && reg.needs_photographer === true) totalPhotographers += 1;
  }
  const totalEntries = Array.from(aggs.values()).reduce((s, a) => s + a.entries, 0);

  rows.push([
    csvCell("總計（去重）"),
    "",
    csvCell(String(alive.size)),
    csvCell(String(totalEntries)),
    csvCell(String(totalBusSeats)),
    csvCell(String(totalLodgingPeople)),
    csvCell(String(totalLodgingNights)),
    csvCell(hasPhotographer ? String(totalPhotographers) : NOT_AVAILABLE),
  ]);

  return toCsv(rows);
}

/* =============================================================
 * photographer：需要攝影收費服務名單（§13.2.2；交攝影師排班用）
 *   只列 needs_photographer === true 且 status !== 'cancelled'。
 *   備註只帶 member_note（唔帶 admin_note）。
 * ============================================================= */

function buildPhotographerCsv(
  event: { event_date: string; end_date: string | null },
  registrations: RawRegistration[],
  entries: RawEntry[],
  categories: RawCategory[]
): { csv: string; count: number } {
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const byReg = groupEntries(entries, catMap);

  const rows: string[][] = [
    ["日期", "姓名", "性別", "電話", "參賽項目", "隊友", "備註"],
  ];

  const list = registrations.filter(
    (r) => r.needs_photographer === true && r.status !== "cancelled"
  );

  for (const r of list) {
    const entryList = byReg.get(r.id) ?? [];

    // 參賽項目：11/21 Men Open；11/22 Women Open（同 detail；已含組別日期，排班夠用）
    const items = entryList
      .map((e) => {
        const cat = catMap.get(e.category_id);
        if (!cat) return "（組別已刪除）";
        return `${mdOf(cat.day)} ${cat.name}`;
      })
      .join("；");

    const teammates =
      entryList
        .map((e) => (e.teammate_names ?? "").trim())
        .filter((s) => s !== "")
        .join("；") || "";

    rows.push([
      csvCell(dateRangeLabel(event.event_date, event.end_date)),
      csvCell(r.full_name),
      csvCell(r.gender ? (GENDER_LABEL[r.gender] ?? r.gender) : "未填"),
      phoneCell(r.phone),
      csvCell(items),
      csvCell(teammates),
      // 對外文件只帶參賽者自己的備註，不帶站主的內部備註（同 logistics 口徑）
      csvCell(r.member_note ?? ""),
    ]);
  }

  rows.push([csvCell("合計"), csvCell(`${list.length} 人`), "", "", "", "", ""]);

  return { csv: toCsv(rows), count: list.length };
}

/* =============================================================
 * photographer-entries：攝影服務逐項明細（不去重）
 *   · sortMode="person"（預設）：同一人的多項連續排在一起（多項者優先），方便核對每人總項數。
 *   · sortMode="day"：嚴格依「比賽日期 → 參賽組別 → 姓名」排序，方便賽日按時間線跟拍。
 * ============================================================= */

function buildPhotographerEntriesCsv(
  registrations: RawRegistration[],
  entries: RawEntry[],
  categories: RawCategory[],
  sortMode: "person" | "day" = "person"
): { csv: string; count: number } {
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const byReg = groupEntries(entries, catMap);

  const list = registrations.filter(
    (r) => r.needs_photographer === true && r.status !== "cancelled"
  );

  if (sortMode === "day") {
    type DayFlatRow = {
      sortDay: string;
      dayLabel: string;
      categoryName: string;
      fullName: string;
      gender: string;
      phone: string;
      teammates: string;
      personTotal: string;
      entryOrder: string;
      note: string;
    };

    const flat: DayFlatRow[] = [];

    for (const reg of list) {
      const entryList = byReg.get(reg.id) ?? [];
      const genderLabel = reg.gender ? (GENDER_LABEL[reg.gender] ?? reg.gender) : "未填";
      const note = reg.member_note ?? "";

      if (entryList.length === 0) {
        flat.push({
          sortDay: "9999-99-99",
          dayLabel: "",
          categoryName: "（未選擇組別）",
          fullName: reg.full_name,
          gender: genderLabel,
          phone: reg.phone,
          teammates: "",
          personTotal: "0",
          entryOrder: "0",
          note,
        });
        continue;
      }

      entryList.forEach((e, idx) => {
        const cat = catMap.get(e.category_id);
        flat.push({
          sortDay: cat?.day ?? "9999-99-99",
          dayLabel: cat ? slashDate(cat.day) : "",
          categoryName: cat?.name ?? "（組別已刪除）",
          fullName: reg.full_name,
          gender: genderLabel,
          phone: reg.phone,
          teammates: (e.teammate_names ?? "").trim(),
          personTotal: String(entryList.length),
          entryOrder: entryList.length > 1 ? `${idx + 1}/${entryList.length}` : "1/1",
          note,
        });
      });
    }

    flat.sort((a, b) => {
      if (a.sortDay !== b.sortDay) return a.sortDay < b.sortDay ? -1 : 1;
      const catCmp = a.categoryName.localeCompare(b.categoryName, "zh-Hant");
      if (catCmp !== 0) return catCmp;
      return a.fullName.localeCompare(b.fullName, "zh-Hant");
    });

    const rows: string[][] = [
      [
        "序號",
        "比賽日期",
        "參賽組別",
        "姓名",
        "性別",
        "電話",
        "隊友",
        "此人攝影項數",
        "項次",
        "備註",
      ],
    ];

    flat.forEach((item, idx) => {
      rows.push([
        csvCell(String(idx + 1)),
        csvCell(item.dayLabel),
        csvCell(item.categoryName),
        csvCell(item.fullName),
        csvCell(item.gender),
        phoneCell(item.phone),
        csvCell(item.teammates),
        csvCell(item.personTotal),
        textCell(item.entryOrder),
        csvCell(item.note),
      ]);
    });

    rows.push([
      csvCell("合計"),
      csvCell(`共 ${flat.length} 項（${list.length} 人）`),
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
    ]);

    return { csv: toCsv(rows), count: flat.length };
  }

  type GroupedPerson = {
    reg: RawRegistration;
    entryList: RawEntry[];
    earliestDay: string;
  };

  const people: GroupedPerson[] = list.map((reg) => {
    const entryList = byReg.get(reg.id) ?? [];
    const firstCat = entryList[0] ? catMap.get(entryList[0].category_id) : undefined;
    return {
      reg,
      entryList,
      earliestDay: firstCat?.day ?? "9999-99-99",
    };
  });

  // 同人多項者優先集中排在前，再按最早比賽日與姓名排序；同一人的各項目一定連續排列
  people.sort((a, b) => {
    if (a.entryList.length !== b.entryList.length) {
      return b.entryList.length - a.entryList.length;
    }
    if (a.earliestDay !== b.earliestDay) {
      return a.earliestDay < b.earliestDay ? -1 : 1;
    }
    return a.reg.full_name.localeCompare(b.reg.full_name, "zh-Hant");
  });

  const rows: string[][] = [
    [
      "人員編號",
      "姓名",
      "性別",
      "電話",
      "此人攝影項數",
      "項次",
      "比賽日期",
      "參賽組別",
      "隊友",
      "備註",
    ],
  ];

  let totalItems = 0;

  people.forEach(({ reg, entryList }, personIdx) => {
    const personNo = String(personIdx + 1);
    const genderLabel = reg.gender ? (GENDER_LABEL[reg.gender] ?? reg.gender) : "未填";
    const note = reg.member_note ?? "";

    if (entryList.length === 0) {
      totalItems += 1;
      rows.push([
        csvCell(personNo),
        csvCell(reg.full_name),
        csvCell(genderLabel),
        phoneCell(reg.phone),
        csvCell("0"),
        textCell("0"),
        "",
        csvCell("（未選擇組別）"),
        "",
        csvCell(note),
      ]);
      return;
    }

    entryList.forEach((e, idx) => {
      totalItems += 1;
      const cat = catMap.get(e.category_id);
      rows.push([
        csvCell(personNo),
        csvCell(reg.full_name),
        csvCell(genderLabel),
        phoneCell(reg.phone),
        csvCell(String(entryList.length)),
        textCell(entryList.length > 1 ? `${idx + 1}/${entryList.length}` : "1/1"),
        csvCell(cat ? slashDate(cat.day) : ""),
        csvCell(cat?.name ?? "（組別已刪除）"),
        csvCell((e.teammate_names ?? "").trim()),
        csvCell(note),
      ]);
    });
  });

  rows.push([
    csvCell("合計"),
    csvCell(`${people.length} 人`),
    "",
    "",
    csvCell(`共 ${totalItems} 項`),
    "",
    "",
    "",
    "",
    "",
  ]);

  return { csv: toCsv(rows), count: totalItems };
}

/* =============================================================
 * entries：全部組別逐項明細（不去重，一人報多項會列多列，含攝影服務欄）
 * ============================================================= */

function buildAllEntriesCsv(
  registrations: RawRegistration[],
  entries: RawEntry[],
  categories: RawCategory[],
  hasPhotographer: boolean
): { csv: string; count: number } {
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const byReg = groupEntries(entries, catMap);
  const alive = registrations.filter((r) => r.status !== "cancelled");

  type EntryFlatRow = {
    sortDay: string;
    dayLabel: string;
    categoryName: string;
    fullName: string;
    gender: string;
    phone: string;
    teammates: string;
    photographer: string;
    entryOrder: string;
    status: string;
    note: string;
  };

  const flat: EntryFlatRow[] = [];

  for (const r of alive) {
    const entryList = byReg.get(r.id) ?? [];
    const genderLabel = r.gender ? (GENDER_LABEL[r.gender] ?? r.gender) : "未填";
    const photoLabel = !hasPhotographer
      ? NOT_AVAILABLE
      : r.needs_photographer === true
        ? "是"
        : "否";
    const statusLabel = REG_STATUS_LABEL[r.status] ?? r.status;

    entryList.forEach((e, idx) => {
      const cat = catMap.get(e.category_id);
      flat.push({
        sortDay: cat?.day ?? "9999-99-99",
        dayLabel: cat ? slashDate(cat.day) : "",
        categoryName: cat?.name ?? "（組別已刪除）",
        fullName: r.full_name,
        gender: genderLabel,
        phone: r.phone,
        teammates: (e.teammate_names ?? "").trim(),
        photographer: photoLabel,
        entryOrder:
          entryList.length > 1 ? `${idx + 1}/${entryList.length}` : "1",
        status: statusLabel,
        note: r.member_note ?? "",
      });
    });
  }

  flat.sort((a, b) => {
    if (a.sortDay !== b.sortDay) return a.sortDay < b.sortDay ? -1 : 1;
    const catCmp = a.categoryName.localeCompare(b.categoryName, "zh-Hant");
    if (catCmp !== 0) return catCmp;
    return a.fullName.localeCompare(b.fullName, "zh-Hant");
  });

  const rows: string[][] = [
    [
      "比賽日期",
      "參賽組別",
      "姓名",
      "性別",
      "電話",
      "隊友",
      "攝影服務",
      "同人項次",
      "狀態",
      "備註",
    ],
  ];

  for (const item of flat) {
    rows.push([
      csvCell(item.dayLabel),
      csvCell(item.categoryName),
      csvCell(item.fullName),
      csvCell(item.gender),
      phoneCell(item.phone),
      csvCell(item.teammates),
      csvCell(item.photographer),
      textCell(item.entryOrder),
      csvCell(item.status),
      csvCell(item.note),
    ]);
  }

  rows.push([
    csvCell("合計"),
    csvCell(`${flat.length} 項（${alive.length} 人）`),
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
  ]);

  return { csv: toCsv(rows), count: flat.length };
}

/* =============================================================
 * album-links：相簿連結清單（§13.2.4；零 PII）
 *   主相簿（events.album_url／album_label）＋ event_album_links（每場最多 5 筆）。
 *   唔改 loadRace（加咗 album 欄，未貼適合 SQL 時全部 admin races 路由會失敗）→ 自己查。
 *   兩邊都讀唔到／完全冇設定 → 出一行「（此賽事未設定相簿連結）」。
 * ============================================================= */

async function buildAlbumLinksCsv(
  supabase: Parameters<typeof loadRace>[0],
  eventId: string,
  event: { title: string; event_date: string; end_date: string | null; status: string }
): Promise<{ csv: string; rowCount: number }> {
  let albumUrl: string | null = null;
  let albumLabel: string | null = null;

  const { data: albumData, error: albumErr } = await supabase
    .from("events")
    .select("album_url,album_label")
    .eq("id", eventId)
    .maybeSingle();

  if (albumErr) {
    // 欄未存在（42703）→ 當 null（唔出主相簿行）；其他錯誤只寫 log，唔 500
    if (!isMissingColumnError(albumErr)) {
      console.warn("[api] 賽事相簿欄讀取失敗（降級為空）：", albumErr.message);
    }
  } else if (albumData) {
    const row = albumData as unknown as { album_url?: unknown; album_label?: unknown };
    albumUrl =
      typeof row.album_url === "string" && row.album_url.trim() !== ""
        ? row.album_url.trim()
        : null;
    albumLabel =
      typeof row.album_label === "string" && row.album_label.trim() !== ""
        ? row.album_label.trim()
        : null;
  }

  let links: RawAlbumLink[] = [];
  const { data: linkData, error: linkErr } = await supabase
    .from("event_album_links")
    .select("url,label,sort_order")
    .eq("event_id", eventId)
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true })
    .limit(20);

  if (linkErr) {
    // 表未存在（42P01／PGRST205）或其他錯誤 → 當冇更多相簿
    console.warn("[api] 賽事更多相簿讀取失敗（降級為空）：", linkErr.message);
  } else {
    links = ((linkData as unknown as RawAlbumLink[] | null) ?? []).filter(
      (l) => typeof l.url === "string" && l.url.trim() !== ""
    );
  }

  const rows: string[][] = [
    ["賽事名稱", "賽事日期", "賽事狀態", "類型", "名稱", "連結", "排序"],
  ];
  const dateLabel = dateRangeLabel(event.event_date, event.end_date);
  const statusLabel = RACE_STATUS_LABEL[event.status] ?? event.status;

  if (albumUrl) {
    rows.push([
      csvCell(event.title),
      csvCell(dateLabel),
      csvCell(statusLabel),
      csvCell("主相簿"),
      csvCell(albumLabel ?? "主相簿"),
      csvCell(albumUrl),
      csvCell("0"),
    ]);
  }

  for (const link of links) {
    rows.push([
      csvCell(event.title),
      csvCell(dateLabel),
      csvCell(statusLabel),
      csvCell("更多相簿"),
      csvCell(link.label ?? ""),
      csvCell(link.url),
      csvCell(String(link.sort_order ?? 0)),
    ]);
  }

  // 完全冇相簿（連主相簿都冇）→ 一行中文註記（唔好出「只有表頭」的檔）
  if (rows.length === 1) {
    rows.push([csvCell(NO_ALBUM_LINKS_MSG), "", "", "", "", "", ""]);
  }

  return { csv: toCsv(rows), rowCount: rows.length - 1 };
}

/* =============================================================
 * 內部工具
 * ============================================================= */

/**
 * 依 registration_id 分組，並把同一人的多個組別依 (day, name) 排序。
 * 排序很重要：summary 要用「最早的那個組別」來掛巴士／住宿，
 * detail 的「參賽項目」也要穩定順序（同一個人每次匯出的欄位內容一致）。
 */
function groupEntries(
  entries: RawEntry[],
  catMap: Map<string, RawCategory>
): Map<string, RawEntry[]> {
  const map = new Map<string, RawEntry[]>();
  for (const e of entries) {
    const list = map.get(e.registration_id) ?? [];
    list.push(e);
    map.set(e.registration_id, list);
  }
  for (const list of map.values()) {
    list.sort((a, b) => {
      const ca = catMap.get(a.category_id);
      const cb = catMap.get(b.category_id);
      const da = ca?.day ?? "9999-99-99";
      const db = cb?.day ?? "9999-99-99";
      if (da !== db) return da < db ? -1 : 1;
      const na = ca?.name ?? "";
      const nb = cb?.name ?? "";
      if (na !== nb) return na < nb ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  }
  return map;
}
