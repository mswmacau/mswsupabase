"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { publicAssetUrl } from "@/lib/assets";
import type { HomeSlide } from "@/lib/home-slides";
import { usePrefersReducedMotion } from "@/components/fx/home/usePrefersReducedMotion";

const AUTO_MS = 6500;

/**
 * 首頁全幅電影感背景輪播（Direction E Cinema Hero Backdrop）
 *
 * 把後台 /admin/slides 上傳的實拍照片直接做成全幅 Hero 背景，配深色暗角漸層，
 * 讓標題、主按鈕與玻璃數據帶一屏內疊在電影感大圖之上；同時保留右下角輕量切換點與箭頭。
 */
export function CinemaHeroBackdrop({
  slides,
  fallbackDesktopUrl,
  fallbackMobileUrl,
}: {
  slides: HomeSlide[];
  fallbackDesktopUrl: string | null;
  fallbackMobileUrl: string | null;
}) {
  const items = useMemo(() => {
    const resolved = slides
      .map((s) => ({
        id: s.id,
        url: publicAssetUrl(s.path),
        mobileUrl: publicAssetUrl(s.path_mobile_path),
        alt: s.alt || "MSW 街健館實景",
      }))
      .filter((x): x is { id: string; url: string; mobileUrl: string | null; alt: string } =>
        Boolean(x.url)
      );

    if (resolved.length > 0) return resolved;
    if (fallbackDesktopUrl) {
      return [
        {
          id: "fallback-bg",
          url: fallbackDesktopUrl,
          mobileUrl: fallbackMobileUrl,
          alt: "MSW 街健館",
        },
      ];
    }
    return [];
  }, [slides, fallbackDesktopUrl, fallbackMobileUrl]);

  const [active, setActive] = useState(0);
  const reduced = usePrefersReducedMotion();
  const count = items.length;

  useEffect(() => {
    if (reduced || count <= 1) return;
    const id = window.setInterval(() => {
      setActive((prev) => (prev + 1) % count);
    }, AUTO_MS);
    return () => window.clearInterval(id);
  }, [reduced, count]);

  const current = count > 0 ? active % count : 0;

  return (
    <>
      {/* 1. 全幅電影感實景圖層 */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-[#0a0a0c]"
      >
        {items.map((item, idx) => {
          const isCurrent = idx === current;
          return (
            <div
              key={item.id}
              className={`absolute inset-0 transition-opacity duration-1000 ease-out ${
                isCurrent ? "opacity-100" : "opacity-0"
              }`}
            >
              <picture className="block h-full w-full">
                {item.mobileUrl && (
                  <source media="(max-width: 767px)" srcSet={item.mobileUrl} />
                )}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={item.url}
                  alt={item.alt}
                  decoding="async"
                  fetchPriority={idx === 0 ? "high" : "auto"}
                  className={`h-full w-full object-cover object-[58%_26%] contrast-[1.06] saturate-[0.9] transition-transform duration-[6500ms] ease-out ${
                    isCurrent && !reduced ? "scale-[1.05]" : "scale-100"
                  }`}
                />
              </picture>
            </div>
          );
        })}

        {/* Direction E 深色暗角電影感遮罩：確保白字與紅字在任何實拍照片上都有超高對比 */}
        <div
          className="absolute inset-0"
          style={{
            background:
              "linear-gradient(96deg, rgba(10,10,12,0.88) 0%, rgba(10,10,12,0.68) 48%, rgba(10,10,12,0.38) 100%)",
          }}
        />
        <div
          className="absolute inset-0"
          style={{
            background:
              "linear-gradient(180deg, rgba(10,10,12,0.62) 0%, rgba(10,10,12,0.36) 36%, rgba(10,10,12,0.84) 78%, #0a0a0c 100%)",
          }}
        />
      </div>

      {/* 2. 多張輪播時的輕量右上切換控制（44px 觸控熱區，不搶主視覺、不佔首屏高度） */}
      {count > 1 && (
        <div className="absolute right-4 top-16 z-20 flex items-center gap-1.5 md:right-8 md:top-24">
          <button
            type="button"
            aria-label="上一張背景相片"
            onClick={() => setActive((prev) => (prev - 1 + count) % count)}
            className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-md border border-white/15 bg-black/45 text-white/75 backdrop-blur-md transition hover:border-white/40 hover:bg-black/70 hover:text-white"
          >
            <ChevronLeft size={16} aria-hidden />
          </button>
          <div className="flex items-center rounded-md border border-white/10 bg-black/40 px-1 backdrop-blur-md">
            {items.slice(0, 6).map((item, idx) => (
              <button
                key={item.id}
                type="button"
                aria-label={`切換至第 ${idx + 1} 張背景相片`}
                aria-pressed={idx === current}
                onClick={() => setActive(idx)}
                className="group inline-flex min-h-11 min-w-[24px] cursor-pointer items-center justify-center"
              >
                <span
                  className={`block h-1.5 rounded-full transition-all ${
                    idx === current
                      ? "w-5 bg-vital-bright"
                      : "w-1.5 bg-white/35 group-hover:bg-white/65"
                  }`}
                />
              </button>
            ))}
          </div>
          <button
            type="button"
            aria-label="下一張背景相片"
            onClick={() => setActive((prev) => (prev + 1) % count)}
            className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-md border border-white/15 bg-black/45 text-white/75 backdrop-blur-md transition hover:border-white/40 hover:bg-black/70 hover:text-white"
          >
            <ChevronRight size={16} aria-hidden />
          </button>
        </div>
      )}
    </>
  );
}
