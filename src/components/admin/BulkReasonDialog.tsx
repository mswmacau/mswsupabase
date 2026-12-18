"use client";

/**
 * src/components/admin/BulkReasonDialog.tsx — 批量駁回共用原因彈窗（跑步／簽到）
 *
 * 規格：docs/plan-20261218-bulk-review-extend.md §4.0-4
 * 外殼沿用 AdminModal（Esc／焦點鎖／z-[80] 蓋過 sticky 操作列）。
 * 共用原因寫入每筆的 admin_note（會員可見），前端驗證 2–500 字由呼叫端做；
 * 本檔只負責呈現 noteError／requestError 與計數器。
 */

import { Loader2 } from "lucide-react";
import { AdminError, AdminModal } from "@/components/admin/ui";
import { REVIEW_BULK_NOTE_MAX } from "@/lib/review/bulk-types";

export type BulkReasonDialogProps = {
  title: string;
  description: string;
  /** 預設文字「駁回原因（會員可見，必填 2–500 字）」 */
  label?: string;
  placeholder: string;
  textareaId: string;
  note: string;
  onNoteChange: (v: string) => void;
  noteError: string | null;
  requestError: string | null;
  pending: boolean;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
};

export function BulkReasonDialog({
  title,
  description,
  label = "駁回原因（會員可見，必填 2–500 字）",
  placeholder,
  textareaId,
  note,
  onNoteChange,
  noteError,
  requestError,
  pending,
  confirmLabel,
  onCancel,
  onConfirm,
}: BulkReasonDialogProps) {
  return (
    <AdminModal
      title={title}
      description={description}
      onClose={() => {
        if (!pending) onCancel();
      }}
      dismissible={!pending}
      footer={
        <>
          <button
            type="button"
            onClick={onCancel}
            disabled={pending}
            className="btn-base btn-ghost"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={pending}
            className="btn-base btn-vital"
          >
            {pending ? (
              <>
                <Loader2 size={16} className="animate-spin" /> 處理中…
              </>
            ) : (
              confirmLabel
            )}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        {requestError && <AdminError message={requestError} />}
        {noteError && <AdminError message={noteError} />}
        <label className="label" htmlFor={textareaId}>
          {label}
        </label>
        <textarea
          id={textareaId}
          className="field min-h-24"
          maxLength={REVIEW_BULK_NOTE_MAX}
          value={note}
          onChange={(e) => onNoteChange(e.target.value)}
          placeholder={placeholder}
        />
        <p className="text-xs text-white/50">
          {Array.from(note.trim()).length} / {REVIEW_BULK_NOTE_MAX}
        </p>
      </div>
    </AdminModal>
  );
}
