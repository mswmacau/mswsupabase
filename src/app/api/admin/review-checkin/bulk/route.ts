/**
 * POST /api/admin/review-checkin/bulk — 訓練簽到「批量審核」（管理員限定）
 *
 * 契約：docs/plan-20261218-bulk-review-extend.md §3.1、§3.4
 *   Body { ids: string[], approve: boolean, admin_note?: string }
 *
 * 行為：
 *   ① 守衛 authorizeModule("review", { write: true })
 *   ② 請求層驗證 11 步（與跑步批量逐字相同；任何一項失敗 → 4xx，一筆都不執行）
 *   ③ 去重（保序）後逐筆序列呼叫 reviewCheckinOne(..., { batch: true })
 *      —— 每筆獨立、不 rollback 已成功的筆；單筆失敗（含例外）繼續下一筆
 *      —— ISSUE-70（approve 且場次日期 > 今日澳門）只在該筆回 SESSION_NOT_HELD，不是整批 400
 *   ④ summary.succeeded > 0 時迴圈後 revalidate 一次（與單筆相同 4 路徑）
 *   ⑤ 一律 HTTP 200（即使全部失敗，逐筆結果見 results）
 *
 * Owner：白客（backend-engineer）
 */

import { revalidatePath } from "next/cache";
import { authorizeModule } from "@/lib/admin-guard";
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
  REVIEW_BULK_MAX_IDS,
  REVIEW_BULK_NOTE_MAX,
  REVIEW_BULK_NOTE_MIN,
  REVIEW_BULK_RAW_IDS_MAX,
  type CheckinsBulkSummary,
  type ReviewBulkItem,
} from "@/lib/review/bulk-types";
import { reviewCheckinOne } from "@/lib/review/review-checkin";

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
    if (body.ids.length > REVIEW_BULK_RAW_IDS_MAX) {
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
    if (ids.length > REVIEW_BULK_MAX_IDS) {
      return jsonValidation({ ids: "一次最多審核 50 筆。" });
    }

    /* 8. approve 必須是 boolean */
    const approve = body.approve;
    if (typeof approve !== "boolean") {
      return jsonValidation({ approve: "請指定核准或駁回。" });
    }

    /* 9–11. admin_note：型別 → 長度（Array.from 計字、不截斷）→ 駁回必填 ≥2 字 */
    let adminNote: string | null = null;
    if (body.admin_note !== undefined && body.admin_note !== null) {
      if (typeof body.admin_note !== "string") {
        return jsonValidation({ admin_note: "備註格式錯誤。" });
      }
      const trimmedNote = body.admin_note.trim();
      if (Array.from(trimmedNote).length > REVIEW_BULK_NOTE_MAX) {
        return jsonValidation({ admin_note: "備註最多 500 個字。" });
      }
      adminNote = trimmedNote === "" ? null : trimmedNote;
    }
    if (approve === false) {
      const chars = adminNote === null ? 0 : Array.from(adminNote).length;
      if (chars < REVIEW_BULK_NOTE_MIN) {
        return jsonValidation({ admin_note: "請填寫駁回原因（至少 2 個字）。" });
      }
    }

    /* 逐筆序列處理（去重後保序）：每筆獨立、不 rollback 已成功的筆 */
    const results: ReviewBulkItem[] = [];
    for (const id of ids) {
      try {
        const r = await reviewCheckinOne(
          supabase,
          actorId,
          { checkinId: id, approve, adminNote },
          { batch: true }
        );
        if (r.ok) {
          results.push({ id, ok: true, status: r.status });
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
        console.error("[review-checkin] bulk item unexpected", id, err);
        results.push({ id, ok: false, code: "INTERNAL", message: "伺服器錯誤，請稍後再試。" });
      }
    }

    const total = results.length;
    const succeeded = results.filter((r) => r.ok).length;
    const alreadyReviewed = results.filter(
      (r) => !r.ok && r.code === "ALREADY_REVIEWED"
    ).length;
    const failed = total - succeeded - alreadyReviewed;

    const summary: CheckinsBulkSummary = {
      total,
      succeeded,
      already_reviewed: alreadyReviewed,
      failed,
    };

    // 僅在有成功筆時失效快取（與單筆相同 4 路徑）
    if (succeeded > 0) {
      revalidatePath("/admin/checkins");
      revalidatePath("/admin");
      revalidatePath("/admin/schedule/roster");
      revalidatePath("/admin/schedule");
    }

    return jsonOk({ results, summary });
  } catch (err) {
    return jsonInternal("POST /api/admin/review-checkin/bulk", err);
  }
}
