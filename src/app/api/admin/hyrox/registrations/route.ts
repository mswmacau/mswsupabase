/**
 * GET /api/admin/hyrox/registrations?event_id=<uuid> — 某場 HYROX 的報名名單（管理員限定）
 *
 * 回傳：{ ok:true,
 *   event:{id,title,registration_config},       // 場次目前最新題目／方案清單
 *   registrations:[{
 *     registration_id, display_name, full_name, gender, phone, instagram,
 *     group_pref, weekly_freq, longest_run,
 *     selected_tier_id, selected_tier_label, custom_answers,
 *     payment_status, payment_amount_cents, admin_note, created_at, proof_url }],
 *   tier_summary:[{ tier_id,label,price_cents,enabled,registrations_count,confirmed_count }] }
 *
 * 契約要點：
 *   · proof_url 用 signed URL（1 小時），因為付款截圖放在私有桶 run-screenshots。
 *   · 只列 status in ('registered','cancel_requested') 的列（2026-12-14 取消改為申請制：
 *     cancel_requested 仍佔名額、仍是名單一員，不可消失；管理員批准後的 cancelled 才退出）。
 *   · event_id 必須是 HYROX 場次；一般活動的報名名單請走別的端點。
 *   · event.registration_config 是**已合併預設值**的完整設定（resolveRegistrationConfig），
 *     所以舊場次／migration 未貼時後台仍拿得到預設三題與空方案清單，不必自行補洞。
 *
 * 安全：
 *   · 全部經 authorizeModule('events', { write:false })：未設定 400 / 未登入 401 / 非管理員 403。
 *   · event_id 先驗 uuid，不讓 Postgres 22P02 變 500。
 *   · 個資（姓名／電話／Instagram）只在這裡回給已授權管理員；server log 不印。
 *
 * 降級：selected_tier_id / selected_tier_label / custom_answers（migration-20261208）、
 * attended_at（migration-event-attendance）、profiles.instagram
 * （migration-20261217-member-instagram）都用「先探測再選欄」處理，
 * migration 未貼時退回舊欄位清單，名單照常列出，不是 500。
 *
 * Owner：白客（backend-engineer）
 */

import { isUuid, jsonInternal, jsonMethodNotAllowed, jsonNotFound, jsonOk, jsonValidation, } from "@/lib/api"; import { authorizeModule } from "@/lib/admin-guard";
import {
  HYROX_SERIES,
  PROOF_BUCKET,
  PROOF_URL_TTL,
} from "@/app/api/hyrox/_shared/contract";
import {
  resolveRegistrationConfig,
  type HyroxRegistrationConfig,
  type HyroxStoredAnswersMap,
} from "@/lib/hyrox-form-config";
import type { HyroxAdminRegistrationRow, PaymentStatus } from "@/lib/types";

const NOT_FOUND_MSG = "找不到這筆 HYROX 場次。";

/** PostgREST 回傳的原始列（profile 是嵌入的關聯物件） */
type RawRow = {
  id: string;
  created_at: string;
  group_pref: string | null;
  weekly_freq: string | null;
  longest_run: string | null;
  payment_status: PaymentStatus;
  payment_amount_cents: number | null;
  payment_proof_path: string | null;
  admin_note: string | null;
  /** 出席點名（migration-event-attendance.sql）；未跑該 migration 時查不到此欄 */
  attended_at?: string | null;
  /** 所選收費方案快照（migration-20261208-hyrox-form-builder.sql） */
  selected_tier_id?: string | null;
  selected_tier_label?: string | null;
  /** 自訂問卷答案快照；migration 未貼或舊報名紀錄時為 undefined */
  custom_answers?: HyroxStoredAnswersMap | null;
  /** 證明圖片已過保留期被清除的時間（migration-20261219-storage-retention.sql）；未貼時 undefined */
  proof_purged_at?: string | null;
  profile: {
    display_name: string | null;
    full_name: string | null;
    gender: HyroxAdminRegistrationRow["gender"];
    phone: string | null;
    /** 2026-12-17 起改收 Instagram（選填）；migration 未貼時 undefined */
    instagram?: string | null;
  } | null;
};

/**
 * 回傳列的型別：既有的 HyroxAdminRegistrationRow 再補 attended_at 與方案／問卷欄位。
 *
 * 為什麼不直接改 src/lib/types.ts 的介面：那支是共用檔（前端型別也在用），
 * 本輪只動本檔；這裡用交集型別達到同樣效果，回應多了欄位但既有欄位一個都沒少。
 */
type RegistrationWithAttendance = HyroxAdminRegistrationRow & {
  /** 已點名的時間（ISO）；null = 未點名。migration 未跑時一律 null */
  attended_at: string | null;
  /** 所選方案 ID／名稱快照；無方案場次或 migration 未跑時為 null */
  selected_tier_id: string | null;
  selected_tier_label: string | null;
  /** 自訂問卷答案快照；migration 未跑或舊紀錄時為 null */
  custom_answers: HyroxStoredAnswersMap | null;
  /** 證明圖片已過保留期被清除的時間；null = 未清除（migration 未跑時一律 null） */
  proof_purged_at: string | null;
};

/** 每個方案的報名人數／已確認人數（後台方案統計列用） */
type TierSummaryRow = {
  tier_id: string;
  label: string;
  price_cents: number;
  enabled: boolean;
  registrations_count: number;
  confirmed_count: number;
};

/** profiles 嵌入欄位：舊欄位（一定存在）＋ instagram（migration-20261217 後才有） */
const PROFILE_COLUMNS = "display_name,full_name,gender,phone";
const PROFILE_COLUMNS_WITH_INSTAGRAM = `${PROFILE_COLUMNS},instagram`;

/** 名單查詢的基礎欄位；withInstagram=false 係未跑 migration 的舊口徑 */
const baseColumns = (withInstagram: boolean) =>
  "id,created_at,group_pref,weekly_freq,longest_run,payment_status," +
  "payment_amount_cents,payment_proof_path,admin_note," +
  "profile:profiles!event_registrations_user_id_fkey(" +
  (withInstagram ? PROFILE_COLUMNS_WITH_INSTAGRAM : PROFILE_COLUMNS) +
  ")";

/** 出席點名欄位（migration-event-attendance.sql §1） */
const ATTENDANCE_COLUMN = "attended_at";
/** 多方案／自訂問卷三欄（migration-20261208-hyrox-form-builder.sql §2） */
const TIER_COLUMNS = "selected_tier_id,selected_tier_label,custom_answers";
/** 證明圖片已清除時間（migration-20261219-storage-retention.sql） */
const PURGED_COLUMN = "proof_purged_at";

/**
 * 欄位不存在（migration 未跑）：42703 / PGRST204。
 * 命中時退回不含該欄的查詢（該欄一律回 null），**不是** 500（降級硬要求）。
 * 判斷與名單匯出端點同款。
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

export async function GET(request: Request) {
  try {
    const auth = await authorizeModule("events", { write: false });
    if (!auth.ok) return auth.res;
    const { supabase } = auth;

    const eventId = (new URL(request.url).searchParams.get("event_id") ?? "").trim();
    if (!eventId) return jsonValidation({ event_id: "缺少場次編號。" });
    if (!isUuid(eventId)) return jsonValidation({ event_id: "編號格式錯誤。" });

    // 先確認場次存在且屬於 HYROX（避免用一般活動的 id 撈到別的模組的報名）
    // registration_config 缺欄（migration 未貼）→ 退回不含該欄的查詢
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

    if (eventErr) return jsonInternal("GET /api/admin/hyrox/registrations read event", eventErr);
    if (!event || event.series !== HYROX_SERIES) {
      return jsonNotFound(NOT_FOUND_MSG);
    }

    // 後台要看到「最新題目＋方案清單」：一律回已合併預設值的完整設定
    const config: HyroxRegistrationConfig = resolveRegistrationConfig(
      event.registration_config
    );

    /**
     * 探測新欄位是否存在（migration 未貼 → 42703/PGRST204 → 不選它）。
     * 用呼叫端自己的 client 探測，和 src/lib/queries.ts 的 hasColumnForServer 同一招，
     * 只是這裡的名單頁不像會員頁需要跨請求快取，直接每請求問一次即可。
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
            `[admin/hyrox] 探測 event_registrations.${column} 失敗（當作不存在）：`,
            (error as { message?: unknown }).message
          );
        }
        return false;
      } catch (err) {
        console.warn(`[admin/hyrox] 探測 event_registrations.${column} 例外：`, err);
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
            `[admin/hyrox] 探測 profiles.${column} 失敗（當作不存在）：`,
            (error as { message?: unknown }).message
          );
        }
        return false;
      } catch (err) {
        console.warn(`[admin/hyrox] 探測 profiles.${column} 例外：`, err);
        return false;
      }
    };

    const [hasTierColumns, hasAttendance, hasInstagram, hasPurged] = await Promise.all([
      columnExists("selected_tier_id"),
      columnExists(ATTENDANCE_COLUMN),
      profileColumnExists("instagram"),
      columnExists(PURGED_COLUMN),
    ]);

    /**
     * event_registrations 有兩條 FK 指向 profiles（user_id / reviewed_by），
     * 必須用 !外鍵約束名 指定，否則 PostgREST 會回 PGRST201 歧義錯誤。
     */
    // 一頁上限 500：契約沒有分頁參數，超量時明確告知（不靜默截斷，
    // 免得管理員以為名單只有 500 人）
    const PAGE_LIMIT = 500;

    const buildColumns = (
      withTier: boolean,
      withAttendanceCol: boolean,
      withInstagram: boolean,
      withPurgedCol: boolean
    ) =>
      baseColumns(withInstagram) +
      (withTier ? `,${TIER_COLUMNS}` : "") +
      (withAttendanceCol ? `,${ATTENDANCE_COLUMN}` : "") +
      (withPurgedCol ? `,${PURGED_COLUMN}` : "");

    const queryRows = (cols: string) =>
      supabase
        .from("event_registrations")
        .select(cols)
        .eq("event_id", eventId)
        // 申請取消中仍佔名額、仍在名單上；cancelled 才退出
        .in("status", ["registered", "cancel_requested"])
        .order("created_at", { ascending: true })
        .limit(PAGE_LIMIT);

    // 先試完整欄位；若仍因缺欄失敗（探測與查詢之間站主剛跑 migration 等邊界情況）
    // 就退回只有既有欄位的版本，名單本身照常回。
    let result = await queryRows(
      buildColumns(hasTierColumns, hasAttendance, hasInstagram, hasPurged)
    );
    if (result.error && isMissingColumn(result.error)) {
      // profiles.instagram 或 proof_purged_at 未存在（migration 未貼）→ 兩者一齊剝
      result = await queryRows(
        buildColumns(hasTierColumns, hasAttendance, false, false)
      );
    }
    if (result.error && isMissingColumn(result.error)) {
      result = await queryRows(baseColumns(false));
    }

    const { data, error } = result;

    if (error) {
      return jsonInternal("GET /api/admin/hyrox/registrations read", error);
    }

    const rows = (data as unknown as RawRow[]) ?? [];

    // 付款截圖：私有桶 → 一次簽一批（1 小時），只簽有值的列
    const paths = rows
      .map((r) => r.payment_proof_path)
      .filter((p): p is string => typeof p === "string" && p.length > 0);

    const urlMap = new Map<string, string>();
    if (paths.length > 0) {
      const { data: signed, error: signErr } = await supabase.storage
        .from(PROOF_BUCKET)
        .createSignedUrls(paths, PROOF_URL_TTL);

      if (signErr) {
        // 簽名失敗不影響名單本身（proof_url 回 null），但要在 server log 留痕
        console.warn("[admin/hyrox] 付款截圖簽名失敗（proof_url 回 null）：", signErr.message);
      }
      for (const item of signed ?? []) {
        if (item.path && item.signedUrl) urlMap.set(item.path, item.signedUrl);
      }
    }

    const registrations: RegistrationWithAttendance[] = rows.map((r) => ({
      registration_id: r.id,
      display_name: r.profile?.display_name ?? null,
      full_name: r.profile?.full_name ?? null,
      gender: r.profile?.gender ?? null,
      phone: r.profile?.phone ?? null,
      instagram: r.profile?.instagram ?? null,
      group_pref: r.group_pref,
      weekly_freq: r.weekly_freq,
      longest_run: r.longest_run,
      // 新三欄：migration 未跑時鍵不存在 → 一律回 null（不是 undefined、不是省略）
      selected_tier_id: r.selected_tier_id ?? null,
      selected_tier_label: r.selected_tier_label ?? null,
      custom_answers: r.custom_answers ?? null,
      payment_status: r.payment_status,
      payment_amount_cents: r.payment_amount_cents,
      admin_note: r.admin_note,
      created_at: r.created_at,
      proof_url: r.payment_proof_path ? (urlMap.get(r.payment_proof_path) ?? null) : null,
      // 未跑 migration 時這個鍵不存在 → 一律回 null
      attended_at: r.attended_at ?? null,
      // 已過保留期清除的時間（migration 未跑 → null）
      proof_purged_at: r.proof_purged_at ?? null,
    }));

    /*
     * 方案統計：依 selected_tier_id 分組。
     * 名單含 status in ('registered','cancel_requested')，所以 registrations_count 就是
     * 「已報名人數」（含申請取消中，仍佔名額）；
     * confirmed_count 再篩 payment_status='confirmed'（已確認付款）。
     * 停用的方案也列出來（enabled:false），讓後台看得出「這個方案還有人選但已停用」。
     */
    const buckets = new Map<string, { total: number; confirmed: number }>();
    for (const r of rows) {
      const key = r.selected_tier_id ?? "";
      const cur = buckets.get(key) ?? { total: 0, confirmed: 0 };
      cur.total += 1;
      if (r.payment_status === "confirmed") cur.confirmed += 1;
      buckets.set(key, cur);
    }

    const tier_summary: TierSummaryRow[] = config.pricing_options.map((o) => {
      const hit = buckets.get(o.id);
      return {
        tier_id: o.id,
        label: o.label,
        price_cents: o.price_cents,
        enabled: o.enabled,
        registrations_count: hit?.total ?? 0,
        confirmed_count: hit?.confirmed ?? 0,
      };
    });

    return jsonOk({
      event: {
        id: event.id,
        title: event.title,
        /** 已合併預設值的完整設定：題目清單、方案清單、各步驟文案 */
        registration_config: config,
      },
      registrations,
      tier_summary,
      /** true = 已達 500 筆上限，名單可能未列完（契約外加欄位） */
      truncated: rows.length >= PAGE_LIMIT,
    });
  } catch (err) {
    return jsonInternal("GET /api/admin/hyrox/registrations", err);
  }
}

/** H6：未實作的方法也要回 JSON */
export async function POST() {
  return jsonMethodNotAllowed();
}
export const PUT = POST;
export const PATCH = POST;
export const DELETE = POST;
