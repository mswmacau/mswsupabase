"use client";

import { useEffect } from "react";

/**
 * src/components/ErrorReporter.tsx — 前端錯誤自動上報（零 UI）
 *
 * 為什麼要有這一支：
 *   過去 error.tsx／global-error.tsx 只把錯誤畫面畫出來，記錄完即散，
 *   站主完全不知道網站壞過。這裡把「使用者瀏覽器裡真的發生的錯」
 *   送到 /api/log/error，後台 /admin/errors 才看得到。
 *
 * 掛在 root layout 的 <body> 內，SSR 回 null（不進 DOM、不造成 CLS），
 * 只在瀏覽器掛 window 的 error / unhandledrejection 兩個監聽。
 *   刻意不掛 console.error：React／Supabase／圖片載入會大量印警告，
 *   全送上去只會把資料表灌爆，且真正該修的錯會被淹掉。
 *
 * 三條鐵律（也都是站主要求的）：
 *   ① 記錄錯誤本身絕不能再拋錯 —— 對外層與 fetch 全部 try/catch 吞掉
 *   ② 去重：同一 message + path 60 秒內只送一次（某個動畫每幀一個錯
 *      的話，不去重會每秒寫 60 筆）
 *   ③ path 只取 location.pathname，不帶 search／hash
 *      （?token=… 之類的敏感參數不可以進資料庫）
 *
 * error.tsx／global-error.tsx 也共用同一支 reportClientError()，
 * 這樣「去重」對 React 重掛邊界（按「重試一次」）也有效。
 */

/** 上報來源：client = window 監聽；boundary = React 錯誤邊界 */
export type ErrorSource = "client" | "server" | "boundary";

interface ReportInput {
  source: ErrorSource;
  message: string;
  stack?: string | null;
  /** Next.js 在 production 給的錯誤代號；server log 靠它對得上 */
  digest?: string | null;
}

const REPORT_ENDPOINT = "/api/log/error";
const DEDUPE_WINDOW_MS = 60_000;
const MAX_STACK_CHARS = 3000;
const MAX_MESSAGE_CHARS = 1000;
const MAX_DEDUPE_KEYS = 100;

/** key = source|path|digest|message → 上次送出時間。module 層，重掛不重置 */
const recentReports = new Map<string, number>();

/** 截斷字串；空字串一律回 null，避免資料庫存一堆 "" */
function clip(value: string | null | undefined, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

/**
 * 去重判斷：同 key 在 60 秒內已送過 → false（不送）。
 * Map 上限 100：超過就先把過期的清掉，還超過就丟最舊的一筆，
 * 避免長時間開著的頁面把記憶體養大。
 */
function claimReportSlot(key: string, now: number): boolean {
  const last = recentReports.get(key);
  if (last !== undefined && now - last < DEDUPE_WINDOW_MS) return false;

  if (recentReports.size >= MAX_DEDUPE_KEYS) {
    for (const [k, sentAt] of recentReports) {
      if (now - sentAt >= DEDUPE_WINDOW_MS) recentReports.delete(k);
    }
    if (recentReports.size >= MAX_DEDUPE_KEYS) {
      let oldestKey: string | null = null;
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const [k, sentAt] of recentReports) {
        if (sentAt < oldestAt) {
          oldestAt = sentAt;
          oldestKey = k;
        }
      }
      if (oldestKey !== null) recentReports.delete(oldestKey);
    }
  }

  recentReports.set(key, now);
  return true;
}

/**
 * 唯一的上報入口。永不拋出、永不回傳 Promise（呼叫端不需要等）。
 * 在 SSR（無 window）呼叫時直接 return。
 */
export function reportClientError(input: ReportInput): void {
  try {
    if (typeof window === "undefined") return;

    const message = clip(input.message, MAX_MESSAGE_CHARS);
    if (!message) return;

    // 紅線：只拿 pathname，search／hash 可能含 token，不能進資料庫
    const path = window.location.pathname;
    const digest = clip(input.digest, 200);

    const key = `${input.source}|${path}|${digest ?? ""}|${message}`;
    if (!claimReportSlot(key, Date.now())) return;

    void fetch(REPORT_ENDPOINT, {
      method: "POST",
      // keepalive：使用者在錯誤發生後立刻關頁／跳頁，請求仍會送完
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: input.source,
        message,
        stack: clip(input.stack, MAX_STACK_CHARS),
        digest,
        path,
        userAgent: navigator.userAgent,
      }),
    }).catch(() => {
      /* 上報失敗就算了：不能讓「送不出去」變成第二個錯誤 */
    });
  } catch {
    /* 記錄錯誤本身絕不能再拋錯 */
  }
}

/** 把 unhandledrejection 的 reason（任何型別）轉成 message／stack */
function describeReason(reason: unknown): { message: string; stack: string | null } {
  try {
    if (reason instanceof Error) {
      return {
        message: reason.message || reason.name || "Unhandled rejection",
        stack: reason.stack ?? null,
      };
    }
    if (typeof reason === "string") {
      return { message: reason, stack: null };
    }
    if (typeof reason === "object" && reason !== null) {
      const maybe = reason as { message?: unknown; stack?: unknown };
      if (typeof maybe.message === "string" && maybe.message.trim()) {
        return {
          message: maybe.message,
          stack: typeof maybe.stack === "string" ? maybe.stack : null,
        };
      }
    }
    return { message: String(reason), stack: null };
  } catch {
    return { message: "Unhandled rejection", stack: null };
  }
}

/**
 * 掛監聽。刻意用 addEventListener 而不是覆寫 window.onerror：
 * 覆寫會吃掉其他套件（Next dev overlay、Sentry 類工具）已經掛上的 handler。
 */
export function ErrorReporter() {
  useEffect(() => {
    const onError = (event: ErrorEvent) => {
      try {
        /*
         * 資源載入失敗（img／script 的 error 事件）會冒泡到 window，
         * 但那是 404 圖片，不是 JS 例外，送上去只會污染錯誤表。
         * 真正的 JS 例外一定有 message（或 event.error）。
         */
        if (!event.message && !event.error) return;

        const error: unknown = event.error;
        let stack: string | null = null;
        if (error instanceof Error) {
          stack = error.stack ?? null;
        } else if (event.filename) {
          stack = `${event.filename}:${event.lineno}:${event.colno}`;
        }

        const message =
          event.message ||
          (error instanceof Error ? error.message : "") ||
          "Uncaught error";

        reportClientError({ source: "client", message, stack });
      } catch {
        /* 監聽器本身也不可以拋錯 */
      }
    };

    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      try {
        const { message, stack } = describeReason(event.reason);
        reportClientError({ source: "client", message, stack });
      } catch {
        /* 同上 */
      }
    };

    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onUnhandledRejection);

    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
    };
  }, []);

  /* SSR 與 CSR 都不渲染任何東西：不佔位、不影響版面 */
  return null;
}

export default ErrorReporter;
