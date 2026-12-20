"use client";

/**
 * src/app/admin/review/tabs/member-requests-actions.tsx
 *
 * 「會員申請」分頁的批准／駁回按鈕（2026-12-14）。
 * 呼叫 POST /api/admin/member-requests，成功後 router.refresh() 由 server 重畫清單。
 * 狀態機、名額釋放與套用修改全部在 DB RPC 內完成，前端不自行判斷。
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Check, Loader2, X } from "lucide-react";
import { AdminModal, ConfirmDialog } from "@/components/admin/ui";

export type MemberRequestKind = "training" | "hyrox" | "hyrox_edit";

export function MemberRequestActions({
  kind,
  id,
  label,
}: {
  kind: MemberRequestKind;
  id: string;
  /** 對話框顯示的對象（例：陳大文 · 2026-12-20 Metal 固定班） */
  label: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<null | "approve" | "reject">(null);
  const [approveOpen, setApproveOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  const approveEffectText =
    kind === "hyrox_edit"
      ? "批准後將立即套用會員提交的資料修改，無法自動撤銷。"
      : "批准後將立即核准取消申請並釋放名額，無法自動復原。";

  async function send(action: "approve" | "reject", reason?: string) {
    if (busy) return;
    setBusy(action);
    setError(null);
    try {
      const res = await fetch("/api/admin/member-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, id, action, note: reason }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string }
        | null;
      if (!res.ok || !data?.ok) {
        setError(data?.error ?? "操作失敗，請稍後再試。");
        return;
      }
      setApproveOpen(false);
      setRejectOpen(false);
      setNote("");
      router.refresh();
    } catch {
      setError("網路中斷，請稍後再試。");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-none flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => {
          setApproveOpen(true);
          setError(null);
        }}
        disabled={busy !== null}
        className="btn-base btn-cobalt min-h-11 px-4 text-sm disabled:opacity-60"
      >
        {busy === "approve" ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
        批准
      </button>
      <button
        type="button"
        onClick={() => {
          setRejectOpen(true);
          setError(null);
        }}
        disabled={busy !== null}
        className="btn-base btn-ghost min-h-11 px-4 text-sm disabled:opacity-60"
      >
        <X size={15} /> 駁回
      </button>

      {error && !approveOpen && !rejectOpen && (
        <p role="alert" className="flex basis-full items-start gap-1.5 text-xs text-red-300">
          <AlertCircle size={13} className="mt-0.5 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      )}

      {approveOpen && (
        <ConfirmDialog
          title="確認批准申請？"
          description={
            <div className="space-y-1.5">
              <p className="break-words font-semibold text-white">{label}</p>
              <p className="text-xs text-amber-200/90">{approveEffectText}</p>
            </div>
          }
          confirmLabel="確定批准"
          tone="warn"
          pending={busy === "approve"}
          error={error}
          onCancel={() => setApproveOpen(false)}
          onConfirm={() => void send("approve")}
        />
      )}

      {rejectOpen && (
        <AdminModal
          title="駁回申請？"
          description={<span className="break-words">{label}</span>}
          width="max-w-md"
          dismissible={busy === null}
          onClose={() => {
            if (busy === null) setRejectOpen(false);
          }}
          footer={
            <>
              <button
                type="button"
                data-autofocus
                onClick={() => setRejectOpen(false)}
                disabled={busy !== null}
                className="btn-base btn-ghost min-h-11 px-4 text-sm disabled:opacity-60"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  if (note.trim().length < 2) {
                    setError("請填寫原因（至少 2 個字）。");
                    return;
                  }
                  void send("reject", note.trim());
                }}
                disabled={busy !== null}
                className="btn-base btn-vital min-h-11 px-4 text-sm disabled:opacity-60"
              >
                {busy === "reject" ? <Loader2 size={15} className="animate-spin" /> : null}
                確定駁回
              </button>
            </>
          }
        >
          <p className="text-xs leading-relaxed text-white/55">
            駁回後會員會看到這段原因；取消申請會被撤回、原有報名恢復，名額不會釋放。
          </p>

          <label className="mt-4 block">
            <span className="mb-1 block text-xs font-semibold text-white/70">
              原因（必填，至少 2 個字）
            </span>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              maxLength={500}
              disabled={busy !== null}
              className="field w-full resize-y"
              placeholder="例：活動已進入準備階段，恕不接受取消。"
            />
          </label>

          {error && (
            <p role="alert" className="mt-2 break-words text-xs text-red-300">
              {error}
            </p>
          )}
        </AdminModal>
      )}
    </div>
  );
}
