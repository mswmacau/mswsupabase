/**
 * GET /api/admin/hyrox/registrations/export — HYROX 報名名單 CSV 匯出（管理員限定）
 *
 * 契約：docs/HYROX完賽排行榜與數據整合-方案-20261122.md §2.3 G-1（定稿）
 *       GET ?event_id=<uuid>&type=roster
 *   → 200 text/csv; charset=utf-8（UTF-8 BOM；RFC5987 雙檔名；no-store）
 *
 * 【Wave 3：欄位改成「依場次表單設定動態展開」】
 *   固定前段：會員名稱、姓名、性別、電話、證件後四碼、所選方案、應付金額 (MOP)
 *   中段動態：
 *     ① 依 events.registration_config.fields 的順序逐題展開（欄名＝題目標題）
 *     ② 再掃所有列的 custom_answers 與舊三欄（group_pref / weekly_freq / longest_run），
 *        把「後台已刪掉的題目」或「改版前留下的舊題」補在後方，
 *        欄名一律加後綴「[歷史欄位]」——這樣管理員看得懂為什麼多這一欄，
 *        也不會把舊資料硬塞進新題目的欄位裡。
 *   固定後段：付款狀態、免責聲明同意時間、報名時間、出席、管理員備註
 *
 *   取值規則：custom_answers 優先（新紀錄），沒有才回退舊三欄（舊紀錄）；
 *   radio / checkbox / select 的選項 value 會用該題 config.fields[].options
 *   反查成 label（與後台名單畫面一致，例 "A" → 「A組（配速 4:00-4:30/km）」），
 *   查不到就保留原值；checkbox 陣列逐項映射後仍以「、」串接；
 *   所有文字都經 csvCell()／textCell() 防公式注入。
 *   ⚠️ 這只是輸出時的顯示轉換：資料庫內容（custom_answers / group_pref 的原始
 *   value）完全不動，歷史資料以 value 對照後輸出，不影響原始資料庫內容。
 *
 * 【四個必查安全項】
 *   · 越權：authorizeModule('events', { write:false })（匯出檔含姓名與電話，第一行就擋）
 *   · IDOR：event_id 先 isUuid，再確認 series='hyrox'（同 registrations
 *           端點的把關；一般活動的 id 一律 404，不揭露）
 *   · 參數：type 只接受 roster（預設 roster），其餘 400 且有可讀訊息
 *   · 分頁：匯出自己翻頁（fetchAllPages：500／批，取到拿不滿一批為止，
 *           MAX_ROWS 硬上限），不依賴列表端點的單頁上限
 *
 * 【降級（migration 未貼不能 500）】
 *   · selected_tier_id / selected_tier_label / custom_answers（20261208）缺欄 →
 *     「所選方案」顯示「—」，中段只展開 old three 歷史欄位
 *   · attended_at（migration-event-attendance）缺欄 → 「出席」顯示「—」
 *   · registration_config 缺欄 → 一律使用預設三題（resolveRegistrationConfig(null)）
 *
 * 【絕對不輸出的欄位】
 *   user_id、payment_proof_path（私有桶物件路徑外流沒有意義也不該發生）。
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
  fetchAllPages,
  macauDateTime,
  macauStamp,
  phoneCell,
  sanitizeFilePart,
  textCell,
  toCsv,
} from "@/lib/csv-export";
import { HYROX_SERIES } from "@/app/api/hyrox/_shared/contract";
import {
  resolveRegistrationConfig,
  type HyroxFormField,
  type HyroxRegistrationConfig,
  type HyroxStoredAnswersMap,
} from "@/lib/hyrox-form-config";

/** 目前只有一種檔；type 參數照 G-3 慣例保留，之後加明細／彙總時不用改 URL */
const EXPORT_TYPES = ["roster"] as const;
type ExportType = (typeof EXPORT_TYPES)[number];

const TYPE_LABEL: Record<ExportType, string> = { roster: "報名名單" };

/** 單次匯出的列數上限（超過就截斷並在 server log 留痕） */
const MAX_ROWS = 20000;

const NOT_FOUND_MSG = "找不到這筆 HYROX 場次。";

const PAYMENT_STATUS_LABEL: Record<string, string> = {
  not_required: "免付款",
  pending_review: "待確認付款",
  confirmed: "已確認",
  rejected: "已退回",
};

const GENDER_LABEL: Record<string, string> = {
  male: "男",
  female: "女",
  undisclosed: "不透露",
};

/** 舊三欄的題目 id（改版前就有；後台若刪掉這三題，它們會以「歷史欄位」補在後方） */
const LEGACY_FIELD_LABELS: Record<string, string> = {
  group_pref: "組別偏好",
  weekly_freq: "每週訓練頻率",
  longest_run: "最長跑步距離",
};

/** PostgREST 回傳的原始列 */
type RawRow = {
  id: string;
  group_pref: string | null;
  weekly_freq: string | null;
  longest_run: string | null;
  payment_status: string;
  payment_amount_cents: number | null;
  admin_note: string | null;
  disclaimer_accepted_at: string | null;
  created_at: string;
  /** 出席點名（migration-event-attendance.sql）；未跑該 migration 時查不到此欄 */
  attended_at?: string | null;
  /** 所選方案快照（migration-20261208-hyrox-form-builder.sql） */
  selected_tier_id?: string | null;
  selected_tier_label?: string | null;
  /** 自訂問卷答案快照 */
  custom_answers?: HyroxStoredAnswersMap | null;
  profile: {
    display_name: string | null;
    full_name: string | null;
    gender: string | null;
    phone: string | null;
    id_last4: string | null;
    /** 2026-12-17 起改收 Instagram（選填）；migration 未貼時 undefined */
    instagram?: string | null;
  } | null;
};

/** profiles 嵌入欄位：舊欄位（一定存在）＋ instagram（migration-20261217 後才有） */
const PROFILE_COLUMNS = "display_name,full_name,gender,phone,id_last4";
const PROFILE_COLUMNS_WITH_INSTAGRAM = `${PROFILE_COLUMNS},instagram`;

/** 查詢基礎欄位；withInstagram=false 係未跑 migration 的舊口徑 */
const baseColumns = (withInstagram: boolean) =>
  "id,group_pref,weekly_freq,longest_run,payment_status,payment_amount_cents," +
  "admin_note,disclaimer_accepted_at,created_at," +
  "profile:profiles!event_registrations_user_id_fkey(" +
  (withInstagram ? PROFILE_COLUMNS_WITH_INSTAGRAM : PROFILE_COLUMNS) +
  ")";

/** 出席點名欄位（migration-event-attendance.sql §1） */
const ATTENDANCE_COLUMN = "attended_at";
/** 多方案／自訂問卷三欄（migration-20261208-hyrox-form-builder.sql §2） */
const TIER_COLUMNS = "selected_tier_id,selected_tier_label,custom_answers";

/**
 * 欄位不存在（migration 未跑）：42703 / PGRST204。
 * 命中時退回不含該欄的查詢（對應欄位顯示「—」），而不是整份匯出失敗（降級硬要求）。
 */
function isMissingColumn(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  if (code === "42703" || code === "PGRST204") return true;
  const message =
    "message" in error ? String((error as { message?: unknown }).message ?? "") : "";
  return /column .* does not exist|could not find the .*column/i.test(message);
}

/** 場次列（本檔只用到這三欄；registration_config 為 migration 才有） */
type EventRow = {
  id: string;
  title: string;
  series: string | null;
  registration_config?: unknown;
};

/** 分 → 澳門元數字（整數不帶小數）；null＝— */
function mopText(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return "—";
  const mop = cents / 100;
  return Number.isInteger(mop) ? String(mop) : mop.toFixed(2);
}

/* ===== 選項標籤映射 BEGIN（僅本檔使用） =====
 *
 * 後台名單畫面把選項代碼譯成人話（group_pref 的 "A" → 「A組（配速 4:00-4:30/km）」），
 * CSV 若輸出原始 value，站主拿檔案給人看時會看不懂。所以在匯出時用
 * config.fields[].options 反查 label。
 *
 * 鐵則：
 *   · 只對 radio / checkbox / select 映射；文字／數字題完全不動。
 *   · 查不到（舊資料、後台已刪的選項、手改過的文字）→ **保留原值**，
 *     不輸出空字串、不報錯：CSV 寧可看得懂原本的資料，也不能弄丟。
 *   · checkbox 是陣列，逐項映射後仍以「、」串接。
 *
 * ⚠️ 這是「輸出時的顯示轉換」：資料庫內的 custom_answers / group_pref 一律
 * 維持原始 value，歷史資料以 value 對照後輸出，不影響原始資料庫內容。
 */

/** 單題儲存值 → 原始文字（checkbox 陣列以「、」串接）；歷史欄位仍原樣輸出 */
function answerText(entry: HyroxStoredAnswersMap[string] | undefined): string {
  if (!entry) return "";
  const v = entry.value;
  return Array.isArray(v) ? v.join("、") : v;
}

/** 選項題才有 value → label 對照表；其他題型（或沒有選項）回 null = 不映射 */
function optionLabels(field: HyroxFormField | undefined): Map<string, string> | null {
  if (!field) return null;
  if (field.type !== "radio" && field.type !== "checkbox" && field.type !== "select") {
    return null;
  }
  const map = new Map<string, string>();
  for (const option of field.options ?? []) {
    if (typeof option.value !== "string" || typeof option.label !== "string") continue;
    // 空 value 或空白 label（後台未填完）不登錄 → 輸出時自然保留原值，不會出現空格儲存格
    if (option.value === "" || option.label.trim() === "") continue;
    map.set(option.value, option.label);
  }
  return map.size > 0 ? map : null;
}

/** 單一 value → 顯示文字；映射不到（或 label 只有空白）就保留原值 */
function mapOptionValue(value: string, labels: Map<string, string> | null): string {
  if (!labels) return value;
  const hit = labels.get(value);
  return hit !== undefined && hit.trim() !== "" ? hit : value;
}

/**
 * 一題的回答 → 儲存格文字（人話優先，映射不到保留原值）。
 * entry 可能來自 custom_answers（陣列＝checkbox）或舊三欄（單一字串）。
 */
function renderAnswer(
  entry: HyroxStoredAnswersMap[string] | undefined,
  field: HyroxFormField | undefined
): string {
  if (!entry) return "";
  const labels = optionLabels(field);
  const v = entry.value;
  if (Array.isArray(v)) return v.map((item) => mapOptionValue(item, labels)).join("、");
  return mapOptionValue(v, labels);
}

/** 舊三欄的原始字串 → 人話（該題若還在設定裡，同樣套 value → label 映射） */
function renderLegacyValue(
  raw: string,
  field: HyroxFormField | undefined
): string {
  if (raw === "") return "";
  const labels = optionLabels(field);
  return field && (field.type === "checkbox" || field.type === "radio" || field.type === "select")
    ? mapOptionValue(raw, labels)
    : raw;
}
/* ===== 選項標籤映射 END ===== */

/** 舊三欄取值（改版前的紀錄只有這三欄） */
function legacyValue(row: RawRow, fieldId: string): string {
  if (fieldId === "group_pref") return row.group_pref ?? "";
  if (fieldId === "weekly_freq") return row.weekly_freq ?? "";
  if (fieldId === "longest_run") return row.longest_run ?? "";
  return "";
}

/** 一個 CSV 欄位：標題＋取值函式（標題與資料列靠同一份 specs 產生，保證對齊） */
type ColumnSpec = { header: string; cell: (row: RawRow) => string };

/**
 * 組出「動態中段」欄位：先依設定題目順序，再補歷史欄位。
 *
 * 來源二：custom_answers（已被後台刪掉的題目仍留在舊紀錄裡）
 * 來源三：舊三欄（改版前沒有 custom_answers，答案只在 group_pref 等欄位）
 */
function buildDynamicColumns(
  config: HyroxRegistrationConfig,
  rows: RawRow[]
): ColumnSpec[] {
  const definedIds = new Set(config.fields.map((f) => f.id));

  const columns: ColumnSpec[] = config.fields.map((field) => ({
    header: field.label,
    cell: (row) => {
      // 新紀錄：custom_answers 有值優先（value 經該題 options 反查成人話）
      const fresh = renderAnswer(row.custom_answers?.[field.id], field);
      if (fresh !== "") return csvCell(fresh);
      // 舊紀錄：只有舊三欄有答案（同題若在設定裡，也套同一套映射）
      return csvCell(renderLegacyValue(legacyValue(row, field.id), field));
    },
  }));

  const seen = new Set<string>(definedIds);

  // ① custom_answers 內「設定已沒有」的題目（後台刪題後留下的歷史資料）
  for (const row of rows) {
    const map = row.custom_answers;
    if (!map || typeof map !== "object") continue;
    for (const [key, entry] of Object.entries(map)) {
      if (seen.has(key)) continue;
      seen.add(key);
      const label =
        entry && typeof entry.label === "string" && entry.label.trim() !== ""
          ? entry.label
          : key;
      columns.push({
        header: `${label}[歷史欄位]`,
        cell: (r) => csvCell(answerText(r.custom_answers?.[key])),
      });
    }
  }

  // ② 舊三欄（改版前的欄位）：只要設定題目沒用到，就補在最後
  for (const [key, label] of Object.entries(LEGACY_FIELD_LABELS)) {
    if (seen.has(key)) continue;
    seen.add(key);
    columns.push({
      header: `${label}[歷史欄位]`,
      cell: (r) => csvCell(legacyValue(r, key)),
    });
  }

  return columns;
}

export function POST() {
  return jsonMethodNotAllowed();
}
export const PUT = POST;
export const PATCH = POST;
export const DELETE = POST;

export async function GET(request: Request) {
  try {
    /* ── 越權：第一行就擋 ─────────────────────────────────── */
    const auth = await authorizeModule("events", { write: false });
    if (!auth.ok) return auth.res;
    const { supabase } = auth;

    /* ── IDOR 第一道：event_id 格式 ──────────────────────── */
    const params = new URL(request.url).searchParams;
    const eventId = (params.get("event_id") ?? "").trim();
    if (!eventId) return jsonValidation({ event_id: "缺少場次編號。" });
    if (!isUuid(eventId)) return jsonValidation({ event_id: "場次編號格式錯誤。" });

    /* ── 參數：type 只認列舉值（預設 roster）──────────────── */
    const rawType = (params.get("type") ?? "roster").trim();
    const type = (rawType === "" ? "roster" : rawType) as ExportType;
    if (!(EXPORT_TYPES as readonly string[]).includes(type)) {
      return jsonValidation({ type: `匯出類型只接受 ${EXPORT_TYPES.join("／")}。` });
    }

    /* ── IDOR 第二道：必須是 HYROX 場次（series='hyrox'）──── */
    // registration_config 缺欄（migration 未貼）→ 退回不含該欄的查詢（用預設三題）
    const readEvent = async (
      cols: string
    ): Promise<{ row: EventRow | null; error: unknown }> => {
      const { data, error } = await supabase
        .from("events")
        .select(cols)
        .eq("id", eventId)
        .maybeSingle();
      return { row: (data as unknown as EventRow | null) ?? null, error };
    };

    let { row: event, error: eventErr } = await readEvent(
      "id, title, series, registration_config"
    );
    if (eventErr && isMissingColumn(eventErr)) {
      const fallback = await readEvent("id, title, series");
      event = fallback.row;
      eventErr = fallback.error;
    }

    if (eventErr) {
      return jsonInternal("GET /api/admin/hyrox/registrations/export read event", eventErr);
    }
    if (!event || event.series !== HYROX_SERIES) {
      return jsonNotFound(NOT_FOUND_MSG);
    }

    /** 場次目前的表單設定（null／migration 未貼 → 與改版前等價的預設三題） */
    const config = resolveRegistrationConfig(event.registration_config);

    /*
     * 新欄位探測（與 lists 端點同一招）：migration 未貼就選不到該欄，
     * 對應欄位一律顯示「—」，匯出本身照常完成。
     */
    const columnExists = async (column: string): Promise<boolean> => {
      try {
        const { error } = await supabase
          .from("event_registrations")
          .select(column)
          .limit(0);
        if (!error) return true;
        if (!isMissingColumn(error)) {
          console.warn(
            `[admin/hyrox/export] 探測 event_registrations.${column} 失敗（當作不存在）：`,
            (error as { message?: unknown }).message
          );
        }
        return false;
      } catch (err) {
        console.warn(`[admin/hyrox/export] 探測 event_registrations.${column} 例外：`, err);
        return false;
      }
    };

    /** profiles 新欄位探測（例如 instagram；migration 未貼 → 唔選它） */
    const profileColumnExists = async (column: string): Promise<boolean> => {
      try {
        const { error } = await supabase.from("profiles").select(column).limit(0);
        if (!error) return true;
        if (!isMissingColumn(error)) {
          console.warn(
            `[admin/hyrox/export] 探測 profiles.${column} 失敗（當作不存在）：`,
            (error as { message?: unknown }).message
          );
        }
        return false;
      } catch (err) {
        console.warn(`[admin/hyrox/export] 探測 profiles.${column} 例外：`, err);
        return false;
      }
    };

    const [hasTierColumns, hasAttendance, hasInstagram] = await Promise.all([
      columnExists("selected_tier_id"),
      columnExists(ATTENDANCE_COLUMN),
      profileColumnExists("instagram"),
    ]);

    const columns =
      baseColumns(hasInstagram) +
      (hasTierColumns ? `,${TIER_COLUMNS}` : "") +
      (hasAttendance ? `,${ATTENDANCE_COLUMN}` : "");

    /* ── 取數：自己翻頁（列表端點單頁 500 且 truncated 不自動續）── */
    const queryPage = async (cols: string, from: number, to: number) => {
      const { data, error: pageErr } = await supabase
        .from("event_registrations")
        .select(cols)
        .eq("event_id", eventId)
        // 申請取消中仍佔名額、仍在名單上（2026-12-14 取消改為申請制）；cancelled 才退出匯出
        .in("status", ["registered", "cancel_requested"])
        // created_at 可能同秒，補 id 排序才不會有列在分頁邊界被跳過／重複
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to);
      return {
        rows: (data as unknown as RawRow[]) ?? [],
        error: pageErr,
      };
    };

    const { rows, error } = await fetchAllPages<RawRow>({
      label: "HYROX 報名名單匯出",
      maxRows: MAX_ROWS,
      fetchPage: async (from, to) => {
        let page = await queryPage(columns, from, to);
        // 探測與查詢之間的競態（站主剛跑完 migration）→ 退回舊欄位，不讓匯出失敗
        if (page.error && isMissingColumn(page.error)) {
          // profiles.instagram 未存在（migration 未貼）→ 先剝 instagram、保留方案／點名欄
          page = await queryPage(
            baseColumns(false) +
              (hasTierColumns ? `,${TIER_COLUMNS}` : "") +
              (hasAttendance ? `,${ATTENDANCE_COLUMN}` : ""),
            from,
            to
          );
        }
        if (page.error && isMissingColumn(page.error)) {
          page = await queryPage(baseColumns(false), from, to);
        }
        return page;
      },
    });

    if (error) {
      return jsonInternal("GET /api/admin/hyrox/registrations/export list", error);
    }

    /* ── 組 CSV：固定前段 → 動態題目 → 歷史欄位 → 固定後段 ── */
    const dynamicColumns = buildDynamicColumns(config, rows);

    const specs: ColumnSpec[] = [
      /* 固定前段 */
      { header: "會員名稱", cell: (r) => csvCell(r.profile?.display_name ?? "") },
      { header: "姓名", cell: (r) => csvCell(r.profile?.full_name ?? "") },
      {
        header: "性別",
        cell: (r) =>
          csvCell(r.profile?.gender ? (GENDER_LABEL[r.profile.gender] ?? r.profile.gender) : "未填"),
      },
      { header: "電話", cell: (r) => phoneCell(r.profile?.phone) },
      // 2026-12-17：新收 Instagram 帳號（選填；取代身份證後四位）。舊欄位保留，唔丟舊資料。
      {
        header: "Instagram",
        cell: (r) =>
          textCell(r.profile?.instagram ? `@${r.profile.instagram}` : ""),
      },
      { header: "證件後四碼", cell: (r) => textCell(r.profile?.id_last4 ?? "") },
      // 單一價格場次（無方案）或 migration 未貼 → 沒有方案名稱可寫
      { header: "所選方案", cell: (r) => csvCell(r.selected_tier_label ?? "—") },
      // 金額取 payment_amount_cents（伺服器依方案算出的實際應付金額）
      { header: "應付金額 (MOP)", cell: (r) => csvCell(mopText(r.payment_amount_cents)) },
      /* 動態題目＋歷史欄位 */
      ...dynamicColumns,
      /* 固定後段 */
      {
        header: "付款狀態",
        cell: (r) => csvCell(PAYMENT_STATUS_LABEL[r.payment_status] ?? r.payment_status),
      },
      {
        header: "免責聲明同意時間",
        cell: (r) =>
          textCell(r.disclaimer_accepted_at ? macauDateTime(r.disclaimer_accepted_at) : "未同意"),
      },
      { header: "報名時間", cell: (r) => textCell(macauDateTime(r.created_at)) },
      // 未跑 migration 時整欄顯示「—」（讀不到 ≠ 未點名，不可寫成「未點名」）。
      // 有欄位時：有值 → 「已出席」；null → 「未點名」
      {
        header: "出席",
        cell: (r) => csvCell(!hasAttendance ? "—" : r.attended_at ? "已出席" : "未點名"),
      },
      { header: "管理員備註", cell: (r) => csvCell(r.admin_note ?? "") },
    ];

    const header = specs.map((s) => s.header);
    const body = rows.map((row) => specs.map((spec) => spec.cell(row)));

    const csv = toCsv([header, ...body]);

    const stamp = macauStamp();
    const zhName = `${sanitizeFilePart(event.title, "HYROX")}-${TYPE_LABEL[type]}-${stamp}.csv`;
    const asciiName = `hyrox-registrations-${type}-${stamp}.csv`;

    /*
     * ISSUE-100：這是 PII 匯出（姓名、電話）。原本完全沒有讀取紀錄，
     * 事後無法知道「誰在甚麼時候把整份名單帶走」。匯出成功時記一筆。
     */
    await writeAuditLog(
      auth.supabase,
      auth.actorId,
      "events",
      "export_registrations",
      `匯出 HYROX 報名名單（${event.title}｜${TYPE_LABEL[type]}）：${rows.length} 列`
    );

    return csvResponse({ csv, filenameZh: zhName, filenameAscii: asciiName });
  } catch (err) {
    return jsonInternal("GET /api/admin/hyrox/registrations/export", err);
  }
}
