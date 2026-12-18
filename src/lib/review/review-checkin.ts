/**
 * src/lib/review/review-checkin.ts — 訓練簽到「單筆審核」核心（單筆 route＋批量 route 共用）
 *
 * 由 src/app/api/admin/review-checkin/route.ts 抽出，步驟順序與原單筆相同：
 *   ① 預讀（best-effort，給稽核摘要、非 pending 預檢與 ISSUE-70 日期）
 *   ② ISSUE-70：approve 且場次日期（YYYY-MM-DD）> 今日（todayISO()，Asia/Macau）→ SESSION_NOT_HELD
 *      （不呼叫 RPC、不寫 audit；批次中只有該筆失敗，其餘照常；駁回不受日期限制）
 *   ③ 預讀到實際 status 且非 pending → ALREADY_REVIEWED
 *   ④ RPC review_checkin（狀態機＋簽到分／活動出席分）
 *   ⑤ writeAuditLog(module="review-checkin")；⑥ 回傳
 * 不做事項：請求層驗證、revalidate（留 route）。`{ batch: true }` 只在稽核摘要前加「批次 」。
 *
 * 注意：DB 的 review_checkin 沒有任何日期檢查，ISSUE-70 唯一執法點就是本 helper／單筆 route。
 *
 * 規格：docs/plan-20261218-bulk-review-extend.md §3.4、§3.6
 * Owner：白客（backend-engineer）
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { isNotFoundPgError } from "@/lib/api";
import { writeAuditLog } from "@/lib/audit";
import { todayISO } from "@/lib/utils";

export type ReviewCheckinOneResult =
  | { ok: true; id: string; status: "approved" | "rejected" }
  | {
      ok: false;
      id: string;
      code: "ALREADY_REVIEWED" | "NOT_FOUND" | "SESSION_NOT_HELD" | "INTERNAL";
      message: string;
      status?: string;
      cause?: unknown; // 內部用，不回給瀏覽器
    };

/** 逐筆固定文案 */
const SESSION_NOT_HELD_MESSAGE = "場次尚未舉行，無法核可簽到。";
const NOT_FOUND_BATCH_MESSAGE = "找不到這筆簽到紀錄。";
const ALREADY_REVIEWED_MESSAGE = "這筆簽到已經審核過，請重新整理後再試。";
const INTERNAL_MESSAGE = "伺服器錯誤，請稍後再試。";

/** 預讀失敗時的佔位狀態（不是 DB 實際值，不得拿去做非 pending 預檢） */
const UNKNOWN_STATUS = "未取得";

/** 審核前的簽到狀態（只為稽核摘要的 before→after 與預檢） */
type CheckinBefore = { memberName: string; sessionDate: string; status: string };

/**
 * 讀出「審核前」的簽到狀態，給 admin_audit_log 的摘要用（與原單筆 readCheckinBefore 相同）。
 * best-effort：任何失敗都回傳「未取得」佔位值，永不拋出（理由同 writeAuditLog）。
 */
async function readCheckinBefore(
  supabase: SupabaseClient,
  checkinId: string
): Promise<CheckinBefore> {
  try {
    const { data: row } = await supabase
      .from("training_checkins")
      .select("user_id, session_id, status")
      .eq("id", checkinId)
      .maybeSingle();
    if (!row) {
      return { memberName: "未取得", sessionDate: "場次未取得", status: UNKNOWN_STATUS };
    }

    const { data: member } = await supabase
      .from("profiles")
      .select("display_name")
      .eq("id", row.user_id)
      .maybeSingle();

    let sessionDate = "場次未取得";
    if (row.session_id) {
      const { data: session } = await supabase
        .from("training_sessions")
        .select("session_date")
        .eq("id", row.session_id)
        .maybeSingle();
      if (typeof session?.session_date === "string") {
        sessionDate = session.session_date;
      }
    }

    return {
      memberName: (member?.display_name as string | null) ?? "未取得",
      sessionDate,
      status: typeof row.status === "string" ? row.status : UNKNOWN_STATUS,
    };
  } catch {
    return { memberName: "未取得", sessionDate: "場次未取得", status: UNKNOWN_STATUS };
  }
}

/** 取 Postgres 錯誤的 code／message（非物件回空字串） */
function pgField(error: unknown, key: "code" | "message"): string {
  if (typeof error !== "object" || error === null) return "";
  const v = (error as Record<string, unknown>)[key];
  return typeof v === "string" ? v : "";
}

/**
 * 審核一筆訓練簽到。
 *
 * @param opts.batch true 時稽核摘要前綴「批次 」（批量端點用）；單筆 route 傳 false／省略
 */
export async function reviewCheckinOne(
  supabase: SupabaseClient,
  actorId: string,
  input: { checkinId: string; approve: boolean; adminNote: string | null },
  opts: { batch?: boolean } = {}
): Promise<ReviewCheckinOneResult> {
  const { checkinId, approve } = input;
  const adminNote = input.adminNote ?? null;

  // ① 預讀（best-effort）
  const before = await readCheckinBefore(supabase, checkinId);

  /*
   * ② ISSUE-70：未來場次不可「先核可、先給分」。
   * 規則：approve=true 時，場次日期必須 <= 今日（澳門）。
   * 日期取不到（場次已刪／查詢失敗／非日期格式）時不擋——寧可放行也不要讓審核卡死。
   */
  if (approve && /^\d{4}-\d{2}-\d{2}$/.test(before.sessionDate)) {
    if (before.sessionDate > todayISO()) {
      return {
        ok: false,
        id: checkinId,
        code: "SESSION_NOT_HELD",
        message: SESSION_NOT_HELD_MESSAGE,
      };
    }
  }

  // ③ 預讀到實際 status 且非 pending → 已審核過
  if (before.status !== UNKNOWN_STATUS && before.status !== "pending") {
    return {
      ok: false,
      id: checkinId,
      code: "ALREADY_REVIEWED",
      message: ALREADY_REVIEWED_MESSAGE,
      status: before.status,
      cause: { code: "ALREADY_REVIEWED", status: before.status },
    };
  }

  // ④ RPC：狀態機＋簽到分／活動出席分（單一交易）
  const { error } = await supabase.rpc("review_checkin", {
    p_checkin_id: checkinId,
    p_approve: approve,
    p_admin_note: adminNote || null,
  });

  if (error) {
    if (isNotFoundPgError(error)) {
      return { ok: false, id: checkinId, code: "NOT_FOUND", message: NOT_FOUND_BATCH_MESSAGE };
    }
    if (pgField(error, "code") === "P0001" && /已確認過/.test(pgField(error, "message"))) {
      // 競態：預讀仍是 pending，RPC for update 後才發現已被確認（無現值可附）
      return {
        ok: false,
        id: checkinId,
        code: "ALREADY_REVIEWED",
        message: ALREADY_REVIEWED_MESSAGE,
        cause: error,
      };
    }
    console.error("[review-checkin] rpc", error);
    return {
      ok: false,
      id: checkinId,
      code: "INTERNAL",
      message: INTERNAL_MESSAGE,
      cause: error,
    };
  }

  // ⑤ 稽核（best-effort；摘要與原單筆逐字相同，batch 時只加前綴）
  await writeAuditLog(
    supabase,
    actorId,
    "review-checkin",
    approve ? "approve" : "reject",
    `${opts.batch ? "批次 " : ""}簽到審核${approve ? "通過" : "駁回"}：會員 ${before.memberName}，場次 ${
      before.sessionDate
    }，狀態 ${before.status}→${approve ? "approved" : "rejected"}${
      adminNote ? `，備註「${adminNote.slice(0, 60)}」` : ""
    }`
  );

  // ⑥ 回傳（RPC returns void）
  return { ok: true, id: checkinId, status: approve ? "approved" : "rejected" };
}
