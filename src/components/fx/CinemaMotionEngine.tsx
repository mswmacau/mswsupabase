"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * 全站公開頁 Direction E ＋ 肥坡工作台 v3 輕量動效引擎：
 *   · C06 頂部紅藍捲動進度軌（#msw-scroll-rail）
 *   · A01 桌面 3D 傾斜＋徑向高光反射（[data-fx="tilt"]）
 *   · 手機觸控捲動觸發 3D 金屬光掃（.is-scroll-sheen）
 *
 * 自動跳過 /admin 路徑，並完整尊重 prefers-reduced-motion。
 */
export function CinemaMotionEngine() {
  const pathname = usePathname();
  const isAdmin = pathname === "/admin" || pathname.startsWith("/admin/");

  useEffect(() => {
    if (isAdmin) return;
    if (typeof window === "undefined") return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;

    const finePointer = window.matchMedia(
      "(hover: hover) and (pointer: fine)"
    ).matches;

    /* ---- 1. C06 Scroll Progress Rail ---- */
    const rail = document.getElementById("msw-scroll-rail");
    let rafPending = false;

    const updateRail = () => {
      rafPending = false;
      if (!rail) return;
      const maxScroll = Math.max(
        1,
        document.documentElement.scrollHeight - window.innerHeight
      );
      const progress = clamp(window.scrollY / maxScroll, 0, 1);
      rail.style.setProperty("--scroll-progress", progress.toFixed(4));
    };

    const onScroll = () => {
      if (rafPending) return;
      rafPending = true;
      window.requestAnimationFrame(updateRail);
    };

    updateRail();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });

    /* ---- 2. A01 3D Tilt (Desktop) / Scroll Sheen (Mobile) ---- */
    const cards = Array.from(
      document.querySelectorAll<HTMLElement>('[data-fx="tilt"]')
    );
    const cleanups: Array<() => void> = [];
    let sheenObserver: IntersectionObserver | null = null;

    if (finePointer) {
      for (const el of cards) {
        const applyTilt = (clientX: number, clientY: number) => {
          const rect = el.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          const px = clamp((clientX - rect.left) / rect.width, 0, 1);
          const py = clamp((clientY - rect.top) / rect.height, 0, 1);
          const maxDeg = clamp(
            Number.parseFloat(el.dataset.tiltMax ?? "7") || 7,
            1,
            10
          );
          const ry = ((px - 0.5) * 2 * maxDeg).toFixed(2) + "deg";
          const rx = ((0.5 - py) * 2 * maxDeg).toFixed(2) + "deg";
          el.classList.add("is-tilting");
          el.style.setProperty("--rx", rx);
          el.style.setProperty("--ry", ry);
          el.style.setProperty("--gx", `${(px * 100).toFixed(1)}%`);
          el.style.setProperty("--gy", `${(py * 100).toFixed(1)}%`);
          el.style.setProperty("--glare-opacity", "1");
        };

        const resetTilt = () => {
          el.classList.remove("is-tilting");
          el.style.setProperty("--rx", "0deg");
          el.style.setProperty("--ry", "0deg");
          el.style.setProperty("--gx", "50%");
          el.style.setProperty("--gy", "50%");
          el.style.setProperty("--glare-opacity", "0");
        };

        const onMove = (e: PointerEvent) => {
          if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
          applyTilt(e.clientX, e.clientY);
        };

        el.addEventListener("pointermove", onMove);
        el.addEventListener("pointerleave", resetTilt);
        cleanups.push(() => {
          el.removeEventListener("pointermove", onMove);
          el.removeEventListener("pointerleave", resetTilt);
          resetTilt();
        });
      }
    } else if (cards.length > 0 && typeof IntersectionObserver !== "undefined") {
      sheenObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              entry.target.classList.add("is-scroll-sheen");
              sheenObserver?.unobserve(entry.target);
            }
          }
        },
        { rootMargin: "-10% 0px -10% 0px", threshold: 0.08 }
      );

      for (const el of cards) {
        if (!el.classList.contains("is-scroll-sheen")) {
          sheenObserver.observe(el);
        }
      }
    }

    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      for (const fn of cleanups) fn();
      sheenObserver?.disconnect();
    };
  }, [pathname, isAdmin]);

  if (isAdmin) return null;

  return (
    <div id="msw-scroll-rail" aria-hidden="true">
      <span className="msw-scroll-rail-fill" />
    </div>
  );
}
