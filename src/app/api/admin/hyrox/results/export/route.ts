/**
 * GET /api/admin/hyrox/results/export — 完賽成績榜 CSV 匯出（管理員限定）
 *
 * 契約：docs/HYROX完賽排行榜與數據整合-方案-20261122.md §2.3 G-3 表第 3 行
 *       GET ?type=board
 *   → 200 text/csv; charset=utf-8（UTF-8 BOM；RFC5987 雙檔名；no-store）
 *
 * 匯出的是「公開榜」的口徑：只收 approved、排除 is_test、排除停用類別
 * （與 hyrox_results_public 檢視完全一致——站主拿這份檔去對外公佈時，
 * 內容跟網頁上看到的榜一模一樣，不會多出被拒絕或測試的成績）。
 * 名次在 server 算好（類別內完賽時間升冪），Excel 直接排不用再排。
 *
 * 【四個必查安全項】
 *   · 越權：authorizeAdmin()
 *   · 參數：type 只接受 board（預設 board），其餘 400 且有可讀訊息
 *   · 分頁：fetchAllPages 自己翻頁（500／批 + MAX_ROWS 硬上限）
 *   · 欄位白名單：絕不輸出 user_id／image_path／admin_note／電話
 *     （榜的本質是公開成績，不是個資名冊）
 *
 * 降級（§1.5-⑥）：migration 未跑（42P01 / PGRST205）→ 400 SCHEMA_OUTDATED。
 *
 * Owner：白客（backend-engineer）
 */

import { authorizeModule } from "@/lib/admin-guard";
import { writeAuditLog } from "@/lib/audit";
import {
  jsonErr,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonValidation,
} from "@/lib/api";
import {
  csvCell,
  csvResponse,
  fetchAllPages,
  macauStamp,
  textCell,
  toCsv,
} from "@/lib/csv-export";
import { EXTRA_METRIC_KEYS, type ExtraMetricKey } from "@/lib/hyrox-extra-metrics";
import {
  hasHyroxAgeGroup,
  hasHyroxAthleteName,
  hasHyroxExtraMetrics,
} from "@/lib/schema-probe";

const EXPORT_TYPES = ["board"] as const;
type ExportType = (typeof EXPORT_TYPES)[number];

const TYPE_LABEL: Record<ExportType, string> = { board: "完賽排行榜" };

/** 單次匯出的列數上限 */
const MAX_ROWS = 20000;

/** PostgREST 回傳的原始列 */
type RawRow = {
  id: string;
  division_code: string;
  race_name: string;
  race_date: string;
  finish_seconds: number;
  team_name: string | null;
  teammates: unknown;
  created_at: string;
  profile: { display_name: string | null; is_test: boolean } | null;
  division: { label: string; is_active: boolean } | null;
  /** 完賽數據（ISSUE-86；migration-20261202-extra-metrics.sql 未貼時不存在 → undefined） */
  extra_metrics?: unknown;
  /** B-05：補出運動員姓名與年齡組別 */
  athlete_name?: string | null;
  age_group?: string | null;
};

const COLUMNS =
  "id,division_code,race_name,race_date,finish_seconds,team_name,teammates,created_at," +
  "profile:profiles!hyrox_results_user_id_fkey(display_name,is_test)," +
  "division:hyrox_divisions(label,is_active)";

export function POST() {
  return jsonMethodNotAllowed();
}
export const PUT = POST;
export const PATCH = POST;
export const DELETE = POST;

export async function GET(request: Request) {
  try {
    /* ── 越權：第一行就擋 ─────────────────────────────────── */
    // 歸 review 模組（不是 events）：三支都只服務 /admin/review 的「HYROX 成績」分頁，
    // 與 hyrox/review 屬同一審核工作流；歸 events 會讓「UI 在 review、守衛在 events」脫節。
    const auth = await authorizeModule("review", { write: false });
    if (!auth.ok) return auth.res;
    const { supabase } = auth;

    /* ── 參數：type 只認列舉值（預設 board）──────────────── */
    const params = new URL(request.url).searchParams;
    const rawType = (params.get("type") ?? "board").trim();
    const type = (rawType === "" ? "board" : rawType) as ExportType;
    if (!(EXPORT_TYPES as readonly string[]).includes(type)) {
      return jsonValidation({ type: `匯出類型只接受 ${EXPORT_TYPES.join("／")}。` });
    }

    /* ── 完賽數據欄位（ISSUE-86）：migration 未貼時**不要放進 select** ──
       PostgREST 碰到不存在的欄位是整支請求 400/42703（不是忽略那一欄），
       所以先探測；探不到就照舊匯出，只是少了那 6 欄。
       管理端用 authenticated client，對底表有 SELECT，這個探測問得出答案。 */
    const [supportsExtraMetrics, supportsAthleteName, supportsAgeGroup] =
      await Promise.all([
        hasHyroxExtraMetrics(supabase),
        hasHyroxAthleteName(supabase),
        hasHyroxAgeGroup(supabase),
      ]);
    const columns =
      COLUMNS +
      (supportsExtraMetrics ? ",extra_metrics" : "") +
      (supportsAthleteName ? ",athlete_name" : "") +
      (supportsAgeGroup ? ",age_group" : "");

    /* ── 取數：approved 全量，排序與公開榜一致（類別 → 時間 → id）── */
    const { rows, error } = await fetchAllPages<RawRow>({
      label: "完賽成績榜匯出",
      maxRows: MAX_ROWS,
      fetchPage: async (from, to) => {
        const { data, error: pageErr } = await supabase
          .from("hyrox_results")
          .select(columns)
          .eq("status", "approved")
          .order("division_code", { ascending: true })
          .order("finish_seconds", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to);
        return { rows: (data as unknown as RawRow[]) ?? [], error: pageErr };
      },
    });

    if (error) {
      if (isSchemaMissing(error)) return schemaOutdated();
      return jsonInternal("GET /api/admin/hyrox/results/export list", error);
    }

    /* ── 對齊公開榜口徑：排除測試帳號與停用類別 ────────────── */
    const board = rows.filter(
      (r) => r.profile?.is_test !== true && r.division?.is_active !== false
    );

    /* ── 組 CSV（B-05：類別內逐列遞增名次 1..N，補出 athlete_name 與年齡組別）── */
    const rankByDivision = new Map<string, number>();

    const header = [
      "名次",
      "比賽類別",
      "姓名",
      "年齡組別",
      "隊伍名稱",
      "隊友",
      "完賽時間",
      "賽事名稱",
      "比賽日期",
      "總排名",
      "組別排名",
      "跑步時間",
      "站點時間",
      "Roxzone",
      "平均配速",
    ];

    const body = board.map((r) => {
      const rank = (rankByDivision.get(r.division_code) ?? 0) + 1;
      rankByDivision.set(r.division_code, rank);
      const m = readExtraMetrics(r.extra_metrics);
      const displayAthlete =
        r.athlete_name?.trim() || r.profile?.display_name || "";
      return [
        csvCell(String(rank)),
        csvCell(r.division?.label ?? r.division_code),
        csvCell(displayAthlete),
        csvCell(r.age_group ?? ""),
        csvCell(r.team_name ?? ""),
        csvCell(
          (Array.isArray(r.teammates) ? (r.teammates as string[]) : []).join("、")
        ),
        textCell(formatFinish(r.finish_seconds)),
        csvCell(r.race_name),
        csvCell(r.race_date),
        // 完賽數據（ISSUE-86）：缺值一律空字串；時間用 textCell 免得 Excel 亂轉
        csvCell(m.ov_rank !== undefined ? String(m.ov_rank) : ""),
        csvCell(m.ag_rank !== undefined ? String(m.ag_rank) : ""),
        textCell(m.running_seconds ? formatFinish(m.running_seconds) : ""),
        textCell(m.functional_seconds ? formatFinish(m.functional_seconds) : ""),
        textCell(m.roxzone_seconds ? formatFinish(m.roxzone_seconds) : ""),
        textCell(m.avg_pace_seconds_per_km ? formatPace(m.avg_pace_seconds_per_km) : ""),
      ];
    });

    const csv = toCsv([header, ...body]);

    const stamp = macauStamp();
    const zhName = `HYROX-${TYPE_LABEL[type]}-${stamp}.csv`;
    const asciiName = `hyrox-results-${type}-${stamp}.csv`;

    // ISSUE-100：完賽成績同樣含姓名，匯出時記一筆讀取稽核
    await writeAuditLog(
      auth.supabase,
      auth.actorId,
      "review",
      "export_hyrox_results",
      `匯出 HYROX 完賽成績（${TYPE_LABEL[type]}）：${board.length} 列`
    );

    return csvResponse({ csv, filenameZh: zhName, filenameAscii: asciiName });
  } catch (err) {
    return jsonInternal("GET /api/admin/hyrox/results/export", err);
  }
}

/* =============================================================
 * 內部工具
 * ============================================================= */

/**
 * 完賽數據（ISSUE-86）：只留 6 個白名單 key 的正整數。
 * jsonb 是自由形狀，DB 觸發器之外還可能有人手改，所以這裡一律防禦性讀取；
 * 形狀異常（陣列、字串、0、負數）當成「沒填」，匯出不留半個可疑數字。
 */
function readExtraMetrics(raw: unknown): Partial<Record<ExtraMetricKey, number>> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: Partial<Record<ExtraMetricKey, number>> = {};
  const obj = raw as Record<string, unknown>;
  for (const key of EXTRA_METRIC_KEYS) {
    const v = obj[key];
    if (typeof v === "number" && Number.isFinite(v) && v >= 1) out[key] = v;
  }
  return out;
}

/** 配速秒數 → M:SS（每公里；Roxzone／跑步時間走 formatFinish 的 HH:MM:SS） */
function formatPace(seconds: number): string {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** 完賽秒數 → HH:MM:SS（與名單端點同一格式） */
function formatFinish(seconds: number): string {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(h)}:${pad(m)}:${pad(sec)}`;
}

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
