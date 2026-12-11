"use client";

import Link from "next/link";
import { useEffect } from "react";
import { RotateCw } from "lucide-react";
import { reportClientError } from "@/components/ErrorReporter";

/**
 * 根錯誤邊界（M-05，2026-12-11）。
 *
 * 這一頁只在「根 layout 自己拋錯」時接手——此時 app/error.tsx 也救不了，
 * 因為連 <html>／<body> 都沒有渲染出來。所以：
 *   · 必須自己輸出 <html> 與 <body>
 *   · 不能依賴 globals.css（layout 掛掉時樣式不一定載入），一律 inline style
 *   · 不能使用 next/link 以外的站內元件（Nav／Footer 都可能正是出錯來源）
 *
 * 文案與 app/error.tsx 同一口徑，只是拿掉品牌導覽。
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  /* 2026-12-11：只加記錄，UI 不動。
     走同一支 reportClientError，帶 Next 的 digest（root layout 掛掉時
     沒有 pathname 以外的上下文，digest 是對 server log 的唯一線索）。 */
  useEffect(() => {
    reportClientError({
      source: "boundary",
      message: error.message || "Global error",
      stack: error.stack,
      digest: error.digest,
    });
  }, [error]);

  return (
    <html lang="zh-Hant">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#0a0a0a",
          color: "#f5f5f5",
          fontFamily:
            "system-ui, -apple-system, 'Segoe UI', 'Noto Sans TC', sans-serif",
          padding: "24px",
        }}
      >
        <main style={{ maxWidth: 520 }}>
          <p
            style={{
              margin: 0,
              fontSize: 11,
              letterSpacing: "0.18em",
              textTransform: "uppercase",
              color: "#fbbf24",
              fontWeight: 700,
            }}
          >
            500 · MSW
          </p>
          <h1
            style={{
              margin: "12px 0 0",
              fontSize: 28,
              lineHeight: 1.2,
              fontWeight: 900,
            }}
          >
            這一頁暫時出錯
          </h1>
          <p
            style={{
              margin: "16px 0 0",
              fontSize: 14,
              lineHeight: 1.7,
              color: "rgba(245,245,245,0.72)",
            }}
          >
            系統遇到問題，頁面暫時顯示不到。你可以重試一次；如果仍然不行，
            請稍後再回來。你的報名與付款紀錄不受影響。
          </p>

          <div
            style={{
              marginTop: 28,
              display: "flex",
              flexWrap: "wrap",
              gap: 10,
            }}
          >
            <button
              type="button"
              onClick={() => reset()}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                minHeight: 44,
                padding: "0 18px",
                border: "1px solid #d4ff3f",
                background: "#d4ff3f",
                color: "#0a0a0a",
                fontWeight: 700,
                fontSize: 14,
                cursor: "pointer",
              }}
            >
              <RotateCw size={16} /> 重試一次
            </button>
            <Link
              href="/"
              style={{
                display: "inline-flex",
                alignItems: "center",
                minHeight: 44,
                padding: "0 18px",
                border: "1px solid rgba(255,255,255,0.25)",
                color: "#f5f5f5",
                fontWeight: 600,
                fontSize: 14,
                textDecoration: "none",
              }}
            >
              回到主頁
            </Link>
          </div>

          {error.digest ? (
            <p
              style={{
                marginTop: 28,
                fontFamily: "ui-monospace, monospace",
                fontSize: 11,
                color: "rgba(245,245,245,0.35)",
              }}
            >
              錯誤代號：{error.digest}
            </p>
          ) : null}
        </main>
      </body>
    </html>
  );
}
