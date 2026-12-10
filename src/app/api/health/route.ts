import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * GET /api/health — Health check / keep-alive（公開）
 *
 * L-04（2026-12-11，站主指示修正）：
 *   舊版只回 { ok:true, ts }，完全不查 DB。Supabase 暫停或連不上時，
 *   uptime 監控仍然是綠燈，最後由會員先發現網站壞掉。
 *
 *   新行為：每次請求做一次「最輕」的 DB 探測（head count，不取資料列），
 *   並用 2 秒硬性 timeout 包住。
 *     · DB 正常 → 200 { ok:true, db:"ok", db_ms }
 *     · DB 失敗／超時 → 503 { ok:false, db:"down", db_ms, reason }
 *
 *   2 秒 timeout 是關鍵：免費版 Supabase 從暫停喚醒可能要幾秒，
 *   沒有 timeout 的 health check 會拖垮監控（舊註解擔心的正是這件事）。
 *   寧願回一個明確的 503，也不要讓監控等到 timeout 才判斷。
 *
 * 另外保留 `?deep=0`：只做 liveness（不查 DB），給「只要知道 process 還在」
 * 的場景用；預設仍然是 deep（問 DB），因為站主要的正是「DB 掛了要紅燈」。
 *
 * 快取：一律 no-store，監控每次都要拿到即時狀態。
 */

export const dynamic = "force-dynamic";

const DB_TIMEOUT_MS = 2000;

type DbProbe = { ok: boolean; ms: number; reason?: string };

async function probeDb(): Promise<DbProbe> {
  const started = Date.now();
  try {
    const supabase = await createClient();
    if (!supabase) {
      return { ok: false, ms: 0, reason: "not_configured" };
    }

    // head + count：只回筆數，不傳任何資料列（profiles 的 RLS 不影響「連得上」的判斷）
    const query = supabase
      .from("profiles")
      .select("id", { count: "exact", head: true })
      .limit(1);

    const timeout = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error("db_timeout")), DB_TIMEOUT_MS);
    });

    const result = (await Promise.race([query, timeout])) as {
      error: { message?: string } | null;
    };

    if (result.error) {
      return { ok: false, ms: Date.now() - started, reason: "db_error" };
    }
    return { ok: true, ms: Date.now() - started };
  } catch (err) {
    const reason =
      err instanceof Error && err.message === "db_timeout"
        ? "db_timeout"
        : "unreachable";
    return { ok: false, ms: Date.now() - started, reason };
  }
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const deep = url.searchParams.get("deep") !== "0";

  if (!deep) {
    return NextResponse.json(
      { ok: true, service: "msw", mode: "live", ts: Date.now() },
      { status: 200, headers: { "cache-control": "no-store" } }
    );
  }

  const db = await probeDb();

  return NextResponse.json(
    {
      ok: db.ok,
      service: "msw",
      mode: "deep",
      db: db.ok ? "ok" : "down",
      db_ms: db.ms,
      ...(db.reason ? { reason: db.reason } : {}),
      ts: Date.now(),
    },
    {
      status: db.ok ? 200 : 503,
      headers: { "cache-control": "no-store" },
    }
  );
}
