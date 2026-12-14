/**
 * POST /api/member/cancel-request — 會員申請取消（班表活動／戶外 HYROX）
 *
 * 契約：
 *   { kind: "training" | "hyrox", id: "<uuid>", reason?: string }
 *
 * 行為：
 *   · 只改狀態為 cancel_requested，**不刪列、不即時釋放名額**
 *   · 管理員在 /admin/review?tab=member-requests 核實批准後才變 cancelled
 *   · 「提早一日」與本人身份由 DB 的 SECURITY DEFINER RPC 驗證
 *     （request_training_cancellation / request_event_cancellation）
 *
 * 降級：migration-20261214-member-requests.sql 未執行時 RPC 不存在
 *       （PGRST202 / 42883）→ 400 可讀訊息，不是 500。
 *
 * H6：全支包 try/catch，任何情況都回 JSON。
 */

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import {
  isUuid,
  jsonConflict,
  jsonErr,
  jsonForbidden,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonNotConfigured,
  jsonNotFound,
  jsonOk,
  jsonUnauthenticated,
  jsonValidation,
  readJson,
} from "@/lib/api";

const KINDS = ["training", "hyrox"] as const;
type Kind = (typeof KINDS)[number];

/** RPC 以 P0001 raise 的短碼 → 會員看得懂的中文 */
const RPC_MESSAGES: Record<string, { status: number; message: string }> = {
  UNAUTHENTICATED: { status: 401, message: "登入逾期，請重新登入。" },
  NOT_FOUND: { status: 404, message: "找不到這筆報名，或它不屬於你。" },
  TOO_LATE: {
    status: 409,
    message: "活動／場次必須提早一日申請取消（當日及過去不可申請）。",
  },
  NOT_CANCELLABLE: {
    status: 409,
    message: "這筆報名目前的狀態不可申請取消。",
  },
  USE_EVENT_CANCEL: {
    status: 409,
    message: "這堂課屬於活動報名，請到「HYROX 報名」頁籤申請取消。",
  },
  FORBIDDEN: { status: 403, message: "沒有權限執行這個操作。" },
};

function mapRpcError(cause: unknown): Response {
  const message =
    typeof cause === "object" && cause !== null && "message" in cause
      ? String((cause as { message?: unknown }).message ?? "")
      : "";
  const key = Object.keys(RPC_MESSAGES).find((k) => message.includes(k));
  if (!key) return jsonInternal("POST /api/member/cancel-request rpc", cause);
  const m = RPC_MESSAGES[key];
  if (m.status === 401) return jsonUnauthenticated();
  if (m.status === 403) return jsonForbidden();
  if (m.status === 404) return jsonNotFound(m.message);
  return jsonConflict(m.message);
}

/** migration 未貼：RPC 不存在（PGRST202 / 42883 / could not find the function） */
function isRpcMissing(message: string): boolean {
  return /PGRST202|42883|could not find the function|does not exist/i.test(message);
}

export async function POST(request: Request) {
  try {
    if (!isSupabaseConfigured) return jsonNotConfigured();

    const supabase = await createClient();
    if (!supabase) return jsonErr("客戶端初始化失敗。", "INTERNAL", 500);

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return jsonUnauthenticated();

    const body = await readJson(request);
    if (!body) return jsonValidation({}, "資料格式錯誤。");

    const kind = typeof body.kind === "string" ? body.kind.trim() : "";
    if (!(KINDS as readonly string[]).includes(kind)) {
      return jsonValidation({ kind: "kind 只接受 training／hyrox。" });
    }

    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) return jsonValidation({ id: "缺少報名編號。" });
    if (!isUuid(id)) return jsonValidation({ id: "編號格式錯誤。" });

    const reason =
      typeof body.reason === "string" && body.reason.trim() !== ""
        ? body.reason.trim().slice(0, 200)
        : null;

    const { error } =
      (kind as Kind) === "training"
        ? await supabase.rpc("request_training_cancellation", {
            p_checkin_id: id,
            p_reason: reason,
          })
        : await supabase.rpc("request_event_cancellation", {
            p_registration_id: id,
            p_reason: reason,
          });

    if (error) {
      const message = error.message ?? "";
      if (isRpcMissing(message)) {
        return jsonErr("取消申請功能尚未開放，請稍後再試。", "SCHEMA_OUTDATED", 400);
      }
      return mapRpcError(error);
    }

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/records");
    revalidatePath("/training");
    revalidatePath("/hyrox");

    return jsonOk({
      message: "已提交取消申請，等待管理員核實。批准後名額才會釋放。",
    });
  } catch (err) {
    return jsonInternal("POST /api/member/cancel-request", err);
  }
}

export async function GET() {
  return jsonMethodNotAllowed();
}
export const PUT = GET;
export const PATCH = GET;
export const DELETE = GET;
