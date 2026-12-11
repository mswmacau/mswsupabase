import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * GET /api/health — 網站健康檢查（公開、唯讀）
 *
 * 【此路由故意公開】只回「服務是否活著＋資料庫連得上」，不含任何業務資料、
 * 不含任何金鑰／連線字串／DB 錯誤原文。任何人打進來都只看得到 ok/db/time/version。
 *
 * 用途：UptimeRobot 之類的外部監控定期呼叫，判斷「服務活著 + 資料庫連得上」。
 * 為什麼要查 DB：Supabase 免費版長時間無活動會被暫停；只回 200 的 liveness
 * 檢查在 DB 掛掉時仍然是綠燈，最後由會員先發現網站壞掉（L-04）。
 *
 * 回應契約：
 *   { ok: true,  db: "ok",           time: ISO, version }  → 200
 *   { ok: false, db: "error",        time: ISO, version }  → 503（服務跑得動但 DB 查詢報錯／超時）
 *   { ok: false, db: "unconfigured", time: ISO, version }  → 503（Supabase 環境變數未設定）
 *
 * 探測方式：對 `events` 做 head+count（只回筆數、不取任何資料列），
 * 不查 profiles／point_transactions 等含個資的表。
 * 2 秒硬性 timeout：免費版從暫停喚醒可能要幾秒，寧願回明確的 503，
 * 也不要讓監控一直等到 timeout 才判斷。
 *
 * `?deep=0`：只做 liveness（不查 DB，db:"skipped"），給 keep-alive 用。
 * 快取：一律 no-store + force-dynamic，監控每次都要拿到即時狀態。
 */

export const dynamic = "force-dynamic";

const DB_TIMEOUT_MS = 2000;

/** git short hash（Vercel 會注入）＞ 自訂版本號 ＞ package.json 版本 */
const VERSION =
  (process.env.NEXT_PUBLIC_APP_VERSION ?? "").trim() ||
  (process.env.VERCEL_GIT_COMMIT_SHA ?? "").trim().slice(0, 7) ||
  "0.1.0";

type DbState = "ok" | "error" | "unconfigured";

type DbProbe = { state: DbState; ms: number; reason?: string };

const NO_STORE = { "cache-control": "no-store" } as const;

function payload(state: DbState, ms: number, reason?: string) {
  return {
    ok: state === "ok",
    db: state,
    time: new Date().toISOString(),
    version: VERSION,
    db_ms: ms,
    ...(reason ? { reason } : {}),
  };
}

async function probeDb(): Promise<DbProbe> {
  const started = Date.now();
  try {
    const supabase = await createClient();
    if (!supabase) {
      return { state: "unconfigured", ms: 0 };
    }

    // head + count：只回筆數，不傳任何資料列（不碰 profiles 等含個資的表）
    const query = supabase
      .from("events")
      .select("id", { count: "exact", head: true })
      .limit(1);

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("db_timeout")), DB_TIMEOUT_MS);
    });

    try {
      const result = (await Promise.race([query, timeout])) as {
        error: { code?: string } | null;
      };
      if (result.error) {
        // 只回代碼，不回 DB 錯誤原文（避免洩漏 schema 細節）
        return {
          state: "error",
          ms: Date.now() - started,
          reason: result.error.code ?? "db_error",
        };
      }
      return { state: "ok", ms: Date.now() - started };
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch (err) {
    const reason =
      err instanceof Error && err.message === "db_timeout" ? "db_timeout" : "unreachable";
    return { state: "error", ms: Date.now() - started, reason };
  }
}

export async function GET(request: Request) {
  const deep = new URL(request.url).searchParams.get("deep") !== "0";

  if (!deep) {
    return NextResponse.json(
      { ok: true, db: "skipped", time: new Date().toISOString(), version: VERSION, mode: "live" },
      { status: 200, headers: NO_STORE }
    );
  }

  const db = await probeDb();

  return NextResponse.json(
    { ...payload(db.state, db.ms, db.reason), mode: "deep" },
    { status: db.state === "ok" ? 200 : 503, headers: NO_STORE }
  );
}
