/**
 * /api/admin/members — 會員管理（管理員限定，v2 完整 CRUD）
 *
 * GET    ?q=&role=&status=&page=&limit=
 *        → RPC admin_list_members
 *        → { ok: true, data: { members, total, page, limit, has_service_role } }
 * POST   { email, password, display_name?, role? }   → 建立帳號（需 service_role）
 * PATCH  { userId, display_name?, phone?, role?, status?, status_reason?,
 *          points_delta?, points_reason?, is_test? }
 *        → RPC admin_update_member（有會員欄位時）
 *        → RPC admin_adjust_points（有 points_delta 時；非零整數且 |delta| ≤ 10000）
 *        → RPC admin_set_member_test（有 is_test 時；true = 不計入公開排行榜）
 *        三段一律依序執行，任一段失敗回 400 並標明是哪一段。
 * PATCH  { userId, total_km, km_reason }（P1-1 更正總里程，只能單獨送出）
 *        → RPC admin_correct_member_km（見 supabase/migration-member-km-correction.sql）
 *        → { ok:true, data:{ member, total_km }, message:"已更正總里程：原 0.5 km → 新 0 km。" }
 *        誤按核准跑步提交後，這是唯一能把 profiles.total_km 改回去的入口：
 *        會員自己改會被 guard 觸發器還原、admin_update_member 沒有這個參數、
 *        profiles 的 RLS 也只允許本人更新。所以「更正」必須走 security definer RPC。
 * DELETE ?userId=  → 有 service_role：auth.admin.deleteUser + admin_delete_member
 *                    沒有：RPC admin_purge_member（SECURITY DEFINER，自己刪
 *                          auth.users，見 supabase/migration-member-purge.sql）；
 *                          函式不存在／權限不足才降級軟刪除（status='disabled'）
 *
 * 契約：
 *  - 鑑權與錯誤信封复刻 /api/admin/site-content（authorizeAdmin + lib/api）
 *  - RLS 只有「本人可更新」政策，管理員改他人列一律走 security definer RPC
 *    （見 supabase/migration-admin-members-v2.sql）
 *  - RPC 以 P0001 raise 的業務規則錯誤 → 400（找不到 → 404）
 *  - 建立／刪除 auth 使用者需要 service_role；本站只有 anon key，
 *    未配置 SUPABASE_SERVICE_ROLE_KEY 時：
 *      POST   → 501 SERVICE_ROLE_REQUIRED（不可假裝成功）
 *      DELETE → 走 SECURITY DEFINER RPC admin_purge_member 真正永久刪除；
 *               RPC 不存在（尚未跑 migration-member-purge.sql）時才降級為
 *               status='disabled' 軟刪除，並在回應的 note 說明要跑哪支 SQL
 *  - 成功後寫一筆 admin_audit_log（module=members，
 *    action=create/update/adjust_points/set_test/correct-km/delete/soft_delete；
 *    best-effort，見 src/lib/audit.ts）
 *
 * H6：全部包 try/catch，任何情況都回 JSON，不讓例外裸奔成 HTML 500。
 */

import { NextResponse } from "next/server";
import { authorizeModule } from "@/lib/admin-guard";
import { revalidatePath, revalidateTag } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient, isServiceRoleConfigured } from "@/lib/supabase/admin";
import { HYROX_RESULTS_TAG } from "@/lib/queries";
import {
  isUuid,
  jsonBadJson,
  jsonErr,
  jsonForbidden,
  jsonInternal,
  jsonNotFound,
  jsonOk,
  jsonValidation,
  readJson,
} from "@/lib/api";
import { writeAuditLog } from "@/lib/audit";

/**
 * DB 的 admin_level 是 smallint（check 約束只允許 1/2/null），但 TS 從
 * supabase-js 拿到的是 `number | null`。這裡收窄成契約型別；
 * 遇到不該存在的值（例如 3）回 undefined —— 當成「沒有這一欄」，
 * 比硬塞一個非法值讓前端顯示錯誤級別安全。
 */
function toAdminLevel(value: unknown): 1 | 2 | null | undefined {
  if (value === 1 || value === 2) return value;
  if (value === null) return null;
  return undefined;
}

type MemberRow = {
  member_id: string;
  display_name: string | null;
  email: string | null;
  phone?: string | null;
  role: "member" | "admin";
  status: "active" | "suspended" | "disabled";
  status_reason: string | null;
  points: number;
  total_km: number | string;
  /**
   * 測試帳號旗標（supabase/migration-profile-test-flag.sql）。
   * optional 是因為「站主還沒跑該 migration」時 RPC 不會回這一欄；
   * 對外回應一律補成 boolean（見 GET 的 map），契約不因 schema 版本而變。
   */
  is_test?: boolean;
  /**
   * 管理員級別（supabase/migration-admin-levels.sql）：1=最高級、2=第二級、null=非管理員。
   * **刻意保留 undefined 的語意**：undefined = 該欄位不存在（migration 未跑），
   * null = 有這一欄但值為空。前端（MemberDrawer）靠這個區分「未跑 migration」
   * 與「未分級」，所以這裡不能寫 `?? null`（那會把兩者混為一談）。
   */
  admin_level?: 1 | 2 | null;
  created_at: string;
  last_sign_in_at: string | null;
  run_count: number | string;
  checkin_count: number | string;
  coupon_count: number | string;
  total_count?: number | string;
};

/** admin_get_member 回傳的 jsonb 形狀 */
type MemberDetail = {
  id: string;
  display_name: string | null;
  email: string | null;
  phone: string | null;
  role: MemberRow["role"];
  status: MemberRow["status"];
  status_reason: string | null;
  status_updated_at: string | null;
  points: number;
  total_km: number | string;
  created_at: string;
  last_sign_in_at: string | null;
  counts?: Record<string, number | string | null>;
  recent_runs?: unknown[];
  recent_checkins?: unknown[];
};

type RpcError = { code?: string | null; message?: string | null };

const ROLES = ["member", "admin"] as const;
const STATUSES = ["active", "suspended", "disabled"] as const;

type Role = (typeof ROLES)[number];
type MemberStatus = (typeof STATUSES)[number];

/** Supabase 設定檢查 → 未登入 401 → 非管理員 403（复刻 site-content） */
async function authorizeAdmin(opts: { write?: boolean } = {}) {
  // 權限判定統一由 src/lib/admin-guard.ts 的 authorizeModule 提供（ISSUE-47）；
  // 函式名與回傳形狀刻意維持原樣，呼叫端一行都不用改。
  const guard = await authorizeModule("members", { write: Boolean(opts.write) });
  if (!guard.ok) return { res: guard.res } as const;
  return { supabase: guard.supabase, actorId: guard.actorId } as const;
}

type Authorized = Awaited<ReturnType<typeof authorizeAdmin>>;

/** 501：需要 service_role 但沒配置（不可假裝成功） */
function jsonServiceRoleRequired(
  error = "未設定 SUPABASE_SERVICE_ROLE_KEY，無法新增帳號。"
) {
  return NextResponse.json(
    { ok: false, code: "SERVICE_ROLE_REQUIRED", error },
    { status: 501 }
  );
}

/**
 * RPC 錯誤對映：
 * - P0001 + 「找不到／不存在」→ 404
 * - 其餘 P0001（業務規則，例如「至少要保留一位管理員」）→ 400，訊息直接顯示
 * - 其他 → 500（真實錯誤只寫 server log）
 */
function rpcFailure(where: string, error: RpcError) {
  if (error?.code === "P0001") {
    const message = error.message ?? "";
    if (/找不到|不存在/.test(message)) {
      return jsonNotFound(message || "找不到這筆資料。");
    }
    return jsonValidation({}, message || "操作被拒絕。");
  }

  // 常見「部署了程式但沒跑 SQL」的情境 → 給管理員可照做的中文提示，
  // 不要只丟一句「伺服器錯誤」。這些訊息只會出現在已驗證的 admin 介面。
  const code = error?.code ?? "";
  const raw = error?.message ?? "";
  let hint = "";

  if (code === "PGRST202" || /could not find the function/i.test(raw)) {
    hint =
      "資料庫尚未建立 admin_* 函式。請到 Supabase → SQL Editor 執行 supabase/migration-admin-members-v2.sql，完成後重新整理本頁。";
  } else if (code === "PGRST203") {
    hint =
      "資料庫存在多個同名函式（多載衝突）。請重新執行 supabase/migration-admin-members-v2.sql（檔內會先刪除舊的 3 參數版本）。";
  } else if (code === "42501") {
    hint =
      "資料庫權限不足（函式 execute 授權缺失）。請重新執行 supabase/migration-admin-members-v2.sql。";
  } else if (code === "42703") {
    hint =
      "資料庫缺少 profiles.status 等欄位。請執行 supabase/migration-admin-members-v2.sql。";
  } else if (code === "42P01") {
    hint = "資料庫缺少資料表。請先執行 supabase/schema.sql。";
  } else if (code === "PGRST301" || /JWT expired/i.test(raw)) {
    hint = "登入狀態已過期，請重新登入後再試。";
  }

  if (hint) {
    console.error(`[api] ${where} rpc 結構不符:`, code, raw);
    return jsonErr(hint, "SCHEMA_OUTDATED", 503);
  }

  return jsonInternal(where, error);
}

/** 解析整數 query 參數；缺值或非數字用預設值，並夾在 [min, max] */
function parseIntParam(
  raw: string | null,
  fallback: number,
  min: number,
  max: number
): number {
  if (raw === null || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), min), max);
}

/** 合法角色 → 正規化值；不合法／缺值 → null */
function parseRole(raw: unknown): Role | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  return (ROLES as readonly string[]).includes(v) ? (v as Role) : null;
}

/** 合法狀態 → 正規化值；不合法／缺值 → null */
function parseStatus(raw: unknown): MemberStatus | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  return (STATUSES as readonly string[]).includes(v) ? (v as MemberStatus) : null;
}

/** 可為 null 的字串欄位：undefined／null → null；其餘 trim 並截斷 */
function optionalText(raw: unknown, max = 80): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim();
  if (v === "") return null;
  return v.slice(0, max);
}

/**
 * 更新用的字串欄位：只有「非字串／undefined」才算 null（= 不改）；
 * 空字串要保留，RPC 會把它當成「清空這一欄」。
 * （若沿用 optionalText，管理員就永遠清不掉會員的顯示名稱。）
 */
function textOrNull(raw: unknown, max = 80): string | null {
  if (typeof raw !== "string") return null;
  return raw.trim().slice(0, max);
}

/**
 * 里程數字轉文字：0 → "0"、0.5 → "0.5"（最多一位小數，不帶多餘的 .0）
 * 稽核摘要與回應訊息都用它，避免出現「原 0.50 km → 新 0.00 km」這種難讀的字串。
 */
function kmText(value: number): string {
  const n = Math.round((Number.isFinite(value) ? value : 0) * 10) / 10;
  return `${n}`;
}

/**
 * 把 admin_get_member 的 jsonb 攤平成「列表列」格式：
 * 前端會員列表／編輯對話框都用 member_id + run_count/checkin_count/coupon_count，
 * 直接在 API 這一層對齊，避免前端要記兩套欄位名（id vs member_id）。
 */
function toMemberRow(detail: MemberDetail): MemberRow {
  const counts = detail.counts ?? {};
  return {
    member_id: detail.id,
    display_name: detail.display_name,
    email: detail.email,
    phone: detail.phone,
    role: detail.role,
    status: detail.status,
    status_reason: detail.status_reason,
    points: Number(detail.points ?? 0),
    total_km: detail.total_km ?? 0,
    created_at: detail.created_at,
    last_sign_in_at: detail.last_sign_in_at,
    run_count: Number(counts.run_count ?? 0),
    checkin_count: Number(counts.checkin_count ?? 0),
    coupon_count: Number(counts.coupon_count ?? 0),
  };
}

/* =============================================================
 * GET — 會員列表（搜尋 / 篩選 / 分頁）
 * ============================================================= */
export async function GET(request: Request) {
  try {
    const auth = (await authorizeAdmin()) as Authorized;
    if ("res" in auth) return auth.res;
    const { supabase } = auth;

    const url = new URL(request.url);
    const search = optionalText(url.searchParams.get("q"), 80);

    // 篩選值非法時視同「不篩選」（與 RPC 行為一致，不因舊前端 crash）
    const role = parseRole(url.searchParams.get("role"));
    const status = parseStatus(url.searchParams.get("status"));

    const page = parseIntParam(url.searchParams.get("page"), 1, 1, 1_000_000);
    const limit = parseIntParam(url.searchParams.get("limit"), 20, 1, 100);
    const offset = (page - 1) * limit;

    const { data, error } = await supabase.rpc("admin_list_members", {
      p_search: search,
      p_role: role,
      p_status: status,
      p_limit: limit,
      p_offset: offset,
    });
    if (error) return rpcFailure("GET /api/admin/members rpc", error);

    const rows = (Array.isArray(data) ? data : []) as MemberRow[];

    // 遷移期相容：站主若還沒跑 migration-profile-test-flag.sql，
    // admin_list_members 不會回 is_test，但 profiles.is_test 這一欄可能已經存在
    // （本專案的過渡狀態：欄位先到、RPC 後到）。此時補一次直讀，
    // 讓後台顯示的旗標與 DB 一致；真的沒有這一欄（42703）就維持 false。
    // 只有在「有列缺 is_test」時才會多打這一次查詢，正常情況（跑完 SQL）不會發生。
    if (rows.length > 0 && rows.some((row) => row.is_test === undefined)) {
      const ids = rows.map((row) => row.member_id).filter(Boolean);
      const { data: flags, error: flagError } = await supabase
        .from("profiles")
        .select("id, is_test")
        .in("id", ids);
      if (!flagError && Array.isArray(flags)) {
        const byId = new Map<string, boolean>();
        for (const flag of flags as { id: string; is_test?: boolean }[]) {
          byId.set(flag.id, flag.is_test === true);
        }
        for (const row of rows) row.is_test = byId.get(row.member_id) ?? false;
      } else if (flagError && flagError.code !== "42703") {
        // 只寫 server log：列表本身已經拿到了，旗標退回 false 不該讓整頁失敗
        console.warn(
          `[api] GET /api/admin/members is_test 補讀失敗：code=${flagError.code ?? "-"}`
        );
      }
    }

    // 【P2-2】admin_level：profiles 直查是權威來源，不依賴 RPC migration。
    // admin_list_members 的 returns table 要等站主貼 migration-admin-levels-rpc.sql
    // 才會多這一欄；但 profiles.admin_level 這「列」在已貼的
    // migration-admin-levels.sql 就已存在。
    // 若等 RPC，站主推了程式碼卻看不到級別，會以為壞了。
    // 成本：一次 in(...) 查詢（10 列可忽略）；RPC 有值也覆蓋，不一致以 profiles 為準。
    // 42703（欄位真的不存在＝migration 完全沒跑）→ 保持 undefined，
    // 前端據此顯示「migration 未跑」提示（那時提示才是誠實的）。
    if (rows.length > 0) {
      const ids = rows.map((row) => row.member_id).filter(Boolean);
      const { data: levels, error: levelError } = await supabase
        .from("profiles")
        .select("id, admin_level")
        .in("id", ids);
      if (!levelError && Array.isArray(levels)) {
        const byId = new Map<string, number | null>();
        for (const rec of levels as { id: string; admin_level?: number | null }[]) {
          // 用 has() 區分「查到 null」與「沒查到」，不能靠 get() 的回傳值判斷
          byId.set(rec.id, rec.admin_level ?? null);
        }
        for (const row of rows) {
          if (byId.has(row.member_id)) {
            row.admin_level = toAdminLevel(byId.get(row.member_id));
          }
        }
      } else if (levelError && levelError.code !== "42703") {
        console.warn(
          `[api] GET /api/admin/members admin_level 補讀失敗：code=${levelError.code ?? "-"}`
        );
      }
    }

    // total_count 是 count(*) over() 的分頁總數；只取第一列，並從成員物件移除
    const total = rows.length > 0 ? Number(rows[0].total_count ?? 0) : 0;
    const members: MemberRow[] = rows.map((row) => {
      const member = { ...row };
      delete member.total_count;
      // is_test：RPC 缺這一欄（尚未跑 migration-profile-test-flag.sql）時視為 false。
      // 重要：無論如何都要在回應裡出現這個 key，前端才不用分辨 schema 版本。
      member.is_test = row.is_test === true;
      return member;
    });

    return jsonOk({
      data: {
        members,
        total,
        page,
        limit,
        has_service_role: isServiceRoleConfigured,
      },
    });
  } catch (err) {
    return jsonInternal("GET /api/admin/members", err);
  }
}

/* =============================================================
 * POST — 建立會員帳號（需 service_role）
 * ============================================================= */
export async function POST(request: Request) {
  try {
    const auth = (await authorizeAdmin({ write: true })) as Authorized;
    if ("res" in auth) return auth.res;
    const { supabase, actorId } = auth;

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    const email =
      typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const displayName = optionalText(body.display_name, 80);
    const roleRaw = body.role;
    const role = parseRole(roleRaw) ?? "member";

    const fields: Record<string, string> = {};
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      fields.email = "請輸入有效的電郵地址。";
    }
    if (password.length < 8) {
      fields.password = "密碼至少 8 個字元。";
    }
    if (roleRaw !== undefined && roleRaw !== null && parseRole(roleRaw) === null) {
      fields.role = "角色只能是 member 或 admin。";
    }

    /*
     * admin_level（2026-12-01 修正）
     *
     * 事故：用後台新增管理員時只寫了 role='admin'，admin_level 留在 NULL。
     * admin_module_access() 對「無級別」是 fail closed 回 'none'，
     * 於是新管理員登入後每個模組都被擋，等於沒有權限。
     *
     * 修法：role='admin' 且呼叫端沒指定級別 → 預設 2（第二級）。
     * 不可能預設 1：第一級依設計只能由 SQL 維護（見 migration-admin-levels.sql §5），
     * API 一旦能給 1，就是一條提權路徑。呼叫端若明確送 1 → 400。
     */
    let adminLevel: 2 | null = null;
    if (role === "admin") {
      const rawLevel = body.admin_level;
      if (rawLevel === undefined || rawLevel === null) {
        adminLevel = 2;
      } else if (rawLevel === 2) {
        adminLevel = 2;
      } else {
        fields.admin_level = "新增管理員只接受第二級（第一級只能由 SQL 維護）。";
      }
    }

    if (Object.keys(fields).length > 0) return jsonValidation(fields);

    // 沒有 service_role 就無法建立 auth 使用者 —— 明確拒絕，不回假成功
    if (!isServiceRoleConfigured) return jsonServiceRoleRequired();

    const adminClient = createAdminClient();

    const { data: created, error: createError } =
      await adminClient.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: displayName ? { display_name: displayName } : {},
      });

    if (createError) {
      const msg = createError.message ?? "";
      if (
        createError.code === "email_exists" ||
        /already (been )?registered|already exists|duplicate/i.test(msg)
      ) {
        return jsonValidation({ email: "此電郵已被註冊，請改用其他電郵。" });
      }
      return jsonInternal("POST /api/admin/members createUser", createError);
    }

    const newUserId = created.user?.id;
    if (!newUserId) {
      return jsonInternal("POST /api/admin/members createUser", {
        message: "createUser 沒有回傳 user.id",
      });
    }

    // 觸發器 handle_new_user 已用 user_metadata.display_name 建好 member 列；
    // 這裡補上最終的 display_name / role（service_role 會 bypass RLS，
    // auth.uid() 為 null 時 guard 觸發器直接放行）。
    // admin_level 一定要在同一次 update 寫入（或留給下面補），不能只給 role：
    // 只給 role 會留下 admin + NULL，該帳號登入後所有後台模組都會被擋。
    const { error: profileError } = await adminClient
      .from("profiles")
      .update({
        ...(displayName ? { display_name: displayName } : {}),
        role,
        ...(adminLevel !== null ? { admin_level: adminLevel } : {}),
      })
      .eq("id", newUserId);

    if (profileError) {
      /*
       * ISSUE-99：這一步失敗時，「auth 帳號已建立、profile 沒補好」的半成品狀態
       * 原本只寫 server log，稽核表完全沒有紀錄——事後查「這個帳號是誰建的、
       * 為什麼角色是會員」會查不到。這裡補一筆失敗稽核再回 500。
       */
      await writeAuditLog(
        supabase,
        actorId,
        "members",
        "create-partial-fail",
        `手動建帳號半成品：auth 使用者 ${newUserId} 已建立，但 profile 更新失敗（${profileError.message}），需人工補正`
      );
      return jsonInternal("POST /api/admin/members update profile", profileError);
    }

    await writeAuditLog(
      supabase,
      actorId,
      "members",
      "create",
      `新增會員 ${email}${
        role === "admin" ? "（管理員，第二級 — 已連帶設定 admin_level=2）" : ""
      }。`
    );

    return jsonOk({
      data: {
        member: {
          member_id: newUserId,
          id: newUserId,
          email,
          display_name: displayName,
          role,
          // 與上面寫入的值一致；讓前端不必再查一次就能顯示「第二級」
          admin_level: adminLevel,
          status: "active",
        },
      },
      message:
        role === "admin"
          ? "已新增管理員帳號（第二級）。"
          : "已新增會員帳號。",
    });
  } catch (err) {
    return jsonInternal("POST /api/admin/members", err);
  }
}

/* =============================================================
 * PATCH — 更新會員資料 / 角色 / 狀態
 * ============================================================= */
export async function PATCH(request: Request) {
  try {
    const auth = (await authorizeAdmin({ write: true })) as Authorized;
    if ("res" in auth) return auth.res;
    const { supabase, actorId } = auth;

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    const userId = typeof body.userId === "string" ? body.userId.trim() : "";
    if (!isUuid(userId)) {
      return jsonValidation({ userId: "會員編號格式錯誤。" });
    }

    const fields: Record<string, string> = {};
    const roleRaw = body.role;
    const statusRaw = body.status;
    const role = parseRole(roleRaw);
    const status = parseStatus(statusRaw);

    if (roleRaw !== undefined && roleRaw !== null && role === null) {
      fields.role = "角色只能是 member 或 admin。";
    }
    if (statusRaw !== undefined && statusRaw !== null && status === null) {
      fields.status = "狀態只能是 active、suspended 或 disabled。";
    }
    if (Object.keys(fields).length > 0) return jsonValidation(fields);

    // 積分調整（選填）：非零整數，絕對值 ≤ 10000（RPC 另有 is_admin 與 delta≠0 閘門）
    let pointsDelta: number | null = null;
    const pointsDeltaRaw = body.points_delta;
    if (pointsDeltaRaw !== undefined && pointsDeltaRaw !== null) {
      if (
        typeof pointsDeltaRaw !== "number" ||
        !Number.isInteger(pointsDeltaRaw) ||
        pointsDeltaRaw === 0 ||
        Math.abs(pointsDeltaRaw) > 10000
      ) {
        fields.points_delta = "積分調整值必須是 -10000 到 10000 之間的非零整數。";
      } else {
        pointsDelta = pointsDeltaRaw;
      }
    }
    if (Object.keys(fields).length > 0) return jsonValidation(fields);

    // 測試帳號旗標（選填）：只接受真正的 boolean。
    // 不接受 "true"/"1"/1 之類的寬鬆輸入 —— 這個旗標會把會員從公開榜單移除，
    // 寧可 400 也不要靠隱式轉型去猜使用者意思。
    let isTest: boolean | null = null;
    const isTestRaw = body.is_test;
    if (isTestRaw !== undefined && isTestRaw !== null) {
      if (typeof isTestRaw !== "boolean") {
        fields.is_test = "測試帳號旗標只能是 true 或 false。";
      } else {
        isTest = isTestRaw;
      }
    }
    if (Object.keys(fields).length > 0) return jsonValidation(fields);

    const displayName = textOrNull(body.display_name, 80);
    // undefined → null（保留原值）；空／全空白字串 → ""（通知 RPC 清空電話）
    const phone =
      body.phone === undefined
        ? null
        : typeof body.phone === "string" && body.phone.trim() === ""
          ? ""
          : textOrNull(body.phone, 30);
    const statusReason = textOrNull(body.status_reason, 200);
    const pointsReason = optionalText(body.points_reason, 200) ?? "管理員手動調整";

    const hasPointsDelta = pointsDelta !== null;
    const hasTestChange = isTest !== null;
    const hasProfileChanges =
      displayName !== null ||
      phone !== null ||
      role !== null ||
      status !== null ||
      statusReason !== null;

    /* ---------- 總里程更正（P1-1）：只能單獨送出 ----------
     * 為什麼不允許和其他欄位一起送：
     *  - 這支 RPC 只改 total_km、刻意不碰 points（見 migration 檔頭），
     *    若同一請求又帶 points_delta，管理員會誤以為「里程與積分一起回退了」。
     *  - 稽核摘要要保持一句話講一件事，事後追查才不會混淆。
     * 前端（MemberKmDialog）就是單獨送這三個欄位。
     */
    const hasKmRaw = body.total_km !== undefined && body.total_km !== null;
    let totalKm: number | null = null;
    let kmReason: string | null = null;
    if (hasKmRaw) {
      const raw = body.total_km;
      const reasonRaw =
        typeof body.km_reason === "string" ? body.km_reason.trim() : "";

      if (hasPointsDelta || hasTestChange || hasProfileChanges) {
        fields.total_km = "總里程更正需單獨送出，請分開操作。";
      } else if (typeof raw !== "number" || !Number.isFinite(raw)) {
        fields.total_km = "總里程必須是數字。";
      } else if (raw < 0 || raw > 10000) {
        fields.total_km = "總里程必須介於 0 到 10000 公里之間。";
      } else if (Math.abs(Math.round(raw * 10) / 10 - raw) > 1e-9) {
        fields.total_km = "總里程最多一位小數。";
      } else {
        totalKm = Math.round(raw * 10) / 10;
      }

      if (reasonRaw.length < 4) {
        fields.km_reason = "請填寫更正原因（至少 4 個字）。";
      } else if (reasonRaw.length > 200) {
        fields.km_reason = "更正原因不可超過 200 個字。";
      } else {
        kmReason = reasonRaw;
      }
    }
    if (Object.keys(fields).length > 0) return jsonValidation(fields);

    const hasKmCorrection = totalKm !== null;

    /* ---------- 管理員級別（兩級管理員）：只接受 0 或 2，且必須單獨送出 ----------
     * 0 = 取消管理員（落地成 role='member', admin_level=null）
     * 2 = 設為第二級（role='admin', admin_level=2）
     * 不允許 1：第一級只能由 SQL 維護，防止提權鏈（見 migration §5）。
     * 稽核由 RPC 內部寫（含會員名稱），API 不重複寫一筆。 */
    let adminLevel: 0 | 2 | null = null;
    const adminLevelRaw = body.admin_level;
    if (adminLevelRaw !== undefined && adminLevelRaw !== null) {
      if (adminLevelRaw !== 0 && adminLevelRaw !== 2) {
        fields.admin_level = "管理員級別只接受 0（取消管理員）或 2（第二級）。";
      } else if (hasPointsDelta || hasTestChange || hasProfileChanges || hasKmCorrection) {
        fields.admin_level = "管理員級別需單獨送出，請分開操作。";
      } else {
        adminLevel = adminLevelRaw as 0 | 2;
      }
    }
    if (Object.keys(fields).length > 0) return jsonValidation(fields);

    const hasAdminLevelChange = adminLevel !== null;
    // 只送積分／只切換測試旗標／只更正里程時不必再跑一次 admin_update_member
    //（避免無謂的 RPC 與一筆「什麼都沒改」的稽核）；
    // 其餘情況（含空 body）維持原行為，一律先更新 profile。
    const shouldUpdateProfile =
      hasProfileChanges ||
      (!hasPointsDelta && !hasTestChange && !hasKmCorrection && !hasAdminLevelChange);

    /* ---------- 角色改為管理員時，連帶補級別（2026-12-01 修正） ----------
     * 事故：用「改角色 → 管理員」把人升成 admin 時，admin_level 留在 NULL，
     * admin_module_access() 對無級別 fail closed 回 'none'，該帳號登入後
     * 所有後台模組都被擋，等於沒有權限。
     *
     * 做法：升成 admin 且目前沒有級別 → 先呼叫 admin_set_member_admin_level(2)。
     *   · 這支 RPC 會同時把 role 設成 admin、admin_level 設成 2（原子），
     *     失敗（例如呼叫者不是第一級）時整段不留半套，不會再產生壞帳號。
     *   · 已有級別（1 或 2）一律不動——避免把第一級降成第二級。
     * 之後仍會跑一般的資料更新（role 再設一次是幂等的）。
     */
    let autoLevelSet = false;
    if (role === "admin") {
      const { data: target, error: targetErr } = await supabase
        .from("profiles")
        .select("admin_level")
        .eq("id", userId)
        .maybeSingle();

      if (targetErr) {
        return jsonInternal("PATCH /api/admin/members read admin_level", targetErr);
      }

      const currentLevel =
        (target as { admin_level?: number | null } | null)?.admin_level ?? null;

      if (currentLevel === null) {
        const { error: levelErr } = await supabase.rpc(
          "admin_set_member_admin_level",
          { p_id: userId, p_level: 2 }
        );
        if (levelErr) {
          return rpcFailure("PATCH /api/admin/members auto admin_level", levelErr);
        }
        autoLevelSet = true;
      }
    }

    /* ---------- 第一段：會員資料 / 角色 / 狀態 ---------- */
    if (shouldUpdateProfile) {
      const { error } = await supabase.rpc("admin_update_member", {
        p_id: userId,
        p_display_name: displayName,
        p_phone: phone,
        p_role: role,
        p_status: status,
        p_status_reason: statusReason,
      });
      if (error) {
        // 同時要調整積分時，明確標明是「資料」這一段失敗，且不繼續動積分
        if (hasPointsDelta) {
          return jsonValidation(
            {},
            `會員資料更新失敗：${error.message ?? "操作被拒絕。"}`
          );
        }
        return rpcFailure("PATCH /api/admin/members rpc", error);
      }
    }

    /* ---------- 第二段：積分調整（第一段成功後才執行） ---------- */
    let newPoints: number | null = null;
    if (pointsDelta !== null) {
      const { data: adjusted, error } = await supabase.rpc("admin_adjust_points", {
        p_user_id: userId,
        p_delta: pointsDelta,
        p_reason: pointsReason,
      });
      if (error) {
        return jsonValidation(
          {},
          `積分調整失敗：${error.message ?? "操作被拒絕。"}`
        );
      }
      newPoints = Number(adjusted ?? 0);
    }

    /* ---------- 第三段：測試帳號旗標（前兩段都成功後才執行） ---------- */
    // 「測試帳號」= 不計入公開排行榜（public_leaderboard / monthly_leaderboard）
    // 與 site_stats。資料庫端另有第二道門：admin_set_member_test 內建 is_admin()，
    // 且 profiles 的 guard 觸發器會把非管理員對 is_test 的修改還原。
    let testFlagSaved: boolean | null = null;
    if (isTest !== null) {
      const { data: flagData, error } = await supabase.rpc("admin_set_member_test", {
        p_id: userId,
        p_is_test: isTest,
      });
      if (error) {
        // 部署了程式但沒跑 SQL → 給管理員可照做的中文提示，不要只丟「伺服器錯誤」
        if (
          error.code === "PGRST202" ||
          /could not find the function/i.test(error.message ?? "")
        ) {
          return jsonErr(
            "資料庫尚未建立測試帳號旗標。請到 Supabase → SQL Editor 執行 supabase/migration-profile-test-flag.sql，完成後重新整理本頁。",
            "SCHEMA_OUTDATED",
            503
          );
        }
        return rpcFailure("PATCH /api/admin/members set_test", error);
      }
      const saved = (flagData ?? {}) as { is_test?: boolean };
      testFlagSaved = saved.is_test === true;

      /* 公開榜快取（tag hyrox-results）不會因為改 is_test 自己失效：
       * 把帳號標成測試 → 成績要立刻從公開榜消失；取消標記 → 要立刻出現。
       * 只清這個 tag，不影響其他頁。 */
      revalidateTag(HYROX_RESULTS_TAG, { expire: 60 });
      revalidatePath("/hyrox/results");
    }

    /* ---------- 第四段：總里程更正（前幾段都成功後才執行） ----------
     * 走 security definer RPC，因為 RLS 不允許管理員直接 update 他人的
     * profiles 列（只有 profiles_update_own）。before/after 取 RPC 回傳值，
     * 稽核摘要才能寫出「原 0.5 km → 新 0 km」這種可核對的字句。
     */
    let kmCorrection: { before: number; after: number } | null = null;
    if (totalKm !== null) {
      const { data: corrected, error } = await supabase.rpc(
        "admin_correct_member_km",
        { p_id: userId, p_km: totalKm }
      );
      if (error) {
        if (
          error.code === "PGRST202" ||
          /could not find the function/i.test(error.message ?? "")
        ) {
          return jsonErr(
            "資料庫尚未建立總里程更正函式。請到 Supabase → SQL Editor 執行 supabase/migration-member-km-correction.sql，完成後重新整理本頁。",
            "SCHEMA_OUTDATED",
            503
          );
        }
        return rpcFailure("PATCH /api/admin/members correct_km", error);
      }
      const result = (corrected ?? {}) as {
        before_km?: number | string | null;
        after_km?: number | string | null;
      };
      kmCorrection = {
        before: Number(result.before_km ?? 0),
        after: Number(result.after_km ?? totalKm),
      };
    }

    // 回傳「列表列」形狀（含三個計數與 email），前端才能直接覆蓋原本那一列。
    // admin_get_member 失敗時退回 null，由前端用本地狀態補上，不讓更新變失敗。
    const { data: detail, error: detailError } = await supabase.rpc(
      "admin_get_member",
      { p_id: userId }
    );
    const member =
      !detailError && detail ? toMemberRow(detail as MemberDetail) : null;
    // 以 RPC 回傳的新點數為準（profiles.points 已同步）
    if (member && newPoints !== null) member.points = newPoints;
    // admin_get_member 不含 is_test（那支 RPC 沒改），以剛剛 toggle 的結果補上，
    // 讓前端可以就地覆蓋那一列，不必再打一次列表 API。
    if (member && testFlagSaved !== null) member.is_test = testFlagSaved;
    // 升成管理員時若順手補了級別，回傳值以 2 為準（admin_get_member 不一定帶這一欄）
    if (member && autoLevelSet) member.admin_level = 2;
    // 里程同理：以更正 RPC 的回傳值為準，避免快取或讀寫時序讓畫面停在舊值
    if (member && kmCorrection !== null) member.total_km = kmCorrection.after;
    const memberName = member?.display_name || member?.email || userId;

    if (shouldUpdateProfile) {
      const changes: string[] = [];
      if (displayName !== null) changes.push("名稱");
      if (phone !== null) changes.push("電話");
      if (role !== null) {
        changes.push(
          autoLevelSet
            ? "角色=admin（第二級；admin_level 由 NULL 連帶設為 2）"
            : `角色=${role}`
        );
      }
      if (status !== null) {
        changes.push(`狀態=${status}`);
        if (statusReason) changes.push(`原因：${statusReason}`);
      }

      await writeAuditLog(
        supabase,
        actorId,
        "members",
        "update",
        `更新會員 ${memberName}${changes.length ? `（${changes.join("、")}）` : ""}。`
      );
    }

    if (pointsDelta !== null) {
      const signed = `${pointsDelta > 0 ? "+" : ""}${pointsDelta}`;
      await writeAuditLog(
        supabase,
        actorId,
        "members",
        "adjust_points",
        `調整 ${memberName} 積分 ${signed}（${pointsReason}）`
      );
    }

    // 站主鐵律：危險操作要留痕。測試帳號旗標會讓一個人從公開榜單消失，
    // 屬於「看得見的對外影響」，必須留下誰在什麼時候按的。
    if (testFlagSaved !== null) {
      await writeAuditLog(
        supabase,
        actorId,
        "members",
        "set_test",
        testFlagSaved
          ? `將「${memberName}」標記為測試帳號（不計入公開排行榜）。`
          : `取消「${memberName}」的測試帳號標記（重新計入公開排行榜）。`
      );
    }

    // 更正總里程是「改動對外可見數字」（排行榜、300km 達標基準），
    // 而且正是為了收拾誤按核准而存在 —— 摘要必須留下 原值 → 新值 → 原因。
    if (kmCorrection !== null) {
      await writeAuditLog(
        supabase,
        actorId,
        "members",
        "correct-km",
        `更正 ${memberName} 總里程：原 ${kmText(kmCorrection.before)} → 新 ${kmText(
          kmCorrection.after
        )}（原因：${kmReason ?? "未填"}）`
      );
    }

    /* ---------- 第五段：管理員級別（RPC 內自行寫稽核） ---------- */
    let adminLevelSaved: number | null | undefined;
    if (hasAdminLevelChange) {
      const { data: levelData, error: levelError } = await supabase.rpc(
        "admin_set_member_admin_level",
        { p_id: userId, p_level: adminLevel }
      );

      if (levelError) {
        const msg = levelError.message ?? "";
        if (
          levelError.code === "PGRST202" ||
          levelError.code === "42883" ||
          /could not find the function/i.test(msg)
        ) {
          return jsonErr(
            "資料庫尚未建立管理員級別功能。請到 Supabase → SQL Editor 執行 supabase/migration-admin-levels.sql，完成後重新整理本頁。",
            "SCHEMA_OUTDATED",
            503
          );
        }
        if (levelError.code === "P0001") {
          if (/只有最高級/.test(msg)) return jsonForbidden();
          if (/找不到這位會員/.test(msg)) return jsonNotFound("找不到這位會員。");
          if (/級別只接受/.test(msg)) {
            return jsonValidation({ admin_level: "管理員級別只接受 0 或 2。" });
          }
        }
        return rpcFailure("PATCH /api/admin/members admin_level", levelError);
      }

      const saved = (levelData ?? {}) as { level?: number | null };
      adminLevelSaved = saved.level ?? null;
    }

    if (member && adminLevelSaved !== undefined) {
      const m = member as { admin_level?: number | null; role?: "member" | "admin" };
      m.admin_level = adminLevelSaved;
      // 【P2-1】role 必須一起覆寫。
      // `member` 是呼叫 RPC **之前**讀到的舊物件，只覆寫 admin_level 會回
      // {"role":"member","admin_level":2} —— 資料庫其實已經是 admin。
      // 前端（MemberManager）用回應即時回寫列表，站主會看到剛提級那一列
      // 仍標「會員」，誤判失敗而重複操作。
      // 這裡按 RPC 的返回值同步（p_level=0 → member；p_level=2 → admin），
      // 不额外查一次 DB：RPC 的成功返回就是資料庫的最終狀態。
      m.role = adminLevelSaved === null ? "member" : "admin";
    }

    let message: string;
    if (kmCorrection !== null) {
      message = `已更正總里程：原 ${kmText(kmCorrection.before)} km → 新 ${kmText(
        kmCorrection.after
      )} km。`;
    } else if (hasPointsDelta && hasProfileChanges) {
      message = "已更新會員資料並調整積分。";
    } else if (hasPointsDelta) {
      message = "已調整會員積分。";
    } else if (hasProfileChanges) {
      message = "已更新會員資料。";
    } else if (hasAdminLevelChange) {
      message = adminLevel === 2 ? "已設為第二級管理員。" : "已取消管理員。";
    } else if (testFlagSaved !== null) {
      message = testFlagSaved
        ? "已將會員標記為測試帳號（不計入公開排行榜）。"
        : "已取消測試帳號標記（重新計入公開排行榜）。";
    } else {
      message = "已更新會員資料。";
    }

    // 同時有資料／積分改動又有旗標改動：接成一句，不讓管理員只看到一半結果
    if (testFlagSaved !== null && (hasPointsDelta || hasProfileChanges)) {
      message = `${message.replace(/。$/, "")}，並${
        testFlagSaved ? "標記為測試帳號" : "取消測試帳號標記"
      }。`;
    }

    return jsonOk({
      data: {
        member,
        points: member?.points ?? newPoints ?? null,
        // member 為 null（admin_get_member 失敗）時仍要把新旗標帶回去，
        // 否則前端無從得知這次切換到底成不成功。
        is_test: testFlagSaved ?? member?.is_test ?? null,
        // 里程同理：前端據此就地覆蓋那一列，不必重整頁面
        total_km:
          kmCorrection?.after ??
          (member ? Number(member.total_km ?? 0) : null),
        // 級別變更後前端可就地覆蓋那一列（member 為 null 時仍要帶回去）。
        // 這裡刻意用 `!== undefined` 而不是 `??`：
        //   undefined = 本次請求沒帶 admin_level（沿用 member 的值）
        //   null      = 這次「取消管理員」，必須原樣回傳 null
        // 用 `??` 會把 null 當成「沒有值」而改讀 member，語義就錯了。
        admin_level:
          adminLevelSaved !== undefined
            ? adminLevelSaved
            : ((member as { admin_level?: number | null } | null)?.admin_level ?? null),
      },
      message,
    });
  } catch (err) {
    return jsonInternal("PATCH /api/admin/members", err);
  }
}

/* =============================================================
 * 永久刪除（security definer RPC）— 沒有 service_role 時的唯一途徑
 * ============================================================= */

type ServerClient = NonNullable<Awaited<ReturnType<typeof createClient>>>;

/**
 * 呼叫 admin_purge_member 永久刪除會員（含 auth.users）。
 *
 * 回 Response  = 已處理完（成功 200，或 NOT_ADMIN→403 / SELF、LAST_ADMIN→400 /
 *                NOT_FOUND→404），呼叫端直接回傳即可
 * 回 null      = RPC 不可用（尚未執行 migration-member-purge.sql → PGRST202，
 *                或權限不足 → 42501），呼叫端自行決定降級方式
 *
 * 為什麼不 raise 而是回 jsonb code：函式內的 is_admin() 被呼叫者
 * 用自己的身分觸發，非管理員會拿到 ok:false，API 才能回乾淨的 403
 * 而不是把 P0001 的資料庫訊息丟給瀏覽器。
 */
async function purgeMemberViaRpc(
  supabase: ServerClient,
  actorId: string,
  userId: string,
  displayName = "未命名會員"
): Promise<Response | null> {
  const { data, error } = await supabase.rpc("admin_purge_member", { p_id: userId });

  if (error) {
    // 只寫 server log：函式不存在／權限不足是可預期的部署狀態，
    // 不該讓管理員看到 500，也不該把 DB 錯誤字串丟給瀏覽器。
    console.warn(
      `[api] DELETE /api/admin/members admin_purge_member unavailable: code=${error.code ?? "-"} msg=${error.message ?? "-"}`
    );
    return null;
  }

  const purge = (data ?? {}) as { ok?: boolean; code?: string };

  if (purge.ok === true) {
    await writeAuditLog(
      supabase,
      actorId,
      "members",
      "delete",
      `永久刪除會員 ${displayName}（RPC admin_purge_member，含 auth 使用者）。`
    );
    /* 刪帳號會 cascade 刪掉他的 hyrox_results：公開榜必須立刻失效，
     * 否則「已刪除的成績」最多還會公開 60 秒（QA 實測到的殘留）。 */
    revalidateTag(HYROX_RESULTS_TAG, { expire: 60 });
    revalidatePath("/hyrox/results");
    return jsonOk({ data: { deleted: true }, message: "已永久刪除會員。" });
  }

  switch (purge.code) {
    case "NOT_ADMIN":
      return jsonForbidden();
    case "SELF":
      return jsonValidation({ userId: "不可刪除自己的帳號。" }, "不可刪除自己的帳號。");
    case "LAST_ADMIN":
      return jsonValidation(
        { userId: "至少要保留一位管理員。" },
        "至少要保留一位管理員。"
      );
    case "NOT_FOUND":
      return jsonNotFound("找不到這位會員。");
    default:
      // 未知 code（函式回傳格式變了）→ 不假裝成功，讓呼叫端降級
      console.warn(
        `[api] DELETE /api/admin/members purge returned unknown code: ${String(
          purge.code
        )}`
      );
      return null;
  }
}

/* =============================================================
 * DELETE — 刪除會員（有 service_role 真刪，沒有則軟刪除）
 * ============================================================= */
export async function DELETE(request: Request) {
  try {
    const auth = (await authorizeAdmin({ write: true })) as Authorized;
    if ("res" in auth) return auth.res;
    const { supabase, actorId } = auth;

    const url = new URL(request.url);
    const userId = (url.searchParams.get("userId") ?? "").trim();
    if (!isUuid(userId)) {
      return jsonValidation({ userId: "會員編號格式錯誤。" });
    }
    if (userId === actorId) {
      return jsonValidation({ userId: "不可刪除自己的帳號。" }, "不可刪除自己的帳號。");
    }

    // 先讀目標角色與名稱：admin 需確認不是最後一位（RPC 也會擋，這裡先給清楚的錯誤）；
    // 名稱用於稽核摘要（審計紀錄不應只寫 UUID——站主看不懂是誰）。
    const { data: target, error: targetError } = await supabase
      .from("profiles")
      .select("role, display_name")
      .eq("id", userId)
      .maybeSingle();
    if (targetError) return jsonInternal("DELETE /api/admin/members read", targetError);

    const targetName =
      ((target as { display_name?: string | null } | null)?.display_name ?? "").trim() ||
      "未命名會員";

    if (!target) {
      // profile 已不存在，但 auth.users 可能還留著（先前只刪了 profile 的孤兒帳號）。
      // 沒有 service_role 時唯一能碰到 auth.users 的就是 admin_purge_member——
      // 它用 auth.users 判斷存在性：真的還有就順手清掉，完全沒有才回 NOT_FOUND。
      // 少了這一段，客戶即使跑完 migration 也永遠清不掉這種孤兒帳號（API 會先 404）。
      if (!isServiceRoleConfigured) {
        const orphanPurged = await purgeMemberViaRpc(supabase, actorId, userId, targetName);
        if (orphanPurged) return orphanPurged;
      }
      return jsonNotFound("找不到這位會員。");
    }

    if (target.role === "admin") {
      const { count, error: countError } = await supabase
        .from("profiles")
        .select("id", { count: "exact", head: true })
        .eq("role", "admin");
      if (countError) {
        return jsonInternal("DELETE /api/admin/members count admins", countError);
      }
      if ((count ?? 0) <= 1) {
        return jsonValidation(
          { userId: "至少要保留一位管理員。" },
          "至少要保留一位管理員。"
        );
      }
    }

    /* -------------------------------------------------------------
     * 沒有 service_role：先試 SECURITY DEFINER RPC 永久刪除
     *
     * 本專案刻意不配置 SUPABASE_SERVICE_ROLE_KEY，所以 auth.admin.deleteUser()
     * 永遠走不到。改用 supabase/migration-member-purge.sql 的
     * admin_purge_member——函式以 postgres 身分執行，自己 delete from
     * auth.users，應用層不需要持有任何高權限金鑰。
     *
     * 只有「函式不存在（PGRST202）／權限不足（42501）」才降級成軟刪除，
     * 並在 note 說明要跑哪支 SQL；業務規則錯誤一律照契約回對應狀態碼。
     * ------------------------------------------------------------- */
    if (!isServiceRoleConfigured) {
      const purged = await purgeMemberViaRpc(supabase, actorId, userId, targetName);
      if (purged) return purged;

      /* ---------- 降級：軟刪除（status='disabled'） ---------- */
      const { data, error: softError } = await supabase.rpc("admin_update_member", {
        p_id: userId,
        p_display_name: null,
        p_phone: null,
        p_role: null,
        p_status: "disabled",
        p_status_reason: "後台刪除（永久刪除未啟用，僅停用）",
      });
      if (softError) return rpcFailure("DELETE /api/admin/members soft delete", softError);

      await writeAuditLog(
        supabase,
        actorId,
        "members",
        "soft_delete",
        `停用會員 ${targetName}（永久刪除未啟用，僅軟刪除）。`
      );

      return jsonOk({
        data: { soft_deleted: true, member: data },
        note: "永久刪除未啟用（請執行 migration-member-purge.sql）：本次僅將帳號設為停用（status=disabled），登入憑證仍存在，需在 Supabase 後台手動刪除 auth 使用者。",
        message: "已停用會員帳號。",
      });
    }

    /* ---------- 有 service_role：先刪 auth 使用者，再清 profile ---------- */
    const adminClient = createAdminClient();
    const { error: deleteError } = await adminClient.auth.admin.deleteUser(userId);

    // auth 使用者早已不存在（例如先前只刪了 profile）→ 視為可修復的孤兒資料，
    // 繼續往下讓 RPC 把殘留的 profile 清掉；其餘錯誤才回 500。
    const authUserMissing =
      !!deleteError && /not\s*found|user not found/i.test(deleteError.message ?? "");

    if (deleteError && !authUserMissing) {
      return jsonInternal("DELETE /api/admin/members deleteUser", deleteError);
    }

    // auth.users 刪除後 profiles 會 on delete cascade 一併消失，
    // 此時 RPC 會 raise「找不到這位會員」——這是正常結果，不視為失敗。
    // （RPC 僅作為最後一道守門，真正的保護在呼叫前已檢查過。）
    const { error: rpcError } = await supabase.rpc("admin_delete_member", {
      p_id: userId,
    });
    if (rpcError && !/找不到/.test(rpcError.message ?? "")) {
      return rpcFailure("DELETE /api/admin/members rpc", rpcError);
    }

    await writeAuditLog(
      supabase,
      actorId,
      "members",
      "delete",
      `刪除會員 ${targetName}（含 auth 使用者）。`
    );

    return jsonOk({ data: { deleted: true }, message: "已刪除會員帳號。" });
  } catch (err) {
    return jsonInternal("DELETE /api/admin/members", err);
  }
}
