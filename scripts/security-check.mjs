#!/usr/bin/env node
/**
 * scripts/security-check.mjs — MSW 街健館「定期安全巡檢」
 *
 * 做什麼：以「未登入的一般訪客」身分（anon key）去打正式站的 API，
 *         確認管理員專用功能沒有被誤開放、關鍵欄位沒被誤刪、榜上沒有測試帳號。
 *
 * 怎麼跑：node scripts/security-check.mjs
 *         設定來源：專案根目錄的 .env.local
 *           NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY
 *         可選：SECURITY_CHECK_BASE_URL（預設 https://www.mswmacau.com）
 *
 * 安全性：本腳本【只讀】。除了對 /rest/v1/rpc/<函式> 送出「全零 UUID」探測請求外，
 *         不做任何寫入（沒有 PATCH / DELETE，也不 POST 任何非 rpc 端點）。
 *         全零 UUID 必定查無資料，即使誤放行也不會傷到真實資料。
 *
 * 輸出：每項 ✅ 通過 / ⚠️ 需要注意 / ❌ 有問題 / ⏭️ 略過，最後給總結與修法。
 * 離開碼：有 ❌ → 1，否則 0。
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE_URL = (process.env.SECURITY_CHECK_BASE_URL ?? "https://www.mswmacau.com").replace(/\/+$/, "");
const ZERO = "00000000-0000-0000-0000-000000000000";
const TIMEOUT_MS = 8000;

/* ---------------------------------------------------------------- env --- */

function loadEnv() {
  // 已存在的環境變數優先，不足時才從 .env.local 補
  if (process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    return {
      url: process.env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/+$/, ""),
      key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    };
  }
  try {
    const raw = readFileSync(resolve(ROOT, ".env.local"), "utf8");
    const map = {};
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/i);
      if (!m) continue;
      map[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
    return {
      url: (process.env.NEXT_PUBLIC_SUPABASE_URL ?? map.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, ""),
      key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? map.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
    };
  } catch {
    return { url: "", key: "" };
  }
}

/* -------------------------------------------------------------- output --- */

const results = [];

function report(level, title, detail) {
  results.push({ level, title, detail });
  const icon = { pass: "✅", warn: "⚠️", fail: "❌", skip: "⏭️" }[level];
  console.log(`${icon} ${title}`);
  if (detail) console.log(`   ${detail}`);
}

/* --------------------------------------------------------------- http --- */

async function request(url, init = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal, cache: "no-store" });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, text, json };
  } catch (err) {
    return { status: 0, text: String(err?.message ?? err), json: null };
  } finally {
    clearTimeout(timer);
  }
}

function headers(key) {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

/* ------------------------------------------------------------ 1. RPC --- */

// 每支都是「管理員專用」，anon 打進來必須被資料庫拒絕（401/403 或 42501）。
// 參數名必須與資料庫的函式簽名完全一致，否則 PostgREST 會回 404
// （「找不到函式」≠「沒有權限」，兩者要分清楚）。
const RPC_TARGETS = [
  {
    fn: "reverse_checkin_points",
    body: { p_checkin_id: ZERO, p_user_id: ZERO, p_reason: "check" },
    why: "撤銷簽到積分",
  },
  { fn: "revoke_checkin", body: { p_checkin_id: ZERO, p_reason: "check" }, why: "撤銷已確認班表" },
  { fn: "delete_checkin", body: { p_checkin_id: ZERO, p_reason: "check" }, why: "刪除報名紀錄" },
  {
    fn: "admin_add_checkin",
    body: { p_session_id: ZERO, p_user_id: ZERO, p_status: "approved", p_note: "check" },
    why: "後台補登簽到",
  },
  { fn: "analytics_member_growth", body: { p_months: 1 }, why: "會員成長統計" },
  { fn: "monthly_qualified_list", body: { p_month: "2026-01" }, why: "月度達標名單" },
];

const RPC_PREFIX = "/rest/v1/rpc/";

async function checkRpc(url, key, target) {
  const endpoint = `${url}${RPC_PREFIX}${target.fn}`;
  if (!endpoint.startsWith(`${url}${RPC_PREFIX}`)) {
    report("warn", `${target.fn}｜探測位址不合法，已略過`, endpoint);
    return;
  }

  const res = await request(endpoint, {
    method: "POST",
    headers: headers(key),
    body: JSON.stringify(target.body),
  });

  const code = res.json?.code ?? "";
  const msg = String(res.json?.message ?? res.text ?? "").slice(0, 120);
  const denied =
    res.status === 401 ||
    res.status === 403 ||
    code === "42501" ||
    /permission denied|not authorized|insufficient privilege/i.test(msg);
  const notFound = code === "PGRST202" || code === "PGRST203" || /could not find the function/i.test(msg);

  if (denied) {
    report("pass", `${target.fn}｜未登入不可執行（${target.why}）`, `HTTP ${res.status} / ${code || "denied"}`);
  } else if (notFound) {
    report(
      "warn",
      `${target.fn}｜參數不符或函式不存在，無法探測`,
      `HTTP ${res.status} / ${code}｜請確認函式簽名（本腳本送 ${Object.keys(target.body).join(", ")}）`
    );
  } else if (res.status === 0) {
    report("warn", `${target.fn}｜連線失敗，無法探測`, res.text.slice(0, 120));
  } else {
    report(
      "fail",
      `${target.fn}｜未登入可執行，屬安全漏洞（${target.why}）`,
      `HTTP ${res.status}｜anon 已進入函式本體：${msg || "（無錯誤訊息）"}`
    );
  }
}

/* -------------------------------------------------------- 2. columns --- */

// 表或「公開檢視」任一處能查到該欄位，就代表 migration 已上線。
// hyrox_results 本身不對 anon 開放（42501），改由公開檢視 hyrox_results_public 驗證。
const COLUMN_TARGETS = [
  { label: "events.registration_config", tables: ["events"], col: "registration_config" },
  { label: "event_registrations.selected_tier_id", tables: ["event_registrations"], col: "selected_tier_id" },
  { label: "event_registrations.custom_answers", tables: ["event_registrations"], col: "custom_answers" },
  { label: "hyrox_results.extra_metrics", tables: ["hyrox_results", "hyrox_results_public"], col: "extra_metrics" },
];

async function checkColumn(url, key, target) {
  let deniedSomewhere = false;
  for (const table of target.tables) {
    const res = await request(
      `${url}/rest/v1/${table}?select=${encodeURIComponent(target.col)}&limit=1`,
      { headers: headers(key) }
    );
    const code = res.json?.code ?? "";
    const msg = String(res.json?.message ?? "");

    if (res.status === 200) {
      report("pass", `欄位存在｜${target.label}`, `透過 ${table} 查得（HTTP 200）`);
      return;
    }
    if (code === "42703" || /column .* does not exist/i.test(msg)) {
      report("fail", `欄位缺失｜${target.label}`, `${table} 回 42703：請執行對應 migration`);
      return;
    }
    if (res.status === 401 || res.status === 403 || code === "42501") {
      deniedSomewhere = true;
      continue; // 換下一個候選來源（例如公開檢視）
    }
    if (res.status === 0) {
      report("warn", `欄位無法驗證｜${target.label}`, `連線失敗：${res.text.slice(0, 100)}`);
      return;
    }
    report("warn", `欄位無法驗證｜${target.label}`, `${table} 回 HTTP ${res.status} / ${code || "?"}`);
    return;
  }

  if (deniedSomewhere) {
    report(
      "warn",
      `欄位無法以匿名身分驗證｜${target.label}`,
      `anon 無 SELECT 權限（42501），此表不對外開放——不算失敗，建議改用 service key 或後台核對`
    );
  }
}

/* ----------------------------------------------------- 3. leaderboard --- */

const TEST_MARKERS = ["test", "nokia", "測試", "testtest"];

// 站主本人持有的帳號（2026-12-11 站主確認）：不算測試帳號污染的告警對象。
// 若日後要讓它們從公開榜單消失，那是「後台標記 is_test」的決定，不是巡檢要報的事。
// 沒有這份白名單，每天報告都會重複同一條 ⚠️，久了站主會習慣性忽略整份報告。
const OWNER_ACCOUNTS = ["nokia chan", "nokiababy"];

async function checkLeaderboard(url, key) {
  const res = await request(
    `${url}/rest/v1/public_leaderboard?select=public_code,display_name&limit=50`,
    { headers: headers(key) }
  );

  if (res.status !== 200) {
    // 欄位名若被改過（沒有 display_name），退一步抓全部欄位再掃
    const fallback = await request(`${url}/rest/v1/public_leaderboard?select=*&limit=50`, {
      headers: headers(key),
    });
    if (fallback.status === 200 && Array.isArray(fallback.json)) {
      return scanLeaderboard(fallback.json, "select=*");
    }
    report(
      "warn",
      "排行榜無法讀取｜public_leaderboard",
      `HTTP ${res.status} / ${res.json?.code ?? "-"}（若是 42501 表示匿名不可讀，請人工核對後台）`
    );
    return;
  }

  const rows = Array.isArray(res.json) ? res.json : [];
  scanLeaderboard(rows, `共 ${rows.length} 筆`);
}

const normName = (v) => String(v ?? "").trim().toLowerCase();

/** 只比對顯示名稱（站主帳號的身分依據），不是比對「哪個欄位剛好含 nokia」 */
function isOwnerAccount(row) {
  const name = normName(row?.display_name ?? row?.name ?? "");
  return name !== "" && OWNER_ACCOUNTS.some((a) => normName(a) === name);
}

function scanLeaderboard(rows, note) {
  const hits = rows.filter((row) =>
    Object.values(row ?? {}).some(
      (v) => typeof v === "string" && TEST_MARKERS.some((m) => v.toLowerCase().includes(m))
    )
  );

  // 先排除站主自有帳號，只有「白名單以外」的命中才算可疑
  const ownerHits = hits.filter(isOwnerAccount);
  const suspicious = hits.filter((r) => !isOwnerAccount(r));
  const ownerNames = ownerHits.map((r) => r.display_name ?? r.name ?? "?").join("、");

  if (suspicious.length === 0) {
    report(
      "pass",
      ownerHits.length > 0 ? "排行榜：僅站主自有帳號（已排除）" : "排行榜無測試帳號",
      `${note}，未發現白名單以外的 test／nokia／測試 字樣` +
        (ownerHits.length > 0 ? `｜已排除站主帳號：${ownerNames}` : "")
    );
    return;
  }

  report(
    "warn",
    `排行榜疑似有測試帳號（${suspicious.length} 筆）`,
    suspicious
      .slice(0, 5)
      .map((r) => `${r.display_name ?? r.name ?? r.public_code ?? "?"}`)
      .join("、") + (ownerHits.length > 0 ? `｜（站主帳號 ${ownerNames} 已排除）` : "")
  );
}

/* ------------------------------------------------------ 4. /api/health --- */

async function checkHealth() {
  const res = await request(`${BASE_URL}/api/health`, { headers: { Accept: "application/json" } });
  const body = res.json ?? {};

  if (res.status === 200 && body.ok === true && body.db === "ok") {
    report("pass", "正式站 /api/health 正常", `HTTP 200｜db=${body.db}｜version=${body.version ?? "-"}`);
    return;
  }
  if (res.status === 200 && body.db === "skipped") {
    report("warn", "正式站 /api/health 只回 liveness（未查 DB）", `HTTP 200｜db=skipped`);
    return;
  }
  if (res.status === 0) {
    report("fail", "正式站 /api/health 打不通", `連線失敗：${res.text.slice(0, 100)}`);
    return;
  }
  report(
    "fail",
    "正式站 /api/health 異常",
    `HTTP ${res.status}｜ok=${body.ok ?? "?"}｜db=${body.db ?? "?"}${body.reason ? `｜reason=${body.reason}` : ""}｜請確認 Vercel 部署與 Supabase 環境變數`
  );
}

/* ------------------------------------------------------ 5. 負分異常 --- */

async function checkNegativePoints(url, key) {
  const res = await request(
    `${url}/rest/v1/point_transactions?select=delta,ref_type&delta=lt.0&limit=200`,
    { headers: headers(key) }
  );

  if (res.status === 401 || res.status === 403 || res.json?.code === "42501") {
    report("skip", "積分異常（單日負分過多）", "匿名無權限讀取 point_transactions，略過此項（不算失敗）");
    return;
  }
  if (res.status !== 200) {
    report("skip", "積分異常（單日負分過多）", `HTTP ${res.status}，略過此項（不算失敗）`);
    return;
  }

  const rows = Array.isArray(res.json) ? res.json : [];
  if (rows.length === 0) {
    report("skip", "積分異常（單日負分過多）", "匿名可見 0 筆（RLS 過濾），略過此項（不算失敗）");
    return;
  }

  const negatives = rows.filter((r) => Number(r.delta) < 0);
  const big = negatives.filter((r) => Math.abs(Number(r.delta)) >= 200);
  if (big.length > 0) {
    report(
      "warn",
      `近期出現 ${big.length} 筆大額負分（≥200）`,
      `例：${big.slice(0, 3).map((r) => `${r.delta}(${r.ref_type ?? "?"})`).join("、")}｜請到後台核對是否有人大量兌換或被沖銷`
    );
    return;
  }
  report("pass", "積分帳本無異常大額負分", `檢查 ${negatives.length} 筆負分，最大 ${Math.max(0, ...negatives.map((r) => Math.abs(Number(r.delta))))} 分`);
}

/* ------------------------------------------------------------- 主流程 --- */

const FIX_HINTS = {
  reverse_checkin_points: "到 Supabase SQL Editor 執行 supabase/migration-20261211-rpc-guard-fix.sql（撤銷 anon 執行權並補管理員守衛）。",
  revoke_checkin: "確認函式內有 is_admin() 守衛，且 `revoke execute on function ... from anon` 已執行。",
  delete_checkin: "同上：補 `revoke execute ... from anon` 與 is_admin() 守衛。",
  admin_add_checkin: "同上：補 `revoke execute ... from anon` 與 is_admin() 守衛。",
  analytics_member_growth: "執行 supabase/migration-20261211 收緊 analytics 函式權限的 SQL（revoke execute from anon）。",
  monthly_qualified_list: "執行 `revoke execute on function public.monthly_qualified_list(text) from anon`。",
};

async function main() {
  const { url, key } = loadEnv();

  console.log("===== MSW 街健館｜安全巡檢 =====");
  console.log(`時間：${new Date().toISOString()}`);
  console.log(`站台：${BASE_URL}`);
  console.log("");

  if (!url || !key) {
    report("fail", "讀不到 Supabase 設定", "請在專案根目錄建立 .env.local 並填入 NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY");
    printSummary(true);
    return;
  }
  console.log(`Supabase：${url.replace(/^https?:\/\//, "")}`);
  console.log("");
  console.log("── 1. 敏感資料庫函式（anon 應被拒絕）");
  for (const target of RPC_TARGETS) await checkRpc(url, key, target);

  console.log("");
  console.log("── 2. 關鍵欄位存在");
  for (const target of COLUMN_TARGETS) await checkColumn(url, key, target);

  console.log("");
  console.log("── 3. 排行榜無測試帳號");
  await checkLeaderboard(url, key);

  console.log("");
  console.log("── 4. 正式站基本可用性");
  await checkHealth();

  console.log("");
  console.log("── 5. 積分異常");
  await checkNegativePoints(url, key);

  printSummary(false);
}

function printSummary(aborted) {
  const count = (lv) => results.filter((r) => r.level === lv).length;
  const fails = results.filter((r) => r.level === "fail");

  console.log("");
  console.log("===== 總結 =====");
  console.log(
    `❌ ${count("fail")} 項 / ⚠️ ${count("warn")} 項 / ✅ ${count("pass")} 項` +
      (count("skip") > 0 ? ` / ⏭️ ${count("skip")} 項略過` : "")
  );

  if (fails.length > 0) {
    console.log("");
    console.log("要怎麼修：");
    for (const f of fails) {
      const fnKey = Object.keys(FIX_HINTS).find((k) => f.title.includes(k));
      const hint =
        fnKey && /未登入可執行/.test(f.title)
          ? FIX_HINTS[fnKey]
          : /\/api\/health/.test(f.title)
            ? "先在本機執行 `npm run build` 確認能編譯，再 `git push` 讓 Vercel 重新部署；若 db 一直 error 請檢查 Supabase 專案是否被暫停。"
            : /欄位缺失/.test(f.title)
              ? "找到對應的 supabase/migration-*.sql 在 SQL Editor 執行，再重跑本腳本。"
              : /設定/.test(f.title)
                ? "補齊 .env.local 後重跑。"
                : "把這段輸出貼給 AI 或維護者，請他依項目修正。";
      console.log(`· ${f.title} → ${hint}`);
    }
  } else if (!aborted) {
    console.log("沒有發現需要立即處理的問題。");
  }

  process.exitCode = fails.length > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error("❌ 腳本執行失敗：", err?.message ?? err);
  process.exitCode = 1;
});
