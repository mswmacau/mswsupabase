"use client";

/**
 * src/components/hyrox/AlbumEmbed.tsx — HYROX 相片回顧：拍立享相簿嵌入（2026-12-17）
 *
 * 2026-12-17 站主實測後指示：
 *   ① 移除「全螢幕觀看」按鈕與全螢幕功能，只保留「在新視窗開啟相簿」
 *   ② 嵌入頁面要按原比例顯示：拍立享相簿是固定 1200px 寬的桌面版面
 *      （實測 document.scrollWidth = 1200，唔會跟 iframe 寬度縮），
 *      之前 iframe 只有 1158px 寬（容器扣 padding）就右邊裁了 42px。
 *      → 桌面 UA 一律以 1200px 做設計寬度，用 transform: scale(容器寬 / 1200)
 *        等比縮小，令整個版面完整顯示、唔會裁切。
 *      → 手機 UA（iPhone / Android）拍立享自家會出手機版面（100% 寬自適應），
 *        維持寬度 100%，唔縮放（否則會變成螞蟻字）。
 *
 * 高度：維持「跟隨視窗」clamp(420px, 100dvh − 288px, 820px)；
 *       縮放模式時 iframe 內部高度 = 目標高度 / 縮放比（縮完剛好等於目標高度）。
 *
 * 相簿本身是跨域 iframe（live.pailixiang.com），CSP 由 next.config.ts 的
 * frame-src 只放行這一個來源；本元件不嘗試讀取 iframe 內部（跨域也讀不到）。
 */

import { useEffect, useRef } from "react";
import { ExternalLink } from "lucide-react";

/** 拍立享相簿桌面版面的固定寬度（實測 scrollWidth = 1200px） */
const ALBUM_DESIGN_WIDTH = 1200;

/** 嵌入 iframe 只放行拍立享相簿（與 next.config.ts CSP frame-src 對齊） */
const ALLOWED_IFRAME_HOST = "live.pailixiang.com";

function parseSafeAlbumUrls(raw: string): {
  linkUrl: string | null;
  iframeUrl: string | null;
} {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:") return { linkUrl: null, iframeUrl: null };
    const safeHref = parsed.toString();
    const iframeUrl = parsed.hostname === ALLOWED_IFRAME_HOST ? safeHref : null;
    return { linkUrl: safeHref, iframeUrl };
  } catch {
    return { linkUrl: null, iframeUrl: null };
  }
}

/** 初始（未 hydrate）樣式；掛載後由 layout() 用 inline style 接管 */
const CSS = `
.alb-shell{position:relative;border:1px solid var(--line-fine,#262626);background:#000;overflow:hidden}
.alb-embed{display:block;width:100%;border:0;height:clamp(420px, calc(100dvh - 288px), 820px)}
`;

/** 手機 UA：拍立享有自己的手機版面，唔用 1200px 縮放 */
function isMobileUa(): boolean {
  return /Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(navigator.userAgent);
}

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
  const frameRef = useRef<HTMLIFrameElement>(null);

  /** 量容器寬度 → 桌面 UA 用 1200px 設計寬度等比縮放；手機 UA 維持 100% */
  useEffect(() => {
    const shell = shellRef.current;
    const frame = frameRef.current;
    if (!shell || !frame) return;

    const layout = () => {
      const outerH = Math.min(Math.max(420, window.innerHeight - 288), 820);

      if (isMobileUa()) {
        /* 手機：拍立享自家手機版面（100% 寬自適應） */
        frame.style.width = "100%";
        frame.style.height = `${outerH}px`;
        frame.style.transform = "";
        frame.style.transformOrigin = "";
        shell.style.height = "";
        return;
      }

      /* 桌面：以 1200px 版面寬度等比縮放至容器寬度 */
      const avail = shell.clientWidth;
      if (avail <= 0) return;
      const scale = Math.min(1, avail / ALBUM_DESIGN_WIDTH);
      frame.style.width = `${ALBUM_DESIGN_WIDTH}px`;
      frame.style.height = `${Math.round(outerH / scale)}px`;
      frame.style.transformOrigin = "0 0";
      frame.style.transform = `scale(${scale})`;
      shell.style.height = `${outerH}px`;
    };

    layout();
    window.addEventListener("resize", layout);
    const ro =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(layout) : null;
    ro?.observe(shell);
    return () => {
      window.removeEventListener("resize", layout);
      ro?.disconnect();
    };
  }, []);

  const { linkUrl, iframeUrl } = parseSafeAlbumUrls(url);
  if (!linkUrl) return null;

  const label =
    linkLabel && linkLabel.trim() ? linkLabel.trim() : "在新視窗開啟相簿";

  return (
    <>
      <style>{CSS}</style>

      {iframeUrl && (
        <div className="alb-shell mt-6" ref={shellRef}>
          <iframe
            ref={frameRef}
            className="alb-embed"
            src={iframeUrl}
            title={title}
            loading="lazy"
            sandbox="allow-scripts allow-same-origin allow-popups"
            allow="autoplay; picture-in-picture"
          />
        </div>
      )}

      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
        <p className="text-xs leading-snug text-white/50">
          點相簿內相片可放大；高度隨螢幕自動調整。
        </p>
        <a
          href={linkUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-base btn-ghost btn-slab min-h-11 w-full justify-center px-3 text-[13px] sm:w-auto sm:px-5 sm:text-sm"
        >
          <ExternalLink size={16} aria-hidden /> {label}
        </a>
      </div>
    </>
  );
}
