/**
 * src/lib/admin-guard.ts — 後台新 API 共用的「先驗管理員」步驟
 *
 * 與 src/app/api/admin/review-run/route.ts 完全同一套順序：
 *   未連接 Supabase → 400、未登入 → 401、非管理員 → 403。
 * 差別只在於把重複的五段樣板收斂成一個函式，回傳 supabase client 與 actorId
 * （actorId 給 admin_audit_log 用）。
 *
 * 刻意不回傳任何錯誤細節給瀏覽器；細節只寫 server log（見 src/lib/api.ts）。
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import {
  jsonForbidden,
  jsonNotConfigured,
  jsonUnauthenticated,
} from "@/lib/api";

export type AdminAuthResult =
  | { ok: true; supabase: SupabaseClient; actorId: string }
  | { ok: false; res: Response };

/* =============================================================
 * 兩級管理員：模組權限
 *
 * 契約：supabase/migration-admin-levels.sql §4 admin_module_access(text)
 *   非管理員／無級別 → 'none'；第一級 → 'full'；
 *   第二級按模組：members/rewards = 'read'，其餘白名單 = 'full'，
 *   analytics/content/theme/audit/未知 = 'none'
 *
 * 【降級方向：fail-closed】
 * 只有「函式不存在」（migration 未跑，PGRST202 / 42883）才 fallback 'full'
 * —— 那是分級系統尚未部署，屬預期的降級，不能把站主鎖在門外。
 * 其餘任何錯誤（網路、權限、RPC 內部錯誤、例外、回傳形態不符）一律
 * 降級為 'none'（嚴格 fail-closed）：讀不到等級時寧可暫時拒絕，絕不放行。
 * QA10-3：從 'read' 收緊為 'none'，避免暫時性錯誤或異常回傳仍取得唯讀存取。
 * ============================================================= */

/**
 * 後台模組名（必須與 SQL 的 case 分支逐字一致）
 *
 * ⚠️ 新增／改變後台路由的模組歸屬時，**必須同一支 PR 同步更新兩個地方**：
 *    · src/app/admin/_components/adminModules.ts 的 PATH_MODULE（側欄與頁面 canView）
 *    · 本檔 authorizeModule / assertModuleAccess 的呼叫端（API 守衛）
 * 兩者不一致會出現「頁面看得到、按了 403」或反之。
 *
 * 這輪曾出現 3 次錯歸屬（point-rules / checkins / runs+sessions），全部靠
 * 「頁面實際打哪支 API × 該 API 的守衛模組」比對才發現 —— 單看頁面名稱看不出來
 * （/admin/checkins 聽起來像簽到管理，實際是 review 工作流；
 *   /admin/point-rules 聽起來像兌換，實際屬 points）。
 *
 * 反向提醒：有些頁面沒有對應 API（server component 直查 DB，例如 /admin/runs、
 * /admin/audit-log），那些頁面的模組守衛**只有 canView 一層**（RLS 只認 is_admin()），
 * 所以 PATH_MODULE 對它們是唯一防線，改動時要格外小心。
 */
export type AdminModule =
  | "analytics"
  | "schedule"
  | "events"
  | "members"
  | "review"
  | "points"
  | "rewards"
  | "commerce"
  | "content"
  | "slides"
  | "coaches"
  | "theme"
  | "audit"
  /*
   * errors（20261211）：自家錯誤記錄 /admin/errors。
   * SQL 端 admin_module_access 對第二級回 'read'（可看不可改），
   * 第一級 full。新增它的原因：錯誤記錄含會員回報的頁面路徑與訊息，
   * 不是每個第二級管理員都該能「標記已處理」（那會讓真的問題被蓋掉）。
   */
  | "errors";

/** 模組權限等級 */
export type ModuleAccess = "full" | "read" | "none";

/** 帶模組權限的授權結果（成功分支是 AdminAuthResult 成功分支的擴充） */
export type ModuleAuthResult =
  | ({
      ok: true;
      supabase: SupabaseClient;
      actorId: string;
    } & { access: ModuleAccess })
  | { ok: false; res: Response };

/** 函式不存在（migration 未跑）：42883 / PGRST202 */
function isFunctionMissing(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  if (code === "42883" || code === "PGRST202") return true;
  const message =
    "message" in error ? String((error as { message?: unknown }).message ?? "") : "";
  return /could not find the function|function .* does not exist/i.test(message);
}

/**
 * 查模組權限。永不出錯、永不拋出，但**降級方向是嚴格 fail-closed**：
 *   · 函式不存在（migration 未跑，42883 / PGRST202）→ 'full'（分級功能尚未部署，預期降級）
 *   · 其他任何錯誤（網路、權限、RPC 內部錯誤、例外）→ 'none'（拒絕存取）
 *   · 成功但仍不是合法值（形態不符）→ 'none'（不確定就拒絕）
 * 理由見檔頭「降級方向」。
 */
async function queryModuleAccess(
  supabase: SupabaseClient,
  module: AdminModule
): Promise<ModuleAccess> {
  try {
    const { data, error } = await supabase.rpc("admin_module_access", {
      p_module: module,
    });

    if (error) {
      // 分級功能未部署 = 預期降級，維持舊行為（只要是 admin 就全開）
      if (isFunctionMissing(error)) return "full";

      // 其餘一律嚴格 fail-closed：讀不到等級就不給任何存取權
      console.error(
        `[admin-guard] 等級讀取失敗（非預期／暫時性 DB 錯誤），降級為 none：` +
          `admin_module_access(${module}) code=${error.code ?? "unknown"} message=${error.message}`
      );
      return "none";
    }

    const value = String(data ?? "").trim().toLowerCase();
    if (value === "full" || value === "read" || value === "none") return value;

    // 回傳形態不符（理論上不會）→ 不確定就拒絕存取
    console.error(
      `[admin-guard] 等級讀取失敗（非法回傳值），降級為 none：admin_module_access(${module}) ` +
        `回傳非預期值 ${JSON.stringify(data)}`
    );
    return "none";
  } catch (err) {
    console.error(
      `[admin-guard] 等級讀取失敗（暫時性例外），降級為 none：admin_module_access(${module}) 例外`,
      err
    );
    return "none";
  }
}

/**
 * 只做模組檢查（授權已由呼叫端自己的邏輯完成）。
 * 給那些「自己內聯 getUser + role 檢查」的舊路由用。
 *
 * @returns null = 放行；Response = 應直接回傳的 403
 */
export async function assertModuleAccess(
  supabase: SupabaseClient,
  module: AdminModule,
  opts: { write?: boolean } = {}
): Promise<Response | null> {
  const access = await queryModuleAccess(supabase, module);
  if (access === "none") return jsonForbidden();
  if (access === "read" && opts.write === true) return jsonForbidden();
  return null;
}

/**
 * 管理員 + 模組權限（兩級管理員的主要入口）。
 *
 * 順序與 authorizeAdmin 完全一致：未設定 400 → 未登入 401 → 非管理員 403，
 * 之後才查模組權限（'none' → 403；'read' 但要寫 → 403）。
 */
export async function authorizeModule(
  module: AdminModule,
  opts: { write?: boolean } = {}
): Promise<ModuleAuthResult> {
  const auth = await authorizeAdmin();
  if (!auth.ok) return auth;

  const access = await queryModuleAccess(auth.supabase, module);
  if (access === "none") return { ok: false, res: jsonForbidden() };
  if (access === "read" && opts.write === true) return { ok: false, res: jsonForbidden() };

  return { ok: true, supabase: auth.supabase, actorId: auth.actorId, access };
}

export async function authorizeAdmin(): Promise<AdminAuthResult> {
  if (!isSupabaseConfigured) return { ok: false, res: jsonNotConfigured() };

  const supabase = await createClient();
  if (!supabase) return { ok: false, res: jsonNotConfigured() };

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, res: jsonUnauthenticated() };

  const { data: profile } = await supabase
    .from("profiles")
    .select("role, status")
    .eq("id", user.id)
    .maybeSingle();

  if (profile?.role !== "admin") return { ok: false, res: jsonForbidden() };
  if (profile.status && profile.status !== "active") {
    return { ok: false, res: jsonForbidden() };
  }

  return { ok: true, supabase, actorId: user.id };
}
