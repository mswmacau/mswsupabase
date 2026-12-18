"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Check, Loader2 } from "lucide-react";
import { RULES } from "@/lib/config";
import { fireConfettiFrom } from "@/components/fx/confetti";

/**
 * 訓練場次的報名按鈕
 *
 * 2026-12-14 站主要求：取消報名只可在個人頁（/dashboard/records）申請，
 * 班表頁不再提供取消入口；管理員核實後才釋放名額。
 */
export function SessionAction({
  sessionId,
  myStatus,
  isLoggedIn,
  sessionStatus,
  checkinPoints = RULES.CHECKIN_POINTS,
}: {
  sessionId: string;
  myStatus: string | null;
  isLoggedIn: boolean;
  sessionStatus: string;
  checkinPoints?: number;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 班表報名遇到「收費活動」時，API 會回 register_url，直接給一個可點連結（2026-12-02）
  const [registerUrl, setRegisterUrl] = useState<string | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  async function join() {
    setPending(true);
    setError(null);
    setRegisterUrl(null);
    try {
      const res = await fetch("/api/training/checkins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId }),
      });
      const data = (await res.json()) as {
        ok: boolean;
        error?: string;
        register_url?: string;
      };
      if (!data.ok) {
        setError(data.error ?? "操作失敗。");
        setRegisterUrl(data.register_url ?? null);
        return;
      }
      // 報名成功彩帶（方案書 §5.3-B）：先量按鈕位置，再 refresh 換成狀態徽章
      fireConfettiFrom(btnRef.current);
      router.refresh();
    } catch {
      setError("網路錯誤，請稍後再試。");
    } finally {
      setPending(false);
    }
  }

  if (!isLoggedIn) {
    /*
      ISSUE-52：原本寫死 next=/training，登入後被丟回課程清單、要重新找那一場。
      改成回到「當前這一頁」，使用者按完登入就回到原本的場次。
    */
    return (
      <Link
        href={`/login?next=${encodeURIComponent(pathname || "/training")}`}
        className="btn-base btn-cobalt w-full text-sm"
      >
        登入後報名
      </Link>
    );
  }

  if (myStatus) {
    const badge =
      myStatus === "approved"
        ? {
            cls: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
            text: `已確認（+${checkinPoints} 分）`,
          }
        : myStatus === "rejected"
          ? {
              cls: "border-red-500/40 bg-red-500/15 text-red-300",
              text: "已駁回",
            }
          : myStatus === "cancel_requested"
            ? {
                cls: "border-amber-500/40 bg-amber-500/15 text-amber-300",
                text: "已申請取消 · 待核實",
              }
            : myStatus === "cancelled"
              ? {
                  cls: "border-white/20 bg-white/5 text-white/50",
                  text: "已取消（名額已釋放）",
                }
              : {
                  cls: "border-amber-500/40 bg-amber-500/15 text-amber-300",
                  text: "已報名 · 待確認",
                };

    return (
      <div className="space-y-2">
        <div
          className={`flex items-center justify-center gap-2 rounded-full border px-4 py-2.5 text-sm font-semibold ${badge.cls}`}
        >
          {myStatus === "approved" && <Check size={16} />}
          {badge.text}
        </div>

        {(myStatus === "pending" || myStatus === "approved") && (
          <Link
            href="/dashboard/records?tab=training"
            className="block w-full text-center text-xs text-white/70 underline decoration-white/30 underline-offset-4 transition hover:text-white"
          >
            到我的紀錄申請取消
          </Link>
        )}
        {error && <p className="text-center text-xs text-red-300">{error}</p>}
      </div>
    );
  }

  if (sessionStatus !== "open") {
    return (
      <button disabled className="btn-base btn-ghost w-full text-sm">
        報名已截止
      </button>
    );
  }

  return (
    <div className="space-y-2">
      <button
        ref={btnRef}
        type="button"
        disabled={pending}
        onClick={() => void join()}
        className="btn-base btn-vital w-full text-sm"
      >
        {pending ? (
          <>
            <Loader2 size={16} className="animate-spin" /> 處理中…
          </>
        ) : (
          "報名這一場"
        )}
      </button>
      {error && <p className="text-center text-xs text-red-300">{error}</p>}
      {registerUrl && (
        <Link
          href={registerUrl}
          className="btn-base btn-vital mt-2 w-full text-sm"
        >
          前往活動報名
        </Link>
      )}
    </div>
  );
}
