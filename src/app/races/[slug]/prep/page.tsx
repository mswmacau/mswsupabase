/**
 * src/app/races/[slug]/prep/page.tsx — 賽事「② 賽前準備：賽前須知與注意事項」專頁
 *
 * 由賽事詳情頁／會員中心的「② 賽前準備 → 查看賽前須知」按鈕點入查看。
 * 若後台尚未按「上架並開放」（或內容為空），此頁會安全顯示「未開放」，不會外洩草稿內容。
 */

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ArrowRight,
  CalendarDays,
  ChevronLeft,
  Info,
  MapPin,
} from "lucide-react";
import { formatRaceDate, getRace } from "../../_data";
import { RaceStatusPill } from "../../_components/RaceStatusPill";
import { isRaceNoticesOpen, parseRaceBody } from "@/lib/race-notices";
import {
  RACE_STAGE2_NOTE,
  RACE_STAGE2_STATUS,
} from "@/lib/race-stages";
import "../../../public-ui.css";

export const dynamic = "force-dynamic";

type PageProps = {
  params: Promise<{ slug: string }>;
};

const URL_RE = /(https?:\/\/[^\s<>"']+)/gi;

function LinkifiedText({ text }: { text: string }) {
  const parts = text.split(URL_RE);
  return (
    <p className="min-w-0 whitespace-pre-wrap break-words text-[15px] leading-[1.8] text-white/80">
      {parts.map((part, idx) =>
        /^https?:\/\//i.test(part) ? (
          <a
            key={idx}
            href={part}
            target="_blank"
            rel="noopener noreferrer"
            className="break-all font-semibold text-accent-blue underline underline-offset-4 transition hover:text-white"
          >
            {part}
          </a>
        ) : (
          <span key={idx}>{part}</span>
        )
      )}
    </p>
  );
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const race = await getRace(slug);
  if (!race) notFound();
  return {
    title: `賽前須知｜${race.title}`,
    description: `${race.title} 賽前準備與注意事項。`,
    alternates: { canonical: `/races/${race.slug}/prep` },
  };
}

export default async function RacePrepPage({ params }: PageProps) {
  const { slug } = await params;
  const race = await getRace(slug);
  if (!race) notFound();

  const dateLabel = formatRaceDate(race);
  const parsedBody = parseRaceBody(race.body);
  const isOpen = isRaceNoticesOpen(race.body, race.notice);

  return (
    <main className="pub-shell container-msw pt-24 pb-20 md:pt-32 md:pb-24">
      <div className="max-w-3xl">
        <Link
          href={`/races/${race.slug}`}
          className="inline-flex min-h-11 items-center gap-1.5 text-[13px] font-semibold text-white/55 transition-colors hover:text-white"
        >
          <ChevronLeft size={16} aria-hidden />
          返回賽事詳情
        </Link>

        <header className="mt-3 border-b border-white/10 pb-6">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="eyebrow">② 賽前準備</span>
            <RaceStatusPill status={race.status} />
            {isOpen ? (
              <span className="shrink-0 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300">
                已開放
              </span>
            ) : (
              <span className="shrink-0 rounded-full border border-white/20 bg-white/5 px-2.5 py-0.5 text-[11px] font-bold text-white/55">
                {RACE_STAGE2_STATUS}
              </span>
            )}
          </div>

          <h1 className="display-xl mt-4 break-words text-white">
            賽前須知與注意事項
          </h1>
          <p className="mt-2 break-words text-base font-bold text-white/85">
            {race.title}
          </p>

          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] text-white/60">
            {dateLabel && (
              <span className="inline-flex items-center gap-1.5">
                <CalendarDays size={15} aria-hidden className="flex-shrink-0" />
                <span className="tnum">{dateLabel}</span>
              </span>
            )}
            {race.location && (
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <MapPin size={15} aria-hidden className="flex-shrink-0" />
                <span className="break-words">{race.location}</span>
              </span>
            )}
          </div>
        </header>

        {!isOpen ? (
          <section className="mt-8 rounded-xl border border-dashed border-white/15 bg-white/[0.02] px-6 py-12 text-center">
            <Info size={24} aria-hidden className="mx-auto text-white/40" />
            <h2 className="mt-3 text-base font-black text-white/80">
              {`賽前準備：${RACE_STAGE2_STATUS}`}
            </h2>
            <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-white/55">
              {RACE_STAGE2_NOTE}
            </p>
            <Link
              href={`/races/${race.slug}`}
              className="btn-base btn-ghost btn-slab mt-6 inline-flex min-h-11 px-5 text-sm"
            >
              返回賽事頁
            </Link>
          </section>
        ) : (
          <div className="mt-8 space-y-4">
            {parsedBody.notices.map((item, idx) => (
              <article
                key={item.id}
                data-race-notice-card
                className="cinema-card border border-white/12 px-5 py-5 sm:px-6 sm:py-6"
              >
                <div className="flex items-baseline gap-3">
                  <span className="stat-figure tnum shrink-0 text-xl font-black text-vital-bright">
                    {String(idx + 1).padStart(2, "0")}
                  </span>
                  <h2 className="min-w-0 break-words text-lg font-black tracking-tight text-white">
                    {item.title}
                  </h2>
                </div>
                {item.content && (
                  <div className="mt-3 border-t border-white/10 pt-3">
                    <LinkifiedText text={item.content} />
                  </div>
                )}
              </article>
            ))}

            {race.notice && (
              <article className="border border-white/10 bg-white/[0.03] px-5 py-4 sm:px-6 sm:py-5">
                <LinkifiedText text={race.notice} />
              </article>
            )}

            <div className="flex flex-wrap gap-3 border-t border-white/10 pt-6">
              <Link
                href={`/races/${race.slug}`}
                className="btn-base btn-ghost btn-slab min-h-11 px-5 text-sm"
              >
                <ChevronLeft size={15} aria-hidden />
                返回賽事詳情
              </Link>
              {race.status === "open" && (
                <Link
                  href={`/races/${race.slug}/register`}
                  className="btn-base btn-vital btn-slab min-h-11 px-5 text-sm"
                >
                  前往報名 / 查看報名
                  <ArrowRight size={15} aria-hidden />
                </Link>
              )}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
