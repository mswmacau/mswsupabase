/**
 * POST /api/admin/redemptions/review/bulk — 兌換申請「批量審批」（管理員限定）
 *
 * 契約：docs/plan-20261218-bulk-review-extend.md §3.1、§3.5
 *   Body { ids: string[], decision: "approved" | "rejected" }（無 admin_note；RPC 不支援）
 *
 * 行為：
 *   ① 守衛 authorizeModule("commerce", { write: true })（與單筆 POST 一致）
 *   ② 請求層驗證（任何一項失敗 → 4xx，一筆都不執行）
 *   ③ 去重（保序）後逐筆序列呼叫 reviewRedemptionOne(..., { batch: true })
 *      —— 每筆獨立、不 rollback 已成功的筆；單筆失敗（含例外）繼續下一筆
 *      —— 任一筆回 SCHEMA_OUTDATED（RPC PGRST202，功能未部署）→ 立即中止，整支 503 SCHEMA_OUTDATED
 *   ④ succeeded > 0：寫一筆批次摘要 audit（RPC 已逐筆寫自己的 audit）＋ revalidate 3 路徑
 *   ⑤ 其餘一律 HTTP 200（即使全部失敗，逐筆結果見 results）
 *
 * Owner：白客（backend-engineer）
 */

import { revalidatePath } from "next/cache";
import { authorizeModule } from "@/lib/admin-guard";
import { writeAuditLog } from "@/lib/audit";
import {
  isUuid,
  jsonBadJson,
  jsonErr,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonOk,
  jsonValidation,
  readJson,
} from "@/lib/api";
import {
  REVIEW_BULK_MAX_IDS,
  REVIEW_BULK_RAW_IDS_MAX,
  type RedemptionsBulkSummary,
  type ReviewBulkItem,
} from "@/lib/review/bulk-types";
import { reviewRedemptionOne, type RedemptionDecision } from "@/lib/review/review-redemption";

export async function GET() {
  return jsonMethodNotAllowed();
}
export const PUT = GET;
export const PATCH = GET;
export const DELETE = GET;

export async function POST(request: Request) {
  try {
    /* 1. 守衛（commerce 寫入，與單筆 POST 一致） */
    const auth = await authorizeModule("commerce", { write: true });
    if (!auth.ok) return auth.res;
    const { supabase, actorId } = auth;

    /* 2. JSON body */
    const body = await readJson(request);
    if (!body) return jsonBadJson();

    /* 3–7. ids 規則同跑步／簽到批量（逐字相同） */
    if (!Array.isArray(body.ids)) {
      return jsonValidation({ ids: "請提供要審核的項目。" });
    }
    if (body.ids.length > REVIEW_BULK_RAW_IDS_MAX) {
      return jsonValidation({ ids: "一次最多審核 50 筆。" });
    }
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
    if (ids.length === 0) {
      return jsonValidation({ ids: "請選擇要審核的項目。" });
    }
    if (ids.length > REVIEW_BULK_MAX_IDS) {
      return jsonValidation({ ids: "一次最多審核 50 筆。" });
    }

    /* 8. decision（trim）只收 approved / rejected（與單筆一致） */
    const decisionRaw = typeof body.decision === "string" ? body.decision.trim() : "";
    if (decisionRaw !== "approved" && decisionRaw !== "rejected") {
      return jsonValidation({ decision: "只接受批准或拒絕。" });
    }
    const decision: RedemptionDecision = decisionRaw;

    /* 逐筆序列處理（去重後保序）：每筆獨立、不 rollback 已成功的筆 */
    const results: ReviewBulkItem[] = [];
    // points_refunded：只計「成功拒絕」的筆（該筆成功回傳的 pointsSpent）；不進逐筆回應
    let pointsRefunded = 0;
    let aborted = false;
    for (const id of ids) {
      try {
        const r = await reviewRedemptionOne(
          supabase,
          actorId,
          { id, decision },
          { batch: true }
        );
        if (r.ok) {
          results.push({ id, ok: true, status: r.status });
          if (r.status === "cancelled") pointsRefunded += r.pointsSpent;
        } else if (r.code === "SCHEMA_OUTDATED") {
          // RPC 未部署：整支 503（與單筆 status／文案相同；不 revalidate、不寫批次摘要）
          aborted = true;
          break;
        } else {
          results.push({
            id,
            ok: false,
            code: r.code,
            message: r.message,
            ...(r.status ? { status: r.status } : {}),
          });
        }
      } catch (err) {
        // helper 未預期例外不得炸整批：該筆回 INTERNAL，其餘照常
        console.error("[review-redemption] bulk item unexpected", id, err);
        results.push({ id, ok: false, code: "INTERNAL", message: "伺服器錯誤，請稍後再試。" });
      }
    }
    if (aborted) {
      return jsonErr("兌換審批功能暫未部署。", "SCHEMA_OUTDATED", 503);
    }

    const total = results.length;
    const succeeded = results.filter((r) => r.ok).length;
    const alreadyReviewed = results.filter(
      (r) => !r.ok && r.code === "ALREADY_REVIEWED"
    ).length;
    const failed = total - succeeded - alreadyReviewed;
    const approved = results.filter((r) => r.ok && r.status === "pending").length;
    const rejected = results.filter((r) => r.ok && r.status === "cancelled").length;

    const summary: RedemptionsBulkSummary = {
      total,
      succeeded,
      already_reviewed: alreadyReviewed,
      failed,
      approved,
      rejected,
      points_refunded: pointsRefunded,
    };

    if (succeeded > 0) {
      // RPC 已逐筆寫 audit（無批次前綴）；route 額外寫一筆批次摘要
      await writeAuditLog(
        supabase,
        actorId,
        "redemptions",
        "review",
        `批量審批兌換 ${total} 筆：批准 ${approved} 筆、拒絕 ${rejected} 筆、已處理略過 ${alreadyReviewed} 筆、失敗 ${failed} 筆`
      );

      // 與單筆 review 分支相同 3 路徑
      revalidatePath("/admin/redemptions");
      revalidatePath("/admin");
      revalidatePath("/dashboard");
    }

    return jsonOk({ results, summary });
  } catch (err) {
    return jsonInternal("POST /api/admin/redemptions/review/bulk", err);
  }
}
