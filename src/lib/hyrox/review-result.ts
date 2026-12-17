/**
 * src/lib/hyrox/review-result.ts — HYROX 完賽成績「單筆審核」核心（單筆 route＋批量 route 共用）
 *
 * 由 src/app/api/admin/hyrox/results/review/route.ts 抽出：讀 hyrox_results（含提交者／類別）
 * → 判 404/409 → update（樂觀鎖 .eq("status","pending")）→ 組稽核摘要 → writeAuditLog。
 * 與舊單筆 route 唯一刻意差異：update 加 `.select("id")` 並在 0 列時回 ALREADY_REVIEWED
 * （補上「讀取仍是 pending、update 前被搶先」的競態；單筆 route 對映為 409 CONFLICT）。
 * 不做事項：請求層驗證（留 route）、revalidate（留 route）。
 *
 * 規格：docs/plan-20261217-bulk-review.md §3.3、§3.4
 * Owner：白客（backend-engineer）
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { writeAuditLog } from "@/lib/audit";

export type ResultAction = "approve" | "reject";
export type ResultStatus = "pending" | "approved" | "rejected";

export type ReviewResultOneResult =
  | { ok: true; id: string; status: "approved" | "rejected"; auditLabel: string }
  | {
      ok: false;
      id: string;
      code: "ALREADY_REVIEWED" | "NOT_FOUND" | "SCHEMA_OUTDATED" | "INTERNAL";
      message: string;
      status?: ResultStatus;
      cause?: unknown; // 內部用，不回給瀏覽器
    };

/** 逐筆固定文案 */
const NOT_FOUND_MESSAGE = "找不到這筆提交。";
const ALREADY_REVIEWED_MESSAGE = "這筆提交已經審核過了。";
const SCHEMA_OUTDATED_MESSAGE = "完賽排行榜尚未開放，請稍後再試。";
const INTERNAL_MESSAGE = "伺服器錯誤，請稍後再試。";

/** 完賽秒數 → HH:MM:SS（與名單端點同一格式） */
export function formatFinish(seconds: number): string {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(h)}:${pad(m)}:${pad(sec)}`;
}

/** hyrox_results／hyrox_divisions 尚未建立（migration 未跑）→ 走降級回應 */
export function isSchemaMissing(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  const message =
    "message" in error ? String((error as { message?: unknown }).message ?? "") : "";
  if (code === "42P01" || code === "PGRST205") return true;
  return /does not exist|schema cache/i.test(message) && /hyrox_(results|divisions)/i.test(message);
}

/**
 * 審核一筆完賽成績。
 *
 * @param opts.batch true 時稽核摘要前綴「批次」（批量端點用）；單筆 route 傳 false／省略
 */
export async function reviewHyroxResultOne(
  supabase: SupabaseClient,
  actorId: string,
  input: { id: string; action: ResultAction; adminNote: string | null },
  opts: { batch?: boolean } = {}
): Promise<ReviewResultOneResult> {
  const { id, action } = input;
  const adminNote = input.adminNote === null || input.adminNote === "" ? null : input.adminNote;

  /* --- 讀出現況（稽核摘要要姓名／類別／成績；順便判 404／409）--- */
  const { data: row, error: readErr } = await supabase
    .from("hyrox_results")
    .select(
      "id,status,division_code,finish_seconds,race_name," +
        "profile:profiles!hyrox_results_user_id_fkey(display_name)," +
        "division:hyrox_divisions(label)"
    )
    .eq("id", id)
    .maybeSingle();

  if (readErr) {
    if (isSchemaMissing(readErr)) {
      return { ok: false, id, code: "SCHEMA_OUTDATED", message: SCHEMA_OUTDATED_MESSAGE, cause: readErr };
    }
    console.error("[review-result] read", readErr);
    return { ok: false, id, code: "INTERNAL", message: INTERNAL_MESSAGE, cause: readErr };
  }
  if (!row) {
    return { ok: false, id, code: "NOT_FOUND", message: NOT_FOUND_MESSAGE };
  }

  // PostgREST 的回傳型別是含錯誤形狀的交集；經 unknown 轉成要用的形状
  const current = row as unknown as {
    id: string;
    status: ResultStatus;
    division_code: string;
    finish_seconds: number;
    race_name: string;
    profile: { display_name: string | null } | null;
    division: { label: string } | null;
  };

  if (current.status !== "pending") {
    return {
      ok: false,
      id,
      code: "ALREADY_REVIEWED",
      message: ALREADY_REVIEWED_MESSAGE,
      status: current.status,
    };
  }

  /* --- 更新（RLS：results_admin_update 只放行管理員）--- */
  const nextStatus = action === "approve" ? "approved" : "rejected";
  const { data: updated, error: updateErr } = await supabase
    .from("hyrox_results")
    .update({
      status: nextStatus,
      admin_note: adminNote,
      reviewed_by: actorId,
      reviewed_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("status", "pending") // 樂觀鎖：審核期間狀態被別人改過就 0 列
    .select("id");

  if (updateErr) {
    if (isSchemaMissing(updateErr)) {
      return { ok: false, id, code: "SCHEMA_OUTDATED", message: SCHEMA_OUTDATED_MESSAGE, cause: updateErr };
    }
    console.error("[review-result] update", updateErr);
    return { ok: false, id, code: "INTERNAL", message: INTERNAL_MESSAGE, cause: updateErr };
  }
  // 0 列 = 讀取之後、update 之前被另一位管理員搶先審完（現值不明，不附 status）
  const updatedRows = (updated ?? []) as unknown as { id: string }[];
  if (updatedRows.length === 0) {
    return { ok: false, id, code: "ALREADY_REVIEWED", message: ALREADY_REVIEWED_MESSAGE };
  }

  /* --- 稽核（best-effort，失敗不影響審核結果；摘要照契約格式）--- */
  const displayName = current.profile?.display_name ?? "未取得";
  const divisionLabel = current.division?.label ?? current.division_code;
  const finishLabel = formatFinish(current.finish_seconds);
  const auditLabel = `${displayName} ${divisionLabel} ${finishLabel}（${current.race_name}）`;
  const summary =
    action === "approve"
      ? `核可 ${auditLabel}`
      : `拒絕 ${auditLabel}` + (adminNote ? `，原因「${adminNote.slice(0, 60)}」` : "");

  await writeAuditLog(
    supabase,
    actorId,
    "hyrox_results",
    action,
    `${opts.batch ? "批次" : ""}${summary}`
  );

  return { ok: true, id, status: nextStatus, auditLabel };
}
