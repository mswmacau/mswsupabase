"use client";

/**
 * 補領今日登入分（ISSUE-53）。
 *
 * 背景：每日登入分是在 `/api/auth/login` 裡 fire-and-forget 發的——RPC 失敗
 * （例如 DB 忙、函式剛部署）只寫 server log，會員當天就永遠少了這 10 分，
 * 而且沒有任何補救入口。
 *
 * 做法：提供一個可重複按的「領取」按鈕，後端呼叫同一個 `award_daily_login`。
 * 那個函式本身以 `uq_point_tx_per_day` 做每日冪等，重按不會重複發分，
 * 所以不需要前端記狀態——按幾次都安全。
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, Sparkles } from "lucide-react";

type State =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "done"; message: string }
  | { kind: "error"; message: string };

export function ClaimDailyLoginButton() {
  const router = useRouter();
  const [state, setState] = useState<State>({ kind: "idle" });

  async function claim() {
    if (state.kind === "pending") return;
    setState({ kind: "pending" });
    try {
      const res = await fetch("/api/points/daily-login", { method: "POST" });
      const data = (await res.json()) as {
        ok: boolean;
        points?: number;
        skipped?: boolean;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setState({
          kind: "error",
          message: data.error ?? "領取失敗，請稍後再試。",
        });
        return;
      }
      setState({
        kind: "done",
        message: data.skipped
          ? "今天的分數已經領過了。"
          : `已領取今日登入 +${data.points ?? 0} 分。`,
      });
      if (!data.skipped) router.refresh();
    } catch {
      setState({ kind: "error", message: "網路不穩，請稍後再試。" });
    }
  }

  if (state.kind === "done") {
    return (
      <p className="flex items-center gap-1.5 text-xs text-emerald-300">
        <Check size={14} aria-hidden />
        {state.message}
      </p>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => void claim()}
        disabled={state.kind === "pending"}
        className="btn-base btn-ghost min-h-11 px-4 py-2 text-xs"
      >
        {state.kind === "pending" ? (
          <Loader2 size={14} className="animate-spin" aria-hidden />
        ) : (
          <Sparkles size={14} aria-hidden />
        )}
        領取今日登入分
      </button>
      {state.kind === "error" && (
        <span role="alert" className="text-xs text-red-300">
          {state.message}
        </span>
      )}
    </div>
  );
}
