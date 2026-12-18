"use client";

/**
 * src/components/admin/BulkResultDialog.tsx — 批量審核逐筆結果彈窗（三分支）
 *
 * 規格：docs/plan-20261218-bulk-review-extend.md §4.0-3
 * 對齊 HYROX `PaymentBulkOutcomeModal` 的結構與樣式，供跑步／簽到／兌換三頁共用。
 *
 *  - allOk（succeeded === total）→ 標題 doneTitle、AdminNotice doneMessage
 *  - 部分成功 → 「批量審核結果：部分完成」＋ AdminNotice 四項計數
 *  - 其餘（succeeded === 0）→ 「批量審核結果：沒有項目被更新」＋ AdminError 四項計數
 *  - 非 allOk 時逐筆列非 ok 項目：ALREADY_REVIEWED＝amber「已處理，略過」；
 *    其餘（含 SESSION_NOT_HELD）＝red「失敗」。ALREADY_REVIEWED 附現值狀態中文。
 */

import type { ReactElement } from "react";
import { AdminError, AdminModal, AdminNotice } from "@/components/admin/ui";
import type { ReviewBulkItem } from "@/lib/review/bulk-types";

export type BulkResultOutcome = {
  kind: "approve" | "reject";
  results: ReviewBulkItem[];
  summary: {
    total: number;
    succeeded: number;
    already_reviewed: number;
    failed: number;
  };
  /** id → 顯示名（會員名／券碼等） */
  labels: Record<string, string>;
  /** 狀態原字串 → 中文（ALREADY_REVIEWED 用） */
  statusLabels?: Record<string, string>;
  /** 全部成功標題（例「批量核准完成」） */
  doneTitle: string;
  /** 全部成功整句（例「已核准共 3 筆，合計加總 12.5 km。」） */
  doneMessage: string;
};

export function BulkResultDialog({
  outcome,
  onClose,
}: {
  outcome: BulkResultOutcome;
  onClose: () => void;
}): ReactElement {
  const { results, summary, labels, statusLabels, doneTitle, doneMessage } =
    outcome;
  const { total, succeeded, already_reviewed, failed } = summary;
  const allOk = succeeded === total;
  const partial = succeeded > 0 && succeeded < total;
  const title = allOk
    ? doneTitle
    : partial
      ? "批量審核結果：部分完成"
      : "批量審核結果：沒有項目被更新";
  const summaryText = `共 ${total} 筆：成功 ${succeeded} 筆、已處理略過 ${already_reviewed} 筆、失敗 ${failed} 筆。`;
  const failedItems = results.filter((r) => !r.ok);

  return (
    <AdminModal
      title={title}
      onClose={onClose}
      footer={
        <button
          type="button"
          onClick={onClose}
          className="btn-base btn-cobalt"
        >
          完成
        </button>
      }
    >
      <div className="space-y-3">
        {allOk ? (
          <AdminNotice message={doneMessage} />
        ) : partial ? (
          <AdminNotice message={summaryText} />
        ) : (
          <AdminError message={summaryText} />
        )}
        {!allOk && failedItems.length > 0 && (
          <ul className="space-y-1.5">
            {failedItems.map((r) => (
              <li
                key={r.id}
                className="break-words text-xs leading-relaxed text-white/75"
              >
                <span className="font-semibold text-white/90">
                  {labels[r.id] ?? `${r.id.slice(0, 8)}…`}
                </span>
                ：
                <span
                  className={
                    r.code === "ALREADY_REVIEWED"
                      ? "text-amber-300"
                      : "text-red-300"
                  }
                >
                  {r.code === "ALREADY_REVIEWED" ? "已處理，略過" : "失敗"}
                </span>{" "}
                — {r.message}
                {r.code === "ALREADY_REVIEWED" && r.status
                  ? `（目前狀態：${statusLabels?.[r.status] ?? r.status}）`
                  : ""}
              </li>
            ))}
          </ul>
        )}
      </div>
    </AdminModal>
  );
}
