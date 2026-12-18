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
import { reviewRunSubmissionOne } from "@/lib/review/review-run";

/**
 * 審核跑步提交：通過 → 加分 + 累加里程 + 檢查月度達標自動發券
 *
 * 【R6 驗收 P1-2 修正】畸形 body 原本會裸奔成 500 空 body，
 * 改用 readJson() + jsonBadJson()，並全支包 try/catch。
 *
 * 2026-12-18：預讀／RPC／稽核抽到 src/lib/review/review-run.ts（與批量端點共用），
 * 本檔只留守衛、請求層驗證、revalidate 與 HTTP 回應；對外契約／狀態碼／文案零變化
 * （含 legacy：已審核過仍回 500 INTERNAL、找不到仍回 404 預設文案「找不到這筆資料。」）。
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

    const submissionId = text(body.submission_id);
    if (!submissionId) return jsonValidation({}, "缺少提交編號。");
    // NEW-P2-1：UUID 格式先驗，不讓 Postgres 22P02 變成 500
    if (!isUuid(submissionId))
      return jsonValidation({ submission_id: "編號格式錯誤。" });

    const approve = body.approve === true || body.approve === "true";
    const adminNote = text(body.admin_note);

    // 預讀（best-effort）→ 非 pending 預檢 → RPC review_run_submission → 稽核（單筆模式：摘要無「批次」前綴）
    const res = await reviewRunSubmissionOne(
      supabase,
      user.id,
      { submissionId, approve, adminNote: adminNote || null },
      { batch: false }
    );

    if (!res.ok) {
      // 保留單筆現狀：找不到 → 404 預設文案；已審核過／其他錯誤 → 500 INTERNAL
      if (res.code === "NOT_FOUND") return jsonNotFound();
      if (res.code === "ALREADY_REVIEWED") {
        return jsonInternal("POST /api/admin/review-run rpc", res.cause);
      }
      return jsonInternal("POST /api/admin/review-run rpc", res.cause || res.message);
    }

    revalidatePath("/admin/runs");
    revalidatePath("/admin");
    revalidatePath("/admin/monthly");
    revalidatePath("/leaderboard");
    /*
     * ISSUE-78：核准／駁回後會員的 `/run` 頁（我的提交紀錄）原本不在失效名單內，
     * 會員重整仍可能看到舊狀態（pending）。補上，讓狀態即時反映。
     */
    revalidatePath("/run");
    revalidatePath("/dashboard");

    return jsonOk({ monthly_awarded: res.monthly_awarded });
  } catch (err) {
    return jsonDbError("POST /api/admin/review-run", err);
  }
}

/** NEW-P3：未實作的方法也要回 JSON（H6），不要讓框架回 405 空 body */
export async function GET() {
  return jsonMethodNotAllowed();
}
