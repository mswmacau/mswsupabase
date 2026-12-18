"use client";

/**
 * src/components/hyrox/ChipScroller.tsx — 完賽榜篩選容器（桌面格線／手機無捲軸橫滑）
 *
 * · 桌面（md+）：直接以整齊格線呈現（12 類別 3/4/6 欄；8 站 3/4 欄 → md 3/3/2、≥1024 4×2），
 *   完全免橫向捲軸（2026-12-18 QA P2-1：md 由 4 欄改 3 欄，「Burpee Broad Jumps」不再截字）。
 * · 手機（<768px）：保持單行觸控橫滑不擠爆首屏，掛 `.chip-rail` 隱藏原生捲軸並以邊緣淡出提示可滑動；
 *   mount 後自動將 `[aria-current="true"]` 捲入可視範圍，不支援 scroll-driven animations 的瀏覽器則由
 *   IntersectionObserver 接手左右淡出遮罩。
 */

import { useEffect, useRef, type ReactNode } from "react";

export function ChipScroller({
  children,
  label = "比賽類別",
  variant = "divisions",
}: {
  children: ReactNode;
  /** 群組的無障礙名稱（類別與 8 站單項榜各自獨立） */
  label?: string;
  /** divisions = 12 組別（md 3 欄 / lg 4 欄 / xl 6 欄）；stations = 8 站（md 3 欄 / lg 4 欄） */
  variant?: "divisions" | "stations";
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const box = ref.current;
    if (!box) return;

    const active = box.querySelector<HTMLElement>('[aria-current="true"]');
    if (active && box.scrollWidth > box.clientWidth + 2) {
      const b = box.getBoundingClientRect();
      const a = active.getBoundingClientRect();
      if (a.left < b.left || a.right > b.right) {
        box.scrollLeft += a.left - b.left - 24;
      }
    }

    // Fallback：舊瀏覽器不支援 CSS scroll-driven animation 時，用 IntersectionObserver 控制左右淡出
    if (typeof CSS !== "undefined" && CSS.supports("animation-timeline", "scroll()")) {
      return;
    }
    const first = box.firstElementChild;
    const last = box.lastElementChild;
    if (!first || !last || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, intersectionRatio } of entries) {
          if (target === first) box.classList.toggle("more-start", intersectionRatio < 1);
          if (target === last) box.classList.toggle("more-end", intersectionRatio < 1);
        }
      },
      { root: box, threshold: 1, rootMargin: "1px" }
    );
    observer.observe(first);
    observer.observe(last);
    return () => observer.disconnect();
  }, []);

  const gridCols =
    variant === "stations"
      ? "md:grid md:grid-cols-3 lg:grid-cols-4 md:gap-2.5 md:overflow-visible"
      : "md:grid md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 md:gap-2 md:overflow-visible";

  return (
    <div
      ref={ref}
      role="group"
      aria-label={label}
      className={`chip-rail flex gap-2 overflow-x-auto py-0.5 ${gridCols}`}
    >
      {children}
    </div>
  );
}
