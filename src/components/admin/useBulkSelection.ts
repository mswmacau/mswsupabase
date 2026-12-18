"use client";

/**
 * src/components/admin/useBulkSelection.ts — 待審核中心「批量審核」共用選取 hook
 *
 * 規格：docs/plan-20261218-bulk-review-extend.md §4.0-1
 * 供跑步／簽到／兌換三個分頁共用（HYROX 兩頁維持自身內聯實作，不動）。
 *
 * 行為（與 HYROX 兩頁一致）：
 *  - toggle：pending 時 no-op；取消已選清 hint；新增時已達上限 → 只設 hint 不加入
 *  - toggleAll：pending 時 no-op；已全選 → 移除全部可選 id；否則只選前 N 筆（超過上限時給 hint）
 *  - retainOnly：批量完成後只保留指定 id（失敗列）
 *  - pruneTo：名單刷新後剔除已不存在／非待審的 id（無差異時回傳同一個 Set，避免多餘渲染）
 *
 * 不可變式：上限一律用 `REVIEW_BULK_MAX_IDS`，不寫死數字。
 */

import { useCallback, useState } from "react";
import { REVIEW_BULK_MAX_IDS } from "@/lib/review/bulk-types";

export type BulkSelection = {
  selected: Set<string>;
  /** selectableIds 非空且全部已選 */
  allSelected: boolean;
  /** 至少一個可選 id 已選（indeterminate = someSelected && !allSelected） */
  someSelected: boolean;
  /** 上限提示（role="status"，amber） */
  hint: string | null;
  toggle: (id: string) => void;
  toggleAll: () => void;
  clear: () => void;
  /** 批量完成後只保留指定 id */
  retainOnly: (ids: string[]) => void;
  /** 名單刷新後剔除已不存在／非待審的 id */
  pruneTo: (validIds: string[]) => void;
};

export function useBulkSelection(
  selectableIds: string[],
  pending: boolean
): BulkSelection {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [hint, setHint] = useState<string | null>(null);

  const allSelected =
    selectableIds.length > 0 &&
    selectableIds.every((id) => selected.has(id));
  const someSelected = selectableIds.some((id) => selected.has(id));

  const toggle = (id: string) => {
    if (pending) return;
    if (selected.has(id)) {
      const next = new Set(selected);
      next.delete(id);
      setSelected(next);
      setHint(null);
      return;
    }
    if (selected.size >= REVIEW_BULK_MAX_IDS) {
      setHint("一次最多審核 50 筆，請分批處理。");
      return;
    }
    const next = new Set(selected);
    next.add(id);
    setSelected(next);
    setHint(null);
  };

  const toggleAll = () => {
    if (pending) return;
    if (allSelected) {
      const next = new Set(selected);
      for (const id of selectableIds) next.delete(id);
      setSelected(next);
      setHint(null);
      return;
    }
    setSelected(new Set(selectableIds.slice(0, REVIEW_BULK_MAX_IDS)));
    setHint(
      selectableIds.length > REVIEW_BULK_MAX_IDS
        ? "全選已達單次上限 50 筆，其餘請分批處理。"
        : null
    );
  };

  const clear = useCallback(() => {
    setSelected(new Set());
    setHint(null);
  }, []);

  const retainOnly = useCallback((ids: string[]) => {
    const keep = new Set(ids);
    setSelected((prev) => {
      const next = new Set<string>();
      for (const id of prev) {
        if (keep.has(id)) next.add(id);
      }
      return next;
    });
    setHint(null);
  }, []);

  const pruneTo = useCallback((validIds: string[]) => {
    const valid = new Set(validIds);
    setSelected((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, []);

  return {
    selected,
    allSelected,
    someSelected,
    hint,
    toggle,
    toggleAll,
    clear,
    retainOnly,
    pruneTo,
  };
}
