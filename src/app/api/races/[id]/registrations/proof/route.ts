/**
 * POST /api/races/[id]/registrations/proof — 上載付款截圖（會員端）
 *
 * 契約：multipart/form-data，欄位名 file
 *   · 未登入 → 401；id 非 uuid → 400
 *   · 非 multipart → 400
 *   · 不是圖片（含 .exe 改副檔名）→ 400（看檔頭魔術數字，不看檔名）
 *   · 超過 5MB → 413
 *   · 賽事不存在／不是賽事 → 404；賽事已截止 → 409
 *   · 沒有報名 → 404；報名已取消 → 409
 *   · 付款已審核通過（approved）→ 409
 *   · 成功 → 200 { ok:true, path, payment_status }
 *
 * 【為什麼回 path 不回 signed URL】
 * 前台只需要知道「已上載成功」，截圖要看由後台用 1 小時 signed URL 簽
 * （src/app/api/admin/races/[id]/registrations/route.ts）。私有桶的檔案不該
 * 在會員端被換成可分享的網址。
 *
 * 【路徑為什麼不是 races/{eventId}/{userId}/{ts}.{ext}】
 * run-screenshots 的 insert 政策 runshots_insert_own（supabase/schema.sql:866-872）
 * 是 (storage.foldername(name))[1] = auth.uid()::text —— 第一層資料夾必須是自己的
 * uid。原本設計的第一層是 races，會被 RLS 直接擋成 42501；本站沒有 service_role
 * key 可繞過，也不該為此另建 bucket。所以改成
 *     {userId}/races/{eventId}/{timestamp}.{ext}
 * 語意不變（本人／本場／不覆寫），而且 client 完全不能指定路徑。
 * 詳見 src/app/api/races/_shared.ts 的 buildProofPath()。
 *
 * 【payment_status 的真相】
 * race_registrations_guard 觸發器會把非管理員寫的 payment_status 還原成原值，
 * 所以「上載證明 → 變 pending」只有在原本就是 pending 時成立（付費賽事）。
 * 免費賽事（not_required）上載後仍是 not_required，本端點照實回傳資料庫的值，
 * 不假裝成功。
 *
 * 【保留期（migration-20261219-storage-retention.sql）】
 *   · payment_status = approved 一律 409（見上契約），且擋在讀 multipart／上載之前：
 *     新圖寫入後 payment_reviewed_at 仍是舊的審核時間 → 下一次 cron 即刻清走
 *     （存活不足 1 天），也與 HYROX 端 submit_event_payment_proof 的行為不一致。
 *   · 其餘（pending／not_required／rejected）重傳時一併把 payment_reviewed_at 與
 *     proof_purged_at 清成 null：新圖＝推翻上次審核決定，保留期時鐘由這次重傳重新
 *     起算；而 proof_purged_at 非 null 的列永遠選不進 cron 的
 *     .is("proof_purged_at", null) 條件 → 新圖變孤兒物件，後台也仍顯示已過保留期清除。
 *   · 兩欄係較後期才加：未跑 migration 的環境寫入會回 42703（undefined_column）或
 *     PGRST204（schema cache 找不到欄位）→ 退回舊 patch 重送一次，照常 200。
 *     刻意不用 hasColumn 探測：src/lib/schema-probe.ts 走 anon client，對
 *     race_registrations 無 SELECT 權限（42501），永遠只會回 false。
 *   · 舊截圖物件：DB 寫回成功後盡力刪（best-effort）——只刪「舊路徑非空、≠ 新路徑、
 *     且前綴是 {user.id}/races/{eventId}/、不含 ..」的物件（storage 政策 runshots_delete_own
 *     限本人第一層資料夾）。刪舊失敗只 warn，照常回 200（新圖已入 DB，不回滾）。
 *
 * 【安全】
 *   · 路徑由伺服器用 user.id 組，client 傳什麼路徑都不理。
 *   · 只更新自己的那一筆（event_id + user_id 雙條件）。
 *   · 錯誤訊息不含 bucket 名、物件路徑、Storage 原文。
 *
 * Owner：白客（backend-engineer）
 */

import {
  isUuid,
  jsonErr,
  jsonConflict,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonNotFound,
  jsonOk,
  jsonValidation,
} from "@/lib/api";
import { dbFail } from "@/app/api/admin/races/_shared";
import {
  CANCELLED_EDIT_MSG,
  PROOF_BAD_TYPE_MSG,
  PROOF_BUCKET,
  PROOF_EXT,
  PROOF_MAX_BYTES,
  PROOF_MIME,
  PROOF_TOO_LARGE_MSG,
  RACE_NOT_FOUND_MSG,
  REGISTRATION_NOT_FOUND_MSG,
  acceptingError,
  buildProofPath,
  loadMemberRace,
  proofUploadFailed,
  requireMember,
  sniffImageMime,
} from "@/app/api/races/_shared";

type Ctx = { params: Promise<{ id: string }> };

/** 早退：請求本體超過這個量（含 multipart 邊界餘裕）就直接 413，不必先吃完 */
const EARLY_LIMIT_BYTES = PROOF_MAX_BYTES + 512 * 1024;

/** 付款已審核通過（approved）後不可再更換付款證明；訊息不含 bucket 名或物件路徑 */
const PROOF_APPROVED_LOCK_MSG =
  "付款已審核通過，不可再更換付款證明；如需更正請聯絡管理員。";

function pgCode(error: unknown): string {
  if (typeof error !== "object" || error === null) return "";
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : "";
}

/** 欄位不存在（migration-20261219-storage-retention.sql 未跑）：42703／PGRST204 */
function isMissingColumn(error: unknown): boolean {
  const code = pgCode(error);
  return code === "42703" || code === "PGRST204";
}

export function GET() {
  return jsonMethodNotAllowed();
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireMember();
    if (!auth.ok) return auth.res;
    const { supabase, user } = auth.ctx;

    const { id } = await ctx.params;
    // 正規化為小寫 UUID：避免手寫大寫 UUID 時 buildProofPath 前綴與 Postgres lower(event_id) 不一致觸發 409（P3-4）
    const eventId = (id ?? "").trim().toLowerCase();
    if (!isUuid(eventId)) return jsonValidation({ id: "賽事編號格式錯誤。" });

    /* --- Content-Type 必須是 multipart/form-data --- */
    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("multipart/form-data")) {
      return jsonValidation({}, "請以 multipart/form-data 上載圖片（欄位名稱 file）。");
    }

    const declaredLength = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(declaredLength) && declaredLength > EARLY_LIMIT_BYTES) {
      return jsonErr(PROOF_TOO_LARGE_MSG, "VALIDATION", 413);
    }

    /* --- 賽事守門 --- */
    const { row: race, error: raceErr } = await loadMemberRace(supabase, eventId);
    if (raceErr) return dbFail("POST /api/races/[id]/registrations/proof race", raceErr);
    if (!race) return jsonNotFound(RACE_NOT_FOUND_MSG);

    const blocked = acceptingError(race);
    if (blocked) {
      return jsonConflict(`報名已截止，無法上載付款證明（${blocked}）請聯絡教練。`);
    }

    /* --- 必須先有報名（且不是已取消） --- */
    const { data: currentRow, error: curErr } = await supabase
      .from("race_registrations")
      .select("id,status,payment_status,payment_proof_path")
      .eq("event_id", eventId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (curErr) return dbFail("POST /api/races/[id]/registrations/proof read", curErr);
    if (!currentRow) return jsonNotFound(REGISTRATION_NOT_FOUND_MSG);

    const current = currentRow as {
      id: string;
      status: string;
      payment_status: string;
      payment_proof_path?: string | null;
    };
    if (current.status === "cancelled") return jsonConflict(CANCELLED_EDIT_MSG);

    /* 已審核通過（approved）不可再換圖：必須在讀 multipart／上載之前擋，
     * 否則新圖寫入後 payment_reviewed_at 仍是舊的審核時間，下次 cron 即刻清走。 */
    if (current.payment_status === "approved") {
      return jsonConflict(PROOF_APPROVED_LOCK_MSG);
    }

    /* --- 取檔案 --- */
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return jsonValidation({ file: "表單格式錯誤，請重新選擇檔案。" });
    }

    const file = form.get("file");
    if (
      typeof file !== "object" ||
      file === null ||
      typeof (file as Blob).arrayBuffer !== "function"
    ) {
      return jsonValidation({ file: "請選擇要上載的付款截圖。" });
    }
    const blob = file as File;

    if (blob.size <= 0) return jsonValidation({ file: "檔案是空的，請重新選擇。" });
    if (blob.size > PROOF_MAX_BYTES) {
      return jsonErr(PROOF_TOO_LARGE_MSG, "VALIDATION", 413);
    }

    const buffer = await blob.arrayBuffer();
    const sniffed = sniffImageMime(new Uint8Array(buffer.slice(0, 16)));
    if (!sniffed || !(PROOF_MIME as readonly string[]).includes(sniffed)) {
      return jsonValidation({ file: PROOF_BAD_TYPE_MSG });
    }

    const ext = PROOF_EXT[sniffed];
    const path = buildProofPath(user.id, eventId, ext);

    /* --- 上載到私有桶 --- */
    const { error: upErr } = await supabase.storage
      .from(PROOF_BUCKET)
      .upload(path, buffer, {
        upsert: false,
        cacheControl: "31536000",
        contentType: sniffed,
      });

    if (upErr) {
      const status = Number((upErr as { statusCode?: unknown }).statusCode ?? 0);
      const message = String((upErr as { message?: unknown }).message ?? "");
      console.error("[api] races proof upload failed:", status, message);
      if (status === 403 || /row-level security|permission/i.test(message)) {
        return jsonErr("沒有上載權限，請重新登入後再試。", "FORBIDDEN", 403);
      }
      return proofUploadFailed();
    }

    /* --- 寫回自己的 registration ---
     * status 一起送 'submitted'：RLS 的 with check 只允許 submitted／cancelled，
     * 已 confirmed 的列若只改截圖路徑會被政策擋掉（42501）。
     * payment_status 送 pending 是「意圖」，實際值以觸發器還原後的結果為準。
     *
     * 保留期兩欄（見檔頭【保留期】）一併清成 null：
     *   · payment_reviewed_at：重傳新圖＝推翻上次審核決定，時鐘重新起算；
     *   · proof_purged_at：否則該列永遠選不進 cron 的 .is("proof_purged_at", null)。
     * 降級時（42703／PGRST204）退回不含這兩欄的 basePatch 重送，不要 mutate 同一物件。 */
    const basePatch: Record<string, unknown> = {
      payment_proof_path: path,
      payment_status: "pending",
    };
    if (current.status !== "submitted") basePatch.status = "submitted";

    const retentionPatch: Record<string, unknown> = {
      ...basePatch,
      payment_reviewed_at: null,
      proof_purged_at: null,
    };

    const writePatch = (payload: Record<string, unknown>) =>
      supabase
        .from("race_registrations")
        .update(payload)
        .eq("id", current.id)
        .eq("user_id", user.id)
        .select("payment_status")
        .maybeSingle();

    let { data: updated, error: updErr } = await writePatch(retentionPatch);

    /* migration-20261219-storage-retention.sql 未跑：兩欄不存在 → 退回舊 patch 重送一次。
     * 降級成功照常 200（截圖已上載），兩次都失敗才走下面的 rollback ＋錯誤回應。 */
    if (updErr && isMissingColumn(updErr)) {
      const legacy = await writePatch(basePatch);
      updated = legacy.data;
      updErr = legacy.error;
    }

    if (updErr || !updated) {
      // 檔案已上載但 DB 沒記到：把檔案刪掉，不留下孤兒物件
      const { error: rmErr } = await supabase.storage.from(PROOF_BUCKET).remove([path]);
      if (rmErr) console.warn("[api] races proof rollback remove failed:", rmErr.message);

      if (pgCode(updErr) === "42501" || !updated) {
        return jsonConflict("報名狀態已變更，無法上載付款證明，請重新整理後再試。");
      }
      return dbFail("POST /api/races/[id]/registrations/proof update", updErr);
    }

    /* --- 盡力而為：刪掉被換走的舊截圖物件 ---
     * 只在 DB 已寫回成功之後做；舊路徑必須非空、與新路徑不同，且通過歸屬檢查
     * （前綴 {user.id}/races/{eventId}/ 且不含 ..）才刪——避免刪到 site-assets
     * 或別人目錄。刪除走會員自己的 session，storage 政策 runshots_delete_own
     * （schema.sql:961-967）限第一層資料夾為 auth.uid()。刪舊失敗只 warn，不回滾。 */
    const oldPath =
      typeof current.payment_proof_path === "string" ? current.payment_proof_path : "";
    if (oldPath && oldPath !== path) {
      const ownPrefix = `${user.id}/races/${eventId}/`;
      if (oldPath.startsWith(ownPrefix) && !oldPath.includes("..")) {
        const { error: oldRmErr } = await supabase.storage
          .from(PROOF_BUCKET)
          .remove([oldPath]);
        if (oldRmErr) {
          console.warn("[api] races proof old object cleanup failed:", oldRmErr.message);
        }
      } else {
        console.warn("[api] races proof old object cleanup skipped: path not owned");
      }
    }

    const paymentStatus = String(
      (updated as { payment_status?: string }).payment_status ?? current.payment_status
    );

    return jsonOk({ path, payment_status: paymentStatus });
  } catch (err) {
    return jsonInternal("POST /api/races/[id]/registrations/proof", err);
  }
}

export function PATCH() {
  return jsonMethodNotAllowed();
}

export function DELETE() {
  return jsonMethodNotAllowed();
}
