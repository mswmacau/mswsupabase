import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { RULES } from "@/lib/config";
import { currentMonth } from "@/lib/utils";
import {
  jsonBadJson,
  jsonConflict,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonNotFound,
  jsonNotConfigured,
  jsonOk,
  jsonUnauthenticated,
  jsonValidation,
  readJson,
} from "@/lib/api";

const MONTH_RE = /^\d{4}-\d{2}$/;
const IMAGE_PATH_RE = /^[\w./-]+\.(jpg|jpeg|png|webp|heic)$/i;
const BUCKET = "run-screenshots";

type Supabase = NonNullable<Awaited<ReturnType<typeof createClient>>>;

/**
 * 截圖物件的伺服器端校驗（ISSUE-57）。
 *
 * 原本只檢查「物件存在」，大小與 MIME 完全交給前端（壓縮至 1.2MB、12MB 擋原檔）。
 * 但會員可以用 anon key 直傳到自己的目錄，再帶路徑來提交——
 * 前端限制形同虛設，bucket 的 10MB 上限就是實際可達值。
 *
 * 這裡改成讀 Storage 物件的 metadata 做二次校驗：
 *   · 大小上限 2MB（前端目標 1.2MB，留壓縮波動空間；仍遠低於 bucket 10MB）
 *   · MIME 只接受 jpeg / png / webp（heic 由前端轉檔後才上傳）
 * metadata 讀不到（舊物件或 Storage 未回傳）→ 放行，避免誤殺正常提交；
 * 這是「寧可漏一次」的取捨，已在註解明示。
 */
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const ALLOWED_MIMES = ["image/jpeg", "image/png", "image/webp"];

type ShotCheck = { ok: true } | { ok: false; reason: string };

async function checkScreenshot(supabase: Supabase, path: string): Promise<ShotCheck> {
  const idx = path.indexOf("/");
  const dir = idx === -1 ? "" : path.slice(0, idx);
  const base = path.slice(idx + 1);

  const { data, error } = await supabase.storage.from(BUCKET).list(dir, {
    search: base,
    limit: 20,
  });

  if (error || !data?.length) return { ok: false, reason: "missing" };

  const obj = data.find((o) => o.name === base);
  if (!obj) return { ok: false, reason: "missing" };

  const meta = (obj as { metadata?: { size?: number; mimetype?: string } | null }).metadata;
  if (!meta) return { ok: true };

  const size = Number(meta.size ?? 0);
  if (size > MAX_IMAGE_BYTES) return { ok: false, reason: "too_large" };

  const mime = typeof meta.mimetype === "string" ? meta.mimetype.toLowerCase() : "";
  if (mime && !ALLOWED_MIMES.includes(mime)) return { ok: false, reason: "bad_type" };

  return { ok: true };
}

/**
 * 上傳跑步紀錄（JSON only）
 *
 * 改造原因（需求 D）：原本收 FormData，整張圖片會穿過 Vercel Function，
 * 超過 Hobby 方案 4.5MB 上限時平台直接回 HTML 413（handler 根本沒執行），
 * 前端 res.json() 解析 HTML 拋錯 → 顯示無法診斷的「網路錯誤」。
 * 現在改為：瀏覽器 canvas 壓縮 → 直傳 Supabase Storage → 只把 path 以 JSON 送來。
 *
 * 契約：SPEC-R6.md §2.8
 */
/** 只接受 POST／DELETE：其他方法回統一 JSON 錯誤信封，避免 Next 預設 405 空 body 破壞 API 契約。 */
export async function GET() {
  return jsonMethodNotAllowed();
}

export async function POST(request: Request) {
  try {
    if (!isSupabaseConfigured) return jsonNotConfigured();

    const supabase = await createClient();
    if (!supabase) return jsonNotConfigured();

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return jsonUnauthenticated();

    // 明確拒絕 multipart/form-data：本 API 已改為 JSON only
    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("application/json")) {
      return jsonBadJson();
    }

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    /* --- km --- */
    const kmRaw = body.km;
    const km = typeof kmRaw === "number" ? kmRaw : Number(String(kmRaw ?? "").trim());
    if (!Number.isFinite(km) || km <= 0 || km > RULES.MAX_KM_PER_SUBMISSION) {
      return jsonValidation({}, "請填寫有效的公里數（0.01–200）。");
    }

    /* --- period_month --- */
    const month = String(body.period_month ?? currentMonth()).trim();
    if (!MONTH_RE.test(month)) {
      return jsonValidation({}, "月份格式錯誤。");
    }

    /* --- image_path：必須在呼叫者自己的目錄下 --- */
    const rawPath = body.image_path;
    let imagePath = typeof rawPath === "string" ? rawPath.trim() : "";
    // 去掉可能的 "./" 或 "/uid/..." 前綴混淆，只接受嚴格的 uid/ 開頭
    if (imagePath.startsWith("/")) imagePath = imagePath.slice(1);
    if (
      !imagePath ||
      imagePath.includes("..") ||
      !imagePath.startsWith(`${user.id}/`) ||
      !IMAGE_PATH_RE.test(imagePath)
    ) {
      return jsonValidation({}, "請重新上傳跑步截圖。");
    }

    const shot = await checkScreenshot(supabase, imagePath);
    if (!shot.ok) {
      if (shot.reason === "too_large") {
        return jsonValidation({}, "截圖檔案過大（上限 2MB），請重新上傳。");
      }
      if (shot.reason === "bad_type") {
        return jsonValidation({}, "截圖格式不支援，請上傳 JPG／PNG／WebP。");
      }
      return jsonValidation({}, "截圖上傳失敗，請重新上傳後再提交。");
    }

    /*
     * ISSUE-20：同一張截圖可以重複提交，每筆批准都各得里程與積分。
     * 上傳路徑帶時間戳時不會撞，但會員可以重送同一個 image_path。
     * 這裡擋「同一會員、同一 image_path 已有 pending/approved」的情況；
     * 被駁回的可以重新提交（合理的重試路徑）。
     * 併發雙擊的最終防線是 DB 唯一索引（見 migration-20261202-run-dedupe.sql）。
     */
    const { data: dup } = await supabase
      .from("run_submissions")
      .select("id, status")
      .eq("user_id", user.id)
      .eq("image_path", imagePath)
      .in("status", ["pending", "approved"])
      .limit(1);

    if (dup && dup.length > 0) {
      return jsonValidation(
        {},
        "這張截圖已經提交過了，請上傳新的紀錄截圖。"
      );
    }

    /* --- note --- */
    const rawNote = body.note;
    let note: string | null = null;
    if (typeof rawNote === "string" && rawNote.trim() !== "") {
      note = rawNote.trim().slice(0, 200);
    }

    const { error: insertError } = await supabase.from("run_submissions").insert({
      user_id: user.id,
      km,
      period_month: month,
      image_path: imagePath,
      note,
      status: "pending",
    });

    if (insertError) {
      // 唯一索引擋下的併發重複（ISSUE-20）→ 回可讀訊息，不要當 500
      if (insertError.code === "23505") {
        return jsonValidation({}, "這張截圖已經提交過了，請上傳新的紀錄截圖。");
      }
      return jsonInternal("POST /api/runs insert", insertError);
    }

    revalidatePath("/run");
    revalidatePath("/dashboard");
    revalidatePath("/leaderboard");

    return jsonOk({ message: `已提交 ${km} 公里，等待後台確認。` });
  } catch (err) {
    return jsonInternal("POST /api/runs", err);
  }
}

/** 刪除自己尚未審核的提交（§2.0：維持原邏輯與原 HTTP status 不變） */
export async function DELETE(request: Request) {
  try {
    const supabase = await createClient();
    if (!supabase) return jsonNotConfigured();

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return jsonUnauthenticated();

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) return jsonValidation({}, "缺少 id。");

    // 先確認這筆提交存在、屬於本人，且仍處於待審核狀態
    const { data: row } = await supabase
      .from("run_submissions")
      .select("id, image_path, status")
      .eq("id", id)
      .eq("user_id", user.id)
      .maybeSingle();

    if (!row)
      return jsonNotFound("找不到這筆提交，或它不屬於你。");

    if (row.status !== "pending")
      return jsonConflict("已審核的提交無法刪除。");

    const { error } = await supabase
      .from("run_submissions")
      .delete()
      .eq("id", id)
      .eq("user_id", user.id)
      .eq("status", "pending");

    if (error) return jsonInternal("DELETE /api/runs delete", error);

    if (row.image_path)
      await supabase.storage.from(BUCKET).remove([row.image_path]);

    revalidatePath("/run");
    revalidatePath("/dashboard");

    return jsonOk({ message: "已刪除該筆提交。" });
  } catch (err) {
    return jsonInternal("DELETE /api/runs", err);
  }
}
