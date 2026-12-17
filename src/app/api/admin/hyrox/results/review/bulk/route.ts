/**
 * POST /api/admin/hyrox/results/review/bulk — HYROX 完賽成績「批量審核」（管理員限定）
 *
 * 契約：docs/plan-20261217-bulk-review.md §3.1、§3.3
 *   Body { ids: string[], action: "approve" | "reject", admin_note?: string }
 *
 * 行為：
 *   ① 守衛 authorizeModule("review", { write: true })
 *   ② 請求層驗證（順序固定；任何一項失敗 → 4xx，一筆都不執行）
 *      —— 長度用 Array.from 計字、不靜默截斷（單筆 route 的 slice(0,500) 維持原樣）
 *   ③ 去重（保序）後逐筆序列呼叫 reviewHyroxResultOne(..., { batch: true })
 *      —— 每筆獨立 commit、不 rollback 已成功的筆；單筆失敗繼續下一筆
 *      —— 遇到 SCHEMA_OUTDATED（表／欄未建）立即中止，整支回 400 SCHEMA_OUTDATED、不 revalidate
 *   ④ summary.succeeded > 0 時迴圈後 revalidate 一次（與單筆相同）
 *   ⑤ 其餘一律 HTTP 200（即使全部失敗，逐筆結果見 results）
 *
 * v1 完賽成績核可不加分（無 award／points_awarded）。
 * Owner：白客（backend-engineer）
 */

import { revalidatePath, revalidateTag } from "next/cache";
import { authorizeModule } from "@/lib/admin-guard";
import { HYROX_RESULTS_TAG } from "@/lib/queries";
import {
  isUuid,
  jsonErr,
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
  type ResultsBulkSummary,
} from "@/lib/hyrox/bulk-types";
import { reviewHyroxResultOne, type ResultAction } from "@/lib/hyrox/review-result";

/** 與單筆 route 相同的降級回應（migration 未跑） */
function schemaOutdated() {
  return jsonErr("完賽排行榜尚未開放，請稍後再試。", "SCHEMA_OUTDATED", 400);
}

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

    /* 2. JSON body（與成績單筆一致：無 fields） */
    const body = await readJson(request);
    if (!body) return jsonValidation({}, "資料格式錯誤。");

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

    /* 8. action */
    const action = typeof body.action === "string" ? body.action.trim() : "";
    if (action !== "approve" && action !== "reject") {
      return jsonValidation({ action: "action 只接受 approve／reject。" });
    }

    /* 9–11. admin_note：型別 → 長度（Array.from 計字、不截斷）→ reject 必填 ≥2 字 */
    let adminNote: string | null = null;
    if (body.admin_note !== undefined && body.admin_note !== null) {
      if (typeof body.admin_note !== "string") {
        return jsonValidation({ admin_note: "拒絕原因格式錯誤。" });
      }
      const trimmedNote = body.admin_note.trim();
      if (Array.from(trimmedNote).length > BULK_NOTE_MAX) {
        return jsonValidation({ admin_note: "拒絕原因最多 500 個字。" });
      }
      adminNote = trimmedNote === "" ? null : trimmedNote;
    }
    if (action === "reject") {
      const chars = adminNote === null ? 0 : Array.from(adminNote).length;
      if (chars < BULK_NOTE_MIN) {
        return jsonValidation({ admin_note: "請填寫拒絕原因（至少 2 個字）。" });
      }
    }

    /* 逐筆序列處理：每筆獨立、不 rollback 已成功的筆 */
    const results: BulkItemResult[] = [];
    let aborted = false;
    for (const id of ids) {
      const r = await reviewHyroxResultOne(
        supabase,
        actorId,
        { id, action: action as ResultAction, adminNote },
        { batch: true }
      );
      if (r.ok) {
        results.push({ id, ok: true, status: r.status });
      } else if (r.code === "SCHEMA_OUTDATED") {
        // 表／欄未建：整支端點回退為 400 SCHEMA_OUTDATED（此前已成功的筆不 rollback、不 revalidate）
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
    }
    if (aborted) return schemaOutdated();

    const total = results.length;
    const succeeded = results.filter((r) => r.ok).length;
    const alreadyReviewed = results.filter(
      (r) => !r.ok && r.code === "ALREADY_REVIEWED"
    ).length;
    const failed = total - succeeded - alreadyReviewed;

    const summary: ResultsBulkSummary = {
      total,
      succeeded,
      already_reviewed: alreadyReviewed,
      failed,
    };

    // 公開榜（tag）與三個頁面路徑（與單筆相同；只有成功項目才失效快取）
    if (succeeded > 0) {
      revalidateTag(HYROX_RESULTS_TAG, { expire: 0 });
      revalidatePath("/hyrox/results");
      revalidatePath("/admin/hyrox-divisions");
      revalidatePath("/dashboard");
      revalidatePath("/admin/review");
    }

    return jsonOk({ results, summary });
  } catch (err) {
    return jsonInternal("POST /api/admin/hyrox/results/review/bulk", err);
  }
}
