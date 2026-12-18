import { revalidatePath } from "next/cache";
import { authorizeModule } from "@/lib/admin-guard";
import { writeAuditLog } from "@/lib/audit";
import { hasColumn } from "@/lib/schema-probe";
import {
  jsonBadJson,
  jsonDbError,
  jsonErr,
  jsonMethodNotAllowed,
  jsonOk,
  jsonValidation,
  readJson,
} from "@/lib/api";

/**
 * 教練資料 CRUD（僅管理員）
 *
 * 對應需求：站主要上載教練相片並填寫教練資料（姓名、專長、簡介等），
 * 於前台「教練介紹」頁展示。
 *
 * 沿用既有後台 API 的安全模式：
 *  - isSupabaseConfigured 先行檢查
 *  - auth.getUser() → profiles.role 必須是 admin
 *  - readJson() 防畸形 body（避免裸奔 500 空 body）
 *  - 全程 try/catch
 *
 * ⚠️ 需先執行 supabase/migration-coaches.sql 建立 coaches 表，
 *    否則這裡會回傳資料庫錯誤。
 */

/** 安全取字串（去除前後空白） */
function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 安全取整數並夾在 [min, max] */
function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/**
 * ISSUE-47（殘留）：原本這裡自己複製了一份「未設定→401→非管理員→模組權限」，
 * 與 lib/admin-guard.ts 的 authorizeModule 完全同構，只是回傳形狀是 `{ error }`。
 * 現在改成委派共用實作，**保留 `{ error }` 形狀**，呼叫端一行都不用改。
 */
async function requireAdmin(opts: { write?: boolean } = {}) {
  const guard = await authorizeModule("coaches", { write: Boolean(opts.write) });
  if (!guard.ok) return { error: guard.res } as const;

  // actorId 給 admin_audit_log 用：教練資料直接顯示在公開的 /coaches
  // （含頁尾的「關於我們」區塊；/about 已下架為永久轉址，不必再 revalidate）
  return { supabase: guard.supabase, actorId: guard.actorId } as const;
}

function revalidateCoachPages() {
  revalidatePath("/coaches");
  revalidatePath("/admin/coaches");
}

export async function POST(request: Request) {
  try {
    const guard = await requireAdmin({ write: true });
    if (guard.error) return guard.error;
    const { supabase, actorId } = guard;

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    const name = text(body.name);
    if (!name) return jsonValidation({}, "請填寫教練姓名。");
    if (name.length > 60) return jsonValidation({}, "教練姓名過長（上限 60 字）。");

    /*
     * ISSUE-98：photo_path 原本零驗證，任何字串都能寫進 DB，
     * 之後前台 <img src> 直接使用，等於開放任意路徑／外部 URL。
     * 這裡只接受上傳器產生的格式：coaches/<檔名>.<jpg|jpeg|png|webp>，禁止 ..、協議前綴。
     */
    const rawPhoto = text(body.photo_path);
    let photoPath: string | null = null;
    if (rawPhoto) {
      if (
        rawPhoto.length > 200 ||
        rawPhoto.includes("..") ||
        !/^coaches\/[\w.-]+\.(jpg|jpeg|png|webp)$/i.test(rawPhoto)
      ) {
        return jsonValidation(
          { photo_path: "相片路徑格式不正確，請重新上傳。" },
          "相片路徑格式不正確，請重新上傳。"
        );
      }
      photoPath = rawPhoto;
    }

    /*
     * 教練頭像（2026-12-18，migration-20261218-coach-avatar.sql 新增 coaches.avatar_path）：
     * 驗證口徑與 photo_path 完全一致——只接受上傳器產生的
     * coaches/<檔名>.<jpg|jpeg|png|webp>，禁止 .. 與外部 URL。
     */
    const rawAvatar = text(body.avatar_path);
    let avatarPath: string | null = null;
    if (rawAvatar) {
      if (
        rawAvatar.length > 200 ||
        rawAvatar.includes("..") ||
        !/^coaches\/[\w.-]+\.(jpg|jpeg|png|webp)$/i.test(rawAvatar)
      ) {
        return jsonValidation(
          { avatar_path: "頭像路徑格式不正確，請重新上傳。" },
          "頭像路徑格式不正確，請重新上傳。"
        );
      }
      avatarPath = rawAvatar;
    }

    /*
     * 先問後寫（同 api/admin/slides/route.ts 的做法）：未跑 migration-20261218-coach-avatar.sql
     * 時 coaches 沒有 avatar_path 欄，硬寫會讓整支 update／insert 42703 → 400
     * （管理員連姓名都改不了）。缺欄就把 avatar_path 從 payload 剝走；
     * 有上傳頭像但未啟用時，成功訊息會明確說明（見下方 avatarPending）。
     */
    const withAvatar = await hasColumn("coaches", "avatar_path");

    const payload = {
      name,
      specialty: text(body.specialty).slice(0, 120) || null,
      bio: text(body.bio).slice(0, 2000) || null,
      photo_path: photoPath,
      ...(withAvatar ? { avatar_path: avatarPath } : {}),
      sort_order: clampInt(body.sort_order, 0, -99999, 99999),
      is_visible: body.is_visible !== false,
    };

    const avatarPending =
      !withAvatar && avatarPath
        ? "（頭像欄位尚未啟用，今次未儲存頭像；請先執行 supabase/migration-20261218-coach-avatar.sql）"
        : "";

    const id = text(body.id);

    if (id) {
      /*
       * ISSUE-98：原本 update 不看「影響幾列」，id 不存在也照樣回成功並寫一筆
       * 「更新教練」稽核——等於製造假紀錄。改成 select 回受影響列，0 列即 404。
       */
      const { data: updated, error } = await supabase
        .from("coaches")
        .update(payload)
        .eq("id", id)
        .select("id");
      if (error) return jsonDbError("POST /api/admin/coaches update", error);
      if (!updated || updated.length === 0) {
        return jsonErr("找不到這位教練，可能已被刪除。", "NOT_FOUND", 404);
      }
      revalidateCoachPages();
      await writeAuditLog(supabase, actorId, "coaches", "update", `更新教練「${name}」`);
      return jsonOk({ message: `教練資料已更新。${avatarPending}`, id });
    }

    // 新增
    const { data, error } = await supabase
      .from("coaches")
      .insert(payload)
      .select("id")
      .maybeSingle();
    if (error) return jsonDbError("POST /api/admin/coaches insert", error);
    revalidateCoachPages();
    await writeAuditLog(supabase, actorId, "coaches", "create", `新增教練「${name}」`);
    return jsonOk({ message: `教練已新增。${avatarPending}`, id: data?.id ?? null });
  } catch {
    return jsonErr("伺服器錯誤，請稍後再試。", "INTERNAL", 500);
  }
}

export async function DELETE(request: Request) {
  try {
    const guard = await requireAdmin({ write: true });
    if (guard.error) return guard.error;
    const { supabase, actorId } = guard;

    const id = new URL(request.url).searchParams.get("id") ?? "";
    if (!id) return jsonValidation({}, "缺少教練 id。");

    // 稽核摘要用教練名稱（不寫 UUID）；查不到就退回通用描述
    let coachLabel = "未知教練";
    try {
      const { data: coachRow } = await supabase
        .from("coaches")
        .select("name")
        .eq("id", id)
        .maybeSingle();
      coachLabel =
        ((coachRow as { name?: string | null } | null)?.name ?? "").trim() || coachLabel;
    } catch {
      /* 退回通用描述 */
    }

    // ISSUE-98：刪除同樣確認真的有列被刪，否則不寫「已刪除」的假稽核
    const { data: deleted, error } = await supabase
      .from("coaches")
      .delete()
      .eq("id", id)
      .select("id");
    if (error) return jsonDbError("DELETE /api/admin/coaches delete", error);
    if (!deleted || deleted.length === 0) {
      return jsonErr("找不到這位教練，可能已被刪除。", "NOT_FOUND", 404);
    }

    revalidateCoachPages();
    // 摘要只留 id：刪除後已查不到姓名，硬查一次反而多一次失敗點
    await writeAuditLog(supabase, actorId, "coaches", "delete", `刪除教練「${coachLabel}」`);
    return jsonOk({ message: "教練已刪除。" });
  } catch {
    return jsonErr("伺服器錯誤，請稍後再試。", "INTERNAL", 500);
  }
}

export async function GET() {
  // 先鑑權再回 405：與 events/route.ts 的處理一致。
  // 匿名請求應該得到 401（未登入），而不是 405（不支援此方法）——
  // 405 會讓未登入者知道「這個端點存在但方法不對」，屬於不必要的信息洩漏；
  // 順序反了也會讓「權限測試」誤判（401 與 405 是兩種不同的結論）。
  const guard = await requireAdmin();
  if ("error" in guard) return guard.error;
  return jsonMethodNotAllowed();
}

export async function PUT() {
  // 先鑑權再回 405（與上方 GET 同一理由：匿名請求應該得到 401「未登入」，
  // 而不是 405「不支援此方法」——405 會洩漏「這個端點存在但方法不對」，
  // 順序反了亦會讓權限測試誤判；已登入管理員仍回 405，行為不變）。
  const guard = await requireAdmin();
  if ("error" in guard) return guard.error;
  return jsonMethodNotAllowed();
}
