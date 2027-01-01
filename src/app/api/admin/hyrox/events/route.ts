/**
 * /api/admin/hyrox/events — HYROX 場次的後台列表與新增／更新（管理員限定）
 *
 * GET   → { ok:true, events:[{...場次, registrations_count, pending_count}] }
 * POST  → { action:'create' | 'update', ...欄位 } → 201 / 200
 * DELETE ?id=<uuid> → 200 { ok:true, removed, title, photos_removed, storage_deleted }
 *
 * 契約要點：
 *   · event_date 可為 null（日期待定）；fee_cents 0–1000000；
 *     status 只接受 draft | published | archived；create 時強制 series='hyrox'。
 *   · slug（2027-01-01 slug 化；migration-20270101-events-slug.sql）：
 *     同後台 races 共用 parseSlugField（格式／8 個保留字／uuid 形狀／空 → null）；
 *     全站唯一（race ＋ hyrox 共用），撞名 23505 → 409；
 *     SQL 未貼時自動剝 slug 重試（唔影響建立／編輯）。
 *   · 全部經過 authorizeAdmin()：未設定 400 / 未登入 401 / 非管理員 403。
 *   · DELETE 的 id 走 query string（不是 body）；安全閘門依序為
 *     404 NOT_FOUND（不存在或非 HYROX）→ 409 PUBLISHED（請先下架）→
 *     409 HAS_REGISTRATIONS（已有 N 筆報名，改為下架保留）。
 *
 * 安全與資料紀律：
 *   · created_by 由伺服器帶入（actorId），body 內的值一律忽略。
 *   · update 只允許改 series='hyrox' 的場次（不能藉這支端點改一般活動，
 *     也不能改別人的活動分類）。
 *   · 長度上限與 DB check constraint 對齊（schema-r6.sql ＋ migration-paid-events-1.sql），
 *     先用可讀的 400 擋掉，不讓使用者看到 500。
 *   · 寫入成功後 revalidatePath + revalidateTag(HYROX_EVENTS_TAG)，前台快取立即失效。
 *   · DELETE 前先查出 event_photos 的 path 與 cover_path，DB 刪除成功後才
 *     best-effort 清 Storage 物件（失敗只記 log，不影響已完成的刪除）。
 *
 * H6：全支包 try/catch，任何情況都回 JSON。
 * Owner：白客（backend-engineer）
 */

import { revalidatePath, revalidateTag } from "next/cache"; import type { SupabaseClient } from "@supabase/supabase-js"; import { authorizeModule } from "@/lib/admin-guard";
import { writeAuditLog } from "@/lib/audit";
import { HYROX_EVENTS_TAG } from "@/lib/queries";
import {
  isUuid,
  jsonBadJson,
  jsonConflict,
  jsonDbError,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonNotFound,
  jsonOk,
  jsonValidation,
  readJson,
} from "@/lib/api";
import { HYROX_SERIES, hyroxErr } from "@/app/api/hyrox/_shared/contract";
import {
  parseSlugField,
  SLUG_CONFLICT_MSG,
} from "@/app/api/admin/races/_shared";
import {
  validateRegistrationConfig,
  type HyroxRegistrationConfig,
} from "@/lib/hyrox-form-config";
import type { EventStatus, HyroxEvent, HyroxEventWithCounts } from "@/lib/types";

/** 後台列表要抓的欄位（與 GET 契約一致；不含 migration 才有的 registration_config） */
const EVENT_BASE_COLUMNS =
  "id,title,subtitle,body,event_date,end_date,start_time,end_time,location," +
  "capacity,fee_cents,payment_qr_path,payment_phone,payment_note,status," +
  "sort_order,cover_path,series,created_by,created_at,updated_at";

/**
 * registration_config 由 migration-20261208-hyrox-form-builder.sql 新增
 * （報名流程文案／多方案收費／自訂題目）。
 *
 * PostgREST 只要 select 碰到不存在的欄位就整支 400（42703），所以一律：
 *   ① 先試含該欄的 EVENT_COLUMNS
 *   ② 命中「欄位不存在」→ 退回 EVENT_BASE_COLUMNS 重試一次
 * 未貼 migration 時後台照舊可新增／編輯場次（只是讀不到表單設定），
 * 這條路徑也是 Wave 3 的降級硬要求。
 */
const CONFIG_COLUMN = "registration_config";
// album_url / album_label：2026-12-17 起「相片回顧」可嵌入攝影師相簿（拍立享）。
// 兩欄由 migration-races.sql 加在 events；舊庫沒有時 selectEventColumns 會退回 base。
const EVENT_COLUMNS_NO_SLUG = `${EVENT_BASE_COLUMNS},${CONFIG_COLUMN},album_url,album_label`;

/**
 * 最上層清單再加 slug（migration-20270101-events-slug.sql；2027-01-01 slug 化）。
 * PostgREST 只要 select 碰到不存在的欄位就整支 400（42703），所以讀取逐級退：
 *   EVENT_COLUMNS（含 slug）→ EVENT_COLUMNS_NO_SLUG → EVENT_BASE_COLUMNS；
 * 寫入（insert／update）另用 writeEventColumns：命中 42703／PGRST204 就剝走
 * payload.slug 再重試，未貼 slug migration 都唔會令 HYROX 場次上架／編輯失敗。
 */
const EVENT_COLUMNS = `${EVENT_COLUMNS_NO_SLUG},slug`;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** cover_path 的 DB check（schema-r6.sql events.cover_path） */
const COVER_RE = /^events\/[A-Za-z0-9][A-Za-z0-9/_.-]*\.(jpg|jpeg|png|webp)$/i;
/** payment_qr_path：Storage 內的相對路徑，只收圖片副檔名、不含 .. 或反斜線 */
const ASSET_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9/_.-]*\.(jpg|jpeg|png|webp)$/i;

const EVENT_STATUSES: readonly EventStatus[] = ["draft", "published", "archived"];

const NOT_FOUND_MSG = "找不到這筆 HYROX 場次。";

/** 場次相片／封面所在的公開 bucket（與 src/lib/upload.ts 一致） */
const SITE_ASSETS = "site-assets";

/** 日期字串是否為真實存在的日期（擋掉 2026-02-31 這種） */
function isRealDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return false;
  return d.toISOString().slice(0, 10) === s;
}

/** 共用文字欄位：undefined = 沒提供（不寫入）；null/空白 = 清空 */
function parseText(
  body: Record<string, unknown>,
  key: string,
  maxLen: number,
  fields: Record<string, string>,
  message: string
): { provided: boolean; value: string | null } {
  if (!Object.prototype.hasOwnProperty.call(body, key)) {
    return { provided: false, value: null };
  }
  const raw = body[key];
  if (raw === null || raw === undefined) return { provided: true, value: null };
  if (typeof raw !== "string") {
    fields[key] = message;
    return { provided: true, value: null };
  }
  const trimmed = raw.trim();
  if (trimmed === "") return { provided: true, value: null };
  if (Array.from(trimmed).length > maxLen) {
    fields[key] = message;
    return { provided: true, value: null };
  }
  return { provided: true, value: trimmed };
}

/**
 * 逐欄解析；違規寫入 fields，合法結果放進回傳的 patch。
 * partial=true（update）時只處理 body 內有出現的欄位。
 */
function parseEventFields(
  body: Record<string, unknown>,
  fields: Record<string, string>,
  opts: { partial: boolean }
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const provided = (k: string) => Object.prototype.hasOwnProperty.call(body, k);

  /* ---- title ---- */
  if (provided("title") || !opts.partial) {
    const raw = body.title;
    const title = typeof raw === "string" ? raw.trim() : "";
    if (Array.from(title).length < 1 || Array.from(title).length > 120) {
      fields.title = "請填寫場次標題（1–120 字）。";
    } else {
      patch.title = title;
    }
  }

  /* ---- event_date（可為 null = 日期待定）---- */
  if (provided("event_date") || !opts.partial) {
    const raw = body.event_date;
    if (raw === null || raw === undefined || String(raw).trim() === "") {
      patch.event_date = null;
    } else if (typeof raw === "string" && isRealDate(raw.trim())) {
      patch.event_date = raw.trim();
    } else {
      fields.event_date = "請選擇正確的活動日期，或留空表示日期待定。";
    }
  }

  /* ---- end_date ---- */
  if (provided("end_date")) {
    const raw = body.end_date;
    if (raw === null || raw === undefined || String(raw).trim() === "") {
      patch.end_date = null;
    } else if (typeof raw === "string" && isRealDate(raw.trim())) {
      patch.end_date = raw.trim();
    } else {
      fields.end_date = "請選擇正確的活動日期。";
    }
  }

  /* ---- 時間（自由文字，例如 19:30）---- */
  for (const key of ["start_time", "end_time"] as const) {
    const r = parseText(body, key, 20, fields, "時間請填 20 字以內，例如 19:30。");
    if (r.provided) patch[key] = r.value;
  }

  /* ---- 其餘文字欄位 ---- */
  const subtitle = parseText(body, "subtitle", 200, fields, "副標請填 200 字以內。");
  if (subtitle.provided) patch.subtitle = subtitle.value;

  const bodyText = parseText(body, "body", 5000, fields, "場次內容請填 5000 字以內。");
  if (bodyText.provided) patch.body = bodyText.value;

  const location = parseText(body, "location", 120, fields, "地點請填 120 字以內。");
  if (location.provided) patch.location = location.value;

  const payPhone = parseText(body, "payment_phone", 30, fields, "收款電話請填 30 字以內。");
  if (payPhone.provided) patch.payment_phone = payPhone.value;

  const payNote = parseText(body, "payment_note", 300, fields, "付款說明請填 300 字以內。");
  if (payNote.provided) patch.payment_note = payNote.value;

  /*
   * ---- album_url / album_label（2026-12-17 相片回顧嵌入拍立享相簿）----
   * 只收 http(s) 網址、最長 500 字；留空 = 清空（前台退回站內上傳相片）。
   * album_label 是「在新視窗開啟相簿」按鈕文字，留空用前台預設文案。
   */
  const albumUrl = parseText(body, "album_url", 500, fields, "相簿網址請填 500 字以內。");
  if (albumUrl.provided) {
    if (albumUrl.value && !/^https?:\/\//i.test(albumUrl.value)) {
      fields.album_url = "相簿網址必須是 http／https 開頭的網址。";
    } else {
      patch.album_url = albumUrl.value;
    }
  }

  const albumLabel = parseText(body, "album_label", 20, fields, "相簿連結文字請填 20 字以內。");
  if (albumLabel.provided) patch.album_label = albumLabel.value;

  /* ---- capacity（null 或 1–99999）---- */
  if (provided("capacity")) {
    const raw = body.capacity;
    if (raw === null || raw === undefined || String(raw).trim() === "") {
      patch.capacity = null;
    } else {
      const n = typeof raw === "number" ? raw : Number(String(raw).trim());
      if (!Number.isInteger(n) || n < 1 || n > 99999) {
        fields.capacity = "名額請填 1–99999 的整數，或留空。";
      } else {
        patch.capacity = n;
      }
    }
  }

  /* ---- fee_cents（契約：0–1000000）---- */
  if (provided("fee_cents") || !opts.partial) {
    const raw = body.fee_cents;
    if (raw === null || raw === undefined || String(raw).trim() === "") {
      patch.fee_cents = 0;
    } else {
      const n = typeof raw === "number" ? raw : Number(String(raw).trim());
      if (!Number.isInteger(n) || n < 0 || n > 1000000) {
        fields.fee_cents = "報名費請填 0–1000000 的分（整數）。";
      } else {
        patch.fee_cents = n;
      }
    }
  }

  /* ---- payment_qr_path / cover_path ---- */
  if (provided("payment_qr_path")) {
    const raw = body.payment_qr_path;
    if (raw === null || raw === undefined || String(raw).trim() === "") {
      patch.payment_qr_path = null;
    } else if (
      typeof raw === "string" &&
      raw.trim().length <= 500 &&
      !raw.includes("..") &&
      ASSET_PATH_RE.test(raw.trim())
    ) {
      patch.payment_qr_path = raw.trim();
    } else {
      fields.payment_qr_path = "收款 QR 路徑格式錯誤，請重新上傳。";
    }
  }

  if (provided("cover_path")) {
    const raw = body.cover_path;
    if (raw === null || raw === undefined || String(raw).trim() === "") {
      patch.cover_path = null;
    } else if (typeof raw === "string" && COVER_RE.test(raw.trim())) {
      patch.cover_path = raw.trim();
    } else {
      fields.cover_path = "封面圖片格式錯誤，請重新上傳。";
    }
  }

  /*
   * ---- slug（2027-01-01 slug 化；migration-20270101-events-slug.sql）----
   * 同後台 races 共用 parseSlugField（格式／8 個保留字／uuid 形狀／空 → null）；
   * update 冇送 slug → patch 唔會有 slug key（唔覆蓋現值）；
   * events.slug 唯一索引係全站（race ＋ hyrox 共用 namespace），撞名由寫入端回 409。
   */
  if (provided("slug")) {
    const parsedSlug = parseSlugField(body.slug);
    if (parsedSlug.ok) patch.slug = parsedSlug.value;
    else fields.slug = parsedSlug.message;
  }

  /* ---- status ---- */
  if (provided("status")) {
    const s = body.status;
    if (typeof s === "string" && (EVENT_STATUSES as string[]).includes(s)) {
      patch.status = s as EventStatus;
    } else {
      fields.status = "上下架狀態錯誤（只接受 draft / published / archived）。";
    }
  }

  /* ---- sort_order ---- */
  if (provided("sort_order")) {
    const n = Number(String(body.sort_order ?? "").trim());
    patch.sort_order = Number.isInteger(n) && n >= -9999 && n <= 9999 ? n : 0;
  }

  return patch;
}

/**
 * 「欄位不存在」（migration 未跑）：42703 / PGRST204，或訊息講明找不到某欄。
 * 與 admin/hyrox/registrations、…/export 兩支端點同款判斷。
 */
function isMissingColumn(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  if (code === "42703" || code === "PGRST204") return true;
  const message =
    "message" in error ? String((error as { message?: unknown }).message ?? "") : "";
  return /column .* does not exist|could not find the .*column/i.test(message);
}

type EventSelectResult = { data: unknown; error: unknown };

/**
 * 執行一次 events 讀取查詢；逐級剝欄重試：
 *   ① EVENT_COLUMNS（slug ＋ registration_config ＋ album）
 *   ② EVENT_COLUMNS_NO_SLUG（slug 欄未貼，2027-01-01 migration 未跑）
 *   ③ EVENT_BASE_COLUMNS（registration_config／album 都未貼）
 * 條件、排序不變，只換 select 清單；其他錯誤原樣回傳，由呼叫端轉成 500。
 */
async function selectEventColumns(
  run: (cols: string) => PromiseLike<EventSelectResult>
): Promise<EventSelectResult> {
  const first = await run(EVENT_COLUMNS);
  if (first.error && isMissingColumn(first.error)) {
    const noSlug = await run(EVENT_COLUMNS_NO_SLUG);
    if (noSlug.error && isMissingColumn(noSlug.error)) return run(EVENT_BASE_COLUMNS);
    return noSlug;
  }
  return first;
}

/**
 * 寫入（insert／update）＋select 清單，同樣逐級剝欄重試。
 * slug 係 migration-20270101 新欄：若 slug 欄未存在，payload 帶住 slug 會令
 * PostgREST 回 42703／PGRST204（unknown column）→ 剝走 payload.slug 再用
 * 「無 slug」欄位清單重試；仍未貼 config／album 就再退 EVENT_BASE_COLUMNS。
 * 咁樣未貼 slug migration 時 HYROX 場次照樣建得／改得（只係冇存 slug 值）。
 */
async function writeEventColumns(
  run: (
    cols: string,
    values: Record<string, unknown>
  ) => PromiseLike<EventSelectResult>,
  values: Record<string, unknown>
): Promise<EventSelectResult> {
  const hasSlug = Object.prototype.hasOwnProperty.call(values, "slug");
  const noSlugValues: Record<string, unknown> = { ...values };
  delete noSlugValues.slug;
  // 剝走 slug 後仲有其他欄可寫（create 一定有；update 除咗 slug 有其它欄）才值得重試
  const canRetry = !hasSlug || Object.keys(noSlugValues).length > 0;

  const first = await run(EVENT_COLUMNS, values);
  if (!first.error || !isMissingColumn(first.error)) return first;

  // update 只送 slug 而 slug 欄未存在：冇欄可寫，回原錯誤（由 handleWriteError 轉可讀 400）
  if (!canRetry) return first;

  const retryValues = hasSlug ? noSlugValues : values;
  const second = await run(EVENT_COLUMNS_NO_SLUG, retryValues);
  if (!second.error || !isMissingColumn(second.error)) return second;

  return run(EVENT_BASE_COLUMNS, retryValues);
}

/**
 * 解析 body.registration_config（後台表單設定）。
 *
 * · 沒帶這個鍵 → provided:false（update 時不動現有設定）
 * · 明確帶 null → 寫入 null（= 還原系統預設三步＋預設三題）
 * · 其餘一律交給 validateRegistrationConfig() 驗證；失敗時把可讀的中文訊息
 *   集中寫進 fields.registration_config（欄位級錯誤，前端可直接顯示在表單上）。
 *
 * 刻意只回 { provided, value } 而不 throw：呼叫端決定要不要 jsonValidation。
 */
function parseRegistrationConfigField(
  body: Record<string, unknown>,
  fields: Record<string, string>
): { provided: boolean; value: HyroxRegistrationConfig | null } {
  if (!Object.prototype.hasOwnProperty.call(body, "registration_config")) {
    return { provided: false, value: null };
  }
  const raw = body.registration_config;
  if (raw === null || raw === undefined) return { provided: true, value: null };

  const result = validateRegistrationConfig(raw);
  if (!result.ok) {
    // 最多列 8 條（其餘收尾成「…等 N 項」），避免一次幾十條把訊息撐爆
    const shown = result.errors.slice(0, 8);
    const more = result.errors.length - shown.length;
    fields.registration_config =
      shown.join(" ") + (more > 0 ? ` …等共 ${result.errors.length} 項。` : "");
    return { provided: true, value: null };
  }
  return { provided: true, value: result.config };
}

/**
 * 啟用方案中的最低金額（分）；沒有啟用方案回 null。
 *
 * 用途：events.fee_cents 是「這個場次最少要付多少」的單一數字（列表卡片、
 * 舊版前端、DB trigger 的備援都比對它）。一旦設了多方案，就把 fee_cents
 * 同步成最低價，讓沒讀 registration_config 的地方也顯示正確的「起價」。
 */
function minEnabledPriceCents(config: HyroxRegistrationConfig): number | null {
  const prices = config.pricing_options
    .filter((o) => o.enabled && Number.isFinite(o.price_cents))
    .map((o) => Math.trunc(o.price_cents))
    .filter((n) => n >= 0);
  return prices.length === 0 ? null : Math.min(...prices);
}

/**
 * DB 錯誤 → 可讀的 400／500。
 * 23502（not null 違反）目前只會來自 event_date：線上 events.event_date 仍是
 * `date not null`，後台若真的存空日期，這裡回可讀的 400 而不是 500。
 */
function handleWriteError(where: string, error: unknown) {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
  const message =
    typeof error === "object" && error !== null && "message" in error
      ? String((error as { message?: unknown }).message ?? "")
      : "";

  if (code === "23502") {
    if (message.includes("event_date")) {
      return jsonValidation(
        { event_date: "目前資料庫尚未允許「日期待定」，請先填寫活動日期。" },
        "請檢查場次資料。"
      );
    }
    return jsonValidation({}, "缺少必填欄位，請檢查後再試。");
  }
  // migration-20270101：events.slug 全站唯一（race ＋ hyrox 共用 namespace）→ 撞名 23505 → 409
  if (code === "23505") {
    return jsonConflict(SLUG_CONFLICT_MSG);
  }
  // 欄位未存在（42703／PGRST204）：例如只送 slug 但 slug 欄未貼 → 可讀 400，唔好 500
  if (code === "PGRST204" || code === "42703") {
    return jsonValidation(
      {},
      "資料庫尚未支援你送出的欄位，請先執行對應的資料庫更新（migration）後再試。"
    );
  }
  if (code === "23514" || code === "22001" || code === "22P02") {
    return jsonValidation({}, "資料格式不正確，請檢查後再試。");
  }
  return jsonInternal(where, error);
}

/** 每個場次的報名／待審統計（一次查回所有相關列，再在記憶體彙總） */
async function countRegistrations(
  supabase: SupabaseClient,
  eventIds: string[]
): Promise<Map<string, { registrations_count: number; pending_count: number }>> {
  const map = new Map<string, { registrations_count: number; pending_count: number }>();
  for (const id of eventIds) map.set(id, { registrations_count: 0, pending_count: 0 });
  if (eventIds.length === 0) return map;

  const { data, error } = await supabase
    .from("event_registrations")
    .select("event_id, status, payment_status")
    .in("event_id", eventIds);

  if (error) {
    // 統計失敗不影響場次列表（回 0），但要在 server log 留下痕跡
    console.warn("[admin/hyrox] 報名統計失敗（回 0）：", error.message);
    return map;
  }

  for (const row of (data as { event_id: string; status: string; payment_status: string }[]) ?? []) {
    // cancel_requested 仍佔名額、仍算報名（2026-12-14 取消改為申請制）；
    // 只有管理員批准後的 cancelled 才退出統計。
    if (row.status !== "registered" && row.status !== "cancel_requested") continue;
    const cur = map.get(row.event_id);
    if (!cur) continue;
    cur.registrations_count += 1;
    if (row.payment_status === "pending_review") cur.pending_count += 1;
  }
  return map;
}

/** 寫入後讓前台／後台快取立即失效（B-13：補齊首頁／活動／日頁與 expire:0） */
function revalidateHyrox() {
  revalidateTag(HYROX_EVENTS_TAG, { expire: 0 });
  for (const p of ["/", "/events", "/hyrox", "/admin/hyrox", "/admin/events"]) {
    revalidatePath(p);
  }
  // 報名頁與場次詳情頁都會顯示「收費方案／表單題目」，改了設定必須跟著失效
  revalidatePath("/hyrox/register");
  revalidatePath("/hyrox/[id]", "page");
  revalidatePath("/training/[date]", "page");
}

/* =============================================================
 * GET — 後台場次列表（含 draft / archived，附統計）
 * ============================================================= */
export async function GET() {
  try {
    const auth = await authorizeModule("events", { write: false });
    if (!auth.ok) return auth.res;
    const { supabase } = auth;

    // 一頁上限 200：契約沒有分頁參數，超量時明確告知（不靜默截斷）
    const PAGE_LIMIT = 200;

    const { data, error } = await selectEventColumns((cols) =>
      supabase
        .from("events")
        .select(cols)
        .eq("series", HYROX_SERIES)
        .order("event_date", { ascending: false, nullsFirst: false })
        .order("sort_order", { ascending: false })
        .limit(PAGE_LIMIT)
    );

    if (error) return jsonInternal("GET /api/admin/hyrox/events", error);

    const events = (data as unknown as HyroxEvent[]) ?? [];
    const counts = await countRegistrations(
      supabase,
      events.map((e) => e.id)
    );

    const payload: HyroxEventWithCounts[] = events.map((e) => ({
      ...e,
      registrations_count: counts.get(e.id)?.registrations_count ?? 0,
      pending_count: counts.get(e.id)?.pending_count ?? 0,
    }));

    return jsonOk({ events: payload, truncated: events.length >= PAGE_LIMIT });
  } catch (err) {
    return jsonInternal("GET /api/admin/hyrox/events", err);
  }
}

/* =============================================================
 * POST — create / update
 * ============================================================= */
export async function POST(request: Request) {
  try {
    const auth = await authorizeModule("events", { write: true });
    if (!auth.ok) return auth.res;
    const { supabase, actorId } = auth;

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    const action = body.action;
    if (action !== "create" && action !== "update") {
      return jsonValidation({ action: "action 只接受 create 或 update。" });
    }

    const fields: Record<string, string> = {};
    const patch = parseEventFields(body, fields, { partial: action === "update" });

    /*
     * 報名表單設定（多方案收費＋自訂題目）。
     * 驗證不通過時 fields.registration_config 已經有可讀訊息，下面兩個分支
     * （create 的 `if (fields)` / update 的 `if (fields)`）會一起回 400，
     * 所以驗證失敗時不動 patch，避免半套資料寫進 DB。
     */
    const configField = parseRegistrationConfigField(body, fields);
    if (configField.provided && !fields.registration_config) {
      if (configField.value) {
        patch.registration_config = configField.value;

        // 有啟用方案 → fee_cents 一律由伺服器同步成「最低啟用方案金額」。
        // 不信任 body.fee_cents：舊版前端只會送單一價格，容易與方案清單不一致
        // （例如方案 50/60/80 卻留著 fee_cents=5000 的舊值）。
        const minFee = minEnabledPriceCents(configField.value);
        if (minFee !== null) patch.fee_cents = minFee;
      } else {
        // 明確送 null = 還原系統預設（單一 price 場次）
        patch.registration_config = null;
      }
    }

    if (action === "create") {
      if (Object.keys(fields).length > 0) return jsonValidation(fields);

      // end_date 不可早於 event_date（兩者都填時）
      const createDate = (patch.event_date as string | null | undefined) ?? null;
      const createEnd = (patch.end_date as string | null | undefined) ?? null;
      if (createDate && createEnd && createEnd < createDate) {
        return jsonValidation({ end_date: "結束日期不可早於活動日期。" });
      }

      const insertPayload = {
        ...patch,
        // create 時強制系列與預設值（不信任 body 的 series / created_by）
        series: HYROX_SERIES,
        status: (patch.status as EventStatus | undefined) ?? "draft",
        sort_order: (patch.sort_order as number | undefined) ?? 0,
        fee_cents: (patch.fee_cents as number | undefined) ?? 0,
        created_by: actorId,
      };

      const { data, error } = await writeEventColumns(
        (cols, values) => supabase.from("events").insert(values).select(cols).single(),
        insertPayload
      );

      if (error) return handleWriteError("POST /api/admin/hyrox/events insert", error);

      revalidateHyrox();

      // 未泛型化的 Supabase client 會把 select 結果推成泛型錯誤型別，
      // 這裡統一經 unknown 轉成領域型別（與既有 admin/events 路由同做法）
      const created = data as unknown as HyroxEvent;

      await writeAuditLog(
        supabase,
        actorId,
        "hyrox",
        "event-create",
        `新增 HYROX 場次「${created.title}」（狀態 ${insertPayload.status}）`
      );

      return jsonOk(
        {
          event: created,
          message: `已建立 HYROX 場次「${created.title}」。`,
        },
        201
      );
    }

    /* ---- update ---- */
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) return jsonValidation({ id: "缺少場次編號。" });
    if (!isUuid(id)) return jsonValidation({ id: "編號格式錯誤。" });

    const { data: existing, error: readErr } = await supabase
      .from("events")
      .select("id, series, event_date, end_date, title")
      .eq("id", id)
      .maybeSingle();

    if (readErr) return jsonInternal("POST /api/admin/hyrox/events read", readErr);
    if (!existing || (existing as { series: string | null }).series !== HYROX_SERIES) {
      return jsonNotFound(NOT_FOUND_MSG);
    }

    if (Object.keys(fields).length > 0) return jsonValidation(fields);

    // end_date 不可早於 event_date：以「更新後」的值判定
    const mergedDate = Object.prototype.hasOwnProperty.call(patch, "event_date")
      ? (patch.event_date as string | null)
      : ((existing as { event_date: string | null }).event_date ?? null);
    const mergedEnd = Object.prototype.hasOwnProperty.call(patch, "end_date")
      ? (patch.end_date as string | null)
      : ((existing as { end_date: string | null }).end_date ?? null);
    if (mergedDate && mergedEnd && mergedEnd < mergedDate) {
      return jsonValidation({ end_date: "結束日期不可早於活動日期。" });
    }

    // 不允許透過這支端點改系列或建立者
    delete patch.series;
    delete patch.created_by;

    if (Object.keys(patch).length === 0) {
      // 沒有可寫入的欄位：回目前內容，避免無意義的 update
      const { data } = await selectEventColumns((cols) =>
        supabase.from("events").select(cols).eq("id", id).single()
      );
      return jsonOk({
        event: data as unknown as HyroxEvent,
        message: "沒有需要更新的欄位。",
      });
    }

    const { data, error } = await writeEventColumns(
      (cols, values) =>
        supabase.from("events").update(values).eq("id", id).select(cols).single(),
      patch
    );

    if (error) return handleWriteError("POST /api/admin/hyrox/events update", error);

    revalidateHyrox();

    const updated = data as unknown as HyroxEvent;

    await writeAuditLog(
      supabase,
      actorId,
      "hyrox",
      "event-update",
      `更新 HYROX 場次「${updated.title}」：${Object.keys(patch).join("、") || "無欄位變更"}`
    );

    return jsonOk({
      event: updated,
      message: `已更新 HYROX 場次「${updated.title}」。`,
    });
  } catch (err) {
    return jsonDbError("POST /api/admin/hyrox/events", err);
  }
}

/* =============================================================
 * DELETE — 永久刪除 HYROX 場次（?id=<uuid>）
 *
 * 為什麼要有這支：後台原本只能新增／編輯／上下架，測試或誤建的場次
 * 永遠清不掉（archived 也留著）。這裡補上真刪除，並用兩道閘門擋掉
 * 會造成資料損失的情況：
 *   1. status='published' → 409 PUBLISHED（正在報名中，先下架）
 *   2. event_registrations 有任何一列（不論狀態）→ 409 HAS_REGISTRATIONS
 *      （報名紀錄是有價值的歷史資料，刪場次會連帶 cascade 掉，所以改用下架）
 *
 * 相片（event_photos）由 DB 的 on delete cascade 自動清；
 * Storage 物件（相片 + 封面）在 DB 刪除成功後才 best-effort 清理。
 * ============================================================= */
export async function DELETE(request: Request) {
  try {
    const auth = await authorizeModule("events", { write: true });
    if (!auth.ok) return auth.res;
    const { supabase, actorId } = auth;

    // 契約：id 走 query string；缺 id 或格式錯一律 400（不讓 22P02 變成 500）
    const id = (new URL(request.url).searchParams.get("id") ?? "").trim();
    if (!id) return jsonValidation({ id: "缺少場次編號。" });
    if (!isUuid(id)) return jsonValidation({ id: "編號格式錯誤。" });

    const { data: row, error: readErr } = await supabase
      .from("events")
      .select("id,title,status,series,cover_path")
      .eq("id", id)
      .maybeSingle();

    if (readErr) return jsonInternal("DELETE /api/admin/hyrox/events read", readErr);

    const target = row as
      | {
          id: string;
          title: string;
          status: EventStatus;
          series: string | null;
          cover_path: string | null;
        }
      | null;

    // 非 series='hyrox' 一律當作不存在：這支端點不能用來刪一般活動
    if (!target || target.series !== HYROX_SERIES) return jsonNotFound(NOT_FOUND_MSG);

    /* ---- 閘門 1：上架中的場次不可刪 ---- */
    if (target.status === "published") {
      return hyroxErr("PUBLISHED", 409, "此場次正在報名中，請先下架再刪除。");
    }

    /* ---- 閘門 2：有任何報名紀錄就不可刪 ---- */
    const { count, error: countErr } = await supabase
      .from("event_registrations")
      .select("id", { count: "exact", head: true })
      .eq("event_id", id);

    // 統計失敗不可視為 0 放行：寧可擋下，也不要誤刪有報名的場次
    if (countErr) return jsonInternal("DELETE /api/admin/hyrox/events count", countErr);

    const regCount = count ?? 0;
    if (regCount > 0) {
      return hyroxErr(
        "HAS_REGISTRATIONS",
        409,
        `已有 ${regCount} 筆報名紀錄，不能刪除；請改為下架保留紀錄。`
      );
    }

    /* ---- 刪除前先取出相片路徑（DB 列刪掉後就查不到了）---- */
    const photoPaths: string[] = [];
    const { data: photoRows, error: photoErr } = await supabase
      .from("event_photos")
      .select("path")
      .eq("event_id", id);

    if (photoErr) {
      // 讀不到相片清單不擋刪除（DB 列仍會 cascade），只是無法清 Storage 物件
      console.warn(
        "[admin/hyrox/events] 讀取相片路徑失敗（不擋主流程）：",
        photoErr.message
      );
    } else {
      for (const p of (photoRows as { path: string }[] | null) ?? []) {
        if (typeof p.path === "string" && p.path !== "") photoPaths.push(p.path);
      }
    }

    // 封面也是這個場次自己的物件，跟著一起清
    const storagePaths = target.cover_path ? [...photoPaths, target.cover_path] : photoPaths;
    const photosRemoved = photoPaths.length;

    /* ---- 刪 DB（event_photos 由 on delete cascade 自動清）---- */
    const { data: deleted, error: delErr } = await supabase
      .from("events")
      .delete()
      .eq("id", id)
      .eq("series", HYROX_SERIES)
      .select("id");

    if (delErr) {
      // 23503：仍有其他資料引用此場次（例如非 cascade 的外部鍵）→ 409，不吐 500
      const code =
        typeof delErr === "object" && delErr !== null && "code" in delErr
          ? String((delErr as { code?: unknown }).code ?? "")
          : "";
      if (code === "23503") {
        return jsonConflict("此場次仍被其他資料引用，無法刪除；請改為下架保留。");
      }
      return jsonInternal("DELETE /api/admin/hyrox/events delete", delErr);
    }

    // 併發：別的請求已經刪掉了
    if (!deleted || (deleted as { id: string }[]).length === 0) {
      return jsonNotFound(NOT_FOUND_MSG);
    }

    /* ---- Storage 物件：best-effort，失敗只記 log ---- */
    let storageDeleted = storagePaths.length === 0;
    if (storagePaths.length > 0) {
      try {
        const { error: storageErr } = await supabase.storage
          .from(SITE_ASSETS)
          .remove(storagePaths);
        if (storageErr) {
          console.warn(
            "[admin/hyrox/events] Storage 刪除失敗（不擋主流程）：",
            storageErr.message
          );
        } else {
          storageDeleted = true;
        }
      } catch (err) {
        console.warn("[admin/hyrox/events] Storage 刪除例外（不擋主流程）：", err);
      }
    }

    revalidateHyrox();

    await writeAuditLog(
      supabase,
      actorId,
      "hyrox",
      "event-delete",
      `刪除 HYROX 場次「${target.title}」（相片 ${photosRemoved} 張${
        storageDeleted ? "" : "，Storage 物件待清理"
      }）`
    );

    return jsonOk({
      removed: id,
      title: target.title,
      photos_removed: photosRemoved,
      storage_deleted: storageDeleted,
      message: `已刪除 HYROX 場次「${target.title}」。`,
    });
  } catch (err) {
    return jsonDbError("DELETE /api/admin/hyrox/events", err);
  }
}

/** H6：未實作的方法也要回 JSON */
export async function PUT() {
  return jsonMethodNotAllowed();
}
export const PATCH = PUT;
