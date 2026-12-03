/**
 * GET /api/admin/hyrox/results — 完賽成績管理端名單（管理員限定）
 *
 * 契約：docs/HYROX完賽排行榜與數據整合-方案-20261122.md §1.5-③（定稿）
 *       GET ?status=pending|approved|rejected&division=<code 選填>
 *
 * 這是全站唯一會出現「提交者姓名」的完賽榜端點（公開端只讀
 * hyrox_results_public 檢視，沒有姓名）。匿名與一般會員一律 401/403。
 *
 * 排序（給人工判重用，方案 R-03）：類別 → 比賽日（新在前）→ 完賽時間 →
 * 建立時間。同隊兩位隊友各交一次同一成績時，兩筆會相鄰出現，
 * 管理員核可一筆、拒絕另一筆即可。
 *
 * 降級（§1.5-⑥）：migration 未跑（42P01 / PGRST205）→ 400 SCHEMA_OUTDATED，
 * 可讀訊息、不洩內部細節。
 *
 * PATCH（2026-11-29 新增）：管理員補填／修正 8 站分段（station_splits）。
 *   白名單只有 station_splits；驗證口徑與會員端提交共用
 *   src/lib/hyrox-stations.ts；稽核 action 沿用 'update'。
 *   欄位不存在（migration 未貼）→ 400，不會靜默丟棄管理員的輸入。
 *
 * Owner：白客（backend-engineer）
 */

import { revalidatePath, revalidateTag } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { authorizeModule } from "@/lib/admin-guard";
import { writeAuditLog } from "@/lib/audit";
import { HYROX_RESULTS_TAG } from "@/lib/queries";
import {
  hasHyroxAgeGroup,
  hasHyroxAthleteName,
  hasHyroxExtraMetrics,
  hasHyroxRaces,
  hasHyroxRunSplits,
  hasHyroxSplitImage,
  hasHyroxStationSplits,
} from "@/lib/schema-probe";
import {
  countFilledStations,
  normalizeStationSplits,
  stationByCode,
} from "@/lib/hyrox-stations";
import {
  countFilledRuns,
  normalizeAvgRun,
  normalizeRunSplits,
  RUN_SPLIT_CODES,
} from "@/lib/hyrox-runs";
import { normalizeAgeGroup } from "@/lib/hyrox-age-group";
import { normalizeAthleteName } from "@/lib/hyrox-athlete-name";
import {
  countFilledMetrics,
  EXTRA_METRIC_KEYS,
  normalizeExtraMetrics,
} from "@/lib/hyrox-extra-metrics";
import {
  isUuid,
  jsonBadJson,
  jsonErr,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonNotFound,
  jsonOk,
  jsonValidation,
  readJson,
} from "@/lib/api";

/** 私有桶與 signed URL（同 /api/admin/hyrox/registrations 的做法） */
const PROOF_BUCKET = "run-screenshots";
const PROOF_URL_TTL = 60 * 60;

/** 一頁上限（與 /api/admin/hyrox/registrations 同值）。
 *  超量時截斷並寫 server log 留痕——契約沒有 truncated 欄位（§1.5 定稿，
 *  不得自創欄位），所以只能用 log 告知，不靜默假裝列完了。 */
const PAGE_LIMIT = 500;

const STATUS_VALUES = ["pending", "approved", "rejected"] as const;
type ResultStatus = (typeof STATUS_VALUES)[number];

/** 完賽秒數 → HH:MM:SS（server 格式化，前端不再算；契約 ③ 的 finish_label） */
function finishLabel(seconds: number): string {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(h)}:${pad(m)}:${pad(sec)}`;
}

/** PostgREST 回傳的原始列（profile/division 是嵌入的關聯物件） */
type RawRow = {
  id: string;
  division_code: string;
  race_name: string;
  race_date: string;
  finish_seconds: number;
  team_name: string | null;
  teammates: unknown;
  image_path: string;
  note: string | null;
  status: ResultStatus;
  admin_note: string | null;
  created_at: string;
  station_splits?: unknown;
  /** 賽事主檔參照（migration-20261129-races.sql 未貼時不存在 → undefined） */
  race_id?: string | null;
  /** 完賽數據（migration-20261202-extra-metrics.sql 未貼時不存在 → undefined） */
  extra_metrics?: unknown;
  /** 運動員姓名（migration-20261202-athlete-name.sql 未貼時不存在 → undefined） */
  athlete_name?: string | null;
  /** 年齡組別（migration-20261201-age-group.sql 未貼時不存在 → undefined） */
  age_group?: string | null;
  /** 第二張截圖（migration-20261201-split-image.sql 未貼時不存在 → undefined） */
  split_image_path?: string | null;
  /** 跑步分段（migration-20261130-run-splits.sql 未貼時不存在 → undefined） */
  run_splits?: unknown;
  avg_run_seconds?: number | null;
  profile: { display_name: string | null; is_test?: boolean | null } | null;
  division: { label: string } | null;
};

/**
 * PATCH 的可改欄位白名單（工單 §三-2）。
 * 刻意只有 station_splits：status／admin_note 走 /results/review 的狀態機，
 * finish_seconds 走不了（改了要重算合計），把可寫欄位收斂成一個，
 * 就不會出現「多帶一個 status 就自己核可自己」的越權面。
 */
const PATCHABLE = [
  "station_splits",
  "run_splits",
  "avg_run_seconds",
  "age_group",
  "athlete_name",
  "extra_metrics",
] as const;

/** 完賽數據：把 DB 的 jsonb 收斂成只含白名單 key 的物件（形狀異常一律當未填） */
function readMetrics(raw: unknown): Record<string, number> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!(EXTRA_METRIC_KEYS as readonly string[]).includes(key)) continue;
    if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** 跑步分段：把 DB 的 jsonb 收斂成 { run1: seconds, … } | null（形狀異常一律當未填） */
function readRuns(raw: unknown): Record<string, number> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!RUN_SPLIT_CODES.includes(key)) continue;
    if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** 把 DB 的 jsonb 收斂成 { code: seconds } | null（形狀異常一律當未填） */
function readSplits(raw: unknown): Record<string, number> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!stationByCode(key)) continue;
    if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export async function POST() {
  return jsonMethodNotAllowed();
}
export const PUT = POST;

/* =============================================================
 * DELETE — 管理員刪除一筆成績（2026-12-01）
 *
 *   DELETE /api/admin/hyrox/results?id=<uuid>
 *
 * 為什麼需要：`hyrox_results` 的 DELETE 政策只允許「本人刪自己的待審列」，
 * 後台完全沒有刪除入口，誤提交／測試資料只能請人跑 SQL。這支補上管理員端。
 *
 * 【多一道刪檔防護（沿用 2026-11-29 slides 的修法）】
 *   同一張截圖可能被多筆成績引用（例如同一場賽事的隊友共用一張完賽證明，
 *   或管理員把同一張圖補到另一筆）。刪列前先確認這個路徑有沒有其他列在用，
 *   有就只刪列、不刪檔，回 storage_kept:true，避免把別人的截圖一起刪掉。
 *
 * 【降級】
 *   · split_image_path 欄位不存在（A 項 v2 未貼）→ 不 select、不當刪檔目標，
 *     第一次 42703 就自動退回只讀 image_path，不會 500。
 *   · 刪檔失敗不擋主流程（列已刪，留孤兒檔比讓管理員刪不掉好處理）。
 *
 * 【稽核】
 *   module='hyrox_results'、action='delete'，摘要寫「人話」：
 *   會員顯示名／賽事名／完賽時間——**不含任何 UUID**（站主要看得懂）。
 *   （admin_audit_log 沒有 target_table 欄位，表名由 module 表達。）
 * ============================================================= */
export async function DELETE(request: Request) {
  try {
    const auth = await authorizeModule("review", { write: true });
    if (!auth.ok) return auth.res;
    const { supabase, actorId } = auth;

    const id = (new URL(request.url).searchParams.get("id") ?? "").trim();
    if (!id) return jsonValidation({ id: "缺少成績編號（id）。" });
    if (!isUuid(id)) return jsonValidation({ id: "成績編號格式錯誤。" });

    /* --- 讀列（split_image_path 不存在時降級重讀一次）--- */
    const baseColumns =
      "id,user_id,race_name,finish_seconds,image_path,status," +
      "profile:profiles!hyrox_results_user_id_fkey(display_name)";

    type Row = {
      id: string;
      user_id: string;
      race_name: string;
      finish_seconds: number;
      image_path: string | null;
      status: ResultStatus;
      split_image_path?: string | null;
      profile: { display_name: string | null; is_test?: boolean | null } | null;
    };

    const readRow = (withSplit: boolean) =>
      supabase
        .from("hyrox_results")
        .select(withSplit ? `${baseColumns},split_image_path` : baseColumns)
        .eq("id", id)
        .maybeSingle();

    // 第二張截圖欄位是否已建立（有快取；未貼時不 select，也不當刪檔目標）
    const supportsSplit = await hasHyroxSplitImage(supabase);
    const readRes = await readRow(supportsSplit);

    if (readRes.error) return dbFail("DELETE /api/admin/hyrox/results read", readRes.error);

    const row = readRes.data as unknown as Row | null;
    if (!row) return jsonNotFound("找不到這筆成績。");

    /* --- 刪列（.select 確認真的刪到；RLS 過濾成 0 列時也回 404）--- */
    const { data: deleted, error: delErr } = await supabase
      .from("hyrox_results")
      .delete()
      .eq("id", id)
      .select("id");

    if (delErr) return dbFail("DELETE /api/admin/hyrox/results delete", delErr);
    if (!deleted || (deleted as { id: string }[]).length === 0) {
      return jsonNotFound("找不到這筆成績。");
    }

    /* --- 截圖：先查有沒有其他列引用同一路徑，再決定刪不刪檔 --- */
    const paths = Array.from(
      new Set(
        [row.image_path, supportsSplit ? row.split_image_path : null]
          .filter((p): p is string => typeof p === "string" && p !== "")
      )
    );

    const keptPaths: string[] = [];
    for (const p of paths) {
      const refs = await countResultRefs(supabase, p, supportsSplit);
      if (refs > 0) keptPaths.push(p);
    }
    const removable = paths.filter((p) => !keptPaths.includes(p));

    let storageDeleted = false;
    if (removable.length > 0) {
      try {
        const { error: rmErr } = await supabase.storage
          .from(PROOF_BUCKET)
          .remove(removable);
        if (rmErr) {
          console.warn(
            "[admin/hyrox/results] 截圖刪除失敗（不擋主流程）：",
            rmErr.message
          );
        } else {
          storageDeleted = true;
        }
      } catch (err) {
        console.warn("[admin/hyrox/results] 截圖刪除例外（不擋主流程）：", err);
      }
    }

    revalidatePath("/hyrox/results");
    revalidateTag(HYROX_RESULTS_TAG, { expire: 60 });

    await writeAuditLog(
      supabase,
      actorId,
      "hyrox_results",
      "delete",
      `刪除成績：${row.profile?.display_name ?? "會員"}／${row.race_name}／${finishLabel(row.finish_seconds)}`
    );

    return jsonOk({
      deleted: id,
      storage_deleted: storageDeleted,
      // 機器可讀：這次有圖片因為「別筆還在用」而被保留下來
      storage_kept: keptPaths.length > 0,
      ...(keptPaths.length > 0
        ? { storage_kept_reason: "其他成績仍引用這張截圖" }
        : {}),
      message:
        keptPaths.length > 0
          ? "已刪除成績；截圖仍被其他成績使用，未刪除檔案。"
          : "已刪除成績。",
    });
  } catch (err) {
    return jsonInternal("DELETE /api/admin/hyrox/results", err);
  }
}

/**
 * 這張截圖還被幾筆「其他成績」引用？（列已刪，不必排除自己）
 *
 * · 同時比對 image_path 與 split_image_path
 * · 查詢失敗／例外 → 回 1（保守：當成還有人用，寧留孤兒檔也不誤刪共用圖）
 * · split_image_path 欄位不存在 → 只查 image_path
 */
async function countResultRefs(
  supabase: SupabaseClient,
  path: string,
  supportsSplit: boolean
): Promise<number> {
  try {
    const { count, error } = await supabase
      .from("hyrox_results")
      .select("id", { count: "exact", head: true })
      .eq("image_path", path);

    if (error) {
      console.warn(
        "[admin/hyrox/results] 檢查截圖引用失敗（保守當作仍被引用）：",
        error.message
      );
      return 1;
    }
    if ((count ?? 0) > 0) return count ?? 1;
  } catch (err) {
    console.warn("[admin/hyrox/results] 檢查截圖引用例外（保守當作仍被引用）：", err);
    return 1;
  }

  if (!supportsSplit) return 0;

  try {
    const { count, error } = await supabase
      .from("hyrox_results")
      .select("id", { count: "exact", head: true })
      .eq("split_image_path", path);

    if (error) {
      const code = String((error as { code?: unknown }).code ?? "");
      if (code === "42703") return 0;
      console.warn(
        "[admin/hyrox/results] 檢查 split_image_path 引用失敗（保守當作仍被引用）：",
        error.message
      );
      return 1;
    }
    return count ?? 0;
  } catch (err) {
    console.warn("[admin/hyrox/results] 檢查 split_image_path 引用例外：", err);
    return 1;
  }
}

export async function GET(request: Request) {
  try {
    // 歸 review 模組（不是 events）：三支都只服務 /admin/review 的「HYROX 成績」分頁，
    // 與 hyrox/review 屬同一審核工作流；歸 events 會讓「UI 在 review、守衛在 events」脫節。
    const auth = await authorizeModule("review", { write: false });
    if (!auth.ok) return auth.res;
    const { supabase } = auth;

    /* --- 參數：status（必為三值之一，預設 pending）／division（選填）--- */
    const params = new URL(request.url).searchParams;
    const rawStatus = (params.get("status") ?? "pending").trim();
    if (!(STATUS_VALUES as readonly string[]).includes(rawStatus)) {
      return jsonValidation({
        status: `狀態只接受 ${STATUS_VALUES.join("／")}。`,
      });
    }
    const status = rawStatus as ResultStatus;

    const rawDivision = (params.get("division") ?? "").trim();
    if (rawDivision.length > 40) {
      return jsonValidation({ division: "類別代碼格式錯誤。" });
    }

    /* --- 取數：join profiles（指定 FK，避開 PGRST201）與 divisions ---
     * 8 站分段：欄位還沒建（migration 未貼）時**不要放進 select**——
     * PostgREST 碰到不存在的欄位是整個請求 400/42703，不是忽略那一欄。
     */
    const supportsSplits = await hasHyroxStationSplits();
    // 賽事參照：races 表不存在時不要選 race_id（PostgREST 會整支 42703）
    const supportsRace = await hasHyroxRaces();
    // 跑步分段：沒有公開檢視可當代理，用管理員自己的 client 探（見 schema-probe 說明）
    const supportsRuns = await hasHyroxRunSplits(supabase);
    // 第二張截圖（migration-20261201-split-image.sql）
    const supportsSplitImage = await hasHyroxSplitImage(supabase);
    // 年齡組別（migration-20261201-age-group.sql）
    const supportsAgeGroup = await hasHyroxAgeGroup(supabase);
    // 運動員姓名（migration-20261202-athlete-name.sql）
    const supportsAthleteName = await hasHyroxAthleteName(supabase);
    // 完賽數據（migration-20261202-extra-metrics.sql）
    const supportsExtraMetrics = await hasHyroxExtraMetrics(supabase);

    let columns =
      "id,division_code,race_name,race_date,finish_seconds,team_name," +
      "teammates,image_path,note,status,admin_note,created_at," +
      "profile:profiles!hyrox_results_user_id_fkey(display_name,is_test)," +
      "division:hyrox_divisions(label)";
    if (supportsSplits) columns += ",station_splits";
    if (supportsRace) columns += ",race_id";
    if (supportsRuns) columns += ",run_splits,avg_run_seconds";
    if (supportsSplitImage) columns += ",split_image_path";
    if (supportsAgeGroup) columns += ",age_group";
    if (supportsAthleteName) columns += ",athlete_name";
    if (supportsExtraMetrics) columns += ",extra_metrics";

    let query = supabase
      .from("hyrox_results")
      .select(columns)
      .eq("status", status)
      // 給人工判重（R-03）：同類別同日的相近成績排在一起
      .order("division_code", { ascending: true })
      .order("race_date", { ascending: false })
      .order("finish_seconds", { ascending: true })
      .order("created_at", { ascending: true })
      .limit(PAGE_LIMIT);

    if (rawDivision) query = query.eq("division_code", rawDivision);

    const { data, error } = await query;

    if (error) {
      if (isSchemaMissing(error)) return schemaOutdated();
      return jsonInternal("GET /api/admin/hyrox/results read", error);
    }

    const rows = (data as unknown as RawRow[]) ?? [];
    if (rows.length >= PAGE_LIMIT) {
      console.warn(
        `[api] 完賽成績名單達上限 ${PAGE_LIMIT} 列（status=${status}），後續列未列出。`
      );
    }

    /* --- 截圖 signed URL：一次簽一批（1 小時），只簽有值的列 ---
     * 兩張圖（完賽證明／項目時間證明）一起簽，去重後只簽一次。
     */
    const paths = Array.from(
      new Set(
        rows
          .flatMap((r) => [r.image_path, r.split_image_path])
          .filter((p): p is string => typeof p === "string" && p.length > 0)
      )
    );

    const urlMap = new Map<string, string>();
    if (paths.length > 0) {
      const { data: signed, error: signErr } = await supabase.storage
        .from(PROOF_BUCKET)
        .createSignedUrls(paths, PROOF_URL_TTL);

      if (signErr) {
        // 簽名失敗不影響名單本身（proof_url 回 null），server log 留痕
        console.warn("[admin/hyrox/results] 截圖簽名失敗（proof_url 回 null）：", signErr.message);
      }
      for (const item of signed ?? []) {
        if (item.path && item.signedUrl) urlMap.set(item.path, item.signedUrl);
      }
    }

    const results = rows.map((r) => ({
      id: r.id,
      display_name: r.profile?.display_name ?? null,
      is_test: r.profile?.is_test === true,
      division_code: r.division_code,
      division_label: r.division?.label ?? r.division_code,
      race_name: r.race_name,
      race_date: r.race_date,
      finish_seconds: Number(r.finish_seconds ?? 0),
      finish_label: finishLabel(Number(r.finish_seconds ?? 0)),
      team_name: r.team_name ?? null,
      teammates: Array.isArray(r.teammates) ? (r.teammates as string[]) : [],
      note: r.note ?? null,
      status: r.status,
      admin_note: r.admin_note ?? null,
      created_at: r.created_at,
      // 未貼 migration 時恆為 null（前台一律顯示「未關聯」，不會出現 undefined）
      race_id: r.race_id ?? null,
      // 未貼 migration 時恆為 null（前台顯示「未填」）
      run_splits: supportsRuns ? readRuns(r.run_splits) : null,
      avg_run_seconds:
        supportsRuns && typeof r.avg_run_seconds === "number"
          ? Number(r.avg_run_seconds)
          : null,
      // 未貼 migration 時恆為 null（前台一律顯示「未填」，不會出現 undefined）
      station_splits: readSplits(r.station_splits),
      proof_url: r.image_path ? (urlMap.get(r.image_path) ?? null) : null,
      // 未貼 migration 時恆為 null（前台顯示「未附」）
      // 未貼 migration 時恆為 null（後台顯示「未填」）
      age_group: supportsAgeGroup ? (r.age_group ?? null) : null,
      athlete_name: supportsAthleteName ? (r.athlete_name ?? null) : null,
      extra_metrics: supportsExtraMetrics ? readMetrics(r.extra_metrics) : null,
      split_proof_url:
        typeof r.split_image_path === "string" && r.split_image_path
          ? (urlMap.get(r.split_image_path) ?? null)
          : null,
    }));

    return jsonOk({ results });
  } catch (err) {
    return jsonInternal("GET /api/admin/hyrox/results", err);
  }
}

/* =============================================================
 * PATCH — 管理員補填／修正 8 站分段（工單 §三-2，2026-11-29）
 *
 * 契約：Body { "id": "<uuid>", "station_splits": { "skierg": 261, … } | null }
 *   · 白名單只有 station_splits；多帶其他欄位 → 400（不靜默忽略，
 *     避免「以為改了 status 其實沒改」或反向的越權嘗試）
 *   · 驗證口徑與會員端提交完全相同（src/lib/hyrox-stations.ts 同一支函式）
 *   · 合計上限用**該筆自己的** finish_seconds，不信任 body
 *   · 稽核 action 沿用既有的 'update'，摘要寫「修改項目時間（N/8 站）」
 *   · 會員端的截圖與成績都不動，所以只失效公開榜快取
 * ============================================================= */
export async function PATCH(request: Request) {
  try {
    const auth = await authorizeModule("review", { write: true });
    if (!auth.ok) return auth.res;
    const { supabase, actorId } = auth;

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    // 白名單先過：body 內只准 id 與這三個分段欄位
    for (const key of Object.keys(body)) {
      if (key === "id") continue;
      if (!(PATCHABLE as readonly string[]).includes(key)) {
        return jsonValidation({ [key]: `這個欄位不開放修改（${key}）。` });
      }
    }

    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) return jsonValidation({ id: "缺少提交編號。" });
    if (!isUuid(id)) return jsonValidation({ id: "編號格式錯誤。" });

    const hasStation = "station_splits" in body;
    const hasRuns = "run_splits" in body;
    const hasAvg = "avg_run_seconds" in body;
    const hasAge = "age_group" in body;
    const hasAthlete = "athlete_name" in body;
    const hasMetrics = "extra_metrics" in body;

    if (!hasStation && !hasRuns && !hasAvg && !hasAge && !hasAthlete && !hasMetrics) {
      return jsonValidation(
        {},
        "沒有要修改的內容（可改 station_splits、run_splits 或 avg_run_seconds）。"
      );
    }

    /* --- 欄位存在性：未貼 migration 時明確告知，不要讓管理員以為存進去了 --- */
    if (hasStation && !(await hasHyroxStationSplits())) {
      return jsonErr("8 站分段尚未開放，請稍後再試。", "SCHEMA_OUTDATED", 400);
    }
    if (hasMetrics && !(await hasHyroxExtraMetrics(supabase))) {
      return jsonErr(
        "完賽數據尚未開放，請先執行 supabase/migration-20261202-extra-metrics.sql。",
        "SCHEMA_OUTDATED",
        400
      );
    }
    if (hasAthlete && !(await hasHyroxAthleteName(supabase))) {
      return jsonErr(
        "運動員姓名尚未開放，請先執行 supabase/migration-20261202-athlete-name.sql。",
        "SCHEMA_OUTDATED",
        400
      );
    }
    if (hasAge && !(await hasHyroxAgeGroup(supabase))) {
      return jsonErr(
        "年齡組別尚未開放，請先執行 supabase/migration-20261201-age-group.sql。",
        "SCHEMA_OUTDATED",
        400
      );
    }
    if ((hasRuns || hasAvg) && !(await hasHyroxRunSplits(supabase))) {
      return jsonErr(
        "跑步分段尚未開放，請先執行 supabase/migration-20261130-run-splits.sql。",
        "SCHEMA_OUTDATED",
        400
      );
    }

    /* --- 讀現況（合計上限要用真的 finish_seconds；稽核摘要要姓名／類別）--- */
    const { data: row, error: readErr } = await supabase
      .from("hyrox_results")
      .select(
        "id,finish_seconds,division_code,race_name," +
          "profile:profiles!hyrox_results_user_id_fkey(display_name,is_test)," +
          "division:hyrox_divisions(label)"
      )
      .eq("id", id)
      .maybeSingle();

    if (readErr) {
      if (isSchemaMissing(readErr)) return schemaOutdated();
      return jsonInternal("PATCH /api/admin/hyrox/results read", readErr);
    }
    if (!row) return jsonNotFound("找不到這筆提交。");

    const current = row as unknown as {
      id: string;
      finish_seconds: number;
      division_code: string;
      race_name: string;
      profile: { display_name: string | null; is_test?: boolean | null } | null;
      division: { label: string } | null;
    };

    const finishSeconds = Number(current.finish_seconds ?? 0);

    const patch: Record<string, unknown> = {};
    const auditParts: string[] = [];
    let stationFilled = 0;
    let runsFilled = 0;

    if (hasStation) {
      const splits = normalizeStationSplits(body.station_splits, finishSeconds);
      if (!splits.ok) {
        return jsonValidation({ station_splits: splits.error });
      }
      patch.station_splits = splits.value;
      stationFilled = countFilledStations(splits.value);
      auditParts.push(`項目時間（${stationFilled}/8 站）`);
    }

    if (hasRuns) {
      const runs = normalizeRunSplits(body.run_splits, finishSeconds);
      if (!runs.ok) {
        return jsonValidation({ run_splits: runs.error });
      }
      patch.run_splits = runs.value;
      runsFilled = countFilledRuns(runs.value);
      auditParts.push(`跑步分段（${runsFilled}/8）`);
    }

    if (hasAvg) {
      const avg = normalizeAvgRun(body.avg_run_seconds);
      if (!avg.ok) {
        return jsonValidation({ avg_run_seconds: avg.error });
      }
      patch.avg_run_seconds = avg.value;
      auditParts.push("平均跑段");
    }

    if (hasAge) {
      const age = normalizeAgeGroup(body.age_group);
      if (!age.ok) {
        return jsonValidation({ age_group: age.error });
      }
      patch.age_group = age.value;
      auditParts.push(age.value ? `年齡組別=${age.value}` : "年齡組別（清空）");
    }

    if (hasAthlete) {
      const name = normalizeAthleteName(body.athlete_name);
      if (!name.ok) {
        return jsonValidation({ athlete_name: name.error });
      }
      patch.athlete_name = name.value;
      auditParts.push(name.value ? `運動員姓名=${name.value}` : "運動員姓名（清空）");
    }

    if (hasMetrics) {
      const metrics = normalizeExtraMetrics(body.extra_metrics);
      if (!metrics.ok) {
        return jsonValidation({ extra_metrics: metrics.error });
      }
      patch.extra_metrics = metrics.value;
      const filled = countFilledMetrics(metrics.value);
      auditParts.push(
        filled > 0 ? `完賽數據（${filled}/6 項）` : "完賽數據（清空）"
      );
    }

    /* --- 寫入（RLS：results_admin_update 只放行管理員）--- */
    const { error: updateErr } = await supabase
      .from("hyrox_results")
      .update(patch)
      .eq("id", id);

    if (updateErr) {
      // 觸發器的 P0001（合計／白名單）是可讀的業務錯誤，原樣回 400
      if (updateErr.code === "P0001") {
        return jsonErr(
          String(updateErr.message ?? "分段格式錯誤。"),
          "VALIDATION",
          400
        );
      }
      // 23514 = CHECK 約束（例如 DB 的年齡組別格式還沒放寬）：回 400，不要 500
      if (updateErr.code === "23514") {
        const detail = `${updateErr.message ?? ""} ${updateErr.details ?? ""}`;
        if (/age_group/.test(detail)) {
          return jsonValidation({
            age_group: "年齡組別格式錯誤（可用 35-39、U40 或 40+）。",
          });
        }
        if (/extra_metrics/.test(detail)) {
          return jsonValidation({ extra_metrics: "完賽數據格式錯誤，請檢查。" });
        }
        if (/athlete_name/.test(detail)) {
          return jsonValidation({ athlete_name: "運動員姓名格式錯誤（1–40 字）。" });
        }
        return jsonValidation({}, "資料格式不符合規定，請檢查後再試。");
      }
      if (isSchemaMissing(updateErr)) return schemaOutdated();
      return jsonInternal("PATCH /api/admin/hyrox/results update", updateErr);
    }

    /* --- 稽核（best-effort；action 沿用既有的 'update'）--- */
    const displayName = current.profile?.display_name ?? "未取得";
    const divisionLabel = current.division?.label ?? current.division_code;

    await writeAuditLog(
      supabase,
      actorId,
      "hyrox_results",
      "update",
      `修改${auditParts.join("、")}：${displayName} ${divisionLabel} ` +
        `${finishLabel(finishSeconds)}（${current.race_name}）`
    );

    // 公開榜（站榜也在同一個 tag 下）＋ 後台名單
    revalidateTag(HYROX_RESULTS_TAG, { expire: 60 });
    revalidatePath("/hyrox/results");
    revalidatePath("/admin/review");

    return jsonOk({
      message: "已儲存。",
      ...(hasStation ? { station_splits: patch.station_splits } : {}),
      ...(hasRuns ? { run_splits: patch.run_splits } : {}),
      ...(hasAvg ? { avg_run_seconds: patch.avg_run_seconds } : {}),
      ...(hasAge ? { age_group: patch.age_group } : {}),
      ...(hasAthlete ? { athlete_name: patch.athlete_name } : {}),
      ...(hasMetrics ? { extra_metrics: patch.extra_metrics } : {}),
    });
  } catch (err) {
    return jsonInternal("PATCH /api/admin/hyrox/results", err);
  }
}

/* =============================================================
 * 降級判斷（migration 未跑）
 * ============================================================= */

function isSchemaMissing(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  const message =
    "message" in error ? String((error as { message?: unknown }).message ?? "") : "";
  if (code === "42P01" || code === "PGRST205") return true;
  return /does not exist|schema cache/i.test(message) && /hyrox_(results|divisions)/i.test(message);
}

function schemaOutdated() {
  return jsonErr("完賽排行榜尚未開放，請稍後再試。", "SCHEMA_OUTDATED", 400);
}

/** DB 錯誤統一出口：表未建 → 400 SCHEMA_OUTDATED；其餘交給 jsonInternal（不回原文） */
function dbFail(where: string, error: unknown) {
  if (isSchemaMissing(error)) return schemaOutdated();
  return jsonInternal(where, error);
}
