/**
 * POST /api/admin/hyrox/review/bulk — HYROX 報名付款「批量審核」（管理員限定）
 *
 * 契約：docs/plan-20261217-bulk-review.md §3.1、§3.2
 *   Body { ids: string[], decision: "confirmed" | "rejected", note?: string }
 *
 * 行為：
 *   ① 守衛 authorizeModule("review", { write: true })
 *   ② 請求層驗證（順序固定；任何一項失敗 → 4xx，一筆都不執行）
 *   ③ 去重（保序）後逐筆序列呼叫 reviewHyroxPaymentOne(..., { batch: true })
 *      —— 每筆獨立 commit、不 rollback 已成功的筆；單筆失敗繼續下一筆
 *   ④ summary.succeeded > 0 時迴圈後 revalidate 一次（與單筆相同）
 *   ⑤ 一律 HTTP 200（即使全部失敗，逐筆結果見 results）
 *
 * 逐筆錯誤碼／文案完全沿用單筆 PAYMENT_RPC_OUTCOME。
 * Owner：白客（backend-engineer）
 */

import { revalidatePath, revalidateTag } from "next/cache";
import { authorizeModule } from "@/lib/admin-guard";
import { HYROX_EVENTS_TAG } from "@/lib/queries";
import {
  isUuid,
  jsonBadJson,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonOk,
  jsonValidation,
  readJson,
} from "@/lib/api";
import {
  BULK_MAX_IDS,
  BULK_NOTE_MAX,
  BULK_NOTE_MIN,
  BULK_RAW_IDS_MAX,
  type BulkItemResult,
  type PaymentBulkSummary,
} from "@/lib/hyrox/bulk-types";
import { reviewHyroxPaymentOne, type PaymentDecision } from "@/lib/hyrox/review-payment";

export async function GET() {
  return jsonMethodNotAllowed();
}
export const PUT = GET;
export const PATCH = GET;
export const DELETE = GET;

export async function POST(request: Request) {
  try {
    /* 1. 守衛 */
    const auth = await authorizeModule("review", { write: true });
    if (!auth.ok) return auth.res;
    const { supabase, actorId } = auth;

    /* 2. JSON body */
    const body = await readJson(request);
    if (!body) return jsonBadJson();

    /* 3. ids 必須是陣列 */
    if (!Array.isArray(body.ids)) {
      return jsonValidation({ ids: "請提供要審核的項目。" });
    }

    /* 4. 原始長度上限（去重前） */
    if (body.ids.length > BULK_RAW_IDS_MAX) {
      return jsonValidation({ ids: "一次最多審核 50 筆。" });
    }

    /* 5. 每個元素必須是字串且 trim 後為合法 uuid；同時去重（保留首次出現順序） */
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const raw of body.ids) {
      if (typeof raw !== "string") {
        return jsonValidation({ ids: "編號格式錯誤。" });
      }
      const trimmed = raw.trim();
      if (!isUuid(trimmed)) {
        return jsonValidation({ ids: "編號格式錯誤。" });
      }
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        ids.push(trimmed);
      }
    }

    /* 6. 去重後不可為空 */
    if (ids.length === 0) {
      return jsonValidation({ ids: "請選擇要審核的項目。" });
    }

    /* 7. 去重後長度上限 */
    if (ids.length > BULK_MAX_IDS) {
      return jsonValidation({ ids: "一次最多審核 50 筆。" });
    }

    /* 8. decision */
    const decision = typeof body.decision === "string" ? body.decision.trim() : "";
    if (decision !== "confirmed" && decision !== "rejected") {
      return jsonValidation({ decision: "審核結果只能是 confirmed 或 rejected。" });
    }

    /* 9–11. note：型別 → 長度（Array.from 計字、不截斷）→ rejected 必填 ≥2 字 */
    let note: string | null = null;
    if (body.note !== undefined && body.note !== null) {
      if (typeof body.note !== "string") {
        return jsonValidation({ note: "備註格式錯誤。" });
      }
      const trimmedNote = body.note.trim();
      if (Array.from(trimmedNote).length > BULK_NOTE_MAX) {
        return jsonValidation({ note: "備註最多 500 個字。" });
      }
      note = trimmedNote === "" ? null : trimmedNote;
    }
    if (decision === "rejected") {
      const chars = note === null ? 0 : Array.from(note).length;
      if (chars < BULK_NOTE_MIN) {
        return jsonValidation({ note: "請填寫拒絕原因（至少 2 個字）。" });
      }
    }

    /* 逐筆序列處理：每筆獨立、不 rollback 已成功的筆 */
    const results: BulkItemResult[] = [];
    for (const id of ids) {
      const r = await reviewHyroxPaymentOne(
        supabase,
        actorId,
        { registrationId: id, decision: decision as PaymentDecision, note },
        { batch: true }
      );
      if (r.ok) {
        results.push({ id, ok: true, status: r.status, award: r.award });
      } else {
        results.push({
          id,
          ok: false,
          code: r.code,
          message: r.message,
          ...(r.status ? { status: r.status } : {}),
        });
      }
    }

    const total = results.length;
    const succeeded = results.filter((r) => r.ok).length;
    const alreadyReviewed = results.filter(
      (r) => !r.ok && r.code === "ALREADY_REVIEWED"
    ).length;
    const failed = total - succeeded - alreadyReviewed;
    const pointsAwarded = results.reduce((sum, r) => {
      if (!r.ok) return sum;
      const points = r.award?.points;
      return sum + (typeof points === "number" && points > 0 ? points : 0);
    }, 0);

    const summary: PaymentBulkSummary = {
      total,
      succeeded,
      already_reviewed: alreadyReviewed,
      failed,
      points_awarded: pointsAwarded,
    };

    // 前台狀態與後台名單／統計都會變（只有在有成功項目時才失效快取）
    if (succeeded > 0) {
      revalidatePath("/hyrox");
      revalidatePath("/dashboard");
      revalidatePath("/admin/hyrox");
      revalidateTag(HYROX_EVENTS_TAG, { expire: 60 });
    }

    return jsonOk({ results, summary });
  } catch (err) {
    return jsonInternal("POST /api/admin/hyrox/review/bulk", err);
  }
}
