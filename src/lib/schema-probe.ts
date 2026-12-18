/**
 * src/lib/schema-probe.ts — 探測某張表是否存在某個欄位
 *
 * Owner：白客（backend-engineer）。需求 2（2026-11-28）新增。
 *
 * 【為什麼需要這一支】
 * 本專案沒有 service_role，DDL 只能請站主自己在 Dashboard 貼
 * （見 supabase/migration-20261128-mobile-variants.sql）。
 * 也就是說「程式已經支援手機版欄位」與「DB 已經有那一欄」是**兩個獨立的時間點**。
 * PostgREST 的行為是：select／insert／update 只要碰到不存在的欄位，
 * **整個請求**就回 400（code 42703），不是只忽略那一欄。
 * 實測（anon key，唯讀）：
 *   GET /rest/v1/home_slides?select=path&limit=0             → 200 []
 *   GET /rest/v1/home_slides?select=path_mobile_path&limit=0 → 400 {"code":"42703", …}
 * 所以寫入路由必須「先問再寫」：欄位不存在時把該 key 從 payload 剝掉，
 * 否則管理員只是換張圖，整個儲存就會 400。
 *
 * 【設計取捨】
 *   · 結果用 module 級 Map 快取（每個 server instance 只探一次）。
 *   · **只快取「確定」的答案**：成功＝true；42703／PGRST204＝false。
 *     網路異常／逾時**不寫入快取**——否則一次抖動就會讓該 instance 永久
 *     失去手機版功能，而且站主貼完 migration 也不會自己好。
 *     但回傳值一律是 false（寧可保守：當成沒有這一欄，回退桌面版）。
 *   · 逾時上限 PROBE_TIMEOUT_MS：探測只是為了決定「要不要多寫一欄」，
 *     不能反過來把管理員的儲存卡住。
 *   · 用 anon client（src/lib/supabase/anon.ts）：只讀、不帶 cookie，
 *     不會讓呼叫它的 Route 被迫變成動態渲染，也沒有寫入權限。
 *     欄位存在性在 PostgREST 解析階段就檢查，早於 RLS 過濾，
 *     所以「RLS 讓 anon 看不到任何列」不影響判斷（limit(0) 本來就不取列）。
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { anonClient } from "./supabase/anon";

/** 單次探測的等待上限（毫秒） */
const PROBE_TIMEOUT_MS = 3000;

/**
 * 「沒有這一欄」的答案可以快取多久（毫秒）。
 * 為什麼不永久快取：站主貼完 migration 後，PostgREST 會立刻認得新欄位，
 * 但已經回過 false 的 server instance 若永久記著 false，就得等重新部署
 * 才會恢復——那會變成「站主說他貼了、網站卻還是不存手機版」的鬼故事。
 */
const NEGATIVE_TTL_MS = 60_000;

/** `table.column` → 已確定的探測結果（快取 in-flight 的 Promise，避免併發重複探測）
 *  expiresAt：正面答案為 Infinity（永久），否定答案見 NEGATIVE_TTL_MS。 */
const cache = new Map<string, { promise: Promise<boolean>; expiresAt: number }>();

/** 識別字白名單：表名／欄位名只可能是這些字元，避免被拼接進 select 字串 */
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 「欄位不存在」的錯誤碼：PostgREST 轉發 Postgres 的 42703，或自己的 PGRST204 */
function isMissingColumnError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  return code === "42703" || code === "PGRST204";
}

/**
 * 「這個表／檢視不存在」的錯誤碼：
 *   42P01 = undefined_table（Postgres）
 *   PGRST205 = PostgREST schema cache 找不到該關聯（含檢視）
 *   PGRST202 = 找不到被呼叫的函式（本檔不會碰到，但同類情況一起認）
 * 另外 PostgREST 對不存在的關聯有時只回 404 + message「Could not find the table…」。
 */
function isMissingRelationError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  if (code === "42P01" || code === "PGRST205" || code === "PGRST202") return true;
  const message =
    "message" in error ? String((error as { message?: unknown }).message ?? "") : "";
  return /could not find the table|does not exist|schema cache/i.test(message);
}

/** 探測結果：known=false 表示「這次沒問出結果」（網路／逾時），不可快取 */
type ProbeResult = { known: boolean; exists: boolean };

/** 真正的探測；任何例外都收斂成 known=false，絕不 throw 給呼叫端 */
async function probe(relation: string, selector: string): Promise<ProbeResult> {
  const supabase = anonClient();
  if (!supabase) return { known: false, exists: false };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const query = supabase.from(relation).select(selector).limit(0);

    // 逾時就當「這次沒問出來」，不寫入快取（下次再試）
    const timeout = new Promise<{ timedOut: true }>((resolve) => {
      timer = setTimeout(() => resolve({ timedOut: true }), PROBE_TIMEOUT_MS);
    });

    const raced = await Promise.race([
      query.then((r: unknown) => ({ timedOut: false as const, r })),
      timeout,
    ]);

    if (raced.timedOut) {
      console.warn(`[schema-probe] ${relation}(${selector}) 探測逾時，暫且當作不存在`);
      return { known: false, exists: false };
    }

    const { error } = raced.r as { error: unknown };
    if (!error) return { known: true, exists: true };
    if (isMissingColumnError(error) || isMissingRelationError(error)) {
      return { known: true, exists: false };
    }

    // 其他錯誤（權限、網路…）也回 false，但不快取
    console.warn(
      `[schema-probe] ${relation}(${selector}) 探測失敗（當作不存在）：`,
      (error as { message?: unknown }).message
    );
    return { known: false, exists: false };
  } catch (err) {
    console.warn(`[schema-probe] ${relation}(${selector}) 探測例外（當作不存在）：`, err);
    return { known: false, exists: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 帶快取的探測本體（欄位與關聯共用同一套快取與 TTL 規則）。
 * key 只用來當 Map 的鍵：`table.column` 或 `view.*`。
 */
function probeCached(key: string, relation: string, selector: string): Promise<boolean> {
  const hit = cache.get(key);
  if (hit) {
    // 否定答案有 TTL：站主貼了 migration 之後，同一個 server instance
    // 不必等重新部署就會開始回 true（不然要等到下一次 cold start）。
    if (hit.expiresAt > Date.now()) return hit.promise;
    cache.delete(key);
  }

  const pending = probe(relation, selector).then((result) => {
    if (!result.known) {
      // 網路／逾時等不確定結果：立刻過期，下次重新探測
      cache.set(key, { promise: pending, expiresAt: 0 });
    } else if (!result.exists) {
      // 確定「不存在」：快取 NEGATIVE_TTL_MS，之後再問一次
      cache.set(key, { promise: pending, expiresAt: Date.now() + NEGATIVE_TTL_MS });
    }
    return result.exists;
  });

  // 先佔位（正面答案永久有效），resolve 後再依結果調整 expiresAt
  cache.set(key, { promise: pending, expiresAt: Number.POSITIVE_INFINITY });
  return pending;
}

/**
 * 探測某表是否存在某欄位（PostgREST 欄位不存在會回 400/42703）。
 * 結果以 module 級 Map 快取（每個 server instance 只探一次），失敗一律當「不存在」。
 *
 * 注意：回傳 false 代表「現在不要碰這一欄」，**不代表**資料表壞了；
 *       呼叫端應該安靜地回退舊行為（例如只寫桌面版），不要因此回 500。
 */
export async function hasColumn(table: string, column: string): Promise<boolean> {
  if (!IDENT_RE.test(table) || !IDENT_RE.test(column)) return false;

  // 未設定 Supabase env：直接回 false，不快取（避免把「還沒設定」當成永久結論）
  if (!anonClient()) return false;

  return probeCached(`${table}.${column}`, table, column);
}

/**
 * 探測某個「關聯」是否存在——表或**檢視**都算（工單 §三-3 的站榜檢視探測）。
 *
 * 為什麼不能用 hasColumn 代替：檢視的欄位是自己定義的，用某個欄位名去探
 * 「檢視在不在」會把「檢視在、但欄位名改了」誤判成「檢視不存在」。
 * 用 `select *` + limit(0) 只驗關聯本身，欄位一律不參與判斷。
 *
 * 回傳 false 同樣代表「現在不要碰它」，呼叫端應回空陣列／空狀態，不要 500。
 */
export async function hasRelation(relation: string): Promise<boolean> {
  if (!IDENT_RE.test(relation)) return false;
  if (!anonClient()) return false;
  return probeCached(`${relation}.*`, relation, "*");
}

/**
 * 完賽成績的 8 站分段欄位（2026-11-29 工單）。
 * 未貼 migration 時回 false → 呼叫端把該欄位從 select／insert 剝掉，
 * 會員照樣能提交（只是不帶項目時間），榜單照樣不 500。
 */
export async function hasHyroxStationSplits(): Promise<boolean> {
  /*
   * 【2026-11-29 修正】不能直接對 hyrox_results 做 hasColumn。
   *
   * 實測（anon key）：
   *   GET /rest/v1/hyrox_results?select=station_splits&limit=0
   *   → 401 {"code":"42501","message":"permission denied for table hyrox_results"}
   *
   * anon 對這張表沒有 SELECT 授權（會員是經由 hyrox_results_public 檢視讀取的），
   * 所以 hasColumn 永遠拿不到「42703 欄位不存在」這個答案，只會得到 false →
   * 會員填了 8 站分段也會被靜默剝掉（收得進、存不了）。
   *
   * 改用站榜檢視當代理：檢視定義本身就 select 了 station_splits，
   * 檢視存在 ⇔ 欄位存在（而且 anon 對檢視有讀取權，能真的問出結果）。
   * 檢視不在時再退回 hasColumn，讓「只有欄位、沒有檢視」的過渡狀態仍可寫入。
   */
  if (await hasRelation("hyrox_station_leaderboard")) return true;
  return hasColumn("hyrox_results", "station_splits");
}

/** 8 站站榜檢視（migration-20261129-station-splits.sql §4）；不存在 → 空榜 */
export async function hasHyroxStationLeaderboard(): Promise<boolean> {
  return hasRelation("hyrox_station_leaderboard");
}

/**
 * 賽事主檔表（migration-20261129-races.sql）。
 *
 * 用「關聯是否存在」探測，不用 hasColumn('hyrox_results','race_id')。
 * 實測 anon key 的兩種結果都不會得到「存在」：
 *   · 未貼 migration：GET /rest/v1/hyrox_results?select=race_id → 400 / 42703（欄位不存在）
 *   · 已貼 migration：同一支請求 → 400 / 42501 permission denied（anon 對底表沒有 SELECT）
 * 也就是說 hasColumn 永遠是 false，會員填了賽事也會被靜默剝掉。
 * races 表與 race_id 由同一支 migration 建立，用「races 表在不在」當代理最可靠
 * （與 hasHyroxStationSplits 用站榜檢視當代理同一個思路）。
 */
export async function hasHyroxRaces(): Promise<boolean> {
  return hasRelation("hyrox_races");
}

/** 輪播位置欄（migration-20261129-slides-placement.sql）；不存在時一切當 'home' */
export async function hasSlidesPlacement(): Promise<boolean> {
  return hasColumn("home_slides", "placement");
}

/**
 * 探測 hyrox_results 上某個「後加的選填欄位」是否存在。
 *
 * 【為什麼要傳呼叫者的 client，而不是自己建 anon】
 * 前兩支（station_splits／race_id）都有「anon 讀得到的代理」可用；
 * 跑步分段與第二張截圖沒有對應的檢視，而 anon 對 hyrox_results 沒有 SELECT：
 *   · 欄位不存在 → 42703
 *   · 欄位存在   → 42501 permission denied
 * 兩種都是「錯誤」，分辨不出來。
 * 但**已登入會員**對自己的列有 SELECT（results_select_own_or_admin），
 * 對底表做 `select(...).limit(0)` 就能問出真正的答案：
 *   · 欄位不存在 → 42703
 *   · 欄位存在   → 200 + 空陣列（limit 0 不取列，RLS 不影響判斷）
 *
 * 快取：true 永久、false 60 秒（站主貼完 migration 不必重啟服務）。
 * 每個欄位各自一個 key，所以「只貼了其中一支」也能正確判斷。
 */
async function hasHyroxResultColumn(
  supabase: SupabaseClient,
  column: string
): Promise<boolean> {
  const key = `hyrox_results.${column}.authed`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.promise;

  const pending = (async (): Promise<boolean> => {
    try {
      const { error } = await supabase
        .from("hyrox_results")
        .select(column)
        .limit(0);

      if (!error) return true;
      // 42703／PGRST204＝欄位不存在；其餘（含 42501 權限）一律當「現在不能用這一欄」
      if (isMissingColumnError(error) || isMissingRelationError(error)) return false;
      console.warn(
        `[schema-probe] hyrox_results(${column}) 探測失敗（當作不存在）：`,
        (error as { message?: unknown }).message
      );
      return false;
    } catch (err) {
      console.warn(`[schema-probe] hyrox_results(${column}) 探測例外：`, err);
      return false;
    }
  })();

  // 先佔位；resolve 後再依結果調整有效期（true 永久／false 60 秒）
  cache.set(key, { promise: pending, expiresAt: Number.POSITIVE_INFINITY });
  const exists = await pending;
  cache.set(key, {
    promise: pending,
    expiresAt: exists ? Number.POSITIVE_INFINITY : Date.now() + NEGATIVE_TTL_MS,
  });
  return exists;
}

/** 跑步分段欄位（migration-20261130-run-splits.sql）：run_splits 與 avg_run_seconds 同時建立 */
export function hasHyroxRunSplits(supabase: SupabaseClient): Promise<boolean> {
  return hasHyroxResultColumn(supabase, "run_splits");
}

/** 第二張截圖（migration-20261201-split-image.sql） */
export function hasHyroxSplitImage(supabase: SupabaseClient): Promise<boolean> {
  return hasHyroxResultColumn(supabase, "split_image_path");
}

/** 證明圖片已過保留期清除的時間（migration-20261219-storage-retention.sql） */
export function hasHyroxProofPurgedAt(supabase: SupabaseClient): Promise<boolean> {
  return hasHyroxResultColumn(supabase, "proof_purged_at");
}

/** 年齡組別（migration-20261201-age-group.sql） */
export function hasHyroxAgeGroup(supabase: SupabaseClient): Promise<boolean> {
  return hasHyroxResultColumn(supabase, "age_group");
}

/** 運動員姓名（migration-20261202-athlete-name.sql） */
export function hasHyroxAthleteName(supabase: SupabaseClient): Promise<boolean> {
  return hasHyroxResultColumn(supabase, "athlete_name");
}

/**
 * 公開檢視是否已帶 extra_metrics（migration-20261202-public-extra-metrics.sql）。
 *
 * 為什麼要探**檢視**而不是底表：榜單是用 anon client 讀 hyrox_results_public，
 * anon 對底表 hyrox_results 沒有 SELECT（探測只會拿到 42501，被當成「不能用」），
 * 所以底表探測在這裡會永遠回 false。
 */
export function hasHyroxPublicExtraMetrics(
  supabase: SupabaseClient
): Promise<boolean> {
  const key = "hyrox_results_public.extra_metrics.anon";
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.promise;

  const pending = (async (): Promise<boolean> => {
    try {
      const { error } = await supabase
        .from("hyrox_results_public")
        .select("extra_metrics")
        .limit(0);
      if (!error) return true;
      if (isMissingColumnError(error) || isMissingRelationError(error)) return false;
      return false; // 其他錯誤一律當「現在不能用」，榜單照常出、只是少這一欄
    } catch {
      return false;
    }
  })();

  cache.set(key, { promise: pending, expiresAt: Date.now() + NEGATIVE_TTL_MS });
  return pending;
}

/** 完賽數據 jsonb（migration-20261202-extra-metrics.sql） */
export function hasHyroxExtraMetrics(supabase: SupabaseClient): Promise<boolean> {
  return hasHyroxResultColumn(supabase, "extra_metrics");
}

/**
 * 清空探測快取。**只給測試用**（例如測試要在同一個 process 內
 * 模擬「migration 前 / migration 後」兩種狀態）。
 * 正式流程不需要呼叫。
 */
export function resetSchemaProbeCache(): void {
  cache.clear();
}
