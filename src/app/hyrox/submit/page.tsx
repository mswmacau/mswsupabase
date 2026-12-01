/**
 * src/app/hyrox/submit/page.tsx — HYROX 完賽成績提交（2026-12-02 從排行榜拆出）
 *
 * 為什麼拆：站主要求排行榜歸排行榜、提交歸提交（`/hyrox/results` 太亂）。
 * 這裡只搬 UI，不改 API／DB；成功後導回 `/hyrox/results?ok=1`，
 * 由排行榜頁顯示既有的「已提交，等待後台確認。」。
 *
 * 文案全部沿用既有字串（頁標題「提交完賽成績」、返回連結「完賽排行榜」），
 * 沒有新增任何一句。
 */

import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, LogIn } from "lucide-react";
import { getCurrentProfile } from "@/lib/supabase/server";
import { getHyroxDivisions } from "@/lib/queries";
import { ResultSubmitForm } from "@/components/hyrox/ResultSubmitForm";
import "../../public-ui.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "提交完賽成績",
  description: "上傳完賽證明截圖與成績，經後台確認後就會出現在排行榜。",
};

export default async function HyroxSubmitPage() {
  const [profile, divisions] = await Promise.all([
    getCurrentProfile(),
    getHyroxDivisions(),
  ]);

  return (
    <div className="pub-shell pub-band-0 pub-pad">
      <div className="container-msw">
        <Link
          href="/hyrox/results"
          className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-white/65 transition hover:text-white"
        >
          <ArrowLeft size={15} aria-hidden />
          完賽排行榜
        </Link>

        <h1 className="mt-4 text-2xl font-black tracking-tight md:text-3xl">
          提交完賽成績
        </h1>
        <p className="mt-2 text-xs text-white/50">
          上傳完賽證明截圖，經後台核對後上榜
        </p>

        <div className="mt-6">
          {profile ? (
            <ResultSubmitForm divisions={divisions} />
          ) : (
            <div className="card-dark max-w-md p-6">
              <p className="break-words text-sm leading-relaxed text-white/65">
                會員提交完賽截圖與成績，經後台確認後就會上榜。
              </p>
              <Link
                href="/login?next=/hyrox/submit"
                className="btn-base btn-vital btn-slab mt-5 min-h-12 w-full"
              >
                <LogIn size={16} /> 登入後提交
              </Link>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
