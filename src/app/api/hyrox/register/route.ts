/**
 * POST /api/hyrox/register — 會員報名 HYROX 付費場次（同時上傳付款截圖）
 *
 * 契約（定稿）：
 *   { event_id, profile:{full_name,gender,phone,instagram?},
 *     selected_tier_id?,                       // 多方案場次必填
 *     answers:{...題目 id → 答案},              // 題目由場次 registration_config.fields 決定
 *     disclaimer_accepted:true, proof_path:"<uid>/1699999999-abcd.jpg" }
 *
 * 檢查順序（錯誤碼照契約，順序不可調換）：
 *   1) 未設定 Supabase        → 400 SUPABASE_NOT_CONFIGURED
 *   2) 未登入                 → 401 UNAUTHENTICATED
 *   3) body 畸形 / event_id 非 uuid → 400 VALIDATION（附 fields）
 *   4) 活動不存在或 series ≠ 'hyrox' → 404 NOT_FOUND
 *   5) status ≠ 'published' 或 event_date < today → 400 EVENT_CLOSED
 *   6) disclaimer_accepted ≠ true → 400 DISCLAIMER_REQUIRED
 *   7) 方案／問卷（validateAndNormalizeSubmission）→ 400 VALIDATION（fields 逐項）
 *   8) profile 姓名／性別／電話（required 模式）→ 400 VALIDATION（Instagram 選填）
 *   9) proof_path 缺漏／不是自己的目錄／物件不存在 → 400 PROOF_REQUIRED（免費方案略過）
 *   10) 已報名               → 409 ALREADY_REGISTERED（unique 23505 為最終防線）
 *
 * 價格防篡改（Wave 3 核心）：
 *   · 前端送來的任何金額（fee_cents / amount / price…）一律忽略，本檔不讀。
 *   · 應付金額只由 validateAndNormalizeSubmission() 依
 *     events.registration_config.pricing_options 內「啟用中的方案」決定；
 *     沒有方案（pricing_options 為空）才退回 events.fee_cents。
 *
 * 行為：
 *   ① 以本次送出的資料同步更新 profiles（實名資料是會員的最新版本）
 *   ② insert event_registrations（payment_status 交給 before-insert trigger，
 *      migration-paid-events-1.sql I 段＋migration-20261208-hyrox-form-builder.sql，
 *      依 payment_amount_cents 自動決定，**不自己寫**）
 *   ③ revalidatePath('/hyrox')、revalidatePath('/dashboard')
 *   ④ 回 { ok:true, registration:{ id, payment_status } }
 *
 * 安全要點：
 *   · user_id 一律取自 session，body 內的 user_id / id 一律忽略（不存在改他人資料的入口）
 *   · proof_path 必須落在 `${user.id}/` 之下（不能指到別人的截圖目錄）
 *   · 答案只收 config.fields 有定義的題目 id（未知 key 直接丟棄）
 *   · 錯誤訊息不含 SQL、表名、Storage 路徑、他人資料
 *
 * 降級：selected_tier_id / selected_tier_label / custom_answers 三欄由
 * migration-20261208-hyrox-form-builder.sql 新增；寫入回 42703 / PGRST204 時
 * 自動剝掉這三欄再寫一次（舊三欄 group_pref/weekly_freq/longest_run 一直有雙寫），
 * 報名照舊成功，不是 500。
 *
 * H6：全支包 try/catch，任何情況都回 JSON。
 * Owner：白客（backend-engineer）
 */

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { isEventStarted, todayISO } from "@/lib/utils";
import { parseRealNameFields } from "@/lib/profile-fields";
import {
  isUuid,
  jsonBadJson,
  jsonDbError,
  jsonErr,
  jsonMethodNotAllowed,
  jsonNotFound,
  jsonNotConfigured,
  jsonOk,
  jsonUnauthenticated,
  jsonValidation,
  readJson,
} from "@/lib/api";
import {
  HYROX_SERIES,
  hyroxErr,
  parseProofPath,
  proofObjectExists,
} from "../_shared/contract";
import {
  resolveRegistrationConfig,
  validateAndNormalizeSubmission,
  type HyroxStoredAnswerEntry,
} from "@/lib/hyrox-form-config";

/** 「欄位不存在」（migration 未貼）：42703 / PGRST204，與後台各端點同款判斷 */
function isMissingColumn(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  if (code === "42703" || code === "PGRST204") return true;
  const message =
    "message" in error ? String((error as { message?: unknown }).message ?? "") : "";
  return /column .* does not exist|could not find the .*column/i.test(message);
}

/** 場次需要讀的欄位；registration_config 由 migration-20261208 新增（見下方降級） */
const EVENT_BASE_COLUMNS =
  "id, series, status, event_date, start_time, capacity, fee_cents";
const EVENT_COLUMNS = `${EVENT_BASE_COLUMNS}, registration_config`;

/** 本檔實際會用到的場次欄位（動態 select 字串無法推型，統一在這裡收斂） */
type EventRow = {
  id: string;
  series: string | null;
  status: string;
  event_date: string | null;
  /** H-01：活動日開始後即不可再報名（有 start_time 才判斷） */
  start_time?: string | null;
  /** L-02：名額上限；null = 不限／未定 */
  capacity?: number | null;
  fee_cents: number | null;
  /** migration 未貼時不存在 */
  registration_config?: unknown;
};

/**
 * 舊三欄（group_pref / weekly_freq / longest_run）的雙寫值。
 *
 * 只在題目 id 剛好是這三個、且答案是字串（checkbox 則以「、」串接）時寫入；
 * 長度上限 200 與 DB check（migration-paid-events-1.sql C 段）對齊，超長截斷。
 * 目的是讓「還沒改版」的後台報表／舊頁面仍看得到答案。
 */
function legacyText(entry: HyroxStoredAnswerEntry | undefined): string | null {
  if (!entry) return null;
  const joined = Array.isArray(entry.value) ? entry.value.join("、") : entry.value;
  const trimmed = joined.trim();
  if (!trimmed) return null;
  const chars = Array.from(trimmed);
  return chars.length > 200 ? chars.slice(0, 200).join("") : trimmed;
}

export async function POST(request: Request) {
  try {
    // 1) 未連接 Supabase
    if (!isSupabaseConfigured) return jsonNotConfigured();

    const supabase = await createClient();
    if (!supabase) return jsonErr("客戶端初始化失敗。", "INTERNAL", 500);

    // 2) 未登入（getUser() 走 Supabase Auth，不是只讀 cookie）
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return jsonUnauthenticated();

    // 3) body / event_id
    const body = await readJson(request);
    if (!body) return jsonBadJson();

    const eventId = typeof body.event_id === "string" ? body.event_id.trim() : "";
    if (!eventId) return jsonValidation({ event_id: "缺少活動。" });
    if (!isUuid(eventId)) return jsonValidation({ event_id: "編號格式錯誤。" });

    // 4) 活動存在且屬於 HYROX 系列（先查後寫，不讓 FK／trigger 錯誤變 500）
    //    registration_config 缺欄（migration 未貼）→ 退回不含該欄的查詢，
    //    此時 resolveRegistrationConfig(undefined) 會給出與改版前等價的預設三題。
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

    let { row: event, error: eventErr } = await readEvent(EVENT_COLUMNS);
    if (eventErr && isMissingColumn(eventErr)) {
      const fallback = await readEvent(EVENT_BASE_COLUMNS);
      event = fallback.row;
      eventErr = fallback.error;
    }

    if (eventErr) return jsonDbError("POST /api/hyrox/register read event", eventErr);
    if (!event || event.series !== HYROX_SERIES) {
      return jsonNotFound("找不到這個活動。");
    }

    // 5) 未上架／已過期。event_date 為 null（日期待定）時不做過期判定
    if (event.status !== "published") {
      return hyroxErr("EVENT_CLOSED", 400, "這個活動目前未開放報名。");
    }
    if (typeof event.event_date === "string" && event.event_date < todayISO()) {
      return hyroxErr("EVENT_CLOSED", 400, "這個活動已經結束。");
    }
    /*
     * H-01（2026-12-11）：活動「當日開始後」不得再收報名。
     * 原本只比 event_date < today，12/16 09:00 開場後到 23:59 仍可付款。
     * 有 start_time 才判斷；沒有開始時間的場次維持當日可報名。
     */
    if (isEventStarted(event.event_date, event.start_time)) {
      return hyroxErr("EVENT_CLOSED", 400, "這個活動已經開始，報名已截止。");
    }

    /*
     * L-02：名額在伺服器端強制。
     * 會員端的 event_registrations RLS 只讀得到自己那一列，數不到總數，
     * 所以走 SECURITY DEFINER 的 event_capacity_left()（migration-20261211）。
     * RPC 未建立（migration 未貼）時回 null = 不知道，不阻擋報名。
     */
    const { data: leftRaw, error: leftErr } = await supabase.rpc(
      "event_capacity_left",
      { p_event_id: eventId }
    );
    // 注意：RPC 回 null = 名額不限，不可用 Number(null)（會變 0 → 誤判額滿）
    if (!leftErr && leftRaw !== null && leftRaw !== undefined) {
      const left = Number(leftRaw);
      if (Number.isFinite(left) && left <= 0) {
        return hyroxErr("EVENT_FULL", 409, "這場活動名額已滿。");
      }
    }

    // 6) 免責聲明必須明確勾選（只認 boolean true，字串 "true" 不收）
    if (body.disclaimer_accepted !== true) {
      return hyroxErr("DISCLAIMER_REQUIRED", 400, "請先閱讀並同意活動免責聲明。");
    }

    /*
     * 7) 方案＋動態問卷：一次驗完必填、選項白名單、數字格式、字數上限，
     *    並由伺服器端組出 custom_answers 快照與應付金額。
     *    ⚠️ 金額完全不看 body：body 只提供 selected_tier_id 這個「選了哪一個」。
     */
    const config = resolveRegistrationConfig(
      event.registration_config,
      typeof event.fee_cents === "number" ? event.fee_cents : undefined
    );

    const submission = validateAndNormalizeSubmission(config, {
      selected_tier_id: body.selected_tier_id,
      answers: body.answers,
    });
    if (!submission.ok) return jsonValidation(submission.fields);

    /** 應付金額（分）：有啟用方案 → 該方案價；否則沿用場次 fee_cents */
    const eventFee = Number(event.fee_cents ?? 0);
    const effectiveFeeCents =
      submission.amount_cents ?? (Number.isFinite(eventFee) ? Math.max(0, Math.trunc(eventFee)) : 0);

    // 8) 實名欄位（與 /api/profile/complete 共用同一支驗證器，口徑完全一致；
    //    2026-12-17：姓名／性別／電話必填，Instagram 選填、不再收 id_last4）
    const profileInput =
      typeof body.profile === "object" && body.profile !== null && !Array.isArray(body.profile)
        ? (body.profile as Record<string, unknown>)
        : {};
    const parsedProfile = parseRealNameFields(profileInput, "required");
    if (!parsedProfile.ok) return jsonValidation(parsedProfile.fields);
    const { full_name, gender, phone, instagram } = parsedProfile.value;

    /*
     * 9) 付款截圖：
     *    · 應付金額 > 0 → 必填（形狀先在本地驗，存在性再問 Storage）
     *    · 免費方案（effectiveFeeCents === 0）→ 可以不傳；有傳就驗形狀並記錄，
     *      形狀不對或找不到物件時「忽略」而不是擋下報名（免費場次不應卡在此）。
     */
    let proofPath: string | null = null;
    if (effectiveFeeCents > 0) {
      const proof = parseProofPath(body.proof_path, user.id);
      if (!proof.ok) {
        return hyroxErr(
          "PROOF_REQUIRED",
          400,
          proof.reason === "missing"
            ? "請先上傳付款截圖。"
            : "付款截圖的路徑不正確，請重新上傳。"
        );
      }
      const proofExists = await proofObjectExists(supabase, proof.path);
      if (proofExists === false) {
        return hyroxErr("PROOF_REQUIRED", 400, "找不到你上傳的截圖，請重新上傳。");
      }
      proofPath = proof.path;
    } else if (body.proof_path != null) {
      const proof = parseProofPath(body.proof_path, user.id);
      if (proof.ok) {
        const proofExists = await proofObjectExists(supabase, proof.path);
        if (proofExists !== false) proofPath = proof.path;
      }
    }

    // 10) 重複報名先查（給友好訊息）；unique 23505 是最終防線（並發雙擊）
    const { data: existing, error: existingErr } = await supabase
      .from("event_registrations")
      .select("id")
      .eq("event_id", eventId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (existingErr) {
      return jsonDbError("POST /api/hyrox/register read existing", existingErr);
    }
    if (existing) {
      return hyroxErr("ALREADY_REGISTERED", 409, "你已經報名過這個活動。");
    }

    // ① 實名資料同步回 profiles（只改自己那一列；RLS profiles_update_own 雙重把關）
    let { error: profileErr } = await supabase
      .from("profiles")
      .update({ full_name, gender, phone, instagram })
      .eq("id", user.id);

    /*
     * migration-20261217-member-instagram.sql 未貼時 profiles.instagram 未存在 →
     * 42703 / PGRST204；退回舊欄位照更新，唔好 500。
     */
    if (profileErr && (profileErr.code === "42703" || profileErr.code === "PGRST204")) {
      ({ error: profileErr } = await supabase
        .from("profiles")
        .update({ full_name, gender, phone })
        .eq("id", user.id));
    }

    if (profileErr) {
      // 23514 = check 違反、22001 = 字串過長：DB 護欄與 API 驗證不一致才會走到
      if (profileErr.code === "23514" || profileErr.code === "22001") {
        return jsonValidation({}, "資料格式不正確，請檢查後再試。");
      }
      return jsonDbError("POST /api/hyrox/register update profile", profileErr);
    }

    /*
     * ② 寫入報名（刻意不送 payment_status：由 DB trigger 依 payment_amount_cents 決定）
     *
     * 雙寫策略：
     *   · 舊三欄：只有題目 id 剛好是 group_pref / weekly_freq / longest_run 才寫
     *   · 新三欄：selected_tier_id / selected_tier_label / custom_answers 完整快照
     * migration-20261208 未貼時新三欄不存在 → 剝掉再寫一次（降級）。
     */
    const basePayload = {
      event_id: eventId,
      user_id: user.id,
      status: "registered",
      group_pref: legacyText(submission.answers["group_pref"]),
      weekly_freq: legacyText(submission.answers["weekly_freq"]),
      longest_run: legacyText(submission.answers["longest_run"]),
      disclaimer_accepted_at: new Date().toISOString(),
      payment_proof_path: proofPath,
      // 伺服器依方案算出的金額（不是 events.fee_cents、更不是 body 送來的數字）
      payment_amount_cents: effectiveFeeCents,
    };

    const hasCustomAnswers = Object.keys(submission.answers).length > 0;
    const tierPayload = {
      selected_tier_id: submission.selected_tier_id,
      selected_tier_label: submission.selected_tier_label,
      custom_answers: hasCustomAnswers ? submission.answers : null,
    };

    const insertRow = (payload: Record<string, unknown>) =>
      supabase
        .from("event_registrations")
        .insert(payload)
        .select("id, payment_status")
        .single();

    let { data: reg, error: regErr } = await insertRow({
      ...basePayload,
      ...tierPayload,
    });

    // 新三欄不存在（migration 未貼）→ 剝掉後重寫一次，舊欄位照舊寫齊
    if (regErr && isMissingColumn(regErr)) {
      const retry = await insertRow(basePayload);
      reg = retry.data;
      regErr = retry.error;
    }

    if (regErr) {
      if (regErr.code === "23505") {
        return hyroxErr("ALREADY_REGISTERED", 409, "你已經報名過這個活動。");
      }
      // DB 護欄（migration-20261211 §2／§3）：資料庫例外翻成中文，不要 500
      if (regErr.code === "23514") {
        if (/EVENT_FULL/.test(regErr.message)) {
          return hyroxErr("EVENT_FULL", 409, "這場活動名額已滿。");
        }
        if (/EVENT_CLOSED/.test(regErr.message)) {
          return hyroxErr("EVENT_CLOSED", 400, "這個活動已經開始，報名已截止。");
        }
      }
      return jsonDbError("POST /api/hyrox/register insert", regErr);
    }

    /*
     * ③ 名單共用（2026-12-02 站主要求「走活動也要走班表」）：
     * 這個活動若有對應的班次（training_sessions.event_id = 這個活動），
     * 報名成功後同步在該班次登記一筆 training_checkins(pending)，
     * 這樣：
     *   · 教練在班表點名時看得到「從活動報名」的人
     *   · 班表容量會一併計入（不會活動收 40 人、班表又收 40 人）
     *   · 後台 event_roster_summary 可以看到 via_event / via_session
     * 失敗不擋報名：報名本身已成立，名單同步是輔助（記 log 即可）。
     */
    const { data: linkedSessions } = await supabase
      .from("training_sessions")
      .select("id")
      .eq("event_id", eventId)
      .limit(1);

    const linkedSessionId = linkedSessions?.[0]?.id;
    if (linkedSessionId) {
      const { error: linkErr } = await supabase
        .from("training_checkins")
        .upsert(
          { session_id: linkedSessionId, user_id: user.id, status: "pending" },
          { onConflict: "session_id,user_id", ignoreDuplicates: true }
        );
      if (linkErr) {
        console.warn(
          "[hyrox/register] 同步班表名單失敗（報名已成功）:",
          linkErr.message
        );
      }
    }

    // ④ 前台 HYROX 頁與會員中心重新驗證
    revalidatePath("/hyrox");
    revalidatePath("/dashboard");

    // ④ 契約：只回 id 與 payment_status（付款狀態由 trigger 決定，不在這裡猜）
    return jsonOk({
      registration: {
        id: (reg as { id: string }).id,
        payment_status: (reg as { payment_status: string }).payment_status,
      },
    });
  } catch (err) {
    return jsonDbError("POST /api/hyrox/register", err);
  }
}

/** H6：未實作的方法也要回 JSON（复刻既有路由紀律） */
export async function GET() {
  return jsonMethodNotAllowed();
}
export const PUT = GET;
export const PATCH = GET;
export const DELETE = GET;
