"use client";

/**
 * src/components/coaches/CoachAvatarGroup.tsx — /coaches 標題下的頭像群懸停
 *
 * Owner：方硯（2026-12-18 站主需求 7）。對齊方案書 §6.2／§6.3(a)。
 *
 * 行為（與預覽 04／07 一致）：
 *  · 6 個 56px 圓形頭像、重疊 −14px（群寬 266px）；1–5 位畫幾位、0 位回 null。
 *  · 頭像內容（12-18 調整）：有 avatarUrl → 教練頭像照片（<img> 圓形裁切）；
 *    無 avatarUrl 或圖片 onError（storage 檔失效）→ 即時回退姓氏首字圓（6 組 token 漸層）。
 *    只用 avatar_path（回退 photo_path 見方案書 §10.2-1：3:4 卡片相裁圓易裁走頭）。
 *  · 懸停／鍵盤聚焦：自己 translateY(-12px) scale(1.22)＋2px 紅外圈；
 *    左右鄰居 is-prev／is-next 向外讓開（CSS 負責位移）；下方浮層（名字／專長／簡介／CTA）。
 *  · 浮層水平夾邊：夾在 [16 + w/2, innerWidth − 16 − w/2]，差額寫入 CSS 變數 --shift。
 *  · 點擊＝錨點跳下方第 N 張卡片（href="#coach-N"，不 preventDefault；卡片有 scroll-mt）。
 *  · pointerleave 延遲 120ms（讓游標可以移進浮層，浮層 ::before 有 14px hover 橋）。
 */

import { useCallback, useEffect, useRef, useState } from "react";

export interface CoachPeek {
  /** 1..6，對應 #coach-N（由 /coaches/page.tsx 用 index + 1 產生） */
  id: number;
  name: string;
  specialty: string | null;
  bio: string | null;
  /** 由 page.tsx 用 publicAssetUrl(c.avatar_path) 算好；null＝用姓氏首字 */
  avatarUrl: string | null;
}

/** 最多顯示 6 個（設計寬 266px，390 寬可用 350px） */
const MAX_AVATARS = 6;
/** pointerleave 延遲：讓游標可以由頭像移入浮層 */
const CLOSE_DELAY_MS = 120;
/** 浮層固定寬（與 coach-avatars.css 的 .coach-pop 一致；offsetWidth 讀不到時的後備） */
const POP_FALLBACK_WIDTH = 264;

export function CoachAvatarGroup({ coaches }: { coaches: CoachPeek[] }) {
  const [active, setActive] = useState<number | null>(null);
  const [broken, setBroken] = useState<Record<number, boolean>>({});
  const itemRefs = useRef<Array<HTMLDivElement | null>>([]);
  const leaveTimer = useRef<number | null>(null);
  const blurTimer = useRef<number | null>(null);

  const items = coaches.slice(0, MAX_AVATARS);

  const clearLeave = useCallback(() => {
    if (leaveTimer.current !== null) {
      window.clearTimeout(leaveTimer.current);
      leaveTimer.current = null;
    }
  }, []);

  /** 浮層水平夾邊：以頭像中心為基準，左右各留 ≥16px */
  const positionPop = useCallback((idx: number) => {
    const item = itemRefs.current[idx];
    if (!item) return;
    const pop = item.querySelector<HTMLElement>(".coach-pop");
    const circle = item.querySelector<HTMLElement>(".coach-circle");
    if (!pop || !circle) return;
    const rect = circle.getBoundingClientRect();
    const center = rect.left + rect.width / 2;
    const half = (pop.offsetWidth || POP_FALLBACK_WIDTH) / 2;
    const min = 16 + half;
    const max = Math.max(min, window.innerWidth - 16 - half);
    const clamped = Math.min(Math.max(center, min), max);
    pop.style.setProperty("--shift", `${(clamped - center).toFixed(1)}px`);
  }, []);

  // 浮層顯示期間：resize／scroll（捕獲、passive）都要重算夾邊
  useEffect(() => {
    if (active === null) return;
    positionPop(active);
    const reposition = () => positionPop(active);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, { passive: true, capture: true });
    return () => {
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [active, positionPop]);

  // 卸載時清掉延遲計時器
  useEffect(
    () => () => {
      if (leaveTimer.current !== null) window.clearTimeout(leaveTimer.current);
      if (blurTimer.current !== null) window.clearTimeout(blurTimer.current);
    },
    []
  );

  function handleEnter(idx: number) {
    clearLeave();
    setActive(idx);
  }

  function handleLeave(idx: number, item: HTMLDivElement) {
    clearLeave();
    leaveTimer.current = window.setTimeout(() => {
      leaveTimer.current = null;
      if (item.contains(document.activeElement)) return;
      setActive((cur) => (cur === idx ? null : cur));
    }, CLOSE_DELAY_MS);
  }

  function handleFocus(idx: number) {
    clearLeave();
    setActive(idx);
  }

  function handleBlur(idx: number, item: HTMLDivElement) {
    if (blurTimer.current !== null) window.clearTimeout(blurTimer.current);
    blurTimer.current = window.setTimeout(() => {
      blurTimer.current = null;
      if (item.contains(document.activeElement)) return;
      setActive((cur) => (cur === idx ? null : cur));
    }, 0);
  }

  // 0 位：什麼都不渲染（頁面的 empty_state 照舊）
  if (items.length === 0) return null;

  return (
    <div className="coach-stack" role="group" aria-label="教練團隊頭像">
      {items.map((c, idx) => {
        const isActive = active === idx;
        const isPrev = active !== null && idx === active - 1;
        const isNext = active !== null && idx === active + 1;
        const initial = c.name.trim().charAt(0) || "?";
        const showPhoto = Boolean(c.avatarUrl) && !broken[c.id];
        const label = `${c.name}${c.specialty ? `，${c.specialty}` : ""}，查看教練介紹`;
        return (
          <div
            key={c.id}
            ref={(el) => {
              itemRefs.current[idx] = el;
            }}
            className={`coach-item${isActive ? " is-active" : ""}${
              isPrev ? " is-prev" : ""
            }${isNext ? " is-next" : ""}`}
            data-active={isActive ? "" : undefined}
            onPointerEnter={() => handleEnter(idx)}
            onPointerLeave={(e) => handleLeave(idx, e.currentTarget)}
          >
            <a
              className="coach-link"
              href={`#coach-${c.id}`}
              aria-label={label}
              aria-describedby={`coach-peek-${c.id}`}
              aria-expanded={isActive}
              onFocus={() => handleFocus(idx)}
              onBlur={() => {
                const item = itemRefs.current[idx];
                if (item) handleBlur(idx, item);
              }}
            >
              {showPhoto ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={c.avatarUrl as string}
                  alt={c.name}
                  width={112}
                  height={112}
                  loading="lazy"
                  decoding="async"
                  draggable={false}
                  className="coach-circle coach-photo"
                  onError={() =>
                    setBroken((prev) => ({ ...prev, [c.id]: true }))
                  }
                />
              ) : (
                <span
                  className={`coach-circle coach-initial c${(idx % 6) + 1}`}
                  aria-hidden="true"
                >
                  {initial}
                </span>
              )}
            </a>
            <div className="coach-pop" id={`coach-peek-${c.id}`} role="tooltip">
              <p className="coach-pop-name">{c.name}</p>
              {c.specialty && <p className="coach-pop-spec">{c.specialty}</p>}
              <p className="coach-pop-bio">
                {c.bio?.trim() || "教練簡介即將更新。"}
              </p>
              <span className="coach-pop-cta">前往教練介紹 →</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
