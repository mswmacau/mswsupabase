/**
 * POST /api/admin/hyrox/review — 審核 HYROX 報名的付款截圖（管理員限定）
 *
 * 契約：{ registration_id, decision:'confirmed' | 'rejected', note? }
 *   · 全部經 authorizeAdmin()：未設定 400 / 未登入 401 / 非管理員 403
 *   · registration_id 非 uuid → 400 VALIDATION
 *   · decision 不合法 → 400 VALIDATION（fields.decision）
 *   · note > 500 字 → 400 VALIDATION
 *   · 不是 HYROX 場次的報名 → 404 NOT_FOUND（把這支端點限制在本模組）
 *   · 成功 → 呼叫 RPC review_event_payment（狀態機 + 同交易發分）
 *     然後 writeAuditLog(supabase, actorId, 'hyrox', decision, 摘要)
 *   · RPC 的 code 原樣回傳：ALREADY_REVIEWED → 409、NOT_FOUND → 404、
 *     INVALID_DECISION / INVALID_ARGUMENT → 400、NOT_ADMIN → 403
 *
 * 審核核心（讀取→RPC→稽核）已抽到 src/lib/hyrox/review-payment.ts，與批量端點共用；
 * 本檔只保留守衛、請求層驗證、revalidate 與 HTTP 回應（對外契約零變化）。
 *
 * 【為什麼不自己 update】
 *   review_event_payment 在**同一個交易**內改狀態並經 award_paid_event_bonus
 *   → credit_points 發分（migration-paid-events-1.sql E/F 段）。自己 update 會
 *   出現「已通過但沒發分」，而且繞過 ledger 與防重（uq_point_tx_per_ref）。
 *
 * Owner：白客（backend-engineer）
 */

import { revalidatePath, revalidateTag } from "next/cache"; import { authorizeModule } from "@/lib/admin-guard";
import { HYROX_EVENTS_TAG } from "@/lib/queries";
import {
  isUuid,
  jsonBadJson,
  jsonDbError,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonOk,
  jsonValidation,
  readJson,
} from "@/lib/api";
import { hyroxErr } from "@/app/api/hyrox/_shared/contract";
import { PAYMENT_RPC_OUTCOME, reviewHyroxPaymentOne } from "@/lib/hyrox/review-payment";

/** note 的長度上限（與 DB check 的 admin_note ≤ 500 對齊） */
const NOTE_MAX = 500;

export async function POST(request: Request) {
  try {
    const auth = await authorizeModule("review", { write: true });
    if (!auth.ok) return auth.res;
    const { supabase, actorId } = auth;

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    const registrationId =
      typeof body.registration_id === "string" ? body.registration_id.trim() : "";
    if (!registrationId) return jsonValidation({ registration_id: "缺少報名編號。" });
    if (!isUuid(registrationId)) {
      return jsonValidation({ registration_id: "編號格式錯誤。" });
    }

    const decision = typeof body.decision === "string" ? body.decision.trim() : "";
    if (decision !== "confirmed" && decision !== "rejected") {
      return jsonValidation({ decision: "審核結果只能是 confirmed 或 rejected。" });
    }

    let note: string | null = null;
    if (body.note !== undefined && body.note !== null) {
      if (typeof body.note !== "string") {
        return jsonValidation({ note: "備註格式錯誤。" });
      }
      const trimmed = body.note.trim();
      if (Array.from(trimmed).length > NOTE_MAX) {
        return jsonValidation({ note: `備註最多 ${NOTE_MAX} 個字。` });
      }
      note = trimmed === "" ? null : trimmed;
    }

    // series 檢查＋RPC＋稽核（單筆模式：audit 摘要不加「批次」前綴）
    const res = await reviewHyroxPaymentOne(
      supabase,
      actorId,
      { registrationId, decision, note },
      { batch: false }
    );

    if (!res.ok) {
      if (res.code === "INTERNAL") {
        return jsonInternal("POST /api/admin/hyrox/review", res.cause);
      }
      const outcome = PAYMENT_RPC_OUTCOME[res.code];
      if (!outcome) {
        return jsonInternal("POST /api/admin/hyrox/review unexpected", { code: res.code });
      }
      return hyroxErr(outcome.code, outcome.status, outcome.message, {
        payload: res.status ? { payment_status: res.status } : undefined,
      });
    }

    // 前台狀態與後台名單／統計都會變
    revalidatePath("/hyrox");
    revalidatePath("/dashboard");
    revalidatePath("/admin/hyrox");
    revalidateTag(HYROX_EVENTS_TAG, { expire: 60 });

    return jsonOk({
      registration: { id: res.id, payment_status: res.status },
      // RPC 內部的發分結果（skipped / points / reason），給後台顯示「已發 30 分」
      award: res.award,
    });
  } catch (err) {
    return jsonDbError("POST /api/admin/hyrox/review", err);
  }
}

/** H6：未實作的方法也要回 JSON */
export async function GET() {
  return jsonMethodNotAllowed();
}
export const PUT = GET;
export const PATCH = GET;
export const DELETE = GET;
