"use client";

/**
 * src/components/admin/BulkReviewBar.tsx — 待審核中心批量審核的 sticky 操作列
 *
 * 規格：docs/plan-20261218-bulk-review-extend.md §4.0-2
 * 外觀照抄 HYROX 已驗收樣式；唯一差異：390 手機兩顆按鈕並排兩欄
 * （grid-cols-2），比 HYROX 直排矮，避免遮住卡片。
 *
 * 只在呼叫端條件成立時渲染（有寫權限且 visibleSelectable.length > 0）。
 * 內部不另加任何 fixed 元素；z-20 低於所有 modal（z-[80]）。
 */

import { useEffect, useRef } from "react";
import { Check, X } from "lucide-react";

export type BulkReviewBarProps = {
  selectableCount: number;
  selectedCount: number;
  allSelected: boolean;
  someSelected: boolean;
  onToggleAll: () => void;
  /** 例：合計 12.5 km · 每公里 1 分 · 里程積分估算 +13 分 */
  summaryText?: string | null;
  /** 已含數字，例「批量核准（3）」 */
  primaryLabel: string;
  /** 例「批量駁回（3）」 */
  dangerLabel: string;
  onPrimary: () => void;
  onDanger: () => void;
  pending?: boolean;
  hint?: string | null;
};

export function BulkReviewBar({
  selectableCount,
  selectedCount,
  allSelected,
  someSelected,
  onToggleAll,
  summaryText,
  primaryLabel,
  dangerLabel,
  onPrimary,
  onDanger,
  pending = false,
  hint,
}: BulkReviewBarProps) {
  const selectAllRef = useRef<HTMLInputElement>(null);

  // 全選框的 indeterminate（部分選取）
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someSelected && !allSelected;
    }
  }, [someSelected, allSelected]);

  return (
    <div
      role="region"
      aria-label="批量審核操作列"
      className="sticky bottom-0 z-20 border border-[var(--line-fine)] bg-ink-soft/95 px-3 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] backdrop-blur sm:rounded-xl"
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <label className="flex min-h-11 items-center gap-2 text-xs text-white/75">
            <input
              ref={selectAllRef}
              type="checkbox"
              checked={allSelected}
              onChange={onToggleAll}
              disabled={pending}
              aria-label={`全選本頁待審（共 ${selectableCount} 筆）`}
              className="h-4 w-4 accent-[var(--color-vital)]"
            />
            全選（{selectableCount}）
          </label>
          <span className="text-xs text-white/70">
            已選 <strong className="text-white">{selectedCount}</strong> 筆
          </span>
          {summaryText && (
            <span className="text-xs text-white/60">{summaryText}</span>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-row">
          <button
            type="button"
            onClick={onPrimary}
            disabled={selectedCount === 0 || pending}
            className="btn-base btn-vital min-h-11 w-full px-4 text-sm sm:w-auto"
          >
            <Check size={15} /> {primaryLabel}
          </button>
          <button
            type="button"
            onClick={onDanger}
            disabled={selectedCount === 0 || pending}
            className="btn-base btn-ghost min-h-11 w-full px-4 text-sm text-red-300 sm:w-auto"
          >
            <X size={15} /> {dangerLabel}
          </button>
        </div>
      </div>
      {hint && (
        <p role="status" className="mt-1.5 text-[11px] text-amber-300">
          {hint}
        </p>
      )}
    </div>
  );
}
