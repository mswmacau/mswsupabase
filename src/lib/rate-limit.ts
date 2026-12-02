/**
 * src/lib/rate-limit.ts — 登入失敗的簡易速率限制（ISSUE-31）
 *
 * 【為什麼是記憶體版】
 * 目前的部署形態是 Vercel 的單一 region function pool，沒有 Redis／KV。
 * 記憶體計數器在「多實例」下只能算「每個實例各自計」，擋不住分散式暴力嘗試，
 * 但能把**同一個實例上的連續嘗試**從「無限次」降到「15 分鐘 8 次」，
 * 對腳本暴力破解已經是數量級的提升（每次失敗都要換實例才有下一次機會）。
 *
 * 真正的分散式限流要接 Redis（Upstash 之類）。這裡刻意不假裝做到——
 * 檔頭寫清楚限制，日後接上 Redis 時只需替換 store 實作。
 *
 * 【設計】
 *   · key = `email` 與 `ip` 各一份，兩者任一超限就擋（避免只換 email 或用同一 IP 打多帳號）
 *   · 只計「失敗」：成功登入會清掉該 email/ip 的計數，不懲罰正常使用者
 *   · 視窗 15 分鐘、上限 8 次；超限回 429 + Retry-After
 *   · 記憶體上限：每次寫入前若 Map 過大就清掉過期項，避免成為記憶體漏洞
 */

const WINDOW_MS = 15 * 60 * 1000;
/**
 * 兩個獨立門檻，刻意不同：
 *   · email：8 次／15 分鐘 —— 保護「某一個帳號」不被針對性猜密碼
 *   · ip   ：50 次／15 分鐘 —— 擋「同一來源橫掃多個帳號」
 *
 * 為什麼 IP 門檻要高：辦公室／學校／場館共用同一個出口 IP，
 * 實測把 IP 也設 8 次時，只要有人打錯 8 次，整個場館的人都登不進來。
 * 這種「防了攻擊者、也鎖死自己人」的設計比不做還糟。
 */
const MAX_EMAIL_FAILURES = 8;
const MAX_IP_FAILURES = 50;
/** 條目上限：超過就清一次過期資料（正常流量遠低於此） */
const MAX_ENTRIES = 5000;

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();

function sweep(now: number) {
  if (buckets.size < MAX_ENTRIES) return;
  for (const [k, v] of buckets) {
    if (v.resetAt <= now) buckets.delete(k);
  }
}

function keyOf(scope: "email" | "ip", value: string): string {
  return `${scope}:${value}`;
}

/** 讀目前狀態（不寫入）：超限時回剩餘秒數與觸發的維度，否則 null */
export function checkLoginLimit(
  email: string,
  ip: string,
  now: number = Date.now()
): { retryAfterSec: number; scope: "email" | "ip" } | null {
  const checks: Array<{ key: string; max: number; scope: "email" | "ip" }> = [
    { key: keyOf("email", email.toLowerCase()), max: MAX_EMAIL_FAILURES, scope: "email" },
    { key: keyOf("ip", ip), max: MAX_IP_FAILURES, scope: "ip" },
  ];
  for (const c of checks) {
    const b = buckets.get(c.key);
    if (b && b.resetAt > now && b.count >= c.max) {
      return {
        retryAfterSec: Math.max(1, Math.ceil((b.resetAt - now) / 1000)),
        scope: c.scope,
      };
    }
  }
  return null;
}

/** 記一次失敗 */
export function recordLoginFailure(
  email: string,
  ip: string,
  now: number = Date.now()
): void {
  sweep(now);
  for (const k of [keyOf("email", email.toLowerCase()), keyOf("ip", ip)]) {
    const b = buckets.get(k);
    if (!b || b.resetAt <= now) {
      buckets.set(k, { count: 1, resetAt: now + WINDOW_MS });
    } else {
      b.count += 1;
    }
  }
}

/** 成功登入：清掉計數（不讓正常使用者被前面的手誤累積懲罰） */
export function clearLoginFailures(email: string, ip: string): void {
  buckets.delete(keyOf("email", email.toLowerCase()));
  buckets.delete(keyOf("ip", ip));
}

/** 只給測試用 */
export function resetLoginLimits(): void {
  buckets.clear();
}

/** 從請求標頭取用戶 IP（Vercel 會帶 x-forwarded-for） */
export function clientIp(request: Request): string {
  const xff = request.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0]!.trim();
  return request.headers.get("x-real-ip") ?? "unknown";
}
