"use client";

/**
 * src/components/admin/ImageLightbox.tsx — 後台共用看圖輔助（Lightbox）
 *
 * 重用 `AdminModal`（role="dialog"／aria-modal／useOverlay 焦點鎖＋Esc 關閉＋
 * 關閉後還原焦點），在其上補：
 *   · 上一張／下一張按鈕（循環切換；只有 1 張時不渲染）
 *   · 鍵盤 ←／→ 循環切換（Alt/Ctrl/Meta 修飾鍵與已 preventDefault 者不攔；
 *     Esc 由 useOverlay 在 document 層 stopPropagation，兩者不衝突）
 *   · 張數計數「第 X / N 張」（aria-live="polite"）
 *   · 「另開原圖」與「關閉」
 *
 * 純受控元件：items／index 由呼叫端持有，切換只回呼 onIndexChange。
 * 付款審核與完賽成績審核各自以「該分區有截圖的列」建序列，互不混入。
 */

import { useEffect } from "react";
import { ArrowLeft, ArrowRight, ExternalLink } from "lucide-react";
import { AdminModal } from "@/components/admin/ui";

export type LightboxItem = { url: string; label: string; alt?: string };

export function ImageLightbox({
  items,
  index,
  onIndexChange,
  onClose,
}: {
  items: LightboxItem[];
  index: number;
  onIndexChange: (next: number) => void;
  onClose: () => void;
}) {
  const count = items.length;

  useEffect(() => {
    if (count <= 1) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) {
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        onIndexChange((index - 1 + count) % count);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        onIndexChange((index + 1) % count);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [count, index, onIndexChange]);

  const current = items[index];
  if (!current) return null;

  return (
    <AdminModal
      title={current.label}
      onClose={onClose}
      width="max-w-3xl"
      footer={
        <>
          <span
            aria-live="polite"
            className="mr-auto self-center text-xs text-white/60"
          >
            第 {index + 1} / {count} 張
          </span>
          {count > 1 && (
            <>
              <button
                type="button"
                onClick={() => onIndexChange((index - 1 + count) % count)}
                aria-label="上一張"
                className="btn-base btn-ghost min-h-11"
              >
                <ArrowLeft size={15} aria-hidden /> 上一張
              </button>
              <button
                type="button"
                onClick={() => onIndexChange((index + 1) % count)}
                aria-label="下一張"
                className="btn-base btn-ghost min-h-11"
              >
                下一張 <ArrowRight size={15} aria-hidden />
              </button>
            </>
          )}
          <a
            href={current.url}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-base btn-ghost min-h-11"
          >
            <ExternalLink size={15} aria-hidden /> 另開原圖
          </a>
          <button
            type="button"
            onClick={onClose}
            className="btn-base btn-cobalt min-h-11"
          >
            關閉
          </button>
        </>
      }
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        key={current.url}
        src={current.url}
        alt={current.alt ?? current.label}
        className="max-h-[70vh] w-full bg-white object-contain"
      />
    </AdminModal>
  );
}
