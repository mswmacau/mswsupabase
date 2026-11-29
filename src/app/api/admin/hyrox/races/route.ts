/**
 * /api/admin/hyrox/races — 賽事主檔管理（管理員限定）
 *
 * 契約：docs/plan-20261127/HYROX資料模型與API方案.md §9.5.2
 *   GET  ?status=active|archived|all（預設 all）→ 200 { ok:true, races:[…] }
 *   POST { name, city?, held_on, held_until?, season? } → 201 { ok:true, race }
 *   POST { id, name?, city?, held_on?, held_until?, season?, status? } → 200 { ok:true, race, synced }
 *   DELETE → 405（本表不提供刪除，只能封存）
 *
 * 【為什麼沒有 DELETE】
 *   賽事一旦有成績引用就不能刪（否則 race_id 會變 null、歷史分組斷掉）。
 *   與其做「有引用就擋、沒引用才刪」的兩套行為，不如只提供 archived：
 *   封存後下拉看不到，既有成績與賽事名完全不受影響，也比刪除好回溯。
 *
 * 【模組守衛：events，不是 review】
 *   /admin/hyrox 在 src/components/adminModules.ts 的 PATH_MODULE 是 events
 *   （HYROX 是活動的分頁）。賽事主檔是同一個後台模組管理的資料，
 *   所以這裡用 authorizeModule("events")，與頁面守衛同口徑；
 *   用 review 會出現「頁面看不到、API 打得動」或反向的脫節。
 *
 * 【改名要同步快照】
 *   公開榜讀的是 hyrox_results.race_name（快照），不是 join 賽事主檔。
 *   改賽事名時若不同步，榜上會同時出現新舊名。所以改名成功後會一次
 *   update hyrox_results set race_name = 新名 where race_id = id（只改文字，
 *   不動成績、不動狀態），並在稽核摘要寫出同步了幾筆。
 *   欄位不存在（A 項 v2 未上）時自動跳過，不影響改名本身。
 *
 * Owner：白客（backend-engineer）
 */

import { revalidatePath, revalidateTag } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { authorizeModule } from "@/lib/admin-guard";
import { writeAuditLog } from "@/lib/audit";
import { HYROX_RACES_TAG } from "@/lib/queries";
import { hasHyroxRaces } from "@/lib/schema-probe";
import {
  isUuid,
  jsonErr,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonNotFound,
  jsonOk,
  jsonValidation,
  readJson,
} from "@/lib/api";

const NAME_MAX = 80;
const CITY_MAX = 40;
const SEASON_MIN = 4;
const SEASON_MAX = 20;

const COLUMNS = "id,name,city,held_on,held_until,season,status,created_at,updated_at";

const STATUS_VALUES = ["active", "archived"] as const;
type RaceStatus = (typeof STATUS_VALUES)[number];

type RaceRow = {
  id: string;
  name: string;
  city: string | null;
  held_on: string;
  held_until: string | null;
  season: string | null;
  status: RaceStatus;
  created_at: string;
  updated_at: string;
};

/** 資料表還沒建（migration 未貼） */
function isSchemaMissing(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  const message =
    "message" in error ? String((error as { message?: unknown }).message ?? "") : "";
  if (code === "42P01" || code === "PGRST205") return true;
  return /could not find the table|does not exist|schema cache/i.test(message) &&
    /hyrox_races/i.test(message);
}

function schemaOutdated() {
  return jsonErr(
    "賽事主檔尚未建立，請先執行 supabase/migration-20261129-races.sql。",
    "SCHEMA_OUTDATED",
    400
  );
}

function dbFail(where: string, error: unknown) {
  if (isSchemaMissing(error)) return schemaOutdated();
  return jsonInternal(where, error);
}

/** 以 code point 計長（中文不會被算成 2 個字） */
function charLen(s: string): number {
  return Array.from(s).length;
}

/** YYYY-MM-DD 是否為真實存在的日期（擋 2026-02-30，不靠 Date 自動進位） */
function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const year = Number(s.slice(0, 4));
  const month = Number(s.slice(5, 7));
  const day = Number(s.slice(8, 10));
  if (year < 2000 || year > 2100) return false;
  if (month < 1 || month > 12) return false;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day >= 1 && day <= lastDay;
}

/** 選填字串：缺省／null／空白 → { provided:false }；給了就 trim 後驗長度 */
function parseOptionalText(
  body: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  fields: Record<string, string>,
  msg: string
): { provided: boolean; value: string | null } {
  if (!Object.prototype.hasOwnProperty.call(body, key)) {
    return { provided: false, value: null };
  }
  const raw = body[key];
  if (raw === null || raw === undefined) return { provided: true, value: null };
  if (typeof raw !== "string") {
    fields[key] = msg;
    return { provided: true, value: null };
  }
  const trimmed = raw.trim();
  if (trimmed === "") return { provided: true, value: null };
  const len = charLen(trimmed);
  if (len < min || len > max) {
    fields[key] = msg;
    return { provided: true, value: null };
  }
  return { provided: true, value: trimmed };
}

/** 日期：缺省 → provided:false；給了就必須是真實日期 */
function parseOptionalDate(
  body: Record<string, unknown>,
  key: string,
  fields: Record<string, string>,
  msg: string
): { provided: boolean; value: string | null } {
  if (!Object.prototype.hasOwnProperty.call(body, key)) {
    return { provided: false, value: null };
  }
  const raw = body[key];
  if (raw === null || raw === undefined) return { provided: true, value: null };
  if (typeof raw !== "string") {
    fields[key] = msg;
    return { provided: true, value: null };
  }
  const trimmed = raw.trim();
  if (trimmed === "") return { provided: true, value: null };
  if (!isRealDate(trimmed)) {
    fields[key] = msg;
    return { provided: true, value: null };
  }
  return { provided: true, value: trimmed };
}

/** 寫入後讓兩處快取失效（下拉清單＋成績頁） */
function revalidateRaces() {
  revalidateTag(HYROX_RACES_TAG, { expire: 60 });
  revalidatePath("/hyrox/results");
  revalidatePath("/admin/hyrox");
}

export async function DELETE() {
  // 明確回 405 + 人話，不用預設的「不支援此方法」——管理員看得懂要做什麼
  return jsonErr(
    "賽事不可刪除，請改為封存（status=archived）。",
    "VALIDATION",
    405
  );
}

/* =============================================================
 * GET — 賽事清單（後台含封存）
 * ============================================================= */
export async function GET(request: Request) {
  try {
    const auth = await authorizeModule("events", { write: false });
    if (!auth.ok) return auth.res;
    const { supabase } = auth;

    const params = new URL(request.url).searchParams;
    const rawStatus = (params.get("status") ?? "all").trim();
    if (rawStatus !== "all" && !(STATUS_VALUES as readonly string[]).includes(rawStatus)) {
      return jsonValidation({ status: "狀態只接受 active／archived／all。" });
    }

    let query = supabase
      .from("hyrox_races")
      .select(COLUMNS)
      .order("held_on", { ascending: false })
      .order("name", { ascending: true })
      .limit(500);

    if (rawStatus !== "all") query = query.eq("status", rawStatus);

    const { data, error } = await query;
    if (error) return dbFail("GET /api/admin/hyrox/races", error);

    return jsonOk({ races: ((data as unknown as RaceRow[]) ?? []) });
  } catch (err) {
    return jsonInternal("GET /api/admin/hyrox/races", err);
  }
}

/* =============================================================
 * POST — 新增（無 id）／修改（有 id）
 * PATCH — 修改（必須有 id）
 *
 * 兩個方法共用同一段邏輯：後台的編輯表單用 PATCH（RESTful），
 * 另有呼叫端習慣用 POST + id。兩種都收，行為完全一致，
 * 避免「前端用 PATCH → 405」這種前後端契約脫節。
 * ============================================================= */
export async function POST(request: Request) {
  return handleWrite(request, true);
}

export async function PATCH(request: Request) {
  return handleWrite(request, false);
}

async function handleWrite(request: Request, allowCreate: boolean) {
  try {
    const auth = await authorizeModule("events", { write: true });
    if (!auth.ok) return auth.res;
    const { supabase, actorId } = auth;

    const body = await readJson(request);
    if (!body) return jsonValidation({}, "資料格式錯誤。");

    const rawId = body.id;
    const isUpdate = rawId !== undefined && rawId !== null && rawId !== "";

    if (isUpdate) {
      return await updateRace(supabase, actorId, body, rawId);
    }
    if (!allowCreate) {
      return jsonValidation({ id: "缺少賽事編號（id）。" });
    }
    return await createRace(supabase, actorId, body);
  } catch (err) {
    return jsonInternal("POST /api/admin/hyrox/races", err);
  }
}

/* ---------------- create ---------------- */
async function createRace(
  supabase: SupabaseClient,
  actorId: string,
  body: Record<string, unknown>
) {
  const fields: Record<string, string> = {};

  const name = parseOptionalText(body, "name", 1, NAME_MAX, fields, `請填寫賽事名稱（${NAME_MAX} 字以內）。`);
  // 沒帶／空白／非字串都會落在這裡（parseOptionalText 對空白回 provided:true,value:null）
  if (!name.provided || !name.value) fields.name = "請填寫賽事名稱。";
  const city = parseOptionalText(body, "city", 1, CITY_MAX, fields, `城市請填 ${CITY_MAX} 字以內。`);
  const season = parseOptionalText(
    body,
    "season",
    SEASON_MIN,
    SEASON_MAX,
    fields,
    `賽季請填 ${SEASON_MIN}–${SEASON_MAX} 字（例：2026）。`
  );

  const heldOn = parseOptionalDate(body, "held_on", fields, "請填寫有效的賽事日期。");
  if (!heldOn.provided || !heldOn.value) {
    fields.held_on = "請填寫有效的賽事日期。";
  }
  const heldUntil = parseOptionalDate(body, "held_until", fields, "請填寫有效的結束日期。");

  if (
    !fields.held_on &&
    heldOn.value &&
    heldUntil.value &&
    heldUntil.value < heldOn.value
  ) {
    fields.held_until = "結束日期不可早於開始日期。";
  }

  if (Object.keys(fields).length > 0) return jsonValidation(fields);

  const { data, error } = await supabase
    .from("hyrox_races")
    .insert({
      name: name.value,
      city: city.value,
      held_on: heldOn.value,
      held_until: heldUntil.value,
      season: season.value,
      status: "active",
      created_by: actorId,
    })
    .select(COLUMNS)
    .single();

  if (error) {
    if (String((error as { code?: unknown }).code ?? "") === "23505") {
      return jsonErr("這個名稱與日期已經有賽事。", "CONFLICT", 409);
    }
    return dbFail("POST /api/admin/hyrox/races insert", error);
  }

  revalidateRaces();
  await writeAuditLog(
    supabase,
    actorId,
    "hyrox",
    "create",
    `新增 HYROX 賽事「${name.value}」（${heldOn.value}）`
  );

  return jsonOk({ race: data as unknown as RaceRow, message: "已新增賽事。" }, 201);
}

/* ---------------- update ---------------- */
async function updateRace(
  supabase: SupabaseClient,
  actorId: string,
  body: Record<string, unknown>,
  rawId: unknown
) {
  if (typeof rawId !== "string" || !isUuid(rawId.trim())) {
    return jsonValidation({ id: "賽事編號格式錯誤。" });
  }
  const id = rawId.trim();

  const fields: Record<string, string> = {};
  const patch: Record<string, unknown> = {};

  const name = parseOptionalText(body, "name", 1, NAME_MAX, fields, `請填寫賽事名稱（${NAME_MAX} 字以內）。`);
  if (name.provided) {
    if (!name.value) fields.name = "請填寫賽事名稱。";
    else patch.name = name.value;
  }

  const city = parseOptionalText(body, "city", 1, CITY_MAX, fields, `城市請填 ${CITY_MAX} 字以內。`);
  if (city.provided) patch.city = city.value;

  const season = parseOptionalText(
    body,
    "season",
    SEASON_MIN,
    SEASON_MAX,
    fields,
    `賽季請填 ${SEASON_MIN}–${SEASON_MAX} 字（例：2026）。`
  );
  if (season.provided) patch.season = season.value;

  const heldOn = parseOptionalDate(body, "held_on", fields, "請填寫有效的賽事日期。");
  if (heldOn.provided) {
    if (!heldOn.value) fields.held_on = "請填寫有效的賽事日期。";
    else patch.held_on = heldOn.value;
  }

  const heldUntil = parseOptionalDate(body, "held_until", fields, "請填寫有效的結束日期。");
  if (heldUntil.provided) patch.held_until = heldUntil.value;

  if (Object.prototype.hasOwnProperty.call(body, "status")) {
    const raw = body.status;
    if (typeof raw !== "string" || !(STATUS_VALUES as readonly string[]).includes(raw.trim())) {
      fields.status = "狀態只接受 active／archived。";
    } else {
      patch.status = raw.trim();
    }
  }

  if (Object.keys(fields).length > 0) return jsonValidation(fields);
  if (Object.keys(patch).length === 0) {
    return jsonValidation({}, "沒有需要更新的欄位。");
  }

  // 先讀現值：① 判 404 ② 日期先後要用「更新後的值」比較（可能只改一端）
  const { data: current, error: readErr } = await supabase
    .from("hyrox_races")
    .select("id,name,held_on,held_until")
    .eq("id", id)
    .maybeSingle();

  if (readErr) return dbFail("POST /api/admin/hyrox/races read", readErr);
  if (!current) return jsonNotFound("找不到這個賽事。");

  const cur = current as {
    id: string;
    name: string;
    held_on: string;
    held_until: string | null;
  };

  const nextHeldOn = Object.prototype.hasOwnProperty.call(patch, "held_on")
    ? (patch.held_on as string)
    : cur.held_on;
  const nextHeldUntil = Object.prototype.hasOwnProperty.call(patch, "held_until")
    ? (patch.held_until as string | null)
    : cur.held_until;

  if (nextHeldUntil && nextHeldUntil < nextHeldOn) {
    return jsonValidation({ held_until: "結束日期不可早於開始日期。" });
  }

  const { data: updated, error: updErr } = await supabase
    .from("hyrox_races")
    .update(patch)
    .eq("id", id)
    .select(COLUMNS)
    .single();

  if (updErr) {
    const code = String((updErr as { code?: unknown }).code ?? "");
    if (code === "23505") return jsonErr("這個名稱與日期已經有賽事。", "CONFLICT", 409);
    if (code === "PGRST116") return jsonNotFound("找不到這個賽事。");
    return dbFail("POST /api/admin/hyrox/races update", updErr);
  }

  /*
   * 改名 → 同步成績的 race_name 快照（canonical §9.5.2）。
   * 只改文字、不動成績；race_id 不存在（A 項 v2 未上）時跳過。
   * 同步失敗不影響改名本身（已寫入），只留 log——否則管理員會看到
   * 「改名失敗」但其實名字已經改了，反而更難排查。
   */
  let synced = 0;
  const renamed = typeof patch.name === "string" && patch.name !== cur.name;
  if (renamed) {
    try {
      const { data: touched, error: syncErr } = await supabase
        .from("hyrox_results")
        .update({ race_name: patch.name })
        .eq("race_id", id)
        .select("id");

      if (syncErr) {
        console.warn(
          "[admin/hyrox/races] 賽事改名後同步成績失敗（不影響改名）：",
          syncErr.message
        );
      } else {
        synced = ((touched as { id: string }[]) ?? []).length;
      }
    } catch (err) {
      console.warn("[admin/hyrox/races] 賽事改名後同步成績例外（不影響改名）：", err);
    }
  }

  revalidateRaces();
  await writeAuditLog(
    supabase,
    actorId,
    "hyrox",
    "update",
    renamed
      ? `更新 HYROX 賽事「${cur.name}」→「${String(patch.name)}」${synced > 0 ? `，同步 ${synced} 筆成績的賽事名稱` : ""}`
      : `更新 HYROX 賽事「${String((updated as unknown as RaceRow).name ?? cur.name)}」（${Object.keys(patch).join("、")}）`
  );

  return jsonOk({
    race: updated as unknown as RaceRow,
    // 機器可讀：這次改名同步了幾筆成績（0 可能是「沒改名」或「沒有成績引用」）
    synced,
    message: "已更新賽事。",
  });
}

/* =============================================================
 * H6：未實作的方法回 JSON
 * ============================================================= */
export async function PUT() {
  return jsonMethodNotAllowed();
}
