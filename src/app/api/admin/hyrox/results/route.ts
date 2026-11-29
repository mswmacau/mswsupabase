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
import { authorizeModule } from "@/lib/admin-guard";
import { writeAuditLog } from "@/lib/audit";
import { HYROX_RESULTS_TAG } from "@/lib/queries";
import { hasHyroxRaces, hasHyroxStationSplits } from "@/lib/schema-probe";
import {
  countFilledStations,
  normalizeStationSplits,
  stationByCode,
} from "@/lib/hyrox-stations";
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
  profile: { display_name: string | null } | null;
  division: { label: string } | null;
};

/**
 * PATCH 的可改欄位白名單（工單 §三-2）。
 * 刻意只有 station_splits：status／admin_note 走 /results/review 的狀態機，
 * finish_seconds 走不了（改了要重算合計），把可寫欄位收斂成一個，
 * 就不會出現「多帶一個 status 就自己核可自己」的越權面。
 */
const PATCHABLE = ["station_splits"] as const;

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
export const DELETE = POST;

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

    let columns =
      "id,division_code,race_name,race_date,finish_seconds,team_name," +
      "teammates,image_path,note,status,admin_note,created_at," +
      "profile:profiles!hyrox_results_user_id_fkey(display_name)," +
      "division:hyrox_divisions(label)";
    if (supportsSplits) columns += ",station_splits";
    if (supportsRace) columns += ",race_id";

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

    /* --- 截圖 signed URL：一次簽一批（1 小時），只簽有值的列 --- */
    const paths = rows
      .map((r) => r.image_path)
      .filter((p): p is string => typeof p === "string" && p.length > 0);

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
      // 未貼 migration 時恆為 null（前台一律顯示「未填」，不會出現 undefined）
      station_splits: readSplits(r.station_splits),
      proof_url: r.image_path ? (urlMap.get(r.image_path) ?? null) : null,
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

    // 白名單先過：body 內只准 id 與 station_splits
    for (const key of Object.keys(body)) {
      if (key === "id") continue;
      if (!(PATCHABLE as readonly string[]).includes(key)) {
        return jsonValidation({ [key]: `這個欄位不開放修改（${key}）。` });
      }
    }

    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) return jsonValidation({ id: "缺少提交編號。" });
    if (!isUuid(id)) return jsonValidation({ id: "編號格式錯誤。" });

    if (!("station_splits" in body)) {
      return jsonValidation({ station_splits: "沒有要修改的內容。" });
    }

    // 欄位還沒建：明確告知，不要讓管理員以為存進去了
    if (!(await hasHyroxStationSplits())) {
      return jsonErr("8 站分段尚未開放，請稍後再試。", "SCHEMA_OUTDATED", 400);
    }

    /* --- 讀現況（合計上限要用真的 finish_seconds；稽核摘要要姓名／類別）--- */
    const { data: row, error: readErr } = await supabase
      .from("hyrox_results")
      .select(
        "id,finish_seconds,division_code,race_name," +
          "profile:profiles!hyrox_results_user_id_fkey(display_name)," +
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
      profile: { display_name: string | null } | null;
      division: { label: string } | null;
    };

    const finishSeconds = Number(current.finish_seconds ?? 0);
    const splits = normalizeStationSplits(body.station_splits, finishSeconds);
    if (!splits.ok) {
      return jsonValidation({ station_splits: splits.error });
    }

    /* --- 寫入（RLS：results_admin_update 只放行管理員）--- */
    const { error: updateErr } = await supabase
      .from("hyrox_results")
      .update({ station_splits: splits.value })
      .eq("id", id);

    if (updateErr) {
      // 觸發器的 P0001（合計／白名單）是可讀的業務錯誤，原樣回 400
      if (updateErr.code === "P0001") {
        return jsonErr(String(updateErr.message ?? "項目時間格式錯誤。"), "VALIDATION", 400);
      }
      if (isSchemaMissing(updateErr)) return schemaOutdated();
      return jsonInternal("PATCH /api/admin/hyrox/results update", updateErr);
    }

    /* --- 稽核（best-effort；action 沿用既有的 'update'）--- */
    const displayName = current.profile?.display_name ?? "未取得";
    const divisionLabel = current.division?.label ?? current.division_code;
    const filled = countFilledStations(splits.value);

    await writeAuditLog(
      supabase,
      actorId,
      "hyrox_results",
      "update",
      `修改項目時間（${filled}/8 站）：${displayName} ${divisionLabel} ` +
        `${finishLabel(finishSeconds)}（${current.race_name}）`
    );

    // 公開榜（站榜也在同一個 tag 下）＋ 後台名單
    revalidateTag(HYROX_RESULTS_TAG, { expire: 60 });
    revalidatePath("/hyrox/results");
    revalidatePath("/admin/review");

    return jsonOk({
      message: "已儲存。",
      station_splits: splits.value,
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
