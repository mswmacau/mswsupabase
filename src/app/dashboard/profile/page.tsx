/**
 * src/app/dashboard/profile/page.tsx — 個人資料（ISSUE-77，2026-12-03）
 *
 * 站主要求：「之後可以在『我的帳戶』修改」要真的能改。
 * 這頁只處理名稱／電話／密碼；其他帳戶資訊（積分、優惠券）仍在 /dashboard。
 *
 * 守衛：/dashboard/* 由 src/proxy.ts 的 matcher 保護（未登入會導去 /login）。
 */

import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { getCurrentProfile, getCurrentUser } from "@/lib/supabase/server";
import { ProfileForm } from "./_components/ProfileForm";
import "../../public-ui.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "個人資料",
};

export default async function ProfilePage() {
  const [profile, user] = await Promise.all([getCurrentProfile(), getCurrentUser()]);

  return (
    <div className="pub-shell pub-band-0 pub-pad">
      <div className="container-msw max-w-2xl">
        <Link
          href="/dashboard"
          className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-white/65 transition hover:text-white"
        >
          <ArrowLeft size={15} aria-hidden /> 回我的帳戶
        </Link>

        <h1 className="mt-4 text-2xl font-black tracking-tight md:text-3xl">個人資料</h1>
        <p className="mt-2 text-sm leading-relaxed text-white/60">
          {user?.email ?? ""}
        </p>

        {/* 2026-12-14：全部報名／過往紀錄／取消申請與成績編輯的入口 */}
        <Link
          href="/dashboard/records"
          className="mt-3 inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-accent-blue underline-offset-4 transition hover:text-white hover:underline"
        >
          我的紀錄（全部報名／過往紀錄） <ArrowRight size={15} aria-hidden />
        </Link>

        <div className="mt-6">
          <ProfileForm
            email={user?.email ?? ""}
            displayName={profile?.display_name ?? profile?.full_name ?? ""}
            phone={profile?.phone ?? ""}
          />
        </div>
      </div>
    </div>
  );
}
