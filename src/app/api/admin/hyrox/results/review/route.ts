/**
 * POST /api/admin/hyrox/results/review — 完賽成績核可／拒絕（管理員限定）
 *
 * 契約：docs/HYROX完賽排行榜與數據整合-方案-20261122.md §1.5-④（定稿）
 *       Body { "id": "<uuid>", "action": "approve" | "reject",
 *              "admin_note": "…"（reject 必填） }
 *
 * 行為：
 *   ① 讀出該筆提交（含提交者姓名／類別／成績，給稽核摘要用）
 *   ② update status / admin_note / reviewed_by / reviewed_at
 *   ③ writeAuditLog(module='hyrox_results')：核可摘要照契約格式
 *      「核可 {display_name} {division_label} {finish_label}（{race_name}）」
 *   ④ revalidatePath('/hyrox/results')、revalidatePath('/admin/review')、
 *      revalidateTag('hyrox-results')（公開榜快取，方案 §1.5-⑤ 指定）
 *
 * 審核核心（①②③）已抽到 src/lib/hyrox/review-result.ts，與批量端點共用；
 * 本檔只保留守衛、請求層驗證（含單筆的 slice(0,500) 靜默截斷）、revalidate 與 HTTP 回應。
 * 唯一可観測差異：update 加 `.select("id")` 後，若讀取後、update 前被另一位管理員搶先
 * 審完（0 列），由原本回 200 改回 409 CONFLICT「這筆提交已經審核過了。」（與非 pending 分支相同）。
 *
 * v1 沒有任何積分邏輯（方案 §1.2「不加分」）；擴充位：approve 分支未來
 * 加 points 即可，契約不變。
 *
 * 降級（§1.5-⑥）：migration 未跑 → 400 SCHEMA_OUTDATED。
 *
 * Owner：白客（backend-engineer）
 */

import { revalidatePath, revalidateTag } from "next/cache";
import { authorizeModule } from "@/lib/admin-guard";
import { HYROX_RESULTS_TAG } from "@/lib/queries";
import {
  isUuid,
  jsonConflict,
  jsonErr,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonNotFound,
  jsonOk,
  jsonValidation,
  readJson,
} from "@/lib/api";
import { reviewHyroxResultOne } from "@/lib/hyrox/review-result";

/** 拒絕原因上限（與 DB 的 hyrox_results_admin_note_len 同口徑） */
const ADMIN_NOTE_MAX = 500;

const ACTIONS = ["approve", "reject"] as const;

export async function GET() {
  return jsonMethodNotAllowed();
}
export const PUT = GET;
export const PATCH = GET;
export const DELETE = GET;

export async function POST(request: Request) {
  try {
    // 歸 review 模組（不是 events）：三支都只服務 /admin/review 的「HYROX 成績」分頁，
    // 與 hyrox/review 屬同一審核工作流；歸 events 會讓「UI 在 review、守衛在 events」脫節。
    const auth = await authorizeModule("review", { write: true });
    if (!auth.ok) return auth.res;
    const { supabase, actorId } = auth;

    const body = await readJson(request);
    if (!body) return jsonValidation({}, "資料格式錯誤。");

    /* --- id --- */
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) return jsonValidation({}, "缺少提交編號。");
    if (!isUuid(id)) return jsonValidation({ id: "編號格式錯誤。" });

    /* --- action --- */
    const action = typeof body.action === "string" ? body.action.trim() : "";
    if (!(ACTIONS as readonly string[]).includes(action)) {
      return jsonValidation({ action: "action 只接受 approve／reject。" });
    }

    /* --- admin_note：reject 必填（契約 ④）；approve 選填 --- */
    // 單筆維持原樣：先靜默截斷到 500 再驗（批量端點不截斷，改以 Array.from 計字回 400）
    const adminNote =
      typeof body.admin_note === "string" ? body.admin_note.trim().slice(0, ADMIN_NOTE_MAX) : "";
    // 前端要求 ≥2 字；後端必須同口徑，否則「1 字」能繞過前端直接打到 API
    if (action === "reject" && adminNote.length < 2) {
      return jsonValidation({ admin_note: "請填寫拒絕原因（至少 2 個字）。" });
    }

    // 讀取→狀態檢查→update→稽核（單筆模式：audit 摘要不加「批次」前綴）
    const res = await reviewHyroxResultOne(
      supabase,
      actorId,
      { id, action: action as "approve" | "reject", adminNote: adminNote === "" ? null : adminNote },
      { batch: false }
    );

    if (!res.ok) {
      switch (res.code) {
        case "NOT_FOUND":
          return jsonNotFound("找不到這筆提交。");
        case "ALREADY_REVIEWED":
          return jsonConflict("這筆提交已經審核過了。");
        case "SCHEMA_OUTDATED":
          return schemaOutdated();
        default:
          return jsonInternal("POST /api/admin/hyrox/results/review", res.cause);
      }
    }

    /* --- 快取失效：公開榜（tag）立即失效＋三個頁面路徑 --- */
    revalidateTag(HYROX_RESULTS_TAG, { expire: 0 });
    revalidatePath("/hyrox/results");
    revalidatePath("/admin/hyrox-divisions");
    revalidatePath("/dashboard");
    revalidatePath("/admin/review");

    return jsonOk({ message: action === "approve" ? "已確認。" : "已拒絕。" });
  } catch (err) {
    return jsonInternal("POST /api/admin/hyrox/results/review", err);
  }
}

/* =============================================================
 * 內部工具
 * ============================================================= */

function schemaOutdated() {
  return jsonErr("完賽排行榜尚未開放，請稍後再試。", "SCHEMA_OUTDATED", 400);
}
