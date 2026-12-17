"use client";

/**
 * src/components/hyrox/AlbumEmbed.tsx — HYROX 相片回顧：拍立享相簿嵌入（2026-12-17）
 *
 * 站主指示：按已確認的 HTML 預覽版（MSW-1216相簿嵌入-預覽.html）開工。
 *   · iframe 高度跟隨視窗：clamp(420px, 100dvh − 288px, 820px)
 *     （100dvh − 288px = 扣掉固定頁頭、區塊標題、間距、工具列、底部固定列）
 *   · 工具列：「全螢幕觀看」＋「在新視窗開啟相簿」
 *   · 全螢幕走 Fullscreen API；不支援／被拒（例如 iPhone Safari）時退回
 *     fixed 全屏覆蓋層（body.alb-expanded），右上角有「✕ 退出全螢幕」
 *
 * 相簿本身是跨域 iframe（live.pailixiang.com），CSP 由 next.config.ts 的
 * frame-src 只放行這一個來源；本元件不嘗試讀取 iframe 內部（跨域也讀不到）。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, Maximize2 } from "lucide-react";

/** 與預覽版逐字一致的樣式（.alb-shell / .alb-embed / .alb-fs-exit） */
const CSS = `
.alb-shell{position:relative;border:1px solid var(--line-fine,#262626);background:#000;overflow:hidden}
.alb-embed{display:block;width:100%;border:0;height:clamp(420px, calc(100dvh - 288px), 820px)}
.alb-shell:fullscreen{width:100vw;height:100vh;border:0}
.alb-shell:fullscreen .alb-embed{height:100%}
.alb-fs-exit{display:none;position:absolute;top:12px;right:12px;z-index:5;padding:7px 11px;font-size:12px;font-weight:600;line-height:1;color:#fff;background:rgba(0,0,0,.66);border:1px solid rgba(255,255,255,.28);border-radius:4px;cursor:pointer}
body.alb-expanded{overflow:hidden}
body.alb-expanded .alb-shell{position:fixed;inset:0;z-index:9000;height:100dvh;border:0}
body.alb-expanded .alb-shell .alb-embed{height:100%}
.alb-shell:fullscreen .alb-fs-exit, body.alb-expanded .alb-fs-exit{display:inline-flex;align-items:center}
`;

export function AlbumEmbed({
  url,
  title,
  linkLabel,
}: {
  /** 相簿網址（已由後端／後台驗證為 http(s)） */
  url: string;
  /** iframe 的 title（無障礙文字） */
  title: string;
  /** 外部連結按鈕文字；空值用預設「在新視窗開啟相簿」 */
  linkLabel?: string | null;
}) {
  const shellRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(false);

  const sync = useCallback(() => {
    const el = shellRef.current;
    setActive(
      Boolean(el && document.fullscreenElement === el) ||
        document.body.classList.contains("alb-expanded")
    );
  }, []);

  useEffect(() => {
    document.addEventListener("fullscreenchange", sync);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      // 離開頁面時把回退覆蓋層的 body class 清掉，避免別頁鎖住捲動
      document.body.classList.remove("alb-expanded");
    };
  }, [sync]);

  const enter = useCallback(async () => {
    const el = shellRef.current;
    if (!el) return;
    try {
      if (typeof el.requestFullscreen === "function") {
        await el.requestFullscreen();
        sync();
        return;
      }
    } catch {
      // 不支援或被拒（例如 iPhone Safari）→ 走 fixed 覆蓋層
    }
    document.body.classList.add("alb-expanded");
    sync();
  }, [sync]);

  const exit = useCallback(() => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    document.body.classList.remove("alb-expanded");
    sync();
  }, [sync]);

  const label =
    linkLabel && linkLabel.trim() ? linkLabel.trim() : "在新視窗開啟相簿";

  return (
    <>
      <style>{CSS}</style>

      <div className="alb-shell mt-6" ref={shellRef}>
        <iframe
          className="alb-embed"
          src={url}
          title={title}
          loading="lazy"
          allow="fullscreen; autoplay; picture-in-picture"
          allowFullScreen
        />
        <button type="button" className="alb-fs-exit" onClick={exit}>
          ✕ 退出全螢幕
        </button>
      </div>

      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
        <p className="text-xs leading-snug text-white/50">
          點相簿內相片可放大；高度隨螢幕自動調整。
        </p>
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
          <button
            type="button"
            onClick={() => {
              if (active) exit();
              else void enter();
            }}
            aria-pressed={active}
            className="btn-base btn-vital btn-slab min-h-11 justify-center px-3 text-[13px] sm:px-5 sm:text-sm"
          >
            <Maximize2 size={16} aria-hidden />{" "}
            {active ? "退出全螢幕" : "全螢幕觀看"}
          </button>
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-base btn-ghost btn-slab min-h-11 justify-center px-3 text-[13px] sm:px-5 sm:text-sm"
          >
            <ExternalLink size={16} aria-hidden /> {label}
          </a>
        </div>
      </div>
    </>
  );
}
