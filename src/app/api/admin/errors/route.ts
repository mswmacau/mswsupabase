/**
 * /api/admin/errors — 錯誤記錄（管理員限定）
 *
 * 契約：supabase/migration-20261211-error-logs.sql（表 public.error_logs）
 * Owner：白客（backend-engineer）
 *
 * GET   ?resolved=0|1&source=client|server|boundary&limit=1..200&before=<id>
 *       → { ok:true, items:[...], total_unresolved:N }
 *       排序：created_at desc（新的在前）；before 用 id 游標翻頁（bigserial 與時間同向）
 * PATCH { ids:number[], resolved:boolean } → { ok:true, updated:N }
 *       批次標記已處理／取消已處理
 *
 * 模組權限：authorizeModule("errors")
 *   · 讀：第一級 + 第二級都能（第二級 read）
 *   · 寫（PATCH）：只有第一級（第二級 403）——「標記已處理」是改資料
 *
 * 回應刻意**不含 user_id 原始 UUID**：後台只需要知道「是不是會員回報的」，
 * 回 UUID 只會讓它出現在前端 state／console／截圖裡，沒有任何好處。
 * 要顯示會員就另外用 has_user 去 join（本頁沒有這個需求）。
 */

import { writeAuditLog } from "@/lib/audit";
import { authorizeModule } from "@/lib/admin-guard";
import {
  jsonBadJson,
  jsonDbError,
  jsonMethodNotAllowed,
  jsonOk,
  jsonValidation,
  readJson,
} from "@/lib/api";

export const dynamic = "force-dynamic";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
/** 一次最多標記 200 筆：避免一個請求鎖住整張表 */
const MAX_PATCH_IDS = 200;

const SELECT_COLUMNS =
  "id, created_at, source, message, stack, path, digest, user_agent, resolved, resolved_at, user_id";

type ErrorLogRecord = {
  id: number;
  created_at: string;
  source: string;
  message: string;
  stack: string | null;
  path: string | null;
  digest: string | null;
  user_agent: string | null;
  resolved: boolean;
  resolved_at: string | null;
  user_id: string | null;
};

/** DB 列 → 回應列（去掉 user_id，只留 has_user） */
function toItem(row: ErrorLogRecord) {
  return {
    id: row.id,
    created_at: row.created_at,
    source: row.source,
    message: row.message,
    stack: row.stack,
    path: row.path,
    digest: row.digest,
    user_agent: row.user_agent,
    resolved: row.resolved,
    resolved_at: row.resolved_at,
    has_user: Boolean(row.user_id),
  };
}

function parseLimit(raw: string | null): number {
  if (!raw) return DEFAULT_LIMIT;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.trunc(n)));
}

export async function GET(request: Request) {
  const guard = await authorizeModule("errors", { write: false });
  if (!guard.ok) return guard.res;
  const { supabase } = guard;

  try {
    const params = new URL(request.url).searchParams;

    const resolvedRaw = params.get("resolved");
    const resolved =
      resolvedRaw === "0" ? false : resolvedRaw === "1" ? true : null;

    const sourceRaw = (params.get("source") ?? "").trim().toLowerCase();
    const source =
      sourceRaw === "client" || sourceRaw === "server" || sourceRaw === "boundary"
        ? sourceRaw
        : null;

    const limit = parseLimit(params.get("limit"));

    const beforeRaw = params.get("before");
    let before: number | null = null;
    if (beforeRaw) {
      const n = Number(beforeRaw);
      if (!Number.isFinite(n) || n <= 0) {
        return jsonValidation({ before: "游標格式錯誤。" }, "查詢條件格式錯誤。");
      }
      before = Math.trunc(n);
    }

    let query = supabase
      .from("error_logs")
      .select(SELECT_COLUMNS)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(limit);

    if (resolved !== null) query = query.eq("resolved", resolved);
    if (source !== null) query = query.eq("source", source);
    if (before !== null) query = query.lt("id", before);

    // 未處理總數（側欄紅點用的全域數字，不受上面篩選影響）
    const [listResult, countResult] = await Promise.all([
      query,
      supabase
        .from("error_logs")
        .select("id", { count: "exact", head: true })
        .eq("resolved", false),
    ]);

    if (listResult.error) {
      return jsonDbError("GET /api/admin/errors", listResult.error);
    }

    const rows = (listResult.data ?? []) as unknown as ErrorLogRecord[];

    return jsonOk({
      items: rows.map(toItem),
      total_unresolved: countResult.count ?? 0,
    });
  } catch (err) {
    return jsonDbError("GET /api/admin/errors", err);
  }
}

export async function PATCH(request: Request) {
  const guard = await authorizeModule("errors", { write: true });
  if (!guard.ok) return guard.res;
  const { supabase, actorId } = guard;

  try {
    const body = await readJson(request);
    if (!body) return jsonBadJson();

    // ids：只收 1..200 個正整數（bigserial）。
    // 前端型別是 number；寫成「數字字串也收」是為了不讓一個 string/number 的
    // 誤差讓整個批次默默失敗（這裡的失敗代價是站主以為標好了、其實沒有）。
    if (!Array.isArray(body.ids)) {
      return jsonValidation({ ids: "請提供要更新的記錄。" }, "請檢查表單內容。");
    }
    const ids: number[] = [];
    for (const raw of body.ids) {
      const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
      if (!Number.isFinite(n) || n <= 0) {
        return jsonValidation({ ids: "記錄編號格式錯誤。" }, "請檢查表單內容。");
      }
      ids.push(Math.trunc(n));
    }
    const uniqueIds = Array.from(new Set(ids));
    if (uniqueIds.length === 0 || uniqueIds.length > MAX_PATCH_IDS) {
      return jsonValidation(
        { ids: `一次最多更新 ${MAX_PATCH_IDS} 筆。` },
        "請檢查表單內容。"
      );
    }

    if (typeof body.resolved !== "boolean") {
      return jsonValidation({ resolved: "請指定要標記為已處理或未處理。" }, "請檢查表單內容。");
    }
    const resolved = body.resolved;

    const { data, error } = await supabase
      .from("error_logs")
      .update({
        resolved,
        resolved_at: resolved ? new Date().toISOString() : null,
        resolved_by: resolved ? actorId : null,
      })
      .in("id", uniqueIds)
      .select("id");

    if (error) return jsonDbError("PATCH /api/admin/errors", error);

    const updated = (data ?? []).length;

    // 稽核（best-effort，失敗不影響已完成的更新）
    await writeAuditLog(
      supabase,
      actorId,
      "errors",
      resolved ? "resolve" : "unresolve",
      resolved
        ? `標記 ${updated} 筆錯誤記錄為已處理`
        : `取消 ${updated} 筆錯誤記錄的已處理標記`
    );

    return jsonOk({ updated });
  } catch (err) {
    return jsonDbError("PATCH /api/admin/errors", err);
  }
}

/** 其他方法一律 405 JSON */
export async function POST() {
  return jsonMethodNotAllowed();
}
