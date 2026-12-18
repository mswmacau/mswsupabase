/**
 * src/lib/review/review-run.ts — 跑步提交「單筆審核」核心（單筆 route＋批量 route 共用）
 *
 * 由 src/app/api/admin/review-run/route.ts 抽出：預讀（best-effort，給稽核摘要與非 pending 預檢）
 * → RPC review_run_submission（狀態機＋里程／積分／打卡獎／月度達標）
 * → writeAuditLog(module="review-run")。不做事項：請求層驗證、revalidate（留 route）。
 * `{ batch: true }` 只在稽核摘要前加「批次 」前綴（批量成功筆各寫一筆）；其餘行為相同。
 *
 * 規格：docs/plan-20261218-bulk-review-extend.md §3.3、§3.6
 * Owner：白客（backend-engineer）
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { isNotFoundPgError } from "@/lib/api";
import { writeAuditLog } from "@/lib/audit";

export type ReviewRunOneResult =
  | {
      ok: true;
      id: string;
      status: "approved" | "rejected";
      km: number | null;
      monthly_awarded: boolean;
      checkin_award: Record<string, unknown> | null;
    }
  | {
      ok: false;
      id: string;
      code: "ALREADY_REVIEWED" | "NOT_FOUND" | "INTERNAL";
      message: string;
      status?: string;
      cause?: unknown; // 內部用，不回給瀏覽器
    };

/** 逐筆固定文案 */
const NOT_FOUND_BATCH_MESSAGE = "找不到這筆跑步提交。";
const ALREADY_REVIEWED_MESSAGE = "這筆跑步提交已經審核過，請重新整理後再試。";
const INTERNAL_MESSAGE = "伺服器錯誤，請稍後再試。";

/** 預讀失敗時的佔位狀態（不是 DB 實際值，不得拿去做非 pending 預檢） */
const UNKNOWN_STATUS = "未取得";

/** 審核前的提交狀態（只為稽核摘要的 before→after、預檢與成功回傳的 km） */
type SubmissionBefore = {
  memberName: string;
  kmText: string;
  status: string;
  /** 原始 km（有限數才保留；reject 時不會回傳） */
  km: number | null;
};

/**
 * 讀出「審核前」的提交狀態，給 admin_audit_log 的摘要用（與原單筆 readSubmissionBefore 相同）。
 * best-effort：任何失敗都回傳「未取得」佔位值，永不拋出。
 */
async function readSubmissionBefore(
  supabase: SupabaseClient,
  submissionId: string
): Promise<SubmissionBefore> {
  try {
    const { data: sub } = await supabase
      .from("run_submissions")
      .select("user_id, km, status")
      .eq("id", submissionId)
      .maybeSingle();
    if (!sub) {
      return { memberName: "未取得", kmText: "里程未取得", status: UNKNOWN_STATUS, km: null };
    }

    const { data: member } = await supabase
      .from("profiles")
      .select("display_name")
      .eq("id", sub.user_id)
      .maybeSingle();

    const kmNum = sub.km === null || sub.km === undefined ? null : Number(sub.km);
    return {
      memberName: (member?.display_name as string | null) ?? "未取得",
      kmText: sub.km === null || sub.km === undefined ? "里程未取得" : `${Number(sub.km)} km`,
      status: typeof sub.status === "string" ? sub.status : UNKNOWN_STATUS,
      km: kmNum !== null && Number.isFinite(kmNum) ? kmNum : null,
    };
  } catch {
    return { memberName: "未取得", kmText: "里程未取得", status: UNKNOWN_STATUS, km: null };
  }
}

/** 取 Postgres 錯誤的 code／message（非物件回空字串） */
function pgField(error: unknown, key: "code" | "message"): string {
  if (typeof error !== "object" || error === null) return "";
  const v = (error as Record<string, unknown>)[key];
  return typeof v === "string" ? v : "";
}

/**
 * 審核一筆跑步提交。
 *
 * @param opts.batch true 時稽核摘要前綴「批次 」（批量端點用）；單筆 route 傳 false／省略
 */
export async function reviewRunSubmissionOne(
  supabase: SupabaseClient,
  actorId: string,
  input: { submissionId: string; approve: boolean; adminNote: string | null },
  opts: { batch?: boolean } = {}
): Promise<ReviewRunOneResult> {
  const { submissionId, approve } = input;
  const adminNote = input.adminNote ?? null;

  // ① 預讀（best-effort；讀到實際 status 且非 pending → 已審核過）
  const before = await readSubmissionBefore(supabase, submissionId);
  if (before.status !== UNKNOWN_STATUS && before.status !== "pending") {
    return {
      ok: false,
      id: submissionId,
      code: "ALREADY_REVIEWED",
      message: ALREADY_REVIEWED_MESSAGE,
      status: before.status,
      cause: { code: "ALREADY_REVIEWED", status: before.status },
    };
  }

  // ② RPC：狀態機＋里程／積分／打卡獎／月度達標（單一交易）
  const { data, error } = await supabase.rpc("review_run_submission", {
    p_submission_id: submissionId,
    p_approve: approve,
    p_admin_note: adminNote || null,
  });

  if (error) {
    if (isNotFoundPgError(error)) {
      return { ok: false, id: submissionId, code: "NOT_FOUND", message: NOT_FOUND_BATCH_MESSAGE };
    }
    if (pgField(error, "code") === "P0001" && /已審核過/.test(pgField(error, "message"))) {
      // 競態：預讀仍是 pending，RPC for update 後才發現已被審（無現值可附）
      return {
        ok: false,
        id: submissionId,
        code: "ALREADY_REVIEWED",
        message: ALREADY_REVIEWED_MESSAGE,
        cause: error,
      };
    }
    console.error("[review-run] rpc", error);
    return {
      ok: false,
      id: submissionId,
      code: "INTERNAL",
      message: INTERNAL_MESSAGE,
      cause: error,
    };
  }

  const row = (Array.isArray(data) ? data[0] : data) as {
    monthly_awarded?: boolean;
    checkin_award?: unknown;
  } | null;

  // ③ 稽核（best-effort；摘要與原單筆逐字相同，batch 時只加前綴）
  await writeAuditLog(
    supabase,
    actorId,
    "review-run",
    approve ? "approve" : "reject",
    `${opts.batch ? "批次 " : ""}跑步提交審核${approve ? "通過" : "駁回"}：會員 ${before.memberName}，${
      before.kmText
    }，狀態 ${before.status}→${approve ? "approved" : "rejected"}${
      adminNote ? `，備註「${adminNote.slice(0, 60)}」` : ""
    }${row?.monthly_awarded ? "，已觸發月度達標獎勵" : ""}`
  );

  // ④ 回傳
  const monthlyAwarded = row?.monthly_awarded === true;
  const rawAward = row?.checkin_award;
  const checkinAward =
    approve && rawAward !== null && typeof rawAward === "object" && !Array.isArray(rawAward)
      ? (rawAward as Record<string, unknown>)
      : null;

  return {
    ok: true,
    id: submissionId,
    status: approve ? "approved" : "rejected",
    km: approve ? before.km : null,
    monthly_awarded: monthlyAwarded,
    checkin_award: checkinAward,
  };
}
