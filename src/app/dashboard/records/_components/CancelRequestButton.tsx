"use client";

/**
 * src/app/dashboard/records/_components/CancelRequestButton.tsx
 *
 * 會員個人頁的「申請取消」按鈕（班表活動／戶外 HYROX）。
 *
 * 站主要求（2026-12-14）：
 *   · 取消只在會員個人頁進行，班表等正常頁面不改
 *   · 名額要管理員核實批准後才釋放；紀錄保留
 *   · 必須提早一日申請（伺服器與 DB 各自再驗一次）
 *
 * 這裡只收集原因並送出 POST /api/member/cancel-request，
 * 成功後 router.refresh() 由 server 重畫狀態（已申請取消）。
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Loader2 } from "lucide-react";

export function CancelRequestButton({
  kind,
  id,
  title,
}: {
  kind: "training" | "hyrox";
  id: string;
  /** 給對話框顯示是哪一場（例：2026-12-20 Metal 固定班） */
  title: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const res = await fetch("/api/member/cancel-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, id, reason: reason.trim() || undefined }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string }
        | null;
      if (!res.ok || !data?.ok) {
        setError(data?.error ?? "送出失敗，請稍後再試。");
        return;
      }
      setOpen(false);
      setReason("");
      router.refresh();
    } catch {
      setError("網路中斷，請檢查連線後再試。");
    } finally {
      setPending(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="clip-slab inline-flex min-h-11 items-center border border-white/20 bg-white/5 px-3 text-xs font-semibold text-white/75 transition hover:border-vital/60 hover:text-white"
      >
        申請取消
      </button>
    );
  }

  return (
    <div className="w-full space-y-3 border border-vital/40 bg-vital/[0.07] p-3">
      <p className="text-xs leading-relaxed text-white/80">
        確定申請取消「{title}」？管理員核實後才釋放名額，紀錄會保留。
      </p>

      {error && (
        <p role="alert" className="flex items-start gap-1.5 text-xs text-red-300">
          <AlertCircle size={13} className="mt-0.5 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      )}

      <label className="block">
        <span className="mb-1 block text-xs font-semibold text-white/65">
          原因（選填，管理員會看到）
        </span>
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={2}
          maxLength={200}
          disabled={pending}
          placeholder="例：臨時有事、身體不適"
          className="field w-full resize-y"
        />
      </label>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void submit()}
          disabled={pending}
          className="btn-base btn-vital min-h-11 px-4 text-sm disabled:opacity-60"
        >
          {pending ? <Loader2 size={15} className="animate-spin" /> : null} 確認申請
        </button>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            setError(null);
          }}
          disabled={pending}
          className="btn-base btn-ghost min-h-11 px-4 text-sm disabled:opacity-60"
        >
          返回
        </button>
      </div>
    </div>
  );
}
