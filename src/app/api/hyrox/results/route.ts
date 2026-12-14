/**
 * /api/hyrox/results — 會員端完賽成績提交（POST）與刪除待審提交（DELETE）
 *
 * 契約：docs/HYROX完賽排行榜與數據整合-方案-20261122.md §1.5-①②（定稿）
 * 骨架：逐段複製 src/app/api/runs/route.ts（JSON only／uid 前綴／
 *       screenshotExists／unique 409／storage 清理順序）。
 *
 * 錯誤訊息：全部使用方案 §5 第 6 條的凍結文案，逐字不改。
 *
 * 降級（§1.5-⑥）：migration 未跑時（hyrox_divisions / hyrox_results 不存在，
 * PostgREST 回 42P01 / PGRST205）→ 400 SCHEMA_OUTDATED（可讀訊息、不洩內部、
 * 零 console 輸出——「表還沒建」是預期狀態不是 bug，印出來只是噪音）。
 *
 * 安全要點：
 *   · user_id 一律取自 session，body 內的 user_id 一律忽略
 *   · image_path 必須落在 `${user.id}/` 之下（不能指到別人的截圖目錄）
 *   · 隊伍欄位與類別的一致性（單人不得填隊伍／隊伍類別必填）在 API 驗一次，
 *     DB 另有 hyrox_results_guard 觸發器當最後一道防線（繞過 API 直接打
 *     PostgREST 也擋得住）
 *   · station_splits（8 站分段，選填）：白名單＋整數 30–2400 秒＋合計
 *     < finish_seconds 在這裡驗一次，DB 的 hyrox_results_station_splits_guard
 *     再驗一次；欄位還沒建（migration 未貼）時剝掉該 key，不讓提交 400。
 *
 * H6：全支包 try/catch，任何情況都回 JSON。
 * Owner：白客（backend-engineer）
 */

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { todayISO } from "@/lib/utils";
import {
  hasHyroxAgeGroup,
  hasHyroxAthleteName,
  hasHyroxExtraMetrics,
  hasHyroxRaces,
  hasHyroxRunSplits,
  hasHyroxSplitImage,
  hasHyroxStationSplits,
} from "@/lib/schema-probe";
import { normalizeStationSplits } from "@/lib/hyrox-stations";
import { normalizeAvgRun, normalizeRunSplits } from "@/lib/hyrox-runs";
import { normalizeAgeGroup } from "@/lib/hyrox-age-group";
import { normalizeAthleteName } from "@/lib/hyrox-athlete-name";
import { normalizeExtraMetrics } from "@/lib/hyrox-extra-metrics";
import {
  isUuid,
  jsonBadJson,
  jsonConflict,
  jsonErr,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonNotFound,
  jsonNotConfigured,
  jsonOk,
  jsonUnauthenticated,
  jsonValidation,
  readJson,
} from "@/lib/api";

const IMAGE_PATH_RE = /^[\w./-]+\.(jpg|jpeg|png|webp|heic)$/i;
const BUCKET = "run-screenshots";

/** 嚴格 HH:MM:SS（各段補零；24:00:00 以上不收） */
const FINISH_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d):([0-5]\d)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 隊友姓名上限（與 DB 觸發器 hyrox_results_guard 同口徑） */
const TEAMMATE_MAX = 40;

type Supabase = NonNullable<Awaited<ReturnType<typeof createClient>>>;

/** 單一隊友姓名的合法形狀（非空、≤40 字） */
function validTeammate(v: unknown): v is string {
  return typeof v === "string" && v.trim().length >= 1 && v.trim().length <= TEAMMATE_MAX;
}

/**
 * 截圖物件是否真的存在（直傳後、寫 DB 前的存在性檢查；同 /api/runs）。
 * 查詢本身失敗時放行（不因為 Storage 抖一下就讓會員無法提交），
 * 管理員核可時仍會肉眼看到截圖。
 */
async function screenshotExists(supabase: Supabase, path: string): Promise<boolean | "unknown"> {
  const idx = path.indexOf("/");
  const dir = idx === -1 ? "" : path.slice(0, idx);
  const base = path.slice(idx + 1);

  try {
    const { data, error } = await supabase.storage.from(BUCKET).list(dir, {
      search: base,
      limit: 20,
    });
    if (error) return "unknown";
    return (data ?? []).some((o) => o.name === base);
  } catch {
    return "unknown";
  }
}

/**
 * 資料表還沒建（migration 未執行）的錯誤。
 * 42P01 = undefined_table；PGRST205 = PostgREST 在 schema cache 找不到該表。
 * （同 src/app/api/admin/hyrox/photos/route.ts:106-113 的判法）
 */
function isSchemaMissing(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  const message =
    "message" in error ? String((error as { message?: unknown }).message ?? "") : "";
  if (code === "42P01" || code === "PGRST205") return true;
  return /does not exist|schema cache/i.test(message) && /hyrox_(results|divisions)/i.test(message);
}

/** 400 SCHEMA_OUTDATED（§1.5-⑥ 降級：可讀、不洩內部、零 console） */
function schemaOutdated() {
  return jsonErr("完賽排行榜尚未開放，請稍後再試。", "SCHEMA_OUTDATED", 400);
}

/** DB 讀寫失敗的統一出口：表未建 → 400；其餘交給 api.ts 的對映 */
function dbFail(where: string, error: unknown) {
  if (isSchemaMissing(error)) return schemaOutdated();
  return jsonInternal(where, error);
}

/** 只接受 POST／DELETE／PATCH（H6：其他方法也要回 JSON，不回 Next 預設的 405 空 body） */
export async function GET() {
  return jsonMethodNotAllowed();
}
export const PUT = GET;

/* =============================================================
 * POST — 提交完賽成績（§1.5-①）
 * ============================================================= */

export async function POST(request: Request) {
  try {
    if (!isSupabaseConfigured) return jsonNotConfigured();

    const supabase = await createClient();
    if (!supabase) return jsonNotConfigured();

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return jsonUnauthenticated();

    // JSON only：圖片已在瀏覽器直傳 Storage，這裡只收路徑（同 /api/runs）
    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("application/json")) {
      return jsonBadJson();
    }

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    /* --- 本地形狀狀驗證（欄位級錯誤一次收集，表單一次過顯示、滾到第一個錯）--- */
    const fields: Record<string, string> = {};

    /*
     * 哪些「後加的選填欄位」最後沒有寫進 DB（migration 未貼／欄位不存在）。
     * 回應會帶 dropped: [...]，讓前端能分辨「已存」與「被剝掉」——
     * 否則會員以為填了，其實靜默丟失（slides 的 mobile_saved 就是同一個教訓）。
     */
    const dropped: string[] = [];

    // division_code
    const divisionCode =
      typeof body.division_code === "string" ? body.division_code.trim() : "";
    if (!divisionCode) fields.division_code = "請選擇比賽類別。";

    // finish_time → finish_seconds
    const finishRaw = typeof body.finish_time === "string" ? body.finish_time.trim() : "";
    let finishSeconds = 0;
    if (!FINISH_TIME_RE.test(finishRaw)) {
      fields.finish_time = "請填寫有效的完賽時間。";
    } else {
      const [h, m, s] = finishRaw.split(":").map(Number);
      finishSeconds = h * 3600 + m * 60 + s;
      // 60–86399：DB check 的同口徑（1 分鐘～23:59:59）
      if (finishSeconds < 60 || finishSeconds > 86399) {
        fields.finish_time = "請填寫有效的完賽時間。";
      }
    }

    // race_name
    //   有 race_id 時不要求前端送名字：伺服器會用賽事主檔的名稱覆寫（不信前端字串）。
    //   沒有 race_id 時維持原行為（自由文字必填 1–80）。
    const raceIdRaw = typeof body.race_id === "string" ? body.race_id.trim() : "";
    let raceId: string | null = null;
    if (raceIdRaw !== "") {
      if (!isUuid(raceIdRaw)) {
        fields.race_id = "請重新選擇賽事。";
      } else {
        raceId = raceIdRaw;
      }
    }

    let raceName = typeof body.race_name === "string" ? body.race_name.trim() : "";
    if (!raceId && (raceName.length < 1 || raceName.length > 80)) {
      fields.race_name = "請填寫賽事名稱。";
    }
    if (raceId && raceName.length > 80) {
      // 有 race_id 時名字會被覆寫，超長就當沒帶，不必擋
      raceName = "";
    }

    // race_date：真實存在的日期，且不可晚於今天（澳門時區）
    const raceDate = typeof body.race_date === "string" ? body.race_date.trim() : "";
    if (!DATE_RE.test(raceDate) || !isRealDate(raceDate) || raceDate > todayISO()) {
      fields.race_date = "請填寫有效的比賽日期。";
    }

    // image_path：必須在呼叫者自己的目錄下（同 /api/runs 的判法）
    const rawPath = body.image_path;
    let imagePath = typeof rawPath === "string" ? rawPath.trim() : "";
    if (imagePath.startsWith("/")) imagePath = imagePath.slice(1);
    if (
      !imagePath ||
      imagePath.includes("..") ||
      !imagePath.startsWith(`${user.id}/`) ||
      !IMAGE_PATH_RE.test(imagePath)
    ) {
      fields.image_path = "請重新上傳完賽證明截圖。";
    }

    /*
     * split_image_path（第二張圖：項目時間證明；選填）
     * 規則與 image_path 完全相同（必須在呼叫者自己的 {uid}/ 之下、同樣的副檔名），
     * 另外多一條：不可與 image_path 指向同一張（兩個角色應該是兩張圖）。
     */
    let splitImagePath: string | null = null;
    if (body.split_image_path !== undefined && body.split_image_path !== null) {
      const rawSplit = body.split_image_path;
      let p = typeof rawSplit === "string" ? rawSplit.trim() : "";
      if (p.startsWith("/")) p = p.slice(1);

      if (
        !p ||
        p.includes("..") ||
        !p.startsWith(`${user.id}/`) ||
        !IMAGE_PATH_RE.test(p)
      ) {
        fields.split_image_path = "請重新上傳項目時間證明截圖。";
      } else if (!fields.image_path && p === imagePath) {
        fields.split_image_path = "兩張截圖不可相同，請上傳不同圖片。";
      } else {
        splitImagePath = p;
      }
    }

    // 運動員姓名（選填；ISSUE-85）：成績截圖上的名字，可與帳號暱稱不同
    let athleteName: string | null = null;
    if (body.athlete_name !== undefined && body.athlete_name !== null) {
      const parsedName = normalizeAthleteName(body.athlete_name);
      if (parsedName.ok) athleteName = parsedName.value;
      else fields.athlete_name = parsedName.error;
    }

    // 完賽數據（選填；ISSUE-86）：名次／分段構成／配速，一個 jsonb
    let extraMetrics: Record<string, number> | null = null;
    if (body.extra_metrics !== undefined && body.extra_metrics !== null) {
      const metrics = normalizeExtraMetrics(body.extra_metrics);
      if (metrics.ok) extraMetrics = metrics.value;
      else fields.extra_metrics = metrics.error;
    }

    // 年齡組別（選填；OCR 預填後由會員確認）：NN-NN／U40／40+
    let ageGroup: string | null = null;
    if (body.age_group !== undefined && body.age_group !== null) {
      const parsedAge = normalizeAgeGroup(body.age_group);
      if (parsedAge.ok) ageGroup = parsedAge.value;
      else fields.age_group = parsedAge.error;
    }

    // note：選填，≤200 字（超長截斷而不是拒絕——備註不是關鍵欄位）
    let note: string | null = null;
    if (typeof body.note === "string" && body.note.trim() !== "") {
      note = body.note.trim().slice(0, 200);
    }

    /*
     * station_splits（8 站分段，選填；2026-11-29 工單 §三-1）
     *   · 只收 8 個 key；未知 key 明確回 400 並指出是哪個 key（不靜默丟棄）
     *   · 值必須是整數秒 30–2400（"4:21" 這種字串一律拒絕——解析是前端的責任）
     *   · 8 站合計必須 < finish_seconds（完賽時間本身還沒填對時先不驗合計，
     *     讓 finish_time 的錯誤說話，避免同一個問題報兩次）
     *   · 全空 → null（DB 存 NULL，不存 {}）
     */
    let stationSplits: Record<string, number> | null = null;
    if (body.station_splits !== undefined && body.station_splits !== null) {
      const splits = normalizeStationSplits(
        body.station_splits,
        fields.finish_time ? null : finishSeconds
      );
      if (splits.ok) {
        stationSplits = splits.value;
      } else {
        fields.station_splits = splits.error;
      }
    }

    /*
     * 跑步分段（OCR 預填用；2026-11-30 工單）
     *   · avg_run_seconds：30–3600 整數，或 null
     *   · run_splits：只收 run1…run8、整數 30–3600、合計 < 完賽時間
     *   · 未知 key 明確回 400 並指出 key（不靜默丟棄）
     *   · 兩個欄位都由 migration-20261130-run-splits.sql 建立；
     *     未貼時下方寫入階段會整組剝掉（不影響提交）
     */
    let avgRunSeconds: number | null = null;
    if (body.avg_run_seconds !== undefined && body.avg_run_seconds !== null) {
      const avg = normalizeAvgRun(body.avg_run_seconds);
      if (avg.ok) avgRunSeconds = avg.value;
      else fields.avg_run_seconds = avg.error;
    }

    let runSplits: Record<string, number> | null = null;
    if (body.run_splits !== undefined && body.run_splits !== null) {
      const runs = normalizeRunSplits(
        body.run_splits,
        fields.finish_time ? null : finishSeconds
      );
      if (runs.ok) runSplits = runs.value;
      else fields.run_splits = runs.error;
    }

    // teammates：先驗形狀（陣列、每項都是 1–40 字的字串）；
    // 人數是否＝team_size−1 要等查到類別才能對
    let teammates: string[] = [];
    if (body.teammates !== undefined && body.teammates !== null) {
      if (!Array.isArray(body.teammates) || !body.teammates.every(validTeammate)) {
        fields.teammates = "隊友人數與所選類別不符，請檢查。";
      } else {
        teammates = (body.teammates as string[]).map((t) => t.trim());
      }
    }

    // team_name：形狀先放行（是否必填取決於類別），統一 trim
    let teamName: string | null = null;
    if (typeof body.team_name === "string" && body.team_name.trim() !== "") {
      const t = body.team_name.trim();
      if (t.length > 60) {
        fields.team_name = "這個類別需要填寫隊伍名稱。";
      } else {
        teamName = t;
      }
    }

    if (Object.keys(fields).length > 0) return jsonValidation(fields);

    /* --- 類別存在且啟用（DB 層驗證；順便帶 team_size 回來對隊伍欄位）--- */
    const { data: division, error: divisionErr } = await supabase
      .from("hyrox_divisions")
      .select("code, team_size, is_active")
      .eq("code", divisionCode)
      .maybeSingle();

    if (divisionErr) return dbFail("POST /api/hyrox/results read division", divisionErr);
    if (!division || division.is_active === false) {
      return jsonValidation({ division_code: "請選擇比賽類別。" });
    }

    const teamSize = Number(division.team_size ?? 1);

    /* --- 隊伍欄位與類別的一致性（B-18：2026-12-03 站主拍板隊伍名稱改為選填）--- */
    if (teamSize === 1) {
      // 單人類別：表單根本不會送這兩個欄位；萬一送了就當沒看見（正規化）
      teamName = null;
      teammates = [];
    } else {
      if (teammates.length !== teamSize - 1) {
        return jsonValidation({ teammates: "隊友人數與所選類別不符，請檢查。" });
      }
    }

    /* --- 賽事主檔（migration-20261129-races.sql）---
     * 有 race_id → 驗存在且 active，並用主檔名稱覆寫 race_name（不信前端字串）。
     * 表不存在／查詢失敗 → 忽略 race_id，回退自由文字（舊版前端仍可提交，絕不 500）。
     */
    if (raceId) {
      const racesReady = await hasHyroxRaces();
      if (!racesReady) {
        console.warn(
          "[api/hyrox/results] hyrox_races 不存在（migration 未貼），本次以自由文字賽事名提交。"
        );
        dropped.push("race_id");
        raceId = null;
        if (!raceName) return jsonValidation({ race_name: "請填寫賽事名稱。" });
      } else {
        const { data: race, error: raceErr } = await supabase
          .from("hyrox_races")
          .select("id,name,status")
          .eq("id", raceId)
          .maybeSingle();

        if (raceErr) {
          // 讀賽事失敗不該讓會員交不了成績：記 log、退回自由文字
          console.warn(
            "[api/hyrox/results] 讀取賽事主檔失敗（改以自由文字賽事名提交）：",
            raceErr.message
          );
          dropped.push("race_id");
          raceId = null;
          if (!raceName) return jsonValidation({ race_name: "請填寫賽事名稱。" });
        } else if (!race || race.status !== "active") {
          return jsonValidation({ race_id: "請重新選擇賽事。" });
        } else {
          raceName = String(race.name);
        }
      }
    }

    /* --- 截圖存在性（Storage 查不到「確定不存在」才擋；查詢失敗放行）--- */
    const exists = await screenshotExists(supabase, imagePath);
    if (exists === false) {
      return jsonValidation({ image_path: "請重新上傳完賽證明截圖。" });
    }

    /*
     * 重複提交先查（給友好訊息）；unique 是最終防線（並發雙擊）。
     *
     * 【ISSUE-87】判重鍵加入「賽事」維度：
     *   舊邏輯只看人＋類別＋日期，所以同一天兩場不同賽事、或同一場賽事的
     *   兩個項目，第二筆會被誤擋成 409。現在的規則：
     *     · 有 race_id → 用 race_id 認賽事
     *     · 沒有 race_id → 用賽事名稱正規化（trim＋小寫＋壓縮空白）比對
     *   同賽事同類別同一天仍然擋（防手滑重複提交）。
     */
    // B-10：排除已拒絕（rejected）的舊提交，讓被駁回的會員能更正後重新提交
    const { data: sameDay, error: existingErr } = await supabase
      .from("hyrox_results")
      .select("id,race_id,race_name")
      .eq("user_id", user.id)
      .eq("division_code", divisionCode)
      .eq("race_date", raceDate)
      .neq("status", "rejected");

    if (existingErr) return dbFail("POST /api/hyrox/results read existing", existingErr);

    const incomingName = normRaceName(raceName);
    const isDuplicate = ((sameDay as { id: string; race_id: string | null; race_name: string }[] | null) ?? [])
      .some((r) => {
        if (raceId && r.race_id && r.race_id === raceId) return true;
        return normRaceName(r.race_name) === incomingName;
      });

    if (isDuplicate) return jsonConflict("你已在這個類別提交過這一天的成績。");

    /* --- 寫入（status 明確送 'pending'，與 RLS with check 同值）--- */
    const insertRow: Record<string, unknown> = {
      user_id: user.id,
      division_code: divisionCode,
      race_name: raceName,
      race_date: raceDate,
      finish_seconds: finishSeconds,
      team_name: teamName,
      teammates,
      image_path: imagePath,
      note,
      status: "pending",
    };

    /*
     * 8 站分段：**先問再寫**（同 src/lib/schema-probe.ts 的設計說明）。
     * 站主還沒貼 migration-20261129-station-splits.sql 時，欄位不存在，
     * 把 station_splits 放進 insert 會讓整個請求回 400/42703——那等於
     * 「功能還沒上線」變成「會員不能提交」。所以欄位不存在時剝掉該 key，
     * 照常入庫（不填不影響提交與完賽榜），並在 server log 留一行痕跡。
     * DB 端另有 hyrox_results_station_splits_guard 觸發器當最後一道防線。
     */
    if (stationSplits) {
      if (await hasHyroxStationSplits()) {
        insertRow.station_splits = stationSplits;
      } else {
        dropped.push("station_splits");
        console.warn(
          "[api/hyrox/results] station_splits 欄位不存在（migration 未貼），本次提交不含項目時間。"
        );
      }
    }

    /*
     * 跑步分段／平均跑段（migration-20261130-run-splits.sql）
     * 探測方式與 station_splits 不同：跑步沒有對應的公開檢視可當代理，
     * 而 anon 對底表沒有 SELECT（欄位存在時只會拿到 42501），所以改用
     * 「呼叫者自己的 client + select(...).limit(0)」問真正的答案。
     * 未貼時整組剝掉，會員照樣能提交（OCR 只是預填，少了它不影響成績）。
     */
    if (avgRunSeconds !== null || runSplits) {
      if (await hasHyroxRunSplits(supabase)) {
        if (avgRunSeconds !== null) insertRow.avg_run_seconds = avgRunSeconds;
        if (runSplits) insertRow.run_splits = runSplits;
      } else {
        if (runSplits) dropped.push("run_splits");
        if (avgRunSeconds !== null) dropped.push("avg_run_seconds");
        console.warn(
          "[api/hyrox/results] run_splits／avg_run_seconds 欄位不存在（migration 未貼），本次提交不含跑步分段。"
        );
      }
    }

    /*
     * 第二張截圖（migration-20261201-split-image.sql）。
     * 與跑步分段同一種探測（己方 client + limit 0）；未貼時剝掉並記進 dropped。
     */
    if (splitImagePath) {
      if (await hasHyroxSplitImage(supabase)) {
        insertRow.split_image_path = splitImagePath;
      } else {
        dropped.push("split_image_path");
        console.warn(
          "[api/hyrox/results] split_image_path 欄位不存在（migration 未貼），本次提交不含項目時間截圖。"
        );
      }
    }

    /*
     * 完賽數據（migration-20261202-extra-metrics.sql）：同樣「先問再寫」。
     */
    if (extraMetrics) {
      if (await hasHyroxExtraMetrics(supabase)) {
        insertRow.extra_metrics = extraMetrics;
      } else {
        dropped.push("extra_metrics");
        console.warn(
          "[api/hyrox/results] extra_metrics 欄位不存在（migration 未貼），本次提交不含完賽數據。"
        );
      }
    }

    /*
     * 運動員姓名（migration-20261202-athlete-name.sql）：同樣「先問再寫」。
     */
    if (athleteName) {
      if (await hasHyroxAthleteName(supabase)) {
        insertRow.athlete_name = athleteName;
      } else {
        dropped.push("athlete_name");
        console.warn(
          "[api/hyrox/results] athlete_name 欄位不存在（migration 未貼），本次提交不含運動員姓名。"
        );
      }
    }

    /*
     * 年齡組別（migration-20261201-age-group.sql）：同樣「先問再寫」。
     */
    if (ageGroup) {
      if (await hasHyroxAgeGroup(supabase)) {
        insertRow.age_group = ageGroup;
      } else {
        dropped.push("age_group");
        console.warn(
          "[api/hyrox/results] age_group 欄位不存在（migration 未貼），本次提交不含年齡組別。"
        );
      }
    }

    /*
     * 賽事參照：race_id 欄位由 migration-20261129-races.sql 建立。
     * 上面已用 hasHyroxRaces() 確認「表在」，正常情況下欄位一定也在；
     * 但若 migration 中途失敗（表建了、欄位沒加），insert 會回 42703，
     * 這時剝掉 race_id 重試一次——寧可少存關聯，也不能讓會員交不了成績。
     */
    if (raceId) insertRow.race_id = raceId;

    let { error: insertError } = await supabase.from("hyrox_results").insert(insertRow);

    /*
     * 42703 = 欄位不存在。探測是 best-effort（有快取、也可能與 DDL 有時序差），
     * 這裡是最後一道保險：把所有「後加的選填欄位」剝掉重試一次。
     * 只剝選填欄位，必填欄位（user_id／division_code／finish_seconds…）不動，
     * 所以重試不可能掩蓋真正的資料錯誤。
     */
    if (insertError && String((insertError as { code?: unknown }).code ?? "") === "42703") {
      const OPTIONAL_COLUMNS = [
        "race_id",
        "station_splits",
        "run_splits",
        "avg_run_seconds",
        "split_image_path",
        "age_group",
        "athlete_name",
        "extra_metrics",
      ];
      const stripped = OPTIONAL_COLUMNS.filter((k) => k in insertRow);
      if (stripped.length > 0) {
        console.warn(
          `[api/hyrox/results] 欄位不存在（${stripped.join("、")}），剝掉後重試一次。`
        );
        for (const k of stripped) {
          delete insertRow[k];
          dropped.push(k);
        }
        const retry = await supabase.from("hyrox_results").insert(insertRow);
        insertError = retry.error;
      }
    }

    if (insertError) {
      if (insertError.code === "23505") {
        return jsonConflict("你已在這個類別提交過這一天的成績。");
      }
      /*
       * 23514 = CHECK 約束。最常見的情況是「程式已支援新格式、DB 的舊約束還沒換」
       * （例如年齡組別 U40 已通過 API 驗證，但 DB 仍是 ^[0-9]{2}-[0-9]{2}$）。
       * 這種情況回 500 會讓會員以為系統壞了，實際上是站方還沒貼 migration；
       * 依約束名給對應欄位的可讀訊息，其餘一律 400 通用文案（不回 Postgres 原文）。
       */
      if (insertError.code === "23514") {
        const detail = `${insertError.message ?? ""} ${insertError.details ?? ""}`;
        if (/age_group/.test(detail)) {
          return jsonValidation({
            age_group: "年齡組別格式錯誤（可用 35-39、U40 或 40+）。",
          });
        }
        if (/run_splits/.test(detail)) {
          return jsonValidation({ run_splits: "跑步分段格式錯誤，請檢查。" });
        }
        if (/extra_metrics/.test(detail)) {
          return jsonValidation({ extra_metrics: "完賽數據格式錯誤，請檢查。" });
        }
        if (/athlete_name/.test(detail)) {
          return jsonValidation({ athlete_name: "運動員姓名格式錯誤（1–40 字）。" });
        }
        if (/station_splits/.test(detail)) {
          return jsonValidation({ station_splits: "項目時間格式錯誤，請檢查。" });
        }
        return jsonValidation({}, "資料格式不符合規定，請檢查後再試。");
      }
      // 23503 = FK：可能是 division_code（不存在），也可能是 race_id（賽事被同時封存／刪除）
      if (insertError.code === "23503") {
        const detail = `${insertError.message ?? ""} ${insertError.details ?? ""}`;
        if (/race_id/i.test(detail)) {
          return jsonValidation({ race_id: "請重新選擇賽事。" });
        }
        return jsonValidation({ division_code: "請選擇比賽類別。" });
      }
      return dbFail("POST /api/hyrox/results insert", insertError);
    }

    revalidatePath("/hyrox/results");
    revalidatePath("/hyrox");

    return jsonOk({
      message: "已提交，等待後台確認。",
      // 有值＝這些欄位這次沒有寫進 DB（欄位尚未建立）。空陣列時不帶這個 key。
      ...(dropped.length > 0 ? { dropped: Array.from(new Set(dropped)) } : {}),
    });
  } catch (err) {
    return jsonInternal("POST /api/hyrox/results", err);
  }
}

/* =============================================================
 * DELETE — 已封鎖（2026-12-14 站主要求）
 *
 * 會員不可自行刪除任何 HYROX 成績提交。需要更正請在「我的紀錄」用
 * 「編輯成績」重新附上成績證明，管理員核實後生效；DB 的
 * results_delete_own_pending 政策同步移除（見 migration-20261214-member-requests.sql）。
 * ============================================================= */

export async function DELETE() {
  return jsonConflict(
    "成績提交不可自行刪除；如需更正，請在「我的紀錄」編輯並等待管理員核實。"
  );
}

/* =============================================================
 * PATCH — 會員修改自己的完賽成績（2026-12-14 站主要求）
 *
 * 規則：
 *   · 必須重新附上截圖（image_path 在本人 {uid}/ 之下且物件存在）
 *   · approved（已上榜）→ 只寫 pending_edit，管理員核對批准才生效
 *   · pending／rejected → 直接更新並回到 pending，等管理員審核
 *   · 本人驗證、欄位白名單、日期唯一性、隊伍人數由 DB RPC 再驗一次
 *
 * 降級：migration-20261214-member-requests.sql 未貼 → 400 SCHEMA_OUTDATED
 *       （不會靜默丟棄會員的修改）。
 * ============================================================= */

/** 會員編輯欄位是否已建立（已登入 client 探測；true 永久、false 60 秒） */
const editColumnCache = new Map<string, { ok: boolean; expiresAt: number }>();

async function hasEditColumns(supabase: Supabase): Promise<boolean> {
  const hit = editColumnCache.get("hyrox_results.pending_edit");
  if (hit && hit.expiresAt > Date.now()) return hit.ok;

  try {
    const { error } = await supabase.from("hyrox_results").select("pending_edit").limit(0);
    const ok = !error;
    editColumnCache.set("hyrox_results.pending_edit", {
      ok,
      expiresAt: ok ? Number.POSITIVE_INFINITY : Date.now() + 60_000,
    });
    return ok;
  } catch {
    // 探測失敗（網路）不快取，當作不可用
    return false;
  }
}

/** 會員編輯的錯誤碼 → 中文 */
const EDIT_RPC_MESSAGES: Record<string, string> = {
  UNAUTHENTICATED: "登入逾期，請重新登入。",
  NOT_FOUND: "找不到這筆成績，或它不屬於你。",
  NOT_EDITABLE: "這筆成績目前的狀態不可修改。",
  IMAGE_REQUIRED: "請重新上傳成績截圖。",
  BAD_IMAGE: "截圖路徑不正確，請重新上傳。",
  DUPLICATE: "你已在這個類別提交過這一天的成績。",
  BAD_PAYLOAD: "資料格式不正確，請檢查後再試。",
};

export async function PATCH(request: Request) {
  try {
    if (!isSupabaseConfigured) return jsonNotConfigured();

    const supabase = await createClient();
    if (!supabase) return jsonNotConfigured();

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return jsonUnauthenticated();

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) return jsonValidation({}, "缺少提交編號。");
    if (!isUuid(id)) return jsonValidation({ id: "編號格式錯誤。" });

    /* --- 讀出本人這一筆（RLS 已限定本人，這裡再加一層）--- */
    const { data: row, error: readErr } = await supabase
      .from("hyrox_results")
      .select("id,user_id,status,division_code,finish_seconds,race_name,race_date")
      .eq("id", id)
      .eq("user_id", user.id)
      .maybeSingle();

    if (readErr) return dbFail("PATCH /api/hyrox/results read", readErr);
    if (!row) return jsonNotFound("找不到這筆成績，或它不屬於你。");

    const current = row as unknown as {
      id: string;
      status: string;
      division_code: string;
    };

    /* --- 欄位驗證（與提交同一套口徑）--- */
    const fields: Record<string, string> = {};

    const finishRaw = typeof body.finish_time === "string" ? body.finish_time.trim() : "";
    let finishSeconds = 0;
    if (!FINISH_TIME_RE.test(finishRaw)) {
      fields.finish_time = "請填寫有效的完賽時間。";
    } else {
      const [h, m, s] = finishRaw.split(":").map(Number);
      finishSeconds = h * 3600 + m * 60 + s;
      if (finishSeconds < 60 || finishSeconds > 86399) {
        fields.finish_time = "請填寫有效的完賽時間。";
      }
    }

    const raceName = typeof body.race_name === "string" ? body.race_name.trim() : "";
    if (raceName.length < 1 || raceName.length > 80) {
      fields.race_name = "請填寫賽事名稱（1–80 字）。";
    }

    const raceDate = typeof body.race_date === "string" ? body.race_date.trim() : "";
    if (!DATE_RE.test(raceDate) || !isRealDate(raceDate) || raceDate > todayISO()) {
      fields.race_date = "請填寫有效的比賽日期。";
    }

    // 必須附新截圖（管理員要對圖核實）
    const rawPath = body.image_path;
    let imagePath = typeof rawPath === "string" ? rawPath.trim() : "";
    if (imagePath.startsWith("/")) imagePath = imagePath.slice(1);
    if (
      !imagePath ||
      imagePath.includes("..") ||
      !imagePath.startsWith(`${user.id}/`) ||
      !IMAGE_PATH_RE.test(imagePath)
    ) {
      fields.image_path = "請重新上傳成績截圖。";
    }

    let teammates: string[] = [];
    if (body.teammates !== undefined && body.teammates !== null) {
      if (!Array.isArray(body.teammates) || !body.teammates.every(validTeammate)) {
        fields.teammates = "隊友姓名格式錯誤。";
      } else {
        teammates = (body.teammates as string[]).map((t) => t.trim());
      }
    }

    let teamName: string | null = null;
    if (typeof body.team_name === "string" && body.team_name.trim() !== "") {
      const t = body.team_name.trim();
      if (t.length > 60) fields.team_name = "隊伍名稱最多 60 字。";
      else teamName = t;
    }

    let note: string | null = null;
    if (typeof body.note === "string" && body.note.trim() !== "") {
      note = body.note.trim().slice(0, 200);
    }

    if (Object.keys(fields).length > 0) return jsonValidation(fields);

    /* --- 隊伍人數與類別一致（DB 再驗一次，這裡先給友善訊息）--- */
    const { data: division } = await supabase
      .from("hyrox_divisions")
      .select("team_size")
      .eq("code", current.division_code)
      .maybeSingle();
    const teamSize = Number((division as { team_size?: number } | null)?.team_size ?? 1);
    if (teamSize === 1) {
      teammates = [];
      teamName = null;
    } else if (teammates.length !== teamSize - 1) {
      return jsonValidation({ teammates: "隊友人數與所選類別不符，請檢查。" });
    }

    /* --- 截圖存在性（同 POST：查不到不等於不存在）--- */
    const exists = await screenshotExists(supabase, imagePath);
    if (exists === false) {
      return jsonValidation({ image_path: "找不到你上傳的截圖，請重新上傳。" });
    }

    /* --- migration 未貼：不要靜默丟棄修改 --- */
    if (!(await hasEditColumns(supabase))) {
      return jsonErr("成績修改功能尚未開放，請稍後再試。", "SCHEMA_OUTDATED", 400);
    }

    const payload: Record<string, unknown> = {
      image_path: imagePath,
      finish_seconds: finishSeconds,
      race_name: raceName,
      race_date: raceDate,
      team_name: teamName,
      teammates,
      note,
    };

    const { data: result, error: rpcErr } = await supabase.rpc(
      "request_hyrox_result_edit",
      { p_id: id, p_payload: payload }
    );

    if (rpcErr) {
      const message = rpcErr.message ?? "";
      const key = Object.keys(EDIT_RPC_MESSAGES).find((k) => message.includes(k));
      if (key) {
        if (key === "UNAUTHENTICATED") return jsonUnauthenticated();
        if (key === "NOT_FOUND") return jsonNotFound(EDIT_RPC_MESSAGES[key]);
        if (key === "DUPLICATE" || key === "NOT_EDITABLE") {
          return jsonConflict(EDIT_RPC_MESSAGES[key]);
        }
        return jsonValidation({}, EDIT_RPC_MESSAGES[key]);
      }
      return dbFail("PATCH /api/hyrox/results rpc", rpcErr);
    }

    revalidatePath("/hyrox/results");
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/records");

    return jsonOk({
      mode: result === "requested" ? "pending_review" : "updated",
      message:
        result === "requested"
          ? "已提交修改，管理員核對後才生效；現有成績暫時保留。"
          : "已更新，等待管理員確認。",
    });
  } catch (err) {
    return jsonInternal("PATCH /api/hyrox/results", err);
  }
}

/* =============================================================
 * 內部工具
 * ============================================================= */

/**
 * 賽事名稱正規化（判重用）：trim、轉小寫、連續空白壓成一個。
 * 為什麼不能直接在 SQL 比：沒有 race_id 的舊資料可能是「HYROX Macau 2026」
 * 與「hyrox macau  2026」這種寫法差異，DB 的 lower(btrim()) 抓不到中間空白。
 */
function normRaceName(name: unknown): string {
  return String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

/** YYYY-MM-DD 是否為真實存在的日期（擋 2026-02-30；不靠 Date 自動進位） */
function isRealDate(s: string): boolean {
  const year = Number(s.slice(0, 4));
  const month = Number(s.slice(5, 7));
  const day = Number(s.slice(8, 10));
  if (year < 2020 || year > 2100) return false;
  if (month < 1 || month > 12) return false;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day >= 1 && day <= lastDay;
}
