/**
 * /api/admin/hyrox/divisions — 完賽榜「比賽類別」管理（管理員限定）
 *
 * 契約：
 *   GET   → 200 { ok:true, divisions:[{ code,label,team_size,sort_order,is_active,ref_count }] }
 *   POST  { code, label, team_size, sort_order? }                → 201 { ok:true, division }
 *   PATCH { code, label?, team_size?, sort_order?, is_active? }  → 200 { ok:true, division }
 *   DELETE → 405（類別不可刪除，只能停用）
 *
 * 【為什麼沒有 DELETE】
 *   hyrox_results.division_code 是 FK 指向這張表。刪掉一列，歷史成績就失去類別語意
 *   （或被 FK 直接擋下，變成一句看不懂的資料庫錯誤）。停用（is_active=false）
 *   可以達到「新提交看不到它」的目的，而且既有成績與榜單完全不受影響，也比刪除好回溯。
 *
 * 【code 不可改】
 *   code 是穩定識別碼：成績、CSV、稽核、前端表單全部以它為鍵。改名要連帶改所有歷史資料，
 *   所以 PATCH 只認 code 當「識別鍵」，不提供任何修改它的欄位（帶 new_code 會 400）。
 *   label 可以自由改（只影響顯示），這正是站主要的功能。
 *
 * 【ref_count 怎麼算的】
 *   用 PostgREST 的嵌入聚合：`hyrox_results(count)`，一次查詢就拿到每個類別的引用筆數，
 *   不是 N+1（13 個類別＝1 個請求，不是 13 個）。
 *   RLS 由管理員的 select 政策放行（results_select_own_or_admin）。
 *
 * Owner：白客（backend-engineer）｜需求：後台類別管理（2026-12-01）
 */

import { revalidatePath, revalidateTag } from "next/cache";
import { authorizeModule } from "@/lib/admin-guard";
import { writeAuditLog } from "@/lib/audit";
import { HYROX_DIVISIONS_TAG } from "@/lib/queries";
import {
  jsonDbError,
  jsonErr,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonNotFound,
  jsonOk,
  jsonValidation,
  readJson,
} from "@/lib/api";

/** 類別代碼：小寫字母開頭，只含小寫／數字／底線，3–30 字 */
const CODE_RE = /^[a-z][a-z0-9_]{2,29}$/;
const LABEL_MIN = 1;
const LABEL_MAX = 40;
const TEAM_MIN = 1;
const TEAM_MAX = 4;
const SORT_MIN = 0;
const SORT_MAX = 999;

/** 一次抓齊（含引用筆數），欄位白名單避免日後加欄位把資料量放大 */
const SELECT =
  "code,label,team_size,sort_order,is_active,hyrox_results(count)";

type RawRow = {
  code: string;
  label: string;
  team_size: number;
  sort_order: number;
  is_active: boolean;
  hyrox_results?: { count: number }[] | null;
};

type DivisionRow = {
  code: string;
  label: string;
  team_size: number;
  sort_order: number;
  is_active: boolean;
  ref_count: number;
};

function toDivision(row: RawRow): DivisionRow {
  return {
    code: String(row.code ?? ""),
    label: String(row.label ?? ""),
    team_size: Number(row.team_size ?? 1),
    sort_order: Number(row.sort_order ?? 0),
    is_active: row.is_active !== false,
    // 嵌入聚合的形狀是 [{ count: n }]；沒有關聯列時是 [] 或 null
    ref_count: Number(row.hyrox_results?.[0]?.count ?? 0),
  };
}

/** 以 code point 計長（中文不會被算成 2 個字） */
function charLen(s: string): number {
  return Array.from(s).length;
}

/** 資料表不存在（正常情況下不該發生；給「新環境還沒貼 migration」用） */
function isSchemaMissing(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  const message =
    "message" in error ? String((error as { message?: unknown }).message ?? "") : "";
  if (code === "42P01" || code === "PGRST205") return true;
  return /could not find the table|does not exist|schema cache/i.test(message) &&
    /hyrox_divisions/i.test(message);
}

/** DB 錯誤統一出口：唯一鍵撞號 → 409、表未建 → 400 SCHEMA_OUTDATED，其餘脫敏 500 */
function dbFail(where: string, error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "23505") return jsonErr("已有相同的類別代碼。", "CONFLICT", 409);
  if (isSchemaMissing(error)) {
    return jsonErr(
      "類別資料表尚未建立，請先執行 supabase/migration-hyrox-results.sql。",
      "SCHEMA_OUTDATED",
      400
    );
  }
  return jsonDbError(where, error);
}

/** 寫入後讓「類別 chips／表單」的快取失效 */
function revalidateDivisions() {
  revalidateTag(HYROX_DIVISIONS_TAG, { expire: 60 });
  revalidatePath("/hyrox/results");
  revalidatePath("/hyrox");
}

/** 解析 code（新增時必填且要合法；修改時只當識別鍵） */
function parseCode(raw: unknown, fields: Record<string, string>): string | null {
  if (typeof raw !== "string" || raw.trim() === "") {
    fields.code = "請填寫類別代碼（例：men_relay）。";
    return null;
  }
  const code = raw.trim();
  if (!CODE_RE.test(code)) {
    fields.code =
      "類別代碼只能用小寫英文字母開頭，含小寫、數字、底線，長度 3–30（例：men_relay）。";
    return null;
  }
  return code;
}

function parseLabel(raw: unknown, fields: Record<string, string>): string | null {
  if (typeof raw !== "string" || raw.trim() === "") {
    fields.label = "請填寫類別名稱（例：男子接力）。";
    return null;
  }
  const label = raw.trim();
  const len = charLen(label);
  if (len < LABEL_MIN || len > LABEL_MAX) {
    fields.label = `類別名稱請填 ${LABEL_MAX} 字以內。`;
    return null;
  }
  return label;
}

function parseIntInRange(
  raw: unknown,
  min: number,
  max: number,
  key: string,
  msg: string,
  fields: Record<string, string>
): number | null {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    fields[key] = msg;
    return null;
  }
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isInteger(n) || n < min || n > max) {
    fields[key] = msg;
    return null;
  }
  return n;
}

export async function DELETE() {
  // 明確回 405 + 人話：不用預設的「不支援此方法」，管理員才知道下一步
  return jsonErr("類別不可刪除，請改為停用。", "VALIDATION", 405);
}

/* =============================================================
 * GET — 全部類別（含停用）＋ 引用筆數
 * ============================================================= */
export async function GET() {
  try {
    const auth = await authorizeModule("events", { write: false });
    if (!auth.ok) return auth.res;
    const { supabase } = auth;

    const { data, error } = await supabase
      .from("hyrox_divisions")
      .select(SELECT)
      .order("sort_order", { ascending: true })
      .order("code", { ascending: true });

    if (error) return dbFail("GET /api/admin/hyrox/divisions", error);

    const divisions = ((data as unknown as RawRow[]) ?? []).map(toDivision);
    return jsonOk({ divisions });
  } catch (err) {
    return jsonInternal("GET /api/admin/hyrox/divisions", err);
  }
}

/* =============================================================
 * POST — 新增類別
 * ============================================================= */
export async function POST(request: Request) {
  try {
    const auth = await authorizeModule("events", { write: true });
    if (!auth.ok) return auth.res;
    const { supabase, actorId } = auth;

    const body = await readJson(request);
    if (!body) return jsonValidation({}, "資料格式錯誤。");

    const fields: Record<string, string> = {};
    const code = parseCode(body.code, fields);
    const label = parseLabel(body.label, fields);
    const teamSize = parseIntInRange(
      body.team_size,
      TEAM_MIN,
      TEAM_MAX,
      "team_size",
      `每隊人數請填 ${TEAM_MIN}–${TEAM_MAX} 的整數。`,
      fields
    );
    // sort_order 選填：不給就排到最後（0–999，取目前最大值 +10，夾在 999 內）
    let sortOrder: number | null = null;
    if (body.sort_order !== undefined && body.sort_order !== null) {
      sortOrder = parseIntInRange(
        body.sort_order,
        SORT_MIN,
        SORT_MAX,
        "sort_order",
        `排序請填 ${SORT_MIN}–${SORT_MAX} 的整數。`,
        fields
      );
    }

    if (Object.keys(fields).length > 0) return jsonValidation(fields);

    if (sortOrder === null) {
      const { data: maxRow, error: maxErr } = await supabase
        .from("hyrox_divisions")
        .select("sort_order")
        .order("sort_order", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (maxErr) return dbFail("POST /api/admin/hyrox/divisions max(sort_order)", maxErr);
      const currentMax = Number((maxRow as { sort_order?: number } | null)?.sort_order ?? 0);
      sortOrder = Math.min(currentMax + 10, SORT_MAX);
    }

    const { data: inserted, error: insErr } = await supabase
      .from("hyrox_divisions")
      .insert({
        code,
        label,
        team_size: teamSize,
        sort_order: sortOrder,
        is_active: true,
      })
      .select(SELECT)
      .single();

    if (insErr) return dbFail("POST /api/admin/hyrox/divisions insert", insErr);

    revalidateDivisions();
    await writeAuditLog(
      supabase,
      actorId,
      "hyrox_divisions",
      "create",
      `新增類別：${label}（${teamSize} 人）`
    );

    return jsonOk(
      {
        division: toDivision(inserted as unknown as RawRow),
        message: "已新增類別。",
      },
      201
    );
  } catch (err) {
    return jsonInternal("POST /api/admin/hyrox/divisions", err);
  }
}

/* =============================================================
 * PATCH — 修改類別（code 不可改）
 * ============================================================= */
export async function PATCH(request: Request) {
  try {
    const auth = await authorizeModule("events", { write: true });
    if (!auth.ok) return auth.res;
    const { supabase, actorId } = auth;

    const body = await readJson(request);
    if (!body) return jsonValidation({}, "資料格式錯誤。");

    // code 是識別鍵；任何「想改 code」的欄位名都直接拒絕，不要靜默忽略
    for (const key of ["new_code", "code_new", "newCode"]) {
      if (Object.prototype.hasOwnProperty.call(body, key)) {
        return jsonValidation({ [key]: "類別代碼不可修改。" });
      }
    }

    const ALLOWED = ["code", "label", "team_size", "sort_order", "is_active"];
    for (const key of Object.keys(body)) {
      if (!ALLOWED.includes(key)) {
        return jsonValidation({ [key]: `這個欄位不開放修改（${key}）。` });
      }
    }

    const fields: Record<string, string> = {};
    const code = parseCode(body.code, fields);
    if (Object.keys(fields).length > 0) return jsonValidation(fields);
    if (!code) return jsonValidation({ code: "請填寫類別代碼。" });

    const patch: Record<string, unknown> = {};
    const changed: string[] = [];

    if (Object.prototype.hasOwnProperty.call(body, "label")) {
      const label = parseLabel(body.label, fields);
      if (label) {
        patch.label = label;
        changed.push("label");
      }
    }
    if (Object.prototype.hasOwnProperty.call(body, "team_size")) {
      const teamSize = parseIntInRange(
        body.team_size,
        TEAM_MIN,
        TEAM_MAX,
        "team_size",
        `每隊人數請填 ${TEAM_MIN}–${TEAM_MAX} 的整數。`,
        fields
      );
      if (teamSize !== null) {
        patch.team_size = teamSize;
        changed.push("team_size");
      }
    }
    if (Object.prototype.hasOwnProperty.call(body, "sort_order")) {
      const sortOrder = parseIntInRange(
        body.sort_order,
        SORT_MIN,
        SORT_MAX,
        "sort_order",
        `排序請填 ${SORT_MIN}–${SORT_MAX} 的整數。`,
        fields
      );
      if (sortOrder !== null) {
        patch.sort_order = sortOrder;
        changed.push("sort_order");
      }
    }
    if (Object.prototype.hasOwnProperty.call(body, "is_active")) {
      if (typeof body.is_active !== "boolean") {
        fields.is_active = "請提供 true 或 false。";
      } else {
        patch.is_active = body.is_active;
        changed.push("is_active");
      }
    }

    if (Object.keys(fields).length > 0) return jsonValidation(fields);
    if (changed.length === 0) return jsonValidation({}, "沒有需要更新的欄位。");

    // 先讀舊值：404 判斷＋稽核要寫「舊 → 新」
    const { data: current, error: readErr } = await supabase
      .from("hyrox_divisions")
      .select("code,label,team_size,sort_order,is_active")
      .eq("code", code)
      .maybeSingle();

    if (readErr) return dbFail("PATCH /api/admin/hyrox/divisions read", readErr);
    if (!current) return jsonNotFound("找不到這個類別。");

    const before = current as unknown as DivisionRow;

    const { data: updated, error: updErr } = await supabase
      .from("hyrox_divisions")
      .update(patch)
      .eq("code", code)
      .select(SELECT)
      .single();

    if (updErr) return dbFail("PATCH /api/admin/hyrox/divisions update", updErr);

    revalidateDivisions();

    const after = toDivision(updated as unknown as RawRow);
    const labelChanged = typeof patch.label === "string" && patch.label !== before.label;
    const summary = labelChanged
      ? `修改類別：${before.label} → ${after.label}`
      : `修改類別：${after.label}（${changed.join("、")}）`;

    await writeAuditLog(supabase, actorId, "hyrox_divisions", "update", summary);

    return jsonOk({ division: after, message: "已儲存。" });
  } catch (err) {
    return jsonInternal("PATCH /api/admin/hyrox/divisions", err);
  }
}

/* =============================================================
 * H6：未實作的方法回 JSON
 * ============================================================= */
export async function PUT() {
  return jsonMethodNotAllowed();
}
