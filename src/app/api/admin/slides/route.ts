/**
 * /api/admin/slides — 首頁圖片輪播的後台管理（管理員限定）
 *
 * 契約（回傳外殼一律是 src/lib/api.ts 的 { ok:true, ... } / { ok:false, error, code, fields? }）：
 *   GET  → 200 { ok:true, slides:[HomeSlide] }            （含停用，sort_order 升冪）
 *   POST { action:'create', path, alt, link_url?, sort_order?, path_mobile_path? }
 *        → 201 { ok:true, slide, mobile_saved, message }
 *   POST { action:'update', id, alt?, link_url?, sort_order?, is_active?, starts_at?, ends_at?, path_mobile_path? }
 *        → 200 { ok:true, slide, mobile_saved, message }     （只寫 body 有提供的欄位）
 *
 * 【path_mobile_path（需求 2，2026-11-28）】
 *   手機版圖（4:3）的路徑，選配，格式口徑與 path 相同。
 *   · DB 還沒有這一欄（站主未貼 supabase/migration-20261128-mobile-variants.sql）時：
 *     不 select、不 insert／update，該 key 直接剝掉，請求照常成功（絕不因此 400）。
 *   · 回傳的 mobile_saved 是機器可讀欄位：true = 本次帶的 path_mobile_path 已寫進 DB
 *     （含明確清成 null）；false = 沒帶，或 DB 還沒有這一欄。
 *     update 若「只帶 path_mobile_path 而 DB 沒有這一欄」，回 200 + mobile_saved:false
 *     （那是站方狀態，不是使用者輸入錯誤，故不回 400；此路徑沒有 message）。
 *   · 既有欄位、驗證、audit log 行為完全不變。
 *   POST { action:'remove', id }
 *        → 200 { ok:true, removed:<id>, storage_deleted:boolean, message }
 *   POST { action:'reorder', ids:[uuid] }
 *        → 200 { ok:true, message }                        （依陣列順序重寫成 10/20/30…）
 *
 * 資料表：supabase/migration-home-slides.sql 的 public.home_slides。
 * path 是 site-assets bucket 內的相對路徑（home/ 前綴），前端不要自己拼網址，
 * 一律用 publicAssetUrl()（src/lib/assets.ts:22）。
 *
 * 【四個必查安全項】
 *   · 越權：整支先過 authorizeAdmin()（未設定 400 / 未登入 401 / 非管理員 403），
 *           RLS 的 home_slides_admin_all 另有 is_admin() 閘門做第二道。
 *   · 參數：path 必須是 home/ 前綴的 jpg/png/webp、≤300、不含 `..` 或反斜線；
 *           alt 1–120 字；link_url 只准站內（單一 / 開頭，明確拒絕 // 開頭）；
 *           sort_order 限 -9999–9999 整數；starts_at 必須早於 ends_at。
 *   · 數量：create 前先 count，已達 30 筆回 409；DB 另有 trigger 做最後防線。
 *   · 分頁：本端點只回 30 筆（就是全表上限），不會全量返回也不會爆 size。
 *
 * 【線上尚未執行 migration 時】
 * home_slides 不存在時 PostgREST 會回 42P01 / PGRST205，這裡統一轉成可讀的
 * 400（SCHEMA_OUTDATED）並點名要跑哪個檔案，不讓管理頁看到裸 500。
 *
 * 【寫入後的副作用】
 *   revalidatePath('/') + revalidateTag(HOME_SLIDES_TAG, { expire: 60 })
 *   + writeAuditLog(supabase, actorId, 'home', 'slides-…', 中文摘要)
 *
 * H6：全支包 try/catch，任何情況都回 JSON；未實作的方法回 405 JSON。
 */

import { revalidatePath, revalidateTag } from "next/cache"; import type { SupabaseClient } from "@supabase/supabase-js"; import { authorizeModule } from "@/lib/admin-guard";
import { writeAuditLog } from "@/lib/audit";
import {
  HOME_SLIDES_MAX,
  HOME_SLIDES_TAG,
  type HomeSlide,
  type SlidePlacement,
} from "@/lib/home-slides";
import { hasColumn, hasSlidesPlacement } from "@/lib/schema-probe";
import {
  isUuid,
  jsonBadJson,
  jsonConflict,
  jsonDbError,
  jsonErr,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonNotFound,
  jsonOk,
  jsonValidation,
  readJson,
} from "@/lib/api";

const SITE_ASSETS = "site-assets";
const SLIDE_COLUMNS = "id,path,alt,link_url,sort_order,is_active,starts_at,ends_at";

/**
 * 手機版欄位（需求 2，見 supabase/migration-20261128-mobile-variants.sql）。
 *
 * 【為什麼要動態組欄位清單】
 * PostgREST 只要 select／insert／update 碰到不存在的欄位，整個請求就回 400（42703）。
 * 站主還沒貼 migration 時，若這裡照樣寫 path_mobile_path，管理員連「只改替代文字」都會失敗。
 * 因此一律先用 hasColumn() 問一次（結果由 src/lib/schema-probe.ts 快取），
 * 沒有這一欄就不選、不寫，回退到既有行為。
 */
const MOBILE_COLUMN = "path_mobile_path";

/** 輪播位置欄（migration-20261129-slides-placement.sql） */
const PLACEMENT_COLUMN = "placement";
const PLACEMENTS: readonly SlidePlacement[] = ["home", "hyrox"] as const;

/** 依「DB 有沒有 path_mobile_path／placement」決定要 select 哪些欄位
 *  （形狀仍然穩定：一律回 path_mobile_path:null、placement:"home"） */
function slideColumns(withMobile: boolean, withPlacement: boolean): string {
  return [
    SLIDE_COLUMNS,
    ...(withMobile ? [MOBILE_COLUMN] : []),
    ...(withPlacement ? [PLACEMENT_COLUMN] : []),
  ].join(",");
}

/** 位置的中文標籤（稽核摘要與錯誤訊息用） */
function placementLabel(p: SlidePlacement): string {
  return p === "hyrox" ? "HYROX 頁" : "首頁";
}

/** 位置參數解析：只接受 home／hyrox，缺省 home */
function parsePlacement(
  raw: unknown
): { ok: true; value: SlidePlacement } | { ok: false } {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: "home" };
  if (typeof raw !== "string") return { ok: false };
  const v = raw.trim();
  if (!(PLACEMENTS as readonly string[]).includes(v)) return { ok: false };
  return { ok: true, value: v as SlidePlacement };
}

/**
 * 圖片路徑：site-assets 的 home/ 或 hyrox/ 前綴圖片。
 * 與 migration-20261129-slides-placement.sql 放寬後的 home_slides_path_fmt 同口徑。
 * 刻意**不要求**前綴與 placement 一致：站主可能直接把首頁的圖重用，不必重傳。
 */
const SLIDE_PATH_RE = /^(home|hyrox)\/[A-Za-z0-9][A-Za-z0-9/_.-]*\.(jpg|jpeg|png|webp)$/i;

const PATH_MAX = 300;
const ALT_MAX = 120;
const LINK_MAX = 300;
const SORT_MIN = -9999;
const SORT_MAX = 9999;
/** 重排間隔，留出中間插入的空間 */
const SORT_STEP = 10;

const SLIDE_NOT_FOUND_MSG = "找不到這張輪播圖。";

/* =============================================================
 * 共用小工具
 * ============================================================= */

/** DB 列 → HomeSlide（與 src/lib/home-slides.ts 的 toSlide 同一口徑） */
function toSlide(row: Record<string, unknown>): HomeSlide {
  return {
    id: String(row.id ?? ""),
    path: String(row.path ?? ""),
    alt: String(row.alt ?? ""),
    link_url: typeof row.link_url === "string" && row.link_url ? row.link_url : null,
    sort_order: Number(row.sort_order ?? 0),
    is_active: row.is_active !== false,
    starts_at: typeof row.starts_at === "string" ? row.starts_at : null,
    ends_at: typeof row.ends_at === "string" ? row.ends_at : null,
    // 沒有手機版欄位（migration 未執行）或該列沒填 → 一律 null，形狀不變
    path_mobile_path:
      typeof row.path_mobile_path === "string" && row.path_mobile_path ? row.path_mobile_path : null,
    // 沒有 placement 欄（migration 未執行）→ 一律視為首頁，與改動前一致
    placement: row.placement === "hyrox" ? "hyrox" : "home",
  };
}

/**
 * 資料表還沒建（migration 未執行）的錯誤。
 * 42P01 = undefined_table；PGRST205 = PostgREST 在 schema cache 找不到該表。
 */
function isSchemaMissing(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  const message =
    "message" in error ? String((error as { message?: unknown }).message ?? "") : "";
  if (code === "42P01" || code === "PGRST205") return true;
  return /does not exist|schema cache/i.test(message) && /home_slides/i.test(message);
}

/** DB 讀寫失敗的統一出口：先判斷「表還沒建」，其餘交給 api.ts 的對映 */
function dbFail(where: string, error: unknown) {
  if (isSchemaMissing(error)) {
    console.error(`[api] ${where} 資料表不存在：`, error);
    return jsonErr(
      "輪播資料表尚未建立，請先執行 supabase/migration-home-slides.sql。",
      "SCHEMA_OUTDATED",
      400
    );
  }
  return jsonInternal(where, error);
}

/** 以 code point 計長，中文／emoji 不會被算成 2 個字 */
function charLen(s: string): number {
  return Array.from(s).length;
}

/** path 檢查；合法回 null，不合法回給使用者看的句子 */
function pathError(raw: unknown): string | null {
  if (typeof raw !== "string") return "請提供圖片路徑（請先上傳圖片）。";
  const path = raw.trim();
  if (!path) return "請提供圖片路徑（請先上傳圖片）。";
  if (path.length > PATH_MAX) return "圖片路徑過長，請重新上傳。";
  if (path.includes("..") || path.includes("\\")) {
    return "圖片路徑格式錯誤，請重新上傳。";
  }
  if (!path.startsWith("home/") && !path.startsWith("hyrox/")) {
    return "圖片路徑格式錯誤，必須是 home/ 或 hyrox/ 底下的圖片。";
  }
  if (!SLIDE_PATH_RE.test(path)) {
    return "圖片路徑格式錯誤，只接受 jpg／png／webp 圖片。";
  }
  return null;
}

/**
 * alt 解析（必填）：
 *   · 非字串／空白 → 錯誤
 *   · 超過 120 字 → 錯誤
 */
function parseAltStrict(
  body: Record<string, unknown>,
  fields: Record<string, string>
): string | null {
  const raw = body.alt;
  if (typeof raw !== "string" || raw.trim() === "") {
    fields.alt = "請填寫圖片的替代文字（例如：會員在館內訓練）。";
    return null;
  }
  const trimmed = raw.trim();
  if (charLen(trimmed) > ALT_MAX) {
    fields.alt = `替代文字請填 ${ALT_MAX} 字以內。`;
    return null;
  }
  return trimmed;
}

/**
 * alt 選填版（update 用）：
 *   · 沒提供 → provided=false
 *   · 提供但不合法 → 寫入 fields
 */
function parseAltOptional(
  body: Record<string, unknown>,
  fields: Record<string, string>
): { provided: boolean; value: string | null } {
  if (!Object.prototype.hasOwnProperty.call(body, "alt")) {
    return { provided: false, value: null };
  }
  const value = parseAltStrict(body, fields);
  return { provided: true, value };
}

/**
 * link_url 解析（選填，只准站內）：
 *   · 沒提供 → provided=false（update 時不寫入）
 *   · null / 空白 → 清空成 null
 *   · 必須以「單一 /」開頭：`//evil.com` 是 protocol-relative 外部連結，
 *     瀏覽器會當成 https://evil.com 跳走，必須明確擋掉
 */
function parseLinkUrl(
  body: Record<string, unknown>,
  fields: Record<string, string>
): { provided: boolean; value: string | null } {
  if (!Object.prototype.hasOwnProperty.call(body, "link_url")) {
    return { provided: false, value: null };
  }
  const raw = body.link_url;
  if (raw === null || raw === undefined) return { provided: true, value: null };
  if (typeof raw !== "string") {
    fields.link_url = "連結格式錯誤。";
    return { provided: true, value: null };
  }
  const trimmed = raw.trim();
  if (trimmed === "") return { provided: true, value: null };
  if (trimmed.length > LINK_MAX) {
    fields.link_url = `連結請填 ${LINK_MAX} 字以內。`;
    return { provided: true, value: null };
  }
  if (!trimmed.startsWith("/")) {
    fields.link_url = "連結只接受站內路徑，請以 / 開頭（例如 /events）。";
    return { provided: true, value: null };
  }
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\") || trimmed.includes("\\")) {
    fields.link_url = "連結不可指向外部網站，請填站內路徑（例如 /events）。";
    return { provided: true, value: null };
  }
  if (/\s/.test(trimmed)) {
    fields.link_url = "連結不可包含空白。";
    return { provided: true, value: null };
  }
  return { provided: true, value: trimmed };
}

/**
 * path_mobile_path 解析（選填，需求 2）：
 *   · 沒提供 → provided=false（create/update 都不寫這一欄）
 *   · null／空白 → 清成 null（＝不用手機版，前台回退桌面版）
 *   · 其餘與 path 完全同一套口徑（home/ 前綴、jpg/png/webp、≤300、不含 .. 與反斜線）
 */
function parseMobilePath(
  body: Record<string, unknown>,
  fields: Record<string, string>
): { provided: boolean; value: string | null } {
  if (!Object.prototype.hasOwnProperty.call(body, "path_mobile_path")) {
    return { provided: false, value: null };
  }
  const raw = body.path_mobile_path;
  if (raw === null || raw === undefined) return { provided: true, value: null };
  if (typeof raw !== "string" || raw.trim() === "") return { provided: true, value: null };
  const err = pathError(raw);
  if (err) {
    fields.path_mobile_path = err;
    return { provided: true, value: null };
  }
  return { provided: true, value: raw.trim() };
}

/** sort_order 解析（選填，整數 -9999–9999） */
function parseSortOrder(
  body: Record<string, unknown>,
  fields: Record<string, string>
): { provided: boolean; value: number | null } {
  if (!Object.prototype.hasOwnProperty.call(body, "sort_order")) {
    return { provided: false, value: null };
  }
  const raw = body.sort_order;
  if (raw === null || raw === undefined || String(raw).trim() === "") {
    fields.sort_order = `排序請填 ${SORT_MIN}–${SORT_MAX} 的整數。`;
    return { provided: true, value: null };
  }
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isInteger(n) || n < SORT_MIN || n > SORT_MAX) {
    fields.sort_order = `排序請填 ${SORT_MIN}–${SORT_MAX} 的整數。`;
    return { provided: true, value: null };
  }
  return { provided: true, value: n };
}

/** boolean 解析（update 的 is_active） */
function parseBoolean(
  body: Record<string, unknown>,
  key: string,
  fields: Record<string, string>
): { provided: boolean; value: boolean | null } {
  if (!Object.prototype.hasOwnProperty.call(body, key)) {
    return { provided: false, value: null };
  }
  const raw = body[key];
  if (typeof raw !== "boolean") {
    fields[key] = "請提供 true 或 false。";
    return { provided: true, value: null };
  }
  return { provided: true, value: raw };
}

/**
 * timestamptz 解析（starts_at / ends_at，選填）：
 *   · 沒提供 → provided=false
 *   · null / 空白 → 清空成 null（＝取消排程）
 *   · 其餘必須是 Date 可解析的字串，統一轉成 ISO
 */
function parseTimestamp(
  body: Record<string, unknown>,
  key: string,
  fields: Record<string, string>
): { provided: boolean; value: string | null } {
  if (!Object.prototype.hasOwnProperty.call(body, key)) {
    return { provided: false, value: null };
  }
  const raw = body[key];
  if (raw === null || raw === undefined) return { provided: true, value: null };
  if (typeof raw !== "string") {
    fields[key] = "時間格式錯誤。";
    return { provided: true, value: null };
  }
  const trimmed = raw.trim();
  if (trimmed === "") return { provided: true, value: null };
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) {
    fields[key] = "時間格式錯誤，請用 2026-01-31T00:00:00Z 這種格式。";
    return { provided: true, value: null };
  }
  return { provided: true, value: d.toISOString() };
}

/** 排程一致性：有頭有尾時上架必須早於下架（與 DB check 同口徑） */
function checkScheduleOrder(
  startsAt: string | null,
  endsAt: string | null,
  fields: Record<string, string>
): void {
  if (!startsAt || !endsAt) return;
  if (new Date(startsAt).getTime() >= new Date(endsAt).getTime()) {
    fields.ends_at = "下架時間必須晚於上架時間。";
  }
}

/** 寫入後讓前台快取失效 */
function revalidateSlides() {
  revalidatePath("/");
  revalidateTag(HOME_SLIDES_TAG, { expire: 60 });
}

/**
 * 目前筆數。
 * 注意：PostgREST 對「不存在的表 + head:true + count」有時不回 error 而是回 count=null，
 * 所以這裡把 error 原樣交回呼叫端，不要用 `count ?? 0` 假裝成功——
 * 表還沒建時真正會擋下來的是隨後的 insert（見 create 分支）。
 */
async function countSlides(
  supabase: SupabaseClient,
  opts: { placement: SlidePlacement; withPlacement: boolean }
): Promise<{ count: number; error: unknown }> {
  let query = supabase
    .from("home_slides")
    .select("id", { count: "exact", head: true });

  // 欄位不存在時不加條件（舊資料全部視為首頁），否則會整支 42703
  if (opts.withPlacement) query = query.eq(PLACEMENT_COLUMN, opts.placement);

  const { count, error } = await query;
  return { count: count ?? 0, error };
}

/**
 * 這個路徑還被「其他列」引用幾次？（刪 Storage 前的安全檢查，2026-11-29）
 *
 * · 只查 home_slides：同一張表的所有列（含 is_active=false、含其他 placement）
 * · 同時比對 path 與 path_mobile_path（任一指向同檔都算被引用）
 * · 任何錯誤／例外 → 回 1（保守：當成「還有人用」，寧留孤兒檔也不誤刪共用圖）
 * · withMobile=false（DB 沒有 path_mobile_path）→ 只查 path
 */
async function countOtherRefs(
  supabase: SupabaseClient,
  path: string,
  exceptId: string,
  withMobile: boolean
): Promise<number> {
  try {
    const { count, error } = await supabase
      .from("home_slides")
      .select("id", { count: "exact", head: true })
      .eq("path", path)
      .neq("id", exceptId);

    if (error) {
      console.warn(
        "[admin/slides] 檢查 path 引用失敗（保守當作仍被引用）：",
        error.message
      );
      return 1;
    }
    if ((count ?? 0) > 0) return count ?? 1;
  } catch (err) {
    console.warn("[admin/slides] 檢查 path 引用例外（保守當作仍被引用）：", err);
    return 1;
  }

  if (!withMobile) return 0;

  try {
    const { count, error } = await supabase
      .from("home_slides")
      .select("id", { count: "exact", head: true })
      .eq(MOBILE_COLUMN, path)
      .neq("id", exceptId);

    if (error) {
      // 42703＝欄位不存在（hasColumn 的快取與實際不一致時的降級）：這一條忽略即可
      if (String((error as { code?: unknown }).code ?? "") === "42703") return 0;
      console.warn(
        "[admin/slides] 檢查 path_mobile_path 引用失敗（保守當作仍被引用）：",
        error.message
      );
      return 1;
    }
    return count ?? 0;
  } catch (err) {
    console.warn(
      "[admin/slides] 檢查 path_mobile_path 引用例外（保守當作仍被引用）：",
      err
    );
    return 1;
  }
}

/* =============================================================
 * GET — 指定位置的輪播圖（含停用）
 *   ?placement=home|hyrox（缺省 home）
 * 【欄位不存在時的行為】一律當 home，不回 400：
 *   要求 hyrox 時回空清單（不能把首頁的圖當成 HYROX 的圖）；
 *   要求 home（或沒帶）時回全部列（與改動前完全一致）。
 * ============================================================= */
export async function GET(request: Request) {
  try {
    const auth = await authorizeModule("slides", { write: false });
    if (!auth.ok) return auth.res;
    const { supabase } = auth;

    const params = new URL(request.url).searchParams;
    const parsed = parsePlacement(params.get("placement"));
    if (!parsed.ok) {
      return jsonValidation({ placement: "位置只接受 home 或 hyrox。" });
    }
    const placement = parsed.value;

    // 有沒有手機版／位置欄位（migration 未執行時不選它，否則整個 GET 會 400、後台變 0 筆）
    const [withMobile, withPlacement] = await Promise.all([
      hasColumn("home_slides", MOBILE_COLUMN),
      hasSlidesPlacement(),
    ]);

    if (placement === "hyrox" && !withPlacement) {
      // 欄位不存在 → 沒有任何一列屬於 HYROX 頁（fail closed，不借用首頁的圖）
      return jsonOk({ slides: [], placement, placement_supported: false });
    }

    let query = supabase
      .from("home_slides")
      .select(slideColumns(withMobile, withPlacement))
      .order("sort_order", { ascending: true })
      .order("created_at", { ascending: true })
      .limit(HOME_SLIDES_MAX);

    if (withPlacement) query = query.eq(PLACEMENT_COLUMN, placement);

    const { data, error } = await query;

    if (error) return dbFail("GET /api/admin/slides", error);

    // slideColumns() 回的是動態字串，supabase-js 無法推斷列型別 → 走 unknown 轉一次
    const slides = ((data as unknown as Record<string, unknown>[]) ?? []).map(toSlide);
    return jsonOk({ slides, placement, placement_supported: withPlacement });
  } catch (err) {
    return jsonDbError("GET /api/admin/slides", err);
  }
}

/* =============================================================
 * POST — create / update / remove / reorder
 * ============================================================= */
export async function POST(request: Request) {
  try {
    const auth = await authorizeModule("slides", { write: true });
    if (!auth.ok) return auth.res;
    const { supabase, actorId } = auth;

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    const action = body.action;
    if (
      action !== "create" &&
      action !== "update" &&
      action !== "remove" &&
      action !== "reorder"
    ) {
      return jsonValidation(
        { action: "action 只接受 create、update、remove 或 reorder。" },
        "請檢查請求內容。"
      );
    }

    /* ---------------- create ---------------- */
    if (action === "create") {
      const fields: Record<string, string> = {};

      const pErr = pathError(body.path);
      if (pErr) fields.path = pErr;
      const path = typeof body.path === "string" ? body.path.trim() : "";

      const alt = parseAltStrict(body, fields);
      const linkUrl = parseLinkUrl(body, fields);
      const sortOrder = parseSortOrder(body, fields);
      const mobile = parseMobilePath(body, fields);

      const parsedPlacement = parsePlacement(body.placement);
      if (!parsedPlacement.ok) {
        fields.placement = "位置只接受 home 或 hyrox。";
      }
      const placement: SlidePlacement = parsedPlacement.ok ? parsedPlacement.value : "home";

      if (Object.keys(fields).length > 0) return jsonValidation(fields);

      const withPlacement = await hasSlidesPlacement();
      // 欄位還沒建卻要求 hyrox：硬寫會變成「首頁多一張」的靜默錯誤，寧可明確擋下
      if (placement === "hyrox" && !withPlacement) {
        return jsonErr(
          "輪播位置欄位尚未建立，請先執行 supabase/migration-20261129-slides-placement.sql。",
          "SCHEMA_OUTDATED",
          400
        );
      }

      // 數量前置檢查：同一位置 30 張（DB trigger 是最後防線，這裡給可讀的 409）
      const { count: current, error: countErr } = await countSlides(supabase, {
        placement,
        withPlacement,
      });
      if (countErr) return dbFail("POST /api/admin/slides count", countErr);
      if (current >= HOME_SLIDES_MAX) {
        return jsonConflict(
          `${placementLabel(placement)}輪播最多 ${HOME_SLIDES_MAX} 張，請先刪除不需要的圖片。`
        );
      }

      // 沒指定排序就排到最後：取「同一位置」目前最大值 +10（沒有資料時從 10 開始）
      let nextSort: number;
      if (sortOrder.provided && sortOrder.value !== null) {
        nextSort = sortOrder.value;
      } else {
        let maxQuery = supabase
          .from("home_slides")
          .select("sort_order")
          .order("sort_order", { ascending: false })
          .limit(1);
        if (withPlacement) maxQuery = maxQuery.eq(PLACEMENT_COLUMN, placement);

        const { data: maxRow, error: maxErr } = await maxQuery.maybeSingle();

        if (maxErr) return dbFail("POST /api/admin/slides max(sort_order)", maxErr);
        const currentMax = Number(
          (maxRow as { sort_order?: number } | null)?.sort_order ?? 0
        );
        nextSort = Math.min(currentMax + SORT_STEP, SORT_MAX);
      }

      const withMobile = await hasColumn("home_slides", MOBILE_COLUMN);
      // 欄位不存在就剝掉 path_mobile_path：寧可只存桌面版，也不能讓整個 insert 400
      const mobileSaved = withMobile && mobile.provided;

      const { data: inserted, error: insErr } = await supabase
        .from("home_slides")
        .insert({
          path,
          alt: alt ?? "",
          link_url: linkUrl.provided ? linkUrl.value : null,
          sort_order: nextSort,
          ...(mobileSaved ? { path_mobile_path: mobile.value } : {}),
          ...(withPlacement ? { placement } : {}),
        })
        .select(slideColumns(withMobile, withPlacement))
        .single();

      if (insErr) return dbFail("POST /api/admin/slides insert", insErr);

      revalidateSlides();
      await writeAuditLog(
        supabase,
        actorId,
        "home",
        "slides-create",
        `新增${placementLabel(placement)}輪播圖（${path}）`
      );

      return jsonOk(
        {
          slide: toSlide(inserted as unknown as Record<string, unknown>),
          // 機器可讀：這次請求帶的手機版路徑有沒有真的寫進 DB
          // （false 可能是「沒帶」或「DB 還沒有 path_mobile_path 這一欄」）
          mobile_saved: mobileSaved,
          placement,
          message: "已新增輪播圖。",
        },
        201
      );
    }

    /* ---------------- reorder ---------------- */
    if (action === "reorder") {
      const rawIds = body.ids;
      if (!Array.isArray(rawIds) || rawIds.length === 0) {
        return jsonValidation({ ids: "請提供要排序的輪播圖編號清單。" }, "請檢查排序內容。");
      }
      if (rawIds.length > HOME_SLIDES_MAX) {
        return jsonValidation({
          ids: `一次最多排序 ${HOME_SLIDES_MAX} 張。`,
        });
      }
      const ids: string[] = [];
      for (const raw of rawIds) {
        if (typeof raw !== "string" || !isUuid(raw.trim())) {
          return jsonValidation({ ids: "輪播圖編號格式錯誤。" }, "請檢查排序內容。");
        }
        ids.push(raw.trim());
      }
      if (new Set(ids).size !== ids.length) {
        return jsonValidation({ ids: "編號清單有重複。" }, "請檢查排序內容。");
      }

      // 先確認這些 id 全部存在（避免默默只改到幾筆）
      const { data: existing, error: readErr } = await supabase
        .from("home_slides")
        .select("id")
        .in("id", ids);

      if (readErr) return dbFail("POST /api/admin/slides reorder read", readErr);
      const found = new Set(
        ((existing as { id: string }[]) ?? []).map((r) => r.id)
      );
      if (found.size !== ids.length) return jsonNotFound(SLIDE_NOT_FOUND_MSG);

      // 依陣列順序重寫 sort_order（10/20/30…，保留中間插入空間）
      for (const [index, id] of ids.entries()) {
        const { error: updErr } = await supabase
          .from("home_slides")
          .update({ sort_order: (index + 1) * SORT_STEP })
          .eq("id", id);
        if (updErr) return dbFail("POST /api/admin/slides reorder update", updErr);
      }

      revalidateSlides();
      await writeAuditLog(
        supabase,
        actorId,
        "home",
        "slides-reorder",
        `調整首頁輪播順序（共 ${ids.length} 張）`
      );

      return jsonOk({ message: "已更新輪播順序。" });
    }

    /* ---------------- remove ---------------- */
    if (action === "remove") {
      const rawId = body.id;
      if (typeof rawId !== "string" || rawId.trim() === "") {
        return jsonValidation({ id: "缺少輪播圖編號（id）。" }, "請檢查輪播圖編號。");
      }
      const id = rawId.trim();
      if (!isUuid(id)) {
        return jsonValidation({ id: "輪播圖編號格式錯誤。" }, "請檢查輪播圖編號。");
      }

      // 先取回 path（刪了就查不到）。有手機版欄位時一併取，
      // 否則每刪一張就有一個手機版檔留在 bucket 變孤兒（QA 20261128 P2）。
      const withMobile = await hasColumn("home_slides", MOBILE_COLUMN);
      const { data: row, error: readErr } = await supabase
        .from("home_slides")
        .select(withMobile ? `id,path,${MOBILE_COLUMN}` : "id,path")
        .eq("id", id)
        .maybeSingle();

      if (readErr) return dbFail("POST /api/admin/slides remove read", readErr);
      if (!row) return jsonNotFound(SLIDE_NOT_FOUND_MSG);

      const rowRec = row as unknown as Record<string, unknown>;
      const targetPath = String(rowRec.path ?? "");
      const mobilePath = withMobile ? String(rowRec[MOBILE_COLUMN] ?? "") : "";
      const uniquePaths = Array.from(
        new Set([targetPath, mobilePath].filter((p) => p !== ""))
      );

      /*
       * 【資料遺失防護 2026-11-29】刪檔前先確認「沒有其他列」引用同一個路徑。
       *
       * 背景（線上已發生一次）：placement 上線後允許 A(home) 與 B(hyrox) 共用同一張圖
       * （站主重用首頁圖是批准的行為）。舊版 remove 不管三七二十一就把 Storage 檔案刪掉，
       * 結果 B 刪掉後 A 變成破圖，且原檔救不回。
       *
       * 口徑：
       *   · 只查 home_slides（同一張表的所有列，含 is_active=false、含其他 placement）
       *   · path 與 path_mobile_path 任一指向同檔，都算「仍被引用」
       *   · 查詢失敗／例外 → 一律當「仍被引用」（寧可留孤兒檔，不可誤刪共用圖）
       */
      const keepPaths = new Set<string>();
      for (const p of uniquePaths) {
        const refs = await countOtherRefs(supabase, p, id, withMobile);
        if (refs > 0) keepPaths.add(p);
      }
      const removablePaths = uniquePaths.filter((p) => !keepPaths.has(p));

      const { data: deleted, error: delErr } = await supabase
        .from("home_slides")
        .delete()
        .eq("id", id)
        .select("id");

      if (delErr) return dbFail("POST /api/admin/slides delete", delErr);
      if (!deleted || (deleted as { id: string }[]).length === 0) {
        return jsonNotFound(SLIDE_NOT_FOUND_MSG);
      }

      // Storage 物件：best-effort，失敗只記 log、不擋主流程
      // （DB 列已刪，留孤兒物件比讓管理員刪不掉好處理；storage 政策見 schema-r6.sql:151）
      // 只刪「沒有其他列引用」的路徑；被共用的圖留在 bucket，前台照常顯示。
      let storageDeleted = false;
      if (removablePaths.length > 0) {
        try {
          const { error: storageErr } = await supabase.storage
            .from(SITE_ASSETS)
            .remove(removablePaths);
          if (storageErr) {
            console.warn(
              "[admin/slides] Storage 刪除失敗（不擋主流程）：",
              storageErr.message
            );
          } else {
            storageDeleted = true;
          }
        } catch (err) {
          console.warn("[admin/slides] Storage 刪除例外（不擋主流程）：", err);
        }
      }

      const keptReason =
        keepPaths.size > 0 ? "其他輪播仍引用此檔" : undefined;

      revalidateSlides();
      await writeAuditLog(
        supabase,
        actorId,
        "home",
        "slides-remove",
        `刪除輪播圖紀錄（${uniquePaths.join("、") || "無檔案"}）` +
          (keptReason
            ? `；${[...keepPaths].join("、")} 仍被其他輪播引用，未刪除檔案`
            : storageDeleted
              ? ""
              : "；Storage 物件待清理")
      );

      return jsonOk({
        removed: id,
        storage_deleted: storageDeleted,
        ...(keptReason ? { storage_kept_reason: keptReason } : {}),
        message: keptReason
          ? "已刪除輪播圖紀錄；圖片仍被其他輪播使用，未刪除檔案。"
          : storageDeleted
            ? "已刪除輪播圖。"
            : "已刪除輪播圖紀錄；圖片檔清理失敗，已記錄待處理。",
      });
    }

    /* ---------------- update ---------------- */
    const rawId = body.id;
    if (typeof rawId !== "string" || rawId.trim() === "") {
      return jsonValidation({ id: "缺少輪播圖編號（id）。" }, "請檢查輪播圖編號。");
    }
    const id = rawId.trim();
    if (!isUuid(id)) {
      return jsonValidation({ id: "輪播圖編號格式錯誤。" }, "請檢查輪播圖編號。");
    }

    const fields: Record<string, string> = {};
    const patch: Record<string, unknown> = {};

    const alt = parseAltOptional(body, fields);
    if (alt.provided && alt.value !== null) patch.alt = alt.value;

    const linkUrl = parseLinkUrl(body, fields);
    if (linkUrl.provided) patch.link_url = linkUrl.value;

    const sortOrder = parseSortOrder(body, fields);
    if (sortOrder.provided && sortOrder.value !== null) {
      patch.sort_order = sortOrder.value;
    }

    const isActive = parseBoolean(body, "is_active", fields);
    if (isActive.provided && isActive.value !== null) {
      patch.is_active = isActive.value;
    }

    const startsAt = parseTimestamp(body, "starts_at", fields);
    if (startsAt.provided) patch.starts_at = startsAt.value;

    const endsAt = parseTimestamp(body, "ends_at", fields);
    if (endsAt.provided) patch.ends_at = endsAt.value;

    const mobile = parseMobilePath(body, fields);

    const parsedPlacement = parsePlacement(body.placement);
    if (!parsedPlacement.ok) {
      fields.placement = "位置只接受 home 或 hyrox。";
    }
    const placement: SlidePlacement = parsedPlacement.ok ? parsedPlacement.value : "home";

    if (Object.keys(fields).length > 0) return jsonValidation(fields);

    // 手機版欄位：先問 DB 有沒有這一欄（hasColumn 有快取，成本≈一次）
    const withMobile = await hasColumn("home_slides", MOBILE_COLUMN);
    const withPlacement = await hasSlidesPlacement();
    // 明確指定位置、但 DB 還沒有這一欄：擋下（否則會以為移過去了、其實沒動）
    if (Object.prototype.hasOwnProperty.call(body, "placement") && !withPlacement) {
      return jsonErr(
        "輪播位置欄位尚未建立，請先執行 supabase/migration-20261129-slides-placement.sql。",
        "SCHEMA_OUTDATED",
        400
      );
    }
    if (withPlacement && Object.prototype.hasOwnProperty.call(body, "placement")) {
      patch[PLACEMENT_COLUMN] = placement;
    }
    // mobile_saved：這次請求帶的 path_mobile_path 有沒有真的寫進 DB
    //（含明確清空成 null＝true；沒帶＝false；DB 還沒這一欄＝false）
    const mobileSaved = withMobile && mobile.provided;
    if (withMobile && mobile.provided) patch.path_mobile_path = mobile.value;

    if (Object.keys(patch).length === 0) {
      // 只帶了 path_mobile_path、而 DB 還沒有這一欄：這不是使用者輸入錯誤，
      // 是站方還沒跑 migration → 回 200 + mobile_saved:false 讓前端提示，
      // 不回 400（否則裁剪功能在尚未 migration 的站台會變成一片紅字）。
      if (mobile.provided && !withMobile) {
        const { data: current, error: readErr } = await supabase
          .from("home_slides")
          .select(slideColumns(false, withPlacement))
          .eq("id", id)
          .maybeSingle();
        if (readErr) return dbFail("POST /api/admin/slides update read", readErr);
        if (!current) return jsonNotFound(SLIDE_NOT_FOUND_MSG);
        return jsonOk({
          slide: toSlide(current as unknown as Record<string, unknown>),
          mobile_saved: false,
        });
      }
      return jsonValidation({}, "沒有需要更新的欄位。");
    }

    // 排程一致性要跟「現有值」一起比對（可能只改其中一端）
    if (
      Object.prototype.hasOwnProperty.call(patch, "starts_at") ||
      Object.prototype.hasOwnProperty.call(patch, "ends_at")
    ) {
      const { data: current, error: readErr } = await supabase
        .from("home_slides")
        .select("id,starts_at,ends_at")
        .eq("id", id)
        .maybeSingle();

      if (readErr) return dbFail("POST /api/admin/slides update read", readErr);
      if (!current) return jsonNotFound(SLIDE_NOT_FOUND_MSG);

      const row = current as {
        starts_at: string | null;
        ends_at: string | null;
      };
      const nextStart = Object.prototype.hasOwnProperty.call(patch, "starts_at")
        ? (patch.starts_at as string | null)
        : row.starts_at;
      const nextEnd = Object.prototype.hasOwnProperty.call(patch, "ends_at")
        ? (patch.ends_at as string | null)
        : row.ends_at;

      const scheduleFields: Record<string, string> = {};
      checkScheduleOrder(nextStart, nextEnd, scheduleFields);
      if (Object.keys(scheduleFields).length > 0) {
        return jsonValidation(scheduleFields);
      }
    }

    const { data: updated, error: updErr } = await supabase
      .from("home_slides")
      .update(patch)
      .eq("id", id)
      .select(slideColumns(withMobile, withPlacement))
      .single();

    if (updErr) {
      // .single() 在 0 列時會回 PGRST116；這裡視為「找不到」
      if (String((updErr as { code?: unknown }).code ?? "") === "PGRST116") {
        return jsonNotFound(SLIDE_NOT_FOUND_MSG);
      }
      return dbFail("POST /api/admin/slides update", updErr);
    }

    revalidateSlides();
    const moved = Object.prototype.hasOwnProperty.call(patch, PLACEMENT_COLUMN);
    await writeAuditLog(
      supabase,
      actorId,
      "home",
      "slides-update",
      moved
        ? `把輪播圖移到${placementLabel(placement)}（${String((updated as { path?: string }).path ?? "")}）`
        : `更新${placementLabel(toSlide(updated as unknown as Record<string, unknown>).placement ?? "home")}輪播圖（${String((updated as { path?: string }).path ?? "未命名")}）`
    );

    return jsonOk({
      slide: toSlide(updated as unknown as Record<string, unknown>),
      mobile_saved: mobileSaved,
      message: "已更新輪播圖。",
    });
  } catch (err) {
    return jsonDbError("POST /api/admin/slides", err);
  }
}

/** H6：未實作的方法也要回 JSON */
export async function PUT() {
  return jsonMethodNotAllowed();
}
export const PATCH = PUT;
export const DELETE = PUT;
