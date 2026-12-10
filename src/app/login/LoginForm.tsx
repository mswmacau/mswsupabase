"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowRight, Loader2 } from "lucide-react";
import { DEFAULT_PAGES, type SitePageLogin } from "@/lib/content";
import { safeNext } from "@/lib/safe-next";
import { GoogleAuthButton } from "@/components/GoogleAuthButton";

export function LoginForm({
  next,
  labels = DEFAULT_PAGES.login,
  oauthError = null,
}: {
  next: string;
  labels?: SitePageLogin;
  /** /login?error=oauth 帶進來的訊息：直接顯示在既有紅框內 */
  oauthError?: string | null;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(oauthError);
  /** 只有非預設 next 才附上 query，避免無謂參數 */
  const signupHref =
    !next || next === "/dashboard"
      ? "/signup"
      : `/signup?next=${encodeURIComponent(next)}`;

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);

    /*
     * ISSUE-41：原本空提交只靠瀏覽器原生氣泡（required），
     * 在某些瀏覽器／自動填入情境下不顯示，使用者按了「登入」像沒反應。
     * 補一層可見的繁中錯誤，並用同一套紅框呈現。
     */
    const emailValue = String(fd.get("email") ?? "").trim();
    const passwordValue = String(fd.get("password") ?? "");
    if (!emailValue || !passwordValue) {
      setError(!emailValue ? "請填寫電郵。" : "請填寫密碼。");
      return;
    }
    /*
     * L-10（2026-12-11）：電郵格式在前端先判，不要送到伺服器才回錯。
     * 表單已 noValidate，瀏覽器不會再彈英文原生氣泡；這裡補一個中文提示，
     * 與註冊頁用同一個 pattern。
     */
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailValue)) {
      setError("電郵格式不正確，請檢查後再試。");
      return;
    }

    setPending(true);
    setError(null);

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: fd.get("email"),
          password: fd.get("password"),
          next,
        }),
      });
      const data = (await res.json()) as {
        ok: boolean;
        error?: string;
        next?: string;
      };

      if (!data.ok) {
        setError(data.error ?? labels.error_message);
        setPending(false);
        return;
      }

      router.push(safeNext(data.next, "/dashboard"));
      router.refresh();
    } catch {
      setError("網路錯誤，請稍後再試。");
      setPending(false);
    }
  }

  return (
    <>
      {/* 表單卡頂部：用途標籤（讓用戶一眼分辨這一頁是登入不是註冊） */}
      <div className="mb-5">
        <h2 className="flex flex-wrap items-center gap-x-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-white/50">
          <span>會員登入</span>
          <span aria-hidden="true" className="text-white/30">
            /
          </span>
          <span>MEMBER LOGIN</span>
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-white/70">
          已有帳號。用 Email 或 Google 登入，繼續累積你的紀錄。
        </p>
      </div>

      {/* OAuth 走整頁導向，刻意放在 <form> 之外，不混進 submit 流程 */}
      <GoogleAuthButton next={next || "/dashboard"} />

      {/*
        method/action 是安全屬性，不是裝飾：
        未 hydrate（手機慢網）時按登入，瀏覽器會走原生提交，
        沒有 method 就等於 GET → 密碼會出現在網址、歷史紀錄與 Referer。
        B-11：加 noValidate 讓 onSubmit 的繁中錯誤提示實際生效，不被瀏覽器原生氣泡攔截。
      */}
      <form onSubmit={onSubmit} method="post" action="/login" noValidate className="space-y-5">
        {error && (
          <div
            role="alert"
            aria-live="polite"
            className="slab flex items-start gap-2.5 border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200"
          >
            <AlertCircle size={17} className="mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div>
          <label className="label" htmlFor="email">
            {labels.email_label}
          </label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            placeholder={labels.email_placeholder}
            className="field"
          />
        </div>

        <div>
          <label className="label" htmlFor="password">
            {labels.password_label}
          </label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            placeholder={labels.password_placeholder}
            className="field"
          />
        </div>

        <p className="-mt-1 text-right text-sm">
          <Link
            href="/auth/forgot"
            className="inline-flex min-h-11 items-center text-white/60 underline-offset-4 transition hover:text-white hover:underline"
          >
            忘記密碼
          </Link>
        </p>

        <button
          type="submit"
          disabled={pending}
          className="btn-base btn-vital btn-slab min-h-11 w-full"
        >
          {pending ? (
            <>
              <Loader2 size={17} className="animate-spin" /> {labels.pending_label}
            </>
          ) : (
            <>
              {labels.submit_label} <ArrowRight size={17} />
            </>
          )}
        </button>

        <p className="flex min-h-11 flex-wrap items-center justify-center gap-x-1.5 border-t border-[var(--line-fine)] pt-5 text-center text-sm text-white/70">
          {labels.signup_prompt}{" "}
          <Link
            href={signupHref}
            className="inline-flex min-h-11 items-center gap-1 font-semibold text-accent-blue hover:underline"
          >
            {labels.signup_link}
            <span aria-hidden="true">→</span>
          </Link>
        </p>
      </form>
    </>
  );
}
