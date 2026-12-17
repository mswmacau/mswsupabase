/**
 * POST /api/member/cancel — 會員自行取消報名（班表活動／戶外 HYROX）
 *
 * 契約：
 *   { kind: "training" | "hyrox", id: "<uuid>", reason?: string }
 *
 * 2026-12-17 站主要求：
 *   · 會員可在個人資料（我的紀錄／個人資料頁）自行取消，即時釋放名額
 *   · 活動開始前 1 小時內不可取消（只能聯絡教練）→ DB 回 TOO_LATE
 *   · 紀錄保留（狀態改 cancelled，不刪列）
 *
 * 本人身份、狀態機、截止線、積分沖銷全部由 DB 的 SECURITY DEFINER RPC 驗證：
 *   · kind=training → member_cancel_training_checkin(p_checkin_id, p_reason)
 *   · kind=hyrox    → member_cancel_event_registration(p_registration_id, p_reason)
 *   （migration-20261217-member-self-cancel.sql）
 *
 * 降級：migration 未執行時 RPC 不存在（PGRST202 / 42883）→ 400 可讀訊息，不是 500。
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
    message: "活動／場次開始前 1 小時內不可取消，請直接聯絡教練。",
  },
  NOT_CANCELLABLE: {
    status: 409,
    message: "這筆報名目前的狀態不可取消（已取消／已駁回／場次已取消）。",
  },
  USE_EVENT_CANCEL: {
    status: 409,
    message: "這堂課屬於活動報名，請到「HYROX 報名」頁籤取消。",
  },
  FORBIDDEN: { status: 403, message: "沒有權限執行這個操作。" },
};

function mapRpcError(cause: unknown): Response {
  const message =
    typeof cause === "object" && cause !== null && "message" in cause
      ? String((cause as { message?: unknown }).message ?? "")
      : "";
  const key = Object.keys(RPC_MESSAGES).find((k) => message.includes(k));
  if (!key) return jsonInternal("POST /api/member/cancel rpc", cause);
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
        ? await supabase.rpc("member_cancel_training_checkin", {
            p_checkin_id: id,
            p_reason: reason,
          })
        : await supabase.rpc("member_cancel_event_registration", {
            p_registration_id: id,
            p_reason: reason,
          });

    if (error) {
      const message = error.message ?? "";
      if (isRpcMissing(message)) {
        return jsonErr("取消功能尚未開放，請稍後再試。", "SCHEMA_OUTDATED", 400);
      }
      return mapRpcError(error);
    }

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/profile");
    revalidatePath("/dashboard/records");
    revalidatePath("/training");
    revalidatePath("/hyrox");

    return jsonOk({
      message: "已取消報名，名額已即時釋放。",
    });
  } catch (err) {
    return jsonInternal("POST /api/member/cancel", err);
  }
}

export async function GET() {
  return jsonMethodNotAllowed();
}
export const PUT = GET;
export const PATCH = GET;
export const DELETE = GET;
