"use client";

/**
 * src/app/auth/forgot/page.tsx — 忘記密碼（ISSUE-01，2026-12-03）
 *
 * 站主選 Supabase 內建寄信：resetPasswordForEmail + redirectTo /auth/reset。
 * 公開頁，不需登入；不要加進 proxy.ts 的保護清單。
 *
 * 安全考量：不論 email 是否存在都回同一句，避免帳號列舉。
 */

import { useState } from "react";
import Link from "next/link";
import { AlertCircle, ArrowLeft, CheckCircle2, Loader2, Mail } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/env";

/** 與登入／註冊頁同一個電郵口徑 */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    const target = email.trim();
    if (target === "") {
      setError("請填寫電郵。");
      return;
    }
    // 原本只驗空字串，`abc` 會直接送去 Supabase 換回英文錯誤；先在本頁講人話。
    if (!EMAIL_PATTERN.test(target)) {
      setError("電郵格式不正確，請檢查後再試。");
      return;
    }
    const supabase = createClient();
    if (!supabase) {
      setError("尚未連接 Supabase，請稍後再試。");
      return;
    }
    setPending(true);
    setError(null);
    try {
      const { error: err } = await supabase.auth.resetPasswordForEmail(target, {
        /*
         * 直接回 /auth/reset（2026-12-02 修正）。
         * 舊寫法走 /auth/callback：那是 server route，只讀得到 ?code=。
         * 但 Supabase 預設範本（未設自訂 SMTP 時不可改）驗證後是用
         * #access_token=... 的 fragment 回跳，fragment 不會送到伺服器，
         * callback 看不到 code → fail() → 使用者被丟回 /login?error=oauth。
         * /auth/reset 是 client 頁，已經同時處理 hash 與 ?code= 兩種形式，
         * 所以把 redirectTo 直接指向它。
         */
        redirectTo: `${window.location.origin}/auth/reset`,
      });
      if (err) {
        setError(err.message || "寄送失敗，請稍後再試。");
        return;
      }
      // 不論是否存在都顯示同一句
      setSent(true);
    } catch {
      setError("網路中斷，請檢查連線後再試。");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="pub-shell pub-band-0 pub-pad">
      <div className="container-msw max-w-md">
        <Link
          href="/login"
          className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-white/65 transition hover:text-white"
        >
          <ArrowLeft size={15} aria-hidden /> 回到登入
        </Link>

        <h1 className="mt-4 text-2xl font-black tracking-tight">忘記密碼</h1>
        <p className="mt-2 text-sm leading-relaxed text-white/60">
          輸入註冊時用的電郵，我們會寄一封重設密碼的連結給你。
        </p>

        {!isSupabaseConfigured && (
          <p className="mt-4 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
            系統尚未連接 Supabase，暫時無法寄送重設信。
          </p>
        )}

        {sent ? (
          <div className="mt-6 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-4 text-sm text-emerald-200">
            <p className="flex items-start gap-2">
              <CheckCircle2 size={17} className="mt-0.5 shrink-0" />
              <span className="min-w-0 flex-1">若這個電郵已註冊，我們已寄出重設信。</span>
            </p>
            <p className="mt-3 text-xs leading-relaxed text-emerald-200/70">
              沒收到？請檢查垃圾郵件，或稍後再試一次。
            </p>
          </div>
        ) : (
          <form onSubmit={submit} method="post" action="/auth/forgot" className="mt-6 space-y-4" noValidate>
            {error && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200"
              >
                <AlertCircle size={17} className="mt-0.5 shrink-0" />
                <span className="min-w-0 flex-1 break-words">{error}</span>
              </div>
            )}

            <div>
              <label className="label" htmlFor="email">
                電郵
              </label>
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="field"
              />
            </div>

            <button
              type="submit"
              disabled={pending}
              className="btn-base btn-vital btn-slab min-h-11 w-full"
            >
              {pending ? (
                <>
                  <Loader2 size={17} className="animate-spin" /> 寄送中…
                </>
              ) : (
                <>
                  <Mail size={17} /> 寄送重設連結
                </>
              )}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
