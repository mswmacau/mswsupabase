/**
 * src/lib/storage-retention.ts — 證明截圖保留期（7 天）自動清理核心邏輯
 *
 * 方案：docs/plan-20261219-storage-retention.md §6（2026-12-19）
 * Owner：白客（backend-engineer）
 *
 * 【做什麼】
 *   把 4 張表上「管理員已決定（approved／rejected 等）滿 7 天」的證明圖片，
 *   經 Storage API `remove()` 由私有桶 `run-screenshots` 刪除，成功後才寫
 *   `proof_purged_at = now()`。未決定（pending／pending_review）永不清。
 *   路徑欄本身保持不變（審計用；亦避免撞唯一索引／NOT NULL CHECK）。
 *
 * 【紅線（規格 §3 R1）】
 *   · bucket 寫死只有 `run-screenshots`（BUCKET 常數；remove 前再檢查一次）。
 *   · 永久素材全部在 `site-assets`（前綴 home/ events/ logo/ hero/ coaches/
 *     rewards/ hyrox/）→ 路徑檢查一律拒絕，即使誤入都唔會呼叫 remove。
 *   · 路徑必須以 `${user_id}/` 開頭（同 run-screenshots RLS 第一層資料夾口徑）。
 *   · 同一張表若同一路徑仍被「其他未清除且不在今次候選批次內」的列引用 →
 *     唔刪、該列記 failed(`still_referenced`)，留待下次（其他列清完就輪到它）。
 *   · remove 失敗 → 唔寫 DB（記 failed `storage_error`），下一日重試；
 *     remove 成功但 DB update 失敗 → 記 failed(`update_error`)，下一日 remove
 *     對唔存在 key 係 no-op，再 update 就會收斂。
 *   · dryRun：只做「撈候選 → 路徑檢查 → 共享引用檢查」，唔 remove、唔寫 DB、
 *     唔寫審計；`purged = 0`、`removedObjects = 0`。
 *
 * 【依賴】supabase/migration-20261219-storage-retention.sql（4 個
 *   proof_purged_at ＋ race_registrations.payment_reviewed_at ＋ guard 放行
 *   service_role）。migration 未跑時查詢會拋錯 → 由 route 外層 catch 變
 *   JSON 500（部署次序：migration 先行）。
 *
 * 只可在 server 端 import（route handler／腳本）；呼叫端必須傳入
 * service_role 的 admin client（`createAdminClient()`）。
 */

import type { SupabaseClient } from "@supabase/supabase-js";

/* =============================================================
 * 常數（規格 §6.1）
 * ============================================================= */

/** 唯一允許清理的 bucket（私有；永久素材全部在 site-assets） */
export const BUCKET = "run-screenshots";

/** allowlist：只有 BUCKET 一個（規格 §3 R1；remove 前再驗一次） */
const ALLOWED_BUCKETS: readonly string[] = [BUCKET];

/** 該 bucket 名是否在清理 allowlist 內 */
export function isAllowedPurgeBucket(bucket: string): boolean {
  return ALLOWED_BUCKETS.includes(bucket);
}

/** 保留期：由「管理員審核決定時間」起算 7 × 24 小時 */
export const RETENTION_DAYS = 7;

/** 每張表每次候選上限：預設 200、最大 500 */
export const DEFAULT_LIMIT = 200;
export const MIN_LIMIT = 1;
export const MAX_LIMIT = 500;

/** 每次 Storage remove 最多打包幾條路徑（一列的兩張圖一定放同一批） */
export const REMOVE_BATCH_SIZE = 50;

/** 回應 `failures` 最多列幾條（唔放完整 UUID／路徑） */
const MAX_FAILURES_REPORTED = 20;

/**
 * 共享引用檢查每次 `in()` 最多放幾條路徑。
 * 呢個查詢係 GET（in.(...) 放喺 query string），賽事路徑最長可達 ~100 字元，
 * 30 條 × ~105 字元 ≈ 3.2KB，遠低於 PostgREST／Kong 的 URL 上限（唔好照搬
 * remove 的 50：remove 係 POST body，冇 URL 長度問題）。
 */
const REF_CHUNK_SIZE = 30;

/** site-assets 常見前綴（防禦性拒絕；正常路徑已被 `${user_id}/` 前綴擋住） */
export const SITE_ASSETS_PREFIXES = [
  "home/",
  "events/",
  "logo/",
  "hero/",
  "coaches/",
  "rewards/",
  "hyrox/",
] as const;

/* =============================================================
 * 型別
 * ============================================================= */

export const RETENTION_TABLES = [
  "run_submissions",
  "hyrox_results",
  "event_registrations",
  "race_registrations",
] as const;

export type RetentionTable = (typeof RETENTION_TABLES)[number];

export type PurgeFailureReason =
  | "storage_error"
  | "update_error"
  | "still_referenced"
  | "bad_path";

export type PurgeTableStats = {
  candidates: number;
  removedObjects: number;
  purged: number;
  failed: number;
};

export type PurgeFailure = {
  table: RetentionTable;
  /** uuid 前 8 碼（唔放完整 UUID 同路徑） */
  id: string;
  reason: PurgeFailureReason;
};

export type PendingOverdue = Record<RetentionTable, number>;

export type PurgeProofsResult = {
  dryRun: boolean;
  ranAt: string;
  retentionDays: number;
  bucket: string;
  limit: number;
  tables: Record<RetentionTable, PurgeTableStats>;
  purgedTotal: number;
  failedTotal: number;
  failures: PurgeFailure[];
  pendingOverdue: PendingOverdue;
  durationMs: number;
};

/* =============================================================
 * 逐表設定（規格 §6.2 條件逐欄位照抄）
 * ============================================================= */

type PathColumn = "image_path" | "split_image_path" | "payment_proof_path";
type DecidedTimeColumn = "reviewed_at" | "payment_reviewed_at";
type StatusColumn = "status" | "payment_status";

type TableConfig = {
  key: RetentionTable;
  /** 中文短名（審計摘要用） */
  label: string;
  statusColumn: StatusColumn;
  /** 「已決定」狀態（approved／rejected 一視同仁 7 天；唔含 pending／pending_review／not_required） */
  decidedStatuses: readonly string[];
  /** 起算時間欄 */
  timeColumn: DecidedTimeColumn;
  /** 要刪的路徑欄（hyrox 兩欄一齊） */
  pathColumns: readonly PathColumn[];
  /** 待審過久（pendingOverdue）計數條件 */
  pendingStatus: string;
  /** select 清單（照 §6.2） */
  selectColumns: string;
};

const TABLE_CONFIG: Record<RetentionTable, TableConfig> = {
  run_submissions: {
    key: "run_submissions",
    label: "跑步",
    statusColumn: "status",
    decidedStatuses: ["approved", "rejected"],
    timeColumn: "reviewed_at",
    pathColumns: ["image_path"],
    pendingStatus: "pending",
    selectColumns: "id, user_id, image_path",
  },
  hyrox_results: {
    key: "hyrox_results",
    label: "HYROX 成績",
    statusColumn: "status",
    decidedStatuses: ["approved", "rejected"],
    timeColumn: "reviewed_at",
    pathColumns: ["image_path", "split_image_path"],
    pendingStatus: "pending",
    selectColumns: "id, user_id, image_path, split_image_path",
  },
  event_registrations: {
    key: "event_registrations",
    label: "HYROX 報名",
    statusColumn: "payment_status",
    decidedStatuses: ["confirmed", "rejected"],
    timeColumn: "reviewed_at",
    pathColumns: ["payment_proof_path"],
    pendingStatus: "pending_review",
    selectColumns: "id, user_id, payment_proof_path",
  },
  race_registrations: {
    key: "race_registrations",
    label: "賽事報名",
    statusColumn: "payment_status",
    decidedStatuses: ["approved", "rejected"],
    timeColumn: "payment_reviewed_at",
    pathColumns: ["payment_proof_path"],
    pendingStatus: "pending",
    selectColumns: "id, user_id, payment_proof_path",
  },
};

const TABLE_ORDER: readonly RetentionTable[] = RETENTION_TABLES;

/* =============================================================
 * 路徑安全檢查（規格 §6.3-2）
 * ============================================================= */

/**
 * 呢條路徑可唔可以交去 run-screenshots 的 remove()？
 * 全部條件同時成立：
 *   · 非空字串、不以 `/` 開頭、唔含 `..`、唔含 `\`
 *   · 必須以 `${userId}/` 開頭（物件一定在該會員自己目錄）
 *   · 唔可以撞 site-assets 前綴名單（home/ events/ logo/ hero/ coaches/ rewards/ hyrox/）
 */
export function isSafePurgePath(userId: string, path: unknown): path is string {
  if (typeof path !== "string") return false;
  if (path.length === 0) return false;
  if (path.startsWith("/")) return false;
  if (path.includes("..")) return false;
  if (path.includes("\\")) return false;
  if (typeof userId !== "string" || userId.length === 0) return false;
  if (!path.startsWith(`${userId}/`)) return false;
  for (const prefix of SITE_ASSETS_PREFIXES) {
    if (path.startsWith(prefix)) return false;
  }
  return true;
}

/* =============================================================
 * 工具
 * ============================================================= */

type RawRow = Record<string, unknown>;

function strField(row: RawRow, key: string): string | null {
  const v = row[key];
  return typeof v === "string" ? v : null;
}

function emptyStats(): PurgeTableStats {
  return { candidates: 0, removedObjects: 0, purged: 0, failed: 0 };
}

function errorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message?: unknown }).message ?? "");
  }
  return String(error);
}

/** 候選列（云云） */
type CandidateRow = {
  id: string;
  /** 該列要刪的路徑（已略去 null／undefined 欄；空字串保留以便被判 bad_path） */
  paths: Array<{ column: PathColumn; value: string }>;
  /** 路徑檢查後是否合格（bad_path 者不入 eligible） */
  badPath: boolean;
};

/* =============================================================
 * 主流程
 * ============================================================= */

/**
 * 執行一次保留期清理。
 *
 * @param admin   service_role 客戶端（`createAdminClient()`）
 * @param opts.dryRun  true = 只預覽（唔 remove、唔寫 DB、唔寫審計）
 * @param opts.limit   每張表候選上限（呼叫端已驗 1–500；此處再夾一次）
 *
 * 查詢錯誤（例如 migration 未跑 → 42703）會拋出，由 route 外層 catch 轉
 * JSON 500；Storage remove／DB update 失敗唔拋，記 failed 繼續處理其餘列。
 */
export async function purgeExpiredProofs(
  admin: SupabaseClient,
  opts: { dryRun: boolean; limit: number }
): Promise<PurgeProofsResult> {
  const startedAt = Date.now();
  const ranAt = new Date(startedAt).toISOString();
  const dryRun = opts.dryRun === true;
  const limit = Math.min(
    MAX_LIMIT,
    Math.max(MIN_LIMIT, Math.trunc(Number(opts.limit) || DEFAULT_LIMIT))
  );
  const cutoff = new Date(
    startedAt - RETENTION_DAYS * 24 * 60 * 60 * 1000
  ).toISOString();

  const tables = {} as Record<RetentionTable, PurgeTableStats>;
  for (const key of TABLE_ORDER) tables[key] = emptyStats();
  const failures: PurgeFailure[] = [];

  const recordFailure = (table: RetentionTable, id: string, reason: PurgeFailureReason) => {
    tables[table].failed += 1;
    if (failures.length < MAX_FAILURES_REPORTED) {
      failures.push({ table, id: id.slice(0, 8), reason });
    }
  };

  for (const key of TABLE_ORDER) {
    const cfg = TABLE_CONFIG[key];
    const stat = tables[key];

    /* ---- 1. 撈合格候選列（§6.2 條件 + 排序 + limit） ---- */
    const candidates = await fetchCandidates(admin, cfg, cutoff, limit);
    stat.candidates = candidates.length;
    if (candidates.length === 0) continue;

    /* ---- 2. 整理路徑 + 路徑安全檢查（§6.3-2） ---- */
    const rows: CandidateRow[] = [];
    for (const raw of candidates) {
      const id = strField(raw, "id");
      if (!id) continue; // 缺主鍵：理論上唔會發生，跳過
      const userId = strField(raw, "user_id") ?? "";

      const paths: CandidateRow["paths"] = [];
      for (const column of cfg.pathColumns) {
        const value = raw[column];
        if (value === null || value === undefined) continue; // 該欄冇值（例：hyrox 冇第二張圖）
        if (typeof value !== "string") {
          // 非字串（DB text 欄理論上唔會）→ 當壞路徑
          paths.push({ column, value: "" });
          continue;
        }
        paths.push({ column, value });
      }

      let badPath = paths.length === 0;
      for (const p of paths) {
        if (!isSafePurgePath(userId, p.value)) badPath = true;
      }
      rows.push({ id, paths, badPath });
    }

    const badRows = rows.filter((r) => r.badPath);
    for (const r of badRows) recordFailure(key, r.id, "bad_path");

    const goodRows = rows.filter((r) => !r.badPath);
    if (goodRows.length === 0) continue;

    /* ---- 3. 共享引用保護（§6.3-3） ----
     * 同一張表：同一路徑若仍被「其他 proof_purged_at is null 且不在今次候選
     * 名單內」的列引用 → 唔刪（該列記 still_referenced，留待下次）。
     * 比對今次全部候選列（唔止同一個 50 條 remove 批次），否則兩列互相引用
     * 會永遠一齊失敗。 */
    const candidateIds = new Set(rows.map((r) => r.id));
    const allPaths = Array.from(
      new Set(goodRows.flatMap((r) => r.paths.map((p) => p.value)))
    );
    const externallyReferenced = await findExternallyReferencedPaths(
      admin,
      cfg,
      allPaths,
      candidateIds
    );

    const eligible: CandidateRow[] = [];
    for (const r of goodRows) {
      if (r.paths.some((p) => externallyReferenced.has(p.value))) {
        recordFailure(key, r.id, "still_referenced");
        continue;
      }
      eligible.push(r);
    }
    if (eligible.length === 0) continue;

    /* ---- dryRun：到此為止（唔 remove、唔寫 DB、唔寫審計） ---- */
    if (dryRun) continue;

    /* ---- 4–5. 分批 remove（每批 ≤50 條路徑，整列一齊）→ 成功才寫 DB ---- */
    let batch: CandidateRow[] = [];
    let batchPathCount = 0;

    const flush = async () => {
      if (batch.length === 0) return;
      const currentBatch = batch;
      // 同一批內去重（例如 hyrox 兩列共用同一路徑）：remove 只送一次，回傳數＝實際物件數
      const paths = Array.from(
        new Set(currentBatch.flatMap((r) => r.paths.map((p) => p.value)))
      );
      batch = [];
      batchPathCount = 0;
      if (paths.length === 0) return;

      // 唯一允許的 bucket（allowlist 只有 run-screenshots）
      if (!isAllowedPurgeBucket(BUCKET)) {
        for (const r of currentBatch) recordFailure(key, r.id, "storage_error");
        return;
      }

      let removeOk = false;
      try {
        const { data: removed, error: rmErr } = await admin.storage
          .from(BUCKET)
          .remove(paths);
        if (rmErr) {
          console.error(
            `[storage-retention] ${key} Storage remove 失敗（該批 ${currentBatch.length} 列唔寫 DB，下一日重試）：`,
            rmErr.message
          );
        } else {
          removeOk = true;
          if (Array.isArray(removed)) stat.removedObjects += removed.length;
        }
      } catch (err) {
        console.error(
          `[storage-retention] ${key} Storage remove 例外（該批 ${currentBatch.length} 列唔寫 DB）：`,
          err
        );
      }

      if (!removeOk) {
        for (const r of currentBatch) recordFailure(key, r.id, "storage_error");
        return;
      }

      // remove 成功：逐列寫 proof_purged_at（只寫仍為 null 的列；0 列＝update_error）
      const results = await Promise.all(
        currentBatch.map(async (r) => {
          try {
            const { data: updated, error: upErr } = await admin
              .from(key)
              .update({ proof_purged_at: ranAt })
              .eq("id", r.id)
              .is("proof_purged_at", null)
              .select("id");
            if (upErr) {
              console.error(
                `[storage-retention] ${key} 寫 proof_purged_at 失敗（下一日重試）：`,
                upErr.message
              );
              return false;
            }
            return Array.isArray(updated) && updated.length > 0;
          } catch (err) {
            console.error(`[storage-retention] ${key} 寫 proof_purged_at 例外：`, err);
            return false;
          }
        })
      );
      results.forEach((ok, i) => {
        if (ok) stat.purged += 1;
        else recordFailure(key, currentBatch[i].id, "update_error");
      });
    };

    for (const r of eligible) {
      if (batch.length > 0 && batchPathCount + r.paths.length > REMOVE_BATCH_SIZE) {
        await flush();
      }
      batch.push(r);
      batchPathCount += r.paths.length;
    }
    await flush();
  }

  /* ---- 7. pendingOverdue（唯讀計數，唔受 limit 影響、唔受 dryRun 影響） ---- */
  const pendingOverdue = await countPendingOverdue(admin, cutoff);

  const purgedTotal = TABLE_ORDER.reduce((sum, k) => sum + tables[k].purged, 0);
  const failedTotal = TABLE_ORDER.reduce((sum, k) => sum + tables[k].failed, 0);

  /* ---- 稽核（§6.4）：非 dryRun 且有清到或失敗才寫一行摘要 ---- */
  if (!dryRun && (purgedTotal > 0 || failedTotal > 0)) {
    await writePurgeAuditLog(admin, tables, purgedTotal, failedTotal);
  }

  return {
    dryRun,
    ranAt,
    retentionDays: RETENTION_DAYS,
    bucket: BUCKET,
    limit,
    tables,
    purgedTotal,
    failedTotal,
    failures,
    pendingOverdue,
    durationMs: Date.now() - startedAt,
  };
}

/* =============================================================
 * 內部：撈候選列
 * ============================================================= */

async function fetchCandidates(
  admin: SupabaseClient,
  cfg: TableConfig,
  cutoff: string,
  limit: number
): Promise<RawRow[]> {
  // 基本條件（§6.2）：已決定 + 時間非空 + 時間 ≤ cutoff + 未清除
  const base = admin
    .from(cfg.key)
    .select(cfg.selectColumns)
    .in(cfg.statusColumn, cfg.decidedStatuses as string[])
    .not(cfg.timeColumn, "is", null)
    .lte(cfg.timeColumn, cutoff)
    .is("proof_purged_at", null);

  // 路徑欄非空（§6.2）：單欄表 `col is not null`；hyrox 兩欄任一非空（`.or`）
  // 分兩個分支各自 await（避免合併兩個 builder 型別造成 TS2589 過深實例化）
  if (cfg.pathColumns.length === 1) {
    const { data, error } = await base
      .not(cfg.pathColumns[0], "is", null)
      .order(cfg.timeColumn, { ascending: true })
      .limit(limit);
    if (error) {
      // 42703 等（migration 未跑）拋出去 → route 外層 catch → JSON 500
      throw error;
    }
    return (data as unknown as RawRow[] | null) ?? [];
  }

  const { data, error } = await base
    .or(cfg.pathColumns.map((c) => `${c}.not.is.null`).join(","))
    .order(cfg.timeColumn, { ascending: true })
    .limit(limit);
  if (error) {
    throw error;
  }
  return (data as unknown as RawRow[] | null) ?? [];
}

/* =============================================================
 * 內部：共享引用檢查
 * ============================================================= */

/**
 * 找出仍被「其他未清除（proof_purged_at is null）且唔在今次候選名單內」的列
 * 引用到的路徑集合。hyrox 同時比對 image_path 與 split_image_path。
 * 查詢失敗會拋出（寧願整次 job 500 都唔好靠猜測刪檔）。
 */
async function findExternallyReferencedPaths(
  admin: SupabaseClient,
  cfg: TableConfig,
  paths: string[],
  candidateIds: Set<string>
): Promise<Set<string>> {
  const referenced = new Set<string>();
  if (paths.length === 0) return referenced;

  const selectColumns = ["id", ...cfg.pathColumns].join(", ");

  for (let i = 0; i < paths.length; i += REF_CHUNK_SIZE) {
    const chunk = paths.slice(i, i + REF_CHUNK_SIZE);
    const chunkSet = new Set(chunk);

    for (const column of cfg.pathColumns) {
      const { data, error } = await admin
        .from(cfg.key)
        .select(selectColumns)
        .is("proof_purged_at", null)
        .in(column, chunk);
      if (error) throw error;

      for (const row of (data as unknown as RawRow[] | null) ?? []) {
        const id = strField(row, "id");
        if (id && candidateIds.has(id)) continue; // 今次批次內的列唔算「外部引用」
        for (const pc of cfg.pathColumns) {
          const v = row[pc];
          if (typeof v === "string" && chunkSet.has(v)) referenced.add(v);
        }
      }
    }
  }

  return referenced;
}

/* =============================================================
 * 內部：pendingOverdue 唯讀計數
 * ============================================================= */

async function countPendingOverdue(
  admin: SupabaseClient,
  cutoff: string
): Promise<PendingOverdue> {
  const out = {} as PendingOverdue;
  await Promise.all(
    TABLE_ORDER.map(async (key) => {
      const cfg = TABLE_CONFIG[key];
      try {
        const { count, error } = await admin
          .from(key)
          .select("id", { count: "exact", head: true })
          .eq(cfg.statusColumn, cfg.pendingStatus)
          .lte("created_at", cutoff);
        if (error) {
          console.warn(
            `[storage-retention] ${key} pendingOverdue 計數失敗（當作 0）：`,
            error.message
          );
          out[key] = 0;
          return;
        }
        out[key] = typeof count === "number" ? count : 0;
      } catch (err) {
        console.warn(`[storage-retention] ${key} pendingOverdue 計數例外（當作 0）：`, err);
        out[key] = 0;
      }
    })
  );
  return out;
}

/* =============================================================
 * 內部：審計摘要（§6.4）
 * ============================================================= */

/** 摘要字串（唔含 UUID／人名／路徑；module ≤40、action ≤20、summary ≤500） */
export function buildPurgeAuditSummary(
  tables: Record<RetentionTable, PurgeTableStats>,
  purgedTotal: number,
  failedTotal: number
): string {
  const parts = TABLE_ORDER.map((k) => `${TABLE_CONFIG[k].label} ${tables[k].purged}`);
  const summary =
    `自動清除過期證明圖片 ${purgedTotal} 張（${parts.join("／")}），失敗 ${failedTotal}`;
  // 長度護欄：正常遠低於 500；極端數字都唔會令 insert 被 CHECK 拒
  const chars = Array.from(summary);
  return chars.length <= 500 ? summary : chars.slice(0, 499).join("") + "…";
}

async function writePurgeAuditLog(
  admin: SupabaseClient,
  tables: Record<RetentionTable, PurgeTableStats>,
  purgedTotal: number,
  failedTotal: number
): Promise<void> {
  try {
    const { error } = await admin.from("admin_audit_log").insert({
      actor_id: null,
      module: "cron",
      action: "purge-proofs",
      summary: buildPurgeAuditSummary(tables, purgedTotal, failedTotal),
    });
    if (error) {
      console.error("[storage-retention] 審計摘要寫入失敗（不影響清理結果）：", error.message);
    }
  } catch (err) {
    console.error("[storage-retention] 審計摘要寫入例外（不影響清理結果）：", err);
  }
}

/** 方便 route／腳本輸出：錯誤訊息脫敏（只取 message） */
export function describeRetentionError(error: unknown): string {
  return errorMessage(error);
}
