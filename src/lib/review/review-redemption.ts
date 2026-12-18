/**
 * src/lib/review/review-redemption.ts — 兌換申請「單筆審批」核心（單筆 route＋批量 route 共用）
 *
 * 由 src/app/api/admin/redemptions/route.ts 的 action:"review" 分支抽出：
 *   ① 預讀 reward_redemptions（status／points_spent／會員／禮品；順便判 NOT_FOUND／已非待審批）
 *   ② RPC admin_review_redemption（狀態機＋退款＋回補庫存；PGRST202 → SCHEMA_OUTDATED）
 *   ③ 回傳（不寫 audit——RPC 自己每筆寫一筆；不 revalidate——route 做）
 *
 * `opts.batch` 保留選項但目前不影響行為：RPC 內建 audit 無「批次」前綴（零 migration 下不可改），
 * 批次摘要在批量 route 的 `succeeded > 0` 時額外寫一筆。
 *
 * 規格：docs/plan-20261218-bulk-review-extend.md §3.5、§3.6
 * Owner：白客（backend-engineer）
 */

import type { SupabaseClient } from "@supabase/supabase-js";

export type RedemptionDecision = "approved" | "rejected";

export type ReviewRedemptionOneResult =
  | {
      ok: true;
      id: string;
      status: "pending" | "cancelled";
      pointsSpent: number;
      auditLabel: string;
    }
  | {
      ok: false;
      id: string;
      code: "ALREADY_REVIEWED" | "NOT_FOUND" | "FORBIDDEN" | "VALIDATION" | "SCHEMA_OUTDATED" | "INTERNAL";
      message: string;
      status?: string;
      cause?: unknown; // 內部用，不回給瀏覽器
    };

/** RPC admin_review_redemption 回傳形狀 */
type RpcResult = {
  ok?: boolean;
  code?: string;
  status?: "pending" | "cancelled";
};

/** 逐筆固定文案（與單筆 route 的 rpcFailure／response 對映一致） */
const NOT_FOUND_MESSAGE = "找不到這張券，可能已被刪除。";
const INVALID_STATUS_MESSAGE = "這張券的狀態已改變，請重新整理後再試。";
const FORBIDDEN_MESSAGE = "權限不足。";
const VALIDATION_MESSAGE = "審批失敗，請重新整理後再試。";
const SCHEMA_OUTDATED_MESSAGE = "兌換審批功能暫未部署。";
const INTERNAL_MESSAGE = "伺服器錯誤，請稍後再試。";

/** 狀態原字串 → 中文標籤（自 redemptions/route.ts 搬入並 export；單筆 route 與其他呼叫端共用） */
export function statusLabel(status: string): string {
  switch (status) {
    case "pending_approval":
      return "待審批";
    case "pending":
      return "待領取";
    case "completed":
      return "已完成";
    case "cancelled":
      return "已取消";
    default:
      return status || "未知";
  }
}

/**
 * 審批一筆兌換申請。
 *
 * @param opts.batch 保留選項；目前不影響行為（見檔頭）
 */
export async function reviewRedemptionOne(
  supabase: SupabaseClient,
  actorId: string,
  input: { id: string; decision: RedemptionDecision },
  opts: { batch?: boolean } = {}
): Promise<ReviewRedemptionOneResult> {
  void actorId; // RPC 以 auth.uid() 寫 audit，不需在此顯式使用
  void opts; // 目前不影響行為（RPC audit 無批次前綴）
  const { id, decision } = input;

  /* ① 預讀：現況（給逐筆判定與 points_refunded 統計） */
  const { data: row, error: readErr } = await supabase
    .from("reward_redemptions")
    .select(
      "id, status, points_spent, pickup_code, reward:rewards(name), user:profiles!user_id(display_name)"
    )
    .eq("id", id)
    .maybeSingle();

  if (readErr) {
    console.error("[review-redemption] read", readErr);
    return { ok: false, id, code: "INTERNAL", message: INTERNAL_MESSAGE, cause: readErr };
  }
  if (!row) {
    return { ok: false, id, code: "NOT_FOUND", message: NOT_FOUND_MESSAGE };
  }

  const current = row as unknown as {
    id: string;
    status: string;
    points_spent: number | string | null;
    pickup_code?: string | null;
    reward?: { name?: string | null } | null;
    user?: { display_name?: string | null } | null;
  };

  if (current.status !== "pending_approval") {
    return {
      ok: false,
      id,
      code: "ALREADY_REVIEWED",
      message: INVALID_STATUS_MESSAGE,
      status: current.status,
    };
  }

  /* ② RPC：狀態機＋退款（拒絕）＋回補庫存（單一交易；RPC 自己寫 audit） */
  const { data, error } = await supabase.rpc("admin_review_redemption", {
    p_id: id,
    p_decision: decision,
  });

  if (error) {
    if (error.code === "PGRST202") {
      return { ok: false, id, code: "SCHEMA_OUTDATED", message: SCHEMA_OUTDATED_MESSAGE, cause: error };
    }
    console.error("[review-redemption] rpc", error);
    return { ok: false, id, code: "INTERNAL", message: INTERNAL_MESSAGE, cause: error };
  }

  const result = (Array.isArray(data) ? data[0] : data) as RpcResult | null;

  if (!result?.ok) {
    switch (result?.code) {
      case "NOT_FOUND":
        return { ok: false, id, code: "NOT_FOUND", message: NOT_FOUND_MESSAGE };
      case "INVALID_STATUS":
        // 競態：預讀仍待審批，RPC 鎖內才發現已被處理 → 附 RPC 回傳的現值
        return {
          ok: false,
          id,
          code: "ALREADY_REVIEWED",
          message: INVALID_STATUS_MESSAGE,
          ...(result.status ? { status: result.status } : {}),
        };
      case "NOT_ADMIN":
        return { ok: false, id, code: "FORBIDDEN", message: FORBIDDEN_MESSAGE };
      case "INVALID_ARGUMENT":
        return { ok: false, id, code: "VALIDATION", message: VALIDATION_MESSAGE };
      default:
        return { ok: false, id, code: "INTERNAL", message: VALIDATION_MESSAGE, cause: result };
    }
  }

  /* ③ 成功回傳（不寫 audit、不 revalidate） */
  const status = result.status ?? (decision === "approved" ? "pending" : "cancelled");
  const memberName = current.user?.display_name?.trim() || "（未具名會員）";
  const rewardName = current.reward?.name ?? "（禮品已下架）";
  const pointsSpent = Number(current.points_spent) || 0;

  return {
    ok: true,
    id,
    status,
    pointsSpent,
    auditLabel: `${memberName} · ${rewardName}`,
  };
}
