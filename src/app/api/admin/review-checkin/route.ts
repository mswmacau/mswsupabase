import { revalidatePath } from "next/cache";
import { assertModuleAccess } from "@/lib/admin-guard";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import {
  jsonBadJson,
  jsonErr,
  jsonForbidden,
  isUuid,
  jsonDbError,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonNotFound,
  jsonNotConfigured,
  jsonOk,
  jsonUnauthenticated,
  jsonValidation,
  readJson,
} from "@/lib/api";
import { reviewCheckinOne } from "@/lib/review/review-checkin";

/**
 * 審核訓練簽到（通過／駁回）
 *
 * 【R6 驗收 P1-2 修正】畸形 body 原本會裸奔成 500 空 body，
 * 改用 readJson() + jsonBadJson()，並全支包 try/catch。
 *
 * 2026-12-18：預讀／ISSUE-70 日期檢查／RPC／稽核抽到 src/lib/review/review-checkin.ts
 * （與批量端點共用），本檔只留守衛、請求層驗證、revalidate 與 HTTP 回應；對外契約／狀態碼／
 * 文案零變化（含 ISSUE-70 的 400 文案，與 legacy：已確認過仍回 500 INTERNAL）。
 */

/** 安全取字串 */
function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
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

    const { data: profile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle();
    if (profile?.role !== "admin") return jsonForbidden();

    const denied = await assertModuleAccess(supabase, "review", { write: true });
    if (denied) return denied;

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    const checkinId = text(body.checkin_id);
    if (!checkinId) return jsonValidation({}, "缺少簽到編號。");
    // NEW-P2-1：UUID 格式先驗，不讓 Postgres 22P02 變成 500
    if (!isUuid(checkinId)) return jsonValidation({ checkin_id: "編號格式錯誤。" });

    const approve = body.approve === true || body.approve === "true";
    const adminNote = text(body.admin_note);

    // 預讀（best-effort）→ ISSUE-70 未來場次檢查 → RPC review_checkin → 稽核（單筆模式）
    const res = await reviewCheckinOne(
      supabase,
      user.id,
      { checkinId, approve, adminNote: adminNote || null },
      { batch: false }
    );

    if (!res.ok) {
      // 保留單筆現狀：未來場次 400（逐字不變）；找不到 → 404 預設文案；已確認過／其他 → 500 INTERNAL
      if (res.code === "SESSION_NOT_HELD") {
        return jsonValidation(
          { checkin_id: "場次尚未舉行，無法核可簽到。" },
          "場次尚未舉行，無法核可簽到。"
        );
      }
      if (res.code === "NOT_FOUND") return jsonNotFound();
      if (res.code === "ALREADY_REVIEWED") {
        return jsonInternal("POST /api/admin/review-checkin rpc", res.cause);
      }
      return jsonInternal("POST /api/admin/review-checkin rpc", res.cause || res.message);
    }

    revalidatePath("/admin/checkins");
    revalidatePath("/admin");
    /*
     * 2026-12-11：確認後紀錄會從待確認清單消失，改由「班表 → 報名名單」
     * （/admin/schedule/roster）保留三種狀態。審核完要讓那一頁與月班表的
     * 快取一起失效，否則站主按完確認過去看還是舊數字。
     */
    revalidatePath("/admin/schedule/roster");
    revalidatePath("/admin/schedule");

    return jsonOk();
  } catch (err) {
    return jsonDbError("POST /api/admin/review-checkin", err);
  }
}

/** NEW-P3：未實作的方法也要回 JSON（H6），不要讓框架回 405 空 body */
export async function GET() {
  return jsonMethodNotAllowed();
}
