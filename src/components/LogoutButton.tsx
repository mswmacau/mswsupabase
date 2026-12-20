"use client";

import { useState } from "react";
import { Loader2, LogOut } from "lucide-react";

/**
 * 登出按鈕。
 * 以 fetch 打 /api/auth/logout（cookie 由該 route 明確清除），
 * 成功後用整頁導向回首頁，確保所有 SSR 頁面都重新以匿名狀態渲染。
 */
export function LogoutButton({
  className = "",
  label = "登出",
}: {
  className?: string;
  label?: string;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function logout() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/logout", { method: "POST" });
      if (!res.ok) {
        setError("登出失敗，請重試。");
        setPending(false);
        return;
      }
    } catch {
      setError("網路異常，無法確認已登出，請重試。");
      setPending(false);
      return;
    }
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- 登出後必須整頁重載，讓所有 SSR 頁面重新以匿名狀態渲染（router.push 只做客戶端導覽，不足以重置）
    window.location.assign("/");
  }

  return (
    <div className="w-full">
      <button
        type="button"
        onClick={logout}
        disabled={pending}
        className={`flex w-full items-center gap-2 text-sm text-red-300 transition hover:bg-red-500/10 disabled:opacity-60 ${className}`}
      >
        {pending ? (
          <Loader2 size={15} className="animate-spin" />
        ) : (
          <LogOut size={15} />
        )}
        {pending ? "登出中…" : label}
      </button>
      {error && (
        <p role="alert" className="mt-1 px-2 text-xs text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}
