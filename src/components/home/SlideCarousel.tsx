"use client";

/**
 * src/components/home/SlideCarousel.tsx — 首頁圖片輪播（client）
 *
 * 由 src/app/page.tsx（server component）取 getActiveSlides() 後傳入，
 * 資料來源是 public.home_slides（supabase/migration-home-slides.sql）。
 * 圖片網址一律走 publicAssetUrl()（src/lib/assets.ts:22），不自己拼 supabase 網址。
 *
 * 行為：
 *   · 自動播放 6 秒；hover / 焦點 / 觸控期間暫停
 *   · prefers-reduced-motion: reduce → 不自動播、也不做位移轉場
 *   · 左右箭頭（僅 ≥768px）、圓點指示、手機左右滑動、鍵盤 ←/→
 *   · 張數 > 6 時圓點只顯示 6 個並附「N / 16」計數，圓點列永遠單行
 *   · 有 link_url 的整張可點（next/link），沒有的不可點
 *   · slides 為空 → 整個元件回 null（不留空白區塊）
 *
 * 圖片優化：next/image + fill + object-cover（不變形）；第一張 priority、其餘預設 lazy。
 * 遠端網域已在 next.config.ts 的 remotePatterns 精確放行（只放行本專案 supabase
 * 的 /storage/v1/object/public/**），所以不要換成 <img> 以外的手寫網址。
 *
 * 手機取景（<768px）：見 slideFit() 說明，照片與標題卡要分開處理。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { publicAssetUrl } from "@/lib/assets";
import type { HomeSlide } from "@/lib/home-slides";
import { usePrefersReducedMotion } from "@/components/fx/home/usePrefersReducedMotion";

/** 自動播放間隔 */
const AUTO_MS = 6000;
/** 觸控滑動最小位移（px），太小會誤判成點擊 */
const SWIPE_MIN = 40;
/** 圓點最多顯示幾個（超過就改用「窗口 + N / 總數」） */
const MAX_DOTS = 6;
/** 當前圓點在窗口中的位置偏移（左側留 2 個、右側留 3 個） */
const DOT_WINDOW_OFFSET = 2;

/**
 * 手機（<768px）取景方式。
 *
 * 背景：`home_slides` 沒有 fit 欄位，但目前的素材分成兩類，需要的處理相反：
 *   · real-*  實拍照片，檔案本身把照片壓在中間一條橫帶、上下補同張圖的模糊鏡像。
 *             用 object-cover 在窄視窗會把整條模糊帶都顯示出來（手機近半個畫面是糊的），
 *             所以要在手機把圖放大到只剩中間那條帶（下方 MOBILE_PHOTO_CLASS）。
 *   · slide-* 設計好的 16:9 標題卡（編號 + 中英標題），一放大就會切掉文字，
 *             所以手機改用 object-contain 完整顯示。
 *   · 其他     未來從後台上傳的新圖，沒有上述特徵 → 維持一般 object-cover。
 *
 * 這是「用檔名前綴判斷」的權宜做法，僅為現有素材而設。正解是把那 4 張照片
 * 先裁掉燒進去的模糊帶再上傳（或日後在 home_slides 加 fit 欄位），
 * 屆時這裡可以整段刪掉、回到單一 object-cover。
 */
type SlideFit = "photo" | "card" | "plain";

function slideFit(path: string): SlideFit {
  if (path.includes("/real-")) return "photo";
  if (path.includes("/slide-")) return "card";
  return "plain";
}

/**
 * 手機照片放大倍率：來源圖 1600×900，銳利帶高度約 460px（y 21%–72%），
 * 900 / 460 ≈ 1.96 剛好把上下模糊帶推出可視範圍。
 * translateY(16px) 用來把銳利帶中心（46.7%）對齊容器中心。
 */
const MOBILE_PHOTO_CLASS =
  "max-md:[transform:scale(1.96)_translateY(16px)]";

const IMAGE_CLASS: Record<SlideFit, string> = {
  photo: `object-cover ${MOBILE_PHOTO_CLASS}`,
  card: "object-cover max-md:object-contain",
  plain: "object-cover",
};

/**
 * 有手機版圖（`path_mobile_path`）時，同一個 `<img>` 會依斷點顯示兩張不同的圖：
 *   <768px  → 手機版 4:3（管理員裁好的正片）
 *   ≥768px  → 桌面版 16:9（由瀏覽器回退到 img 的 src）
 *
 * 所以不能直接沿用 IMAGE_CLASS：
 *   · `photo` 的 `max-md:scale(1.96)` 是為了把**桌面圖**上下燒進去的模糊帶推出畫面；
 *     手機版已經是正片，再放大 1.96 倍只會把畫面裁到剩中間約 1/3（人臉常被切掉）。
 *   · `card` 的 `max-md:object-contain` 是為了不切掉設計稿的文字，這條要保留。
 * ≥768 一律 object-cover，與改動前的桌面行為逐字相同。
 */
const IMAGE_CLASS_WITH_MOBILE: Record<SlideFit, string> = {
  photo: "object-cover",
  card: "object-contain md:object-cover",
  plain: "object-cover",
};

/**
 * 輪播變體：
 *  · `home`（預設）＝首頁主視覺下方，固定高度（176/210/240），行為與改動前逐字相同。
 *  · `hyrox`＝HYROX 頁頂部，改用比例框（手機 4:3、桌面 16:9），
 *    因為 HYROX 頁的輪播是「相片主角」，固定高度在寬螢幕會把圖壓扁。
 *
 * 兩者共用同一支元件與同一組操作（圓點、箭頭、滑動、鍵盤、自動播放），
 * 只有「外框比例」與「圖片取景」不同；`home` 的兩組 class 完全不動，
 * 避免為了 HYROX 改壞已上線的首頁。
 */
export type SlideCarouselVariant = "home" | "hyrox";

export function SlideCarousel({
  slides,
  variant = "home",
}: {
  slides: HomeSlide[];
  variant?: SlideCarouselVariant;
}) {
  // 先把「組不出公開網址」的列濾掉（例如 env 未設定），避免渲染空圖
  const items = useMemo(
    () =>
      slides
        .map((slide) => ({
          slide,
          url: publicAssetUrl(slide.path),
          // 需求 2：手機版（4:3）。欄位不存在或該張沒填 → null，
          // 下面的 <picture> 就不渲染 <source>，完全回到桌面版這張圖。
          mobileUrl: publicAssetUrl(slide.path_mobile_path),
        }))
        .filter(
          (x): x is { slide: HomeSlide; url: string; mobileUrl: string | null } =>
            Boolean(x.url)
        ),
    [slides]
  );

  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false);
  const touchStartX = useRef<number | null>(null);
  const reduced = usePrefersReducedMotion();

  const count = items.length;

  useEffect(() => {
    // paused（hover／焦點／觸控）、reduced-motion、只有一張 → 都不起 timer
    if (paused || reduced || count <= 1) return;
    const id = window.setInterval(() => {
      setActive((prev) => (prev + 1) % count);
    }, AUTO_MS);
    // cleanup 一定會清掉，元件卸載後不會有殘留 timer
    return () => window.clearInterval(id);
  }, [paused, reduced, count]);

  // 空資料：整個元件不渲染（所有 hook 已呼叫完，順序穩定）
  if (count === 0) return null;

  // 資料變動後舊的 active 可能超界，取餘數就地收斂
  const current = active % count;

  const go = (next: number) => setActive(((next % count) + count) % count);
  const prev = () => go(current - 1);
  const next = () => go(current + 1);

  const transitionClass = reduced
    ? ""
    : "transition-transform duration-500 ease-out";

  const isHyrox = variant === "hyrox";

  /** B-17（2026-12-03 站主拍板 21:9）：HYROX 桌面容器統一改為 21:9，與後台雙框裁切器（1680×720）完全對齊 */
  const frameClass = isHyrox
    ? "relative aspect-[4/3] w-full md:aspect-[21/9]"
    /*
     * ISSUE-28（2026-12-03，站主選 A）：桌面原本固定 240px 高，
     * 1158px 寬只顯示 16:9 圖片的中間 37%，人臉常被切。
     * 改成 21:9 容器（1158×496）：同樣寬度多看到 2 倍高度，
     * 也與後台裁切框（21:9）一致。手機維持原本固定高度。
     */
    : "relative h-[176px] w-full sm:h-[210px] md:aspect-[21/9] md:h-auto";

  /**
   * HYROX 頁一律 object-cover + 居中：照片就是要填滿，
   * 不用 home 那套依檔名放大的權宜做法（那套是為首頁現有素材而設）。
   * 有手機版圖時由 <picture> 換圖，比例已對齊 4:3，所以不會裁到主體。
   */
  const hyroxImageClass = "object-cover object-center";

  // 圓點窗口：張數超過 MAX_DOTS 時只顯示當前位置附近的 6 個，
  // 起點夾在 [0, count - MAX_DOTS]，current 一定落在窗口內，且往後翻時不會來回跳。
  const dotStart =
    count > MAX_DOTS
      ? Math.min(Math.max(current - DOT_WINDOW_OFFSET, 0), count - MAX_DOTS)
      : 0;
  const dotIndexes =
    count > MAX_DOTS
      ? Array.from({ length: MAX_DOTS }, (_, k) => dotStart + k)
      : Array.from({ length: count }, (_, i) => i);

  function onKeyDown(e: React.KeyboardEvent<HTMLElement>) {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      prev();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      next();
    }
  }

  function onTouchEnd(e: React.TouchEvent<HTMLDivElement>) {
    const startX = touchStartX.current;
    touchStartX.current = null;
    setPaused(false);
    if (startX === null) return;
    const endX = e.changedTouches[0]?.clientX ?? startX;
    const delta = endX - startX;
    if (Math.abs(delta) < SWIPE_MIN) return;
    if (delta > 0) prev();
    else next();
  }

  return (
    <section
      className={
        isHyrox
          ? "container-msw min-w-0 pb-6 md:pb-8"
          : "container-msw min-w-0 pt-6 md:pt-8"
      }
      role="region"
      aria-roledescription="carousel"
      aria-label={isHyrox ? "HYROX 形象輪播" : "首頁形象輪播"}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="relative min-w-0 overflow-hidden rounded-2xl border border-ink-line bg-ink-soft">
        {/* 圖高：手機 240→176、桌面 360→260。
            輪播站在 h1 之前，原本手機吃掉 312px、桌面吃掉 448px，
            直接把主 CTA 推到首屏之外（桌面 y≈935）。收短之後
            首屏才容得下「這是什麼＋下一步做什麼」。 */}
        <div
          className={frameClass}
          onTouchStart={(e) => {
            setPaused(true);
            touchStartX.current = e.touches[0]?.clientX ?? null;
          }}
          onTouchEnd={onTouchEnd}
        >
          {/* aria-live 只在容器宣告一次，切換時讀屏會唸出當前張的說明 */}
          <div
            className={`flex h-full ${transitionClass}`}
            style={{ transform: `translateX(-${current * 100}%)` }}
            aria-live="polite"
            aria-atomic="true"
          >
            {items.map(({ slide, url, mobileUrl }, i) => {
              const isActive = i === current;
              const fit = slideFit(slide.path);
              /**
               * 有手機版就走 <picture>：`<source media>` 由瀏覽器自己挑，
               * 手機只會下載 4:3 那張，不會白下載桌面版（CSS 隱藏做不到這件事）。
               * 沒有手機版（欄位不存在／該張沒填）→ 維持原本的 next/image，
               * 連載入策略與 sizes 都完全不變。
               * 代價：手機版這條路不經 next/image 最佳化，用 eager/lazy 補回
               * LCP 與頻寬行為（首張 eager、其餘 lazy）。
               */
              const image = mobileUrl ? (
                <picture>
                  <source media="(max-width: 767px)" srcSet={mobileUrl} />
                  <img
                    src={url}
                    alt={slide.alt}
                    loading={i === 0 ? "eager" : "lazy"}
                    decoding="async"
                    /* class 見 IMAGE_CLASS_WITH_MOBILE 的說明：手機版不再套 1.96 放大，
                       卡片仍保留 object-contain 以免切掉文字。 */
                    className={`absolute inset-0 h-full w-full ${
                      isHyrox ? hyroxImageClass : IMAGE_CLASS_WITH_MOBILE[fit]
                    }`}
                  />
                </picture>
              ) : (
                <Image
                  src={url}
                  alt={slide.alt}
                  fill
                  sizes="(max-width: 768px) 100vw, 1200px"
                  priority={i === 0}
                  className={isHyrox ? hyroxImageClass : IMAGE_CLASS[fit]}
                />
              );

              return (
                <div
                  key={slide.id}
                  // overflow-hidden 不可省：手機把照片放大 1.96 倍後，圖片實際寬度會超出
                  // 這一格（348 → 682px），少了裁切就會溢出蓋住隔壁張、甚至壓到圓點列。
                  className="relative h-full w-full shrink-0 overflow-hidden"
                  role="group"
                  aria-roledescription="slide"
                  aria-label={`第 ${i + 1} 張，共 ${count} 張`}
                  aria-hidden={!isActive}
                >
                  {slide.link_url ? (
                    // 非當前張不可 Tab 到（避免鍵盤使用者掉進看不到的內容）
                    <Link
                      href={slide.link_url}
                      aria-label={slide.alt}
                      tabIndex={isActive ? 0 : -1}
                      className="relative block h-full w-full"
                    >
                      {image}
                    </Link>
                  ) : (
                    // 沒有連結就是一張純圖，不掛任何 click 行為
                    <div className="relative h-full w-full">{image}</div>
                  )}
                </div>
              );
            })}
          </div>

          {/* 左右箭頭：只有一張時不顯示；手機（<768px）隱藏，避免半透明按鈕壓在人物臉上，
              手機改用滑動手勢 + 圓點 */}
          {count > 1 && (
            <>
              <button
                type="button"
                onClick={prev}
                aria-label="上一張"
                className="clip-slab absolute left-2 top-1/2 hidden min-h-11 min-w-11 -translate-y-1/2 items-center justify-center border border-white/25 bg-black/45 text-white/90 backdrop-blur transition hover:bg-black/70 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white md:left-4 md:inline-flex"
              >
                <ChevronLeft size={20} />
              </button>
              <button
                type="button"
                onClick={next}
                aria-label="下一張"
                className="clip-slab absolute right-2 top-1/2 hidden min-h-11 min-w-11 -translate-y-1/2 items-center justify-center border border-white/25 bg-black/45 text-white/90 backdrop-blur transition hover:bg-black/70 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white md:right-4 md:inline-flex"
              >
                <ChevronRight size={20} />
              </button>
            </>
          )}
        </div>

        {/* 圓點指示：放在圖外，永遠單行不換行（flex-nowrap + overflow-hidden）。
            張數 > MAX_DOTS 時只顯示當前位置附近的 6 點，右側補「N / 總數」計數。 */}
        {count > 1 && (
          <div className="flex min-w-0 items-center justify-center gap-2 border-t border-white/10 px-3 py-0">
            <div className="flex min-w-0 flex-nowrap items-center gap-0 overflow-hidden">
              {dotIndexes.map((i) => {
                const isActive = i === current;
                return (
                  <button
                    key={items[i].slide.id}
                    type="button"
                    onClick={() => go(i)}
                    aria-label={`第 ${i + 1} 張`}
                    aria-current={isActive ? "true" : undefined}
                    // 44×44 可點區域（WCAG 2.5.8）：視覺仍是一個小點，
                    // 但整塊都能按到，且每格寬度固定、整排不會左右跳動。
                    className="group inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                  >
                    <span
                      className={`block h-1.5 rounded-full transition-all ${
                        isActive
                          ? "w-[18px] bg-vital-bright"
                          : "w-1.5 bg-white/35 group-hover:bg-white/60"
                      }`}
                    />
                  </button>
                );
              })}
            </div>
            {count > MAX_DOTS && (
              <span
                className="shrink-0 text-xs tabular-nums text-white/60"
                aria-hidden="true"
              >
                {current + 1} / {count}
              </span>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
