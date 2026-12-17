"use client";
import { useState } from "react";
import Link from "next/link";
import { AtSign } from "lucide-react";

export function IdLast4RemovedNotice({
  href = "/dashboard/profile#instagram",
}: {
  href?: string;
}) {
  const [hidden, setHidden] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  if (hidden) return null;

  async function dismiss() {
    if (dismissing) return;
    setDismissing(true);
    setHidden(true);
    try {
      await fetch("/api/profile/id-last4-notice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
    } catch {
      // 靜默：本頁已隱藏；網絡恢復後 reload 可能會再見一次，可接受
    } finally {
      setDismissing(false);
    }
  }

  return (
    <div
      role="region"
      aria-label="會員通知"
      className="slab mt-6 flex flex-col gap-3 border border-cobalt/40 bg-cobalt/10 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
    >
      <p className="flex min-w-0 flex-1 items-start gap-2 text-sm leading-relaxed text-blue-100">
        <AtSign size={17} aria-hidden className="mt-0.5 shrink-0 text-accent-blue" />
        <span className="min-w-0 break-words">
          你之前填寫的身份證後四位資料，已從你的帳戶中刪除。你可以選擇補填 Instagram 帳號（選填，不填也可如常使用）。
        </span>
      </p>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Link
          href={href}
          className="inline-flex min-h-11 items-center px-1 text-sm font-semibold text-accent-blue underline-offset-4 transition hover:text-white hover:underline"
        >
          去填寫
        </Link>
        <button
          type="button"
          onClick={dismiss}
          disabled={dismissing}
          aria-label="關閉通知"
          className="btn-base btn-ghost min-h-11 px-4 text-sm"
        >
          知道了
        </button>
      </div>
    </div>
  );
}
