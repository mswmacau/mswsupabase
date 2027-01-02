/**
 * src/app/races/_components/PhotographyPartnerSection.tsx — 賽事頁「賽事影像合作」區塊
 *
 * 站主 2026-12-21 要求：
 *   · 由頁尾細字搬到「日程與組別」上方，永遠顯示（不受相簿／攝影備註有無影響）
 *   · 標題＝ MSW logo × ATS logo，水平置中，不另加文字標題
 *   · 合作說明與 CTA 字型加大，CTA 改按鈕式（手機 390 為 w-full、min-h-12）
 *
 * 視覺節奏沿用頁內本機 Section：mt-10 border-t pt-6 md:mt-12 md:pt-8。
 */
import { ExternalLink } from "lucide-react";
import { PHOTOGRAPHY_PARTNER } from "@/lib/config";

export function PhotographyPartnerSection({
  mswLogoUrl,
}: {
  mswLogoUrl: string | null;
}) {
  return (
    <section
      id="photography-partner"
      data-photography-partner="race-section"
      className="mt-10 scroll-mt-24 border-t border-white/10 pt-6 md:mt-12 md:pt-8"
    >
      <h2
        aria-label="MSW 街健館 × ATS Macau"
        className="flex items-center justify-center gap-3 md:gap-4"
      >
        {mswLogoUrl && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={mswLogoUrl}
              alt="MSW 街健館"
              width={1015}
              height={1024}
              className="h-9 w-auto md:h-11"
            />
            <span
              aria-hidden
              className="text-lg font-bold leading-none text-white/35 md:text-xl"
            >
              ×
            </span>
          </>
        )}
        {/* ATS icon 為黑底無 alpha，mix-blend-screen 讓黑底在深色背景消失 */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/partners/ats-macau.png"
          alt="ATS Macau 澳門運動攝影"
          width={96}
          height={96}
          className="h-9 w-9 mix-blend-screen md:h-11 md:w-11"
        />
      </h2>

      <div className="mt-4 flex flex-col items-center text-center">
        <p className="text-[15px] leading-relaxed text-white/70 md:text-base">
          賽事影像合作 · {PHOTOGRAPHY_PARTNER.name}（{PHOTOGRAPHY_PARTNER.subtitle}）
        </p>
        <a
          href={PHOTOGRAPHY_PARTNER.url}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-base btn-ghost btn-slab pub-press mt-4 min-h-12 w-full !px-6 !py-3 text-[15px] sm:w-auto md:text-base"
        >
          {PHOTOGRAPHY_PARTNER.cta}
          <ExternalLink size={16} aria-hidden />
          <span className="sr-only">（另開新視窗）</span>
        </a>
      </div>
    </section>
  );
}
