/**
 * src/lib/error-log.ts — 錯誤記錄的純函式（截斷／脫敏／驗證／限流）
 *
 * Owner：白客（backend-engineer）。
 * 契約：supabase/migration-20261211-error-logs.sql、src/app/api/log/error/route.ts
 *
 * 【為什麼要單獨一支純函式模組】
 * 這幾段邏輯（長度截斷、剝 query、email 脫敏、限流）是「錯一次就會靜默弄壞資料」
 * 的地方，而 route handler 一旦 import next/server 就只能跑在 Next 裡，
 * 沒辦法用 node 腳本直接驗。抽到這裡後：
 *   · route 只負責「讀 body → 呼叫 → 寫 DB」
 *   · 驗證腳本可以直接 import 這支，對同一份程式碼做實測（不是複製貼上的影子實作）
 *
 * 【這支的所有函式都不得拋出】
 * 記錄錯誤這件事本身不可以再製造錯誤（例如 body 是惡意形態），
 * 因此每個入口對任何輸入都回「安全的空值」，由呼叫端決定要不要寫入。
 */

/* =============================================================
 * 欄位上限（與 SQL 的 char_length check 對齊，DB 端留一點餘裕）
 * ============================================================= */
export const ERROR_LOG_MAX = {
  message: 1000,
  stack: 6000,
  path: 300,
  userAgent: 300,
  digest: 200,
} as const;

export const ERROR_SOURCES = ["client", "server", "boundary"] as const;
export type ErrorSource = (typeof ERROR_SOURCES)[number];

/** 寫入 public.error_logs 的一列（user_id 由呼叫端從 session 補，不在此處） */
export type ErrorLogRow = {
  source: ErrorSource;
  message: string;
  stack: string | null;
  path: string | null;
  digest: string | null;
  user_agent: string | null;
};

/* =============================================================
 * 基本工具
 * ============================================================= */

/**
 * 按「字元」截斷（不是 bytes、也不是 UTF-16 code unit）。
 *
 * 為什麼不用 `str.slice(0, n)`：中文與 emoji 是 surrogate pair，
 * slice 會把一個字切成半個（變成 U+FFFD 亂碼），而 DB 的 char_length
 * 算的是字元，兩邊口徑不一致時會出現「明明沒超長卻被資料庫拒絕」。
 */
export function clampChars(value: string, max: number): string {
  const chars = Array.from(value);
  if (chars.length <= max) return value;
  return chars.slice(0, max).join("");
}

/**
 * email 脫敏。
 *
 * 契約寫的是 `/\S+@\S+\.\S+/`，但那個寫法會把結尾的中文標點一起吃掉
 * （「錯誤發生於 abc@def.com。」→ 整句連句號都不見），
 * 所以收窄成「不含空白與引號括號」的字元類，語意相同但不會誤傷前後文。
 * 結果一律換成 `<email>`：保留「這裡原本有個 email」的線索，但不留值。
 */
const EMAIL_RE = /[^\s<>"'`()（）「」【】,;:]+@[^\s<>"'`()（）「」【】,;:]+\.[^\s<>"'`()（）「」【】,;:]+/g;

export function maskEmails(text: string): string {
  return text.replace(EMAIL_RE, "<email>");
}

const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const JWT_RE = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
// 常見 8–11 位電話號碼（支援可選國碼與常見分隔，前後避開英數與連字號以免誤殺 UUID、日期或短數字）
const PHONE_RE =
  /(?<![A-Za-z0-9-])(?:\+\d{1,3}[\s-]?)?(?:\d{3}[\s-]\d{4}[\s-]\d{4}|\d{4}[\s-]\d{4}|\d{8,11})(?![A-Za-z0-9-])/g;

/**
 * 寫入 error_logs 前的統一脫敏：email、Bearer token、JWT 與 8–11 位電話號碼。
 */
export function redactSensitive(text: string): string {
  return maskEmails(text)
    .replace(BEARER_RE, "Bearer <redacted>")
    .replace(JWT_RE, "<redacted>")
    .replace(PHONE_RE, "<phone>");
}

/**
 * 路徑脫敏：只留 pathname。
 *
 * 【為什麼一定要做】
 * 前端很可能直接送 `location.href` 或 `location.pathname + location.search`。
 * query 裡什麼都可能出現：重設密碼的 token、`?email=`、後台的篩選條件。
 * 這些東西一旦落進錯誤記錄（而這張表是匿名可寫、管理員可讀的），
 * 等於把憑證抄了一份放在後台。
 */
export function sanitizePath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 先切掉 ?query 與 #hash；split 的第一段就是 pathname（含可能的 origin）
  const pathname = trimmed.split(/[?#]/, 1)[0] ?? "";
  const cleaned = redactSensitive(pathname).trim();
  if (!cleaned) return null;

  return clampChars(cleaned, ERROR_LOG_MAX.path);
}

/* =============================================================
 * body 解析
 * ============================================================= */

function normalizeSource(raw: unknown): ErrorSource {
  if (typeof raw === "string") {
    const v = raw.trim().toLowerCase();
    if ((ERROR_SOURCES as readonly string[]).includes(v)) return v as ErrorSource;
  }
  // 契約：來源不明一律當 client（絕不因為 source 打錯就丟掉整筆錯誤）
  return "client";
}

/** 選填字串欄位：缺省／null 都算合法（回 null）；型別錯則整筆不記錄 */
function optionalText(raw: unknown, max: number): string | null | undefined {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") return undefined; // undefined = 型別錯
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return clampChars(redactSensitive(trimmed), max);
}

/**
 * 把 POST body 解析成可寫入的一列。
 *
 * 回 null 代表「不要記錄」（呼叫端一律回 204，不對前端回 400：
 * 錯誤上報端點回 400 只會在瀏覽器 console 多一行紅字，沒有任何人受益）。
 *
 * 嚴格度：
 *   · message 必須是非空字串 —— 沒有訊息的錯誤記錄沒有價值
 *   · source 不在三個值內 → 當 client（見 normalizeSource）
 *   · stack / path / digest / userAgent 可以缺省；但若「有值且型別不是字串」
 *     → 整筆不記錄（契約：任何欄位型別錯就不要記錄，避免寫進半殘資料）
 */
export function parseErrorLogBody(raw: unknown): ErrorLogRow | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;

  if (typeof body.message !== "string") return null;
  const message = clampChars(redactSensitive(body.message.trim()), ERROR_LOG_MAX.message);
  if (!message) return null;

  const stack = optionalText(body.stack, ERROR_LOG_MAX.stack);
  if (stack === undefined) return null;

  const digest = optionalText(body.digest, ERROR_LOG_MAX.digest);
  if (digest === undefined) return null;

  const userAgent = optionalText(body.userAgent ?? body.user_agent, ERROR_LOG_MAX.userAgent);
  if (userAgent === undefined) return null;

  // path 走專屬的脫敏（先剝 query 再截斷），型別錯一樣整筆不記錄
  let path: string | null = null;
  const rawPath = body.path;
  if (rawPath !== undefined && rawPath !== null) {
    if (typeof rawPath !== "string") return null;
    path = sanitizePath(rawPath);
  }

  return {
    source: normalizeSource(body.source),
    message,
    stack,
    path,
    digest,
    user_agent: userAgent,
  };
}

/* =============================================================
 * 記憶體限流（同一 IP 每分鐘 N 筆）
 *
 * 【為什麼不用 src/lib/rate-limit.ts】
 * 那支是「登入失敗」專用：key 綁 email+ip、視窗 15 分鐘、只計失敗、
 * 成功要清計數。錯誤上報需要的語意完全不同（不分 email、60 秒視窗、
 * 每一次上報都算、永不回 429）。硬塞進去會讓一支已經被登入流程依賴的
 * 模組同時承擔兩種契約，日後改其中一個就會碰壞另一個。
 * 這裡只共用它的 clientIp()（取 IP 的方式必須與登入流程一致）。
 *
 * 【限制如實註記】與登入限流同一個已知限制：計數器在單一實例記憶體裡，
 * Vercel 多實例下每個實例各算各的 → 實際上限是 N × 實例數。
 * 目的不是「精準封鎖」，而是「讓一個壞掉的迴圈不要把資料表塞爆」。
 * ============================================================= */
export type RateLimiter = {
  /** 記一次；回 true = 放行，false = 超過上限應靜默丟棄 */
  allow(key: string, now?: number): boolean;
  /** 只給測試／維運用 */
  reset(): void;
};

export function createRateLimiter(opts: {
  windowMs: number;
  max: number;
  maxEntries?: number;
}): RateLimiter {
  const { windowMs, max } = opts;
  const maxEntries = opts.maxEntries ?? 5000;
  const buckets = new Map<string, { count: number; resetAt: number }>();

  return {
    allow(key: string, now: number = Date.now()): boolean {
      const bucket = buckets.get(key);

      if (!bucket || bucket.resetAt <= now) {
        // 記憶體上限：過期項先清一次，避免 Map 變成記憶體漏洞
        if (buckets.size >= maxEntries) {
          for (const [k, v] of buckets) {
            if (v.resetAt <= now) buckets.delete(k);
          }
        }
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return true;
      }

      if (bucket.count >= max) return false;
      bucket.count += 1;
      return true;
    },

    reset() {
      buckets.clear();
    },
  };
}
