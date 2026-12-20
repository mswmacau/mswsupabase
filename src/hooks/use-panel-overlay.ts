"use client";

import { useEffect, useRef, type RefObject } from "react";

/**
 * 覆蓋層（抽屜／詳情面板）的無障礙行為（Esc 關閉 / Tab 鎖在面板內 / 鎖背景捲動 / 還原焦點）。
 *
 * 為什麼不直接 import `src/app/admin/members/useOverlay.ts`：
 *   那是後台模組，前台頁面 import 它會把 admin 的模組圖拉進公開 bundle。
 *   這裡只留前台真正需要的四件事，行為與後台版本一致。
 */

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

export interface UsePanelOverlayOptions {
  /** 是否在關閉時將焦點還原至開啟前的元素（預設 true） */
  restoreFocusOnClose?: boolean;
  /** 動態判斷關閉時是否還原焦點（優先於 restoreFocusOnClose） */
  shouldRestoreFocus?: () => boolean;
}

export function usePanelOverlay(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  onClose: () => void,
  options?: UsePanelOverlayOptions
) {
  const closeRef = useRef(onClose);
  const optionsRef = useRef(options);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  useEffect(() => {
    if (!open) return;

    const container = containerRef.current;
    // 觸發來源通常是開啟按鈕或日曆 pill：關閉後把焦點還回去，
    // 否則鍵盤使用者會掉到頁面最前面。
    const previousActive =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function focusables(): HTMLElement[] {
      if (!container) return [];
      return Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      ).filter((el) => el.getClientRects().length > 0);
    }

    const initial =
      container?.querySelector<HTMLElement>("[data-autofocus]") ??
      focusables()[0] ??
      container;
    initial?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab" || !container) return;

      const items = focusables();
      if (items.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }

      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const outside = !(active instanceof Node) || !container.contains(active);

      if (!event.shiftKey && (active === last || outside)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && (active === first || outside)) {
        event.preventDefault();
        last.focus();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      const shouldRestore = optionsRef.current?.shouldRestoreFocus
        ? optionsRef.current.shouldRestoreFocus()
        : (optionsRef.current?.restoreFocusOnClose ?? true);
      if (shouldRestore) {
        previousActive?.focus();
      }
    };
  }, [open, containerRef]);
}
