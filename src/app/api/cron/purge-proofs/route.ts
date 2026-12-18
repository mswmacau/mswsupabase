/**
 * GET /api/cron/purge-proofs — 證明圖片保留期（7 天）自動清理（Vercel Cron）
 *
 * 方案：docs/plan-20261219-storage-retention.md §6（2026-12-19）
 * Owner：白客（backend-engineer）
 *
 * 呼叫方式：
 *   · Vercel Cron（vercel.json：`0 20 * * *` UTC＝澳門 04:00），設定 CRON_SECRET 後
 *     Vercel 會自動帶 `Authorization: Bearer <CRON_SECRET>`。
 *   · 維運手動：`curl -H "Authorization: Bearer $CRON_SECRET" .../api/cron/purge-proofs`
 *     （加 `?dryRun=1` 只預覽，唔刪任何東西）。
 *
 * 認證（fail closed）：
 *   · `CRON_SECRET` 未設定／空白 → 503 CRON_NOT_CONFIGURED（絕不當作免認證）。
 *   · 標頭比對用 `crypto.timingSafeEqual`（長度不同即拒）→ 不符 401 UNAUTHENTICATED。
 *   · 唔靠 `x-vercel-cron` 標頭單獨認證。
 *   · service_role 未設定 → 503 SUPABASE_NOT_CONFIGURED。
 *
 * 參數：
 *   · `dryRun=1` 預覽（只計數／檢查路徑／共享引用；唔 remove、唔寫 DB、唔寫審計）；
 *     `dryRun=0` 或省略＝真正執行；其他值 → 400 VALIDATION。
 *   · `limit`：每張表每次候選上限 1–500（預設 200）；非整數／超界 → 400 VALIDATION
 *     （唔靜默夾值，免得維運以為設了 50 實際跑了 200）。
 *
 * 回應：HTTP 200 + 固定 JSON 形狀（§6.6），即使部分列 failed 都係 200（睇 failedTotal）。
 * 同一個 JSON 亦寫一行 `console.log`（Vercel log 可見 pendingOverdue）。
 * 外層任何例外 → `jsonInternal("GET /api/cron/purge-proofs", err)`（JSON 500）。
 *
 * 註：`src/proxy.ts` matcher 唔包 `/api/*` → 本路由唔經 session 檢查，全靠上面認證。
 */

import { timingSafeEqual } from "node:crypto";
import {
  jsonErr,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonOk,
} from "@/lib/api";
import { createAdminClient, isServiceRoleConfigured } from "@/lib/supabase/admin";
import {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MIN_LIMIT,
  purgeExpiredProofs,
} from "@/lib/storage-retention";

export const dynamic = "force-dynamic";
/** 規格 §6.1；實際上限以 Vercel 方案為準（不足時把 limit 調低） */
export const maxDuration = 60;

/** 固定時間比對（長度不同或空字串即拒，唔會洩漏長度以外的資訊） */
function tokenMatches(provided: string, expected: string): boolean {
  if (provided.length === 0 || expected.length === 0) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function GET(request: Request) {
  try {
    /* ---- 1. 認證（fail closed） ---- */
    const secret = process.env.CRON_SECRET ?? "";
    if (secret.trim() === "") {
      return jsonErr(
        "清理排程未設定（CRON_SECRET）。",
        "CRON_NOT_CONFIGURED",
        503
      );
    }

    const header = request.headers.get("authorization") ?? "";
    const bearer = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
    const token = bearer ? bearer[1] : "";
    if (!tokenMatches(token, secret)) {
      return jsonErr("未授權。", "UNAUTHENTICATED", 401);
    }

    /* ---- 2. service_role client ---- */
    if (!isServiceRoleConfigured) {
      return jsonErr(
        "清理排程未設定（SUPABASE_SERVICE_ROLE_KEY）。",
        "SUPABASE_NOT_CONFIGURED",
        503
      );
    }
    const admin = createAdminClient();

    /* ---- 3. 查詢參數 ---- */
    const params = new URL(request.url).searchParams;

    const rawDry = (params.get("dryRun") ?? "").trim();
    if (rawDry !== "" && rawDry !== "0" && rawDry !== "1") {
      return jsonErr("dryRun 只接受 1（預覽）或 0／省略（真正執行）。", "VALIDATION", 400);
    }
    const dryRun = rawDry === "1";

    const rawLimit = (params.get("limit") ?? "").trim();
    let limit = DEFAULT_LIMIT;
    if (rawLimit !== "") {
      const n = /^\d+$/.test(rawLimit) ? Number(rawLimit) : Number.NaN;
      if (!Number.isSafeInteger(n) || n < MIN_LIMIT || n > MAX_LIMIT) {
        return jsonErr(
          `limit 必須是 ${MIN_LIMIT} 到 ${MAX_LIMIT} 的整數。`,
          "VALIDATION",
          400
        );
      }
      limit = n;
    }

    /* ---- 4. 執行 ---- */
    const result = await purgeExpiredProofs(admin, { dryRun, limit });

    // 每次執行寫一行 Vercel log（含 pendingOverdue；唔含完整 UUID／路徑）
    console.log("[cron/purge-proofs]", JSON.stringify(result));

    return jsonOk({
      dryRun: result.dryRun,
      ranAt: result.ranAt,
      retentionDays: result.retentionDays,
      bucket: result.bucket,
      limit: result.limit,
      tables: result.tables,
      purgedTotal: result.purgedTotal,
      failedTotal: result.failedTotal,
      failures: result.failures,
      pendingOverdue: result.pendingOverdue,
      durationMs: result.durationMs,
    });
  } catch (err) {
    return jsonInternal("GET /api/cron/purge-proofs", err);
  }
}

/** H6：GET 以外的方法一律回 JSON 405（包括 HEAD／OPTIONS） */
export async function POST() {
  return jsonMethodNotAllowed();
}
export const PUT = POST;
export const PATCH = POST;
export const DELETE = POST;
export const HEAD = POST;
export const OPTIONS = POST;
