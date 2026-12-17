/**
 * src/lib/hyrox/review-payment.ts — HYROX 報名付款「單筆審核」核心（單筆 route＋批量 route 共用）
 *
 * 由 src/app/api/admin/hyrox/review/route.ts 抽出：讀 event_registrations（限 HYROX 場次）
 * → RPC review_event_payment（狀態機＋同交易發分）→ 組稽核摘要 → writeAuditLog。
 * 不做事項：請求層驗證（留 route）、revalidate（留 route）。
 *
 * 規格：docs/plan-20261217-bulk-review.md §3.2、§3.4
 * Owner：白客（backend-engineer）
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { writeAuditLog } from "@/lib/audit";
import { HYROX_SERIES } from "@/app/api/hyrox/_shared/contract";
import type { PaymentStatus } from "@/lib/types";

export type PaymentDecision = "confirmed" | "rejected";

/** 付款逐筆失敗碼（皆為單筆 RPC_OUTCOME 的 code 或 INTERNAL） */
export type PaymentReviewFailureCode =
  | "ALREADY_REVIEWED"
  | "NOT_FOUND"
  | "INVALID_DECISION"
  | "VALIDATION"
  | "FORBIDDEN"
  | "INTERNAL";

export type ReviewPaymentOneResult =
  | {
      ok: true;
      id: string;
      status: PaymentStatus;
      award: Record<string, unknown> | null;
      auditLabel: string;
    }
  | {
      ok: false;
      id: string;
      code: PaymentReviewFailureCode;
      message: string;
      status?: PaymentStatus;
      cause?: unknown; // 內部用，不回給瀏覽器
    };

/** RPC 回傳形狀（review_event_payment） */
type RpcResult = {
  ok?: boolean;
  code?: string;
  payment_status?: PaymentStatus;
  award?: Record<string, unknown>;
};

/**
 * RPC code → 回應碼／HTTP 狀態／文案（與原單筆 route 的 RPC_OUTCOME 逐字相同）。
 * 註：RPC 對「不是 pending_review」的列回 ALREADY_REVIEWED（附 payment_status），
 * 這是正常的情境（例如另一位管理員已審完），所以 409 而不是 500。
 * code 型別比 string 窄（皆為 HyroxErrorCode 的子集），單筆 route 可直接餵給 hyroxErr()。
 */
export const PAYMENT_RPC_OUTCOME: Record<
  string,
  { code: PaymentReviewFailureCode; status: number; message: string }
> = {
  NOT_FOUND: { code: "NOT_FOUND", status: 404, message: "找不到這筆報名。" },
  ALREADY_REVIEWED: {
    code: "ALREADY_REVIEWED",
    status: 409,
    message: "這筆報名已經審核過，請重新整理後再試。",
  },
  INVALID_DECISION: {
    code: "INVALID_DECISION",
    status: 400,
    message: "審核結果只能是通過或退回。",
  },
  INVALID_ARGUMENT: { code: "VALIDATION", status: 400, message: "資料格式錯誤。" },
  NOT_ADMIN: { code: "FORBIDDEN", status: 403, message: "權限不足。" },
};

/** 逐筆 INTERNAL 對外文案（與 jsonInternal 相同） */
const INTERNAL_MESSAGE = "伺服器錯誤，請稍後再試。";

/**
 * 審核一筆 HYROX 報名的付款。
 *
 * @param opts.batch true 時稽核摘要前綴「批次 」（批量端點用）；單筆 route 傳 false／省略
 */
export async function reviewHyroxPaymentOne(
  supabase: SupabaseClient,
  actorId: string,
  input: { registrationId: string; decision: PaymentDecision; note: string | null },
  opts: { batch?: boolean } = {}
): Promise<ReviewPaymentOneResult> {
  const { registrationId, decision, note } = input;

  // 先把這支流程限制在 HYROX 模組內：確認報名屬於 series='hyrox' 的場次
  const { data: reg, error: readErr } = await supabase
    .from("event_registrations")
    .select("id, payment_status, event:events(id, series)")
    .eq("id", registrationId)
    .maybeSingle();

  if (readErr) {
    console.error("[review-payment] read", readErr);
    return {
      ok: false,
      id: registrationId,
      code: "INTERNAL",
      message: INTERNAL_MESSAGE,
      cause: readErr,
    };
  }
  if (!reg) {
    return {
      ok: false,
      id: registrationId,
      code: "NOT_FOUND",
      message: "找不到這筆報名。",
    };
  }

  const relatedEvent = (
    reg as unknown as { event: { id: string; series: string | null } | null }
  ).event;
  if (!relatedEvent || relatedEvent.series !== HYROX_SERIES) {
    return {
      ok: false,
      id: registrationId,
      code: "NOT_FOUND",
      message: "找不到這筆報名。",
    };
  }

  // 走 RPC：狀態機 + 同交易發分（不自己 update）
  const { data, error } = await supabase.rpc("review_event_payment", {
    p_registration_id: registrationId,
    p_decision: decision,
    p_note: note,
  });

  if (error) {
    console.error("[review-payment] rpc", error);
    return {
      ok: false,
      id: registrationId,
      code: "INTERNAL",
      message: INTERNAL_MESSAGE,
      cause: error,
    };
  }

  const row = (data ?? {}) as RpcResult;

  if (row.ok !== true) {
    const code = row.code ?? "INTERNAL";
    const outcome = PAYMENT_RPC_OUTCOME[code];
    if (!outcome) {
      console.error("[review-payment] unexpected", { code, row });
      return {
        ok: false,
        id: registrationId,
        code: "INTERNAL",
        message: INTERNAL_MESSAGE,
        cause: { code, row },
      };
    }
    return {
      ok: false,
      id: registrationId,
      code: outcome.code,
      message: outcome.message,
      ...("payment_status" in row ? { status: row.payment_status } : {}),
    };
  }

  // 稽核日誌（best-effort，失敗不影響已完成的審核；見 src/lib/audit.ts 的取捨）
  // 摘要顯示會員與場次名稱，不寫 UUID（站主看不懂 UUID）。
  // 查名稱失敗時退回 UUID，不影響審核結果。
  let auditLabel = registrationId;
  try {
    const { data: info } = await supabase
      .from("event_registrations")
      .select(
        "profile:profiles!event_registrations_user_id_fkey(display_name,full_name)," +
          "event:events(title,event_date)"
      )
      .eq("id", registrationId)
      .maybeSingle();
    const detail = info as unknown as {
      profile?: { display_name?: string | null; full_name?: string | null } | null;
      event?: { title?: string | null; event_date?: string | null } | null;
    } | null;
    const memberName = (
      detail?.profile?.full_name ||
      detail?.profile?.display_name ||
      ""
    ).trim();
    const eventTitle = (detail?.event?.title ?? "").trim();
    if (memberName || eventTitle) {
      auditLabel = `${memberName || "未知會員"}${eventTitle ? `（${eventTitle}）` : ""}`;
    }
  } catch {
    /* 退回 UUID */
  }

  await writeAuditLog(
    supabase,
    actorId,
    "hyrox",
    decision,
    `${opts.batch ? "批次 " : ""}${
      decision === "confirmed"
        ? `HYROX 報名付款審核通過：${auditLabel}`
        : `HYROX 報名付款審核退回：${auditLabel}`
    }`
  );

  return {
    ok: true,
    id: registrationId,
    status: row.payment_status ?? decision,
    award: row.award ?? null,
    auditLabel,
  };
}
