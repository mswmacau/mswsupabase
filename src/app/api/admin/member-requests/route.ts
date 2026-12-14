/**
 * POST /api/admin/member-requests — 會員取消申請／成績修改的核實（管理員限定）
 *
 * 契約：
 *   { kind: "training" | "hyrox" | "hyrox_edit",
 *     id: "<uuid>", action: "approve" | "reject", note?: string }
 *
 * 行為（全部走 DB 的 SECURITY DEFINER RPC，狀態機在 DB 內完成）：
 *   · training / hyrox：批准 → status=cancelled（名額釋放）；
 *                       駁回 → 還原申請前狀態，紀錄保留。
 *   · hyrox_edit：批准 → 套用 pending_edit；駁回 → 保留原成績並記錄原因。
 *
 * 守衛：review 模組 + 寫入權限（與 /admin/review 其他審核一致）。
 * 稽核：每次核實寫一筆 admin_audit_log。
 * H6：全支包 try/catch，任何情況都回 JSON。
 */

import { revalidatePath } from "next/cache";
import { authorizeModule } from "@/lib/admin-guard";
import { writeAuditLog } from "@/lib/audit";
import {
  isUuid,
  jsonConflict,
  jsonErr,
  jsonForbidden,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonNotFound,
  jsonOk,
  jsonUnauthenticated,
  jsonValidation,
  readJson,
} from "@/lib/api";

const KINDS = ["training", "hyrox", "hyrox_edit"] as const;
type Kind = (typeof KINDS)[number];

const KIND_LABEL: Record<Kind, string> = {
  training: "班表取消申請",
  hyrox: "HYROX 報名取消申請",
  hyrox_edit: "HYROX 成績修改",
};

type RpcError = { message?: string };

export async function POST(request: Request) {
  try {
    const auth = await authorizeModule("review", { write: true });
    if (!auth.ok) return auth.res;
    const { supabase, actorId } = auth;

    const body = await readJson(request);
    if (!body) return jsonValidation({}, "資料格式錯誤。");

    const kind = typeof body.kind === "string" ? body.kind.trim() : "";
    if (!(KINDS as readonly string[]).includes(kind)) {
      return jsonValidation({ kind: "kind 只接受 training／hyrox／hyrox_edit。" });
    }

    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) return jsonValidation({ id: "缺少申請編號。" });
    if (!isUuid(id)) return jsonValidation({ id: "編號格式錯誤。" });

    const action = typeof body.action === "string" ? body.action.trim() : "";
    if (action !== "approve" && action !== "reject") {
      return jsonValidation({ action: "action 只接受 approve／reject。" });
    }

    const note =
      typeof body.note === "string" && body.note.trim() !== ""
        ? body.note.trim().slice(0, 500)
        : null;
    if (action === "reject" && (!note || note.length < 2)) {
      return jsonValidation({ note: "駁回請填寫原因（至少 2 個字），會員會看到。" });
    }

    const approve = action === "approve";
    const call =
      (kind as Kind) === "training"
        ? supabase.rpc("review_training_cancellation", {
            p_checkin_id: id,
            p_approve: approve,
            p_note: note,
          })
        : (kind as Kind) === "hyrox"
          ? supabase.rpc("review_event_cancellation", {
              p_registration_id: id,
              p_approve: approve,
              p_note: note,
            })
          : supabase.rpc("review_hyrox_result_edit", {
              p_id: id,
              p_approve: approve,
              p_note: note,
            });

    const { error } = await call;

    if (error) {
      const message = (error as RpcError).message ?? "";
      if (/PGRST202|42883|could not find the function/i.test(message)) {
        return jsonErr("核實功能尚未開放，請先執行資料庫 migration。", "SCHEMA_OUTDATED", 400);
      }
      if (message.includes("UNAUTHENTICATED")) return jsonUnauthenticated();
      if (message.includes("FORBIDDEN")) return jsonForbidden();
      if (message.includes("NOT_FOUND")) return jsonNotFound("找不到這筆申請。");
      if (
        message.includes("NOT_PENDING") ||
        message.includes("NO_EDIT") ||
        message.includes("DUPLICATE")
      ) {
        return jsonConflict(
          message.includes("DUPLICATE")
            ? "修改後的日期與另一筆成績重複，無法批准。"
            : "這筆申請已被處理，請重新整理。"
        );
      }
      return jsonInternal("POST /api/admin/member-requests rpc", error);
    }

    await writeAuditLog(
      supabase,
      actorId,
      "review",
      "member_request",
      `${KIND_LABEL[kind as Kind]}${approve ? "批准" : "駁回"}（${id}）${
        note ? `，備註「${note.slice(0, 80)}」` : ""
      }`
    );

    revalidatePath("/admin/review");
    revalidatePath("/admin/schedule/roster");
    revalidatePath("/admin/schedule");
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/records");
    revalidatePath("/training");
    revalidatePath("/hyrox");
    revalidatePath("/hyrox/results");

    return jsonOk({
      message: approve ? "已批准。" : "已駁回，會員會看到原因。",
    });
  } catch (err) {
    return jsonInternal("POST /api/admin/member-requests", err);
  }
}

export async function GET() {
  return jsonMethodNotAllowed();
}
export const PUT = GET;
export const PATCH = GET;
export const DELETE = GET;
