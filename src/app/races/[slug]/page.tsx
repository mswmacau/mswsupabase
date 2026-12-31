/**
 * src/app/races/[slug]/page.tsx — 單場 HYROX 賽事公開頁（Server Component）
 *
 * 狀態機（資料來自 events.status，賽事以 series='race' 標記；§4.D 賽後模式）：
 *   open     → 報名資訊 ＋「報名」按鈕（/races/[slug]/register）
 *   closed   → 未完賽：「報名已截止」；已完賽：「賽事已結束」（＋未有相簿時「相片整理中，稍後公佈」）
 *   photos   → 管理員提前公開相簿 override（相片回顧區）
 *   draft / archived → notFound()
 *   status='open' 但已過截止或已完賽 → _data.ts 的 toStatus 已轉 closed
 *
 * 文案規則：頁面骨架用中性文字（日程與組別／攝影收費服務說明／費用說明／注意事項／資料來源），
 *   賽事名稱、日期、地點、組別名、費用、注意事項全部來自資料庫，
 *   這裡不發明任何賽事內容。
 *
 * 【§12 公開頁零數字】本頁唔再渲染任何統計數字（站主 2026-12-21 22:27 取消公開統計卡：
 *   頂部三張統計卡、每組人數、「交通與住宿」區塊全部唔出；
 *   `_data.ts` 仍然讀 race_summary 但 JSX 唔顯示，日後要復原只需加返 JSX）。
 *
 * 【§14 我的賽事進度】`RaceStagesCard` 只收 props、唔自己查：
 *   登入者才用帶 cookie 的 server client 查自己那一筆（getMyRaceRegistrations 已帶 user_id + RLS）；
 *   訪客一律唔查 race_registrations，HTML 內只有「登入後查看你的報名」。
 *   摘要只顯示 4 行（參賽組別／隊友／攝影收費服務／報名狀態），唔顯示姓名、電話、email、admin_note。
 *
 * 手機 390 為設計基準；桌面才把「日程與組別」分成三欄。
 */

import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ArrowRight,
  CalendarDays,
  Camera,
  ChevronLeft,
  ClipboardList,
  ExternalLink,
  Info,
  MapPin,
  Wallet,
} from "lucide-react";
import {
  formatRaceDate,
  getRace,
  getRaceAlbumLinks,
  raceHasAlbum,
  raceIsOver,
  raceShowsAlbum,
} from "../_data";
import { RaceStatusPill } from "../_components/RaceStatusPill";
import { RaceStagesCard } from "../_components/RaceStagesCard";
import { RaceAlbumLinks } from "../_components/RaceAlbumLinks";
import { getCurrentUser } from "@/lib/supabase/server";
import { getMyRaceRegistrations } from "@/lib/races";
import { publicAssetUrl } from "@/lib/assets";
import { PHOTOGRAPHY_PARTNER } from "@/lib/config";
import { parseRaceBody } from "@/lib/race-notices";
/* 公開頁視覺語彙（觸控 44 / 卡片三級 / 白圈 focus） */
import "../../public-ui.css";

export const dynamic = "force-dynamic";

type PageProps = { params: Promise<{ slug: string }> };

/* =====================================================================
 * 小工具
 * ===================================================================== */

const WEEKDAY = ["日", "一", "二", "三", "四", "五", "六"] as const;

/** "2026-11-20" → "11 月 20 日 · 週五"（用手動解析，不經時區轉換） */
function dayLabel(iso: string): string {
  const hit = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!hit) return iso;
  const y = Number(hit[1]);
  const m = Number(hit[2]);
  const d = Number(hit[3]);
  const weekday = WEEKDAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${m} 月 ${d} 日 · 週${weekday}`;
}

/** 區塊抬頭（骨架文字，內容全部由資料庫來） */
function Section({
  id,
  title,
  icon,
  children,
}: {
  id?: string;
  title: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      className="mt-10 scroll-mt-24 border-t border-white/10 pt-6 md:mt-12 md:pt-8"
    >
      <h2 className="flex items-center gap-2 text-sm font-bold text-white/50">
        <span className="flex-shrink-0" aria-hidden>
          {icon}
        </span>
        {title}
      </h2>
      <div className="mt-4">{children}</div>
    </section>
  );
}

/** 自由文字區塊：保留後台輸入的換行，並自動把 https:// 連結轉成可安全外開的超連結 */
function FreeText({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g);
  return (
    <p className="max-w-3xl whitespace-pre-line break-words text-[15px] leading-relaxed text-white/75">
      {parts.map((part, idx) =>
        /^https?:\/\//i.test(part) ? (
          <a
            key={idx}
            href={part}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-semibold text-blue-300 underline decoration-blue-300/40 underline-offset-4 transition hover:text-white"
          >
            {part}
            <ExternalLink size={12} aria-hidden className="inline shrink-0" />
          </a>
        ) : (
          part
        )
      )}
    </p>
  );
}

/* =====================================================================
 * Metadata
 * ===================================================================== */

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const race = await getRace(slug);

  /*
   * M-10（2026-12-11）：不存在的賽事在 metadata 階段直接 404。
   * 原本回 noindex + title，但頁面本體已經開始串流，狀態碼是 200。
   */
  if (!race) notFound();

  const dateLabel = formatRaceDate(race);
  const place = race.location ?? "";
  return {
    title: [race.title, dateLabel, place].filter(Boolean).join("｜"),
    description: `HYROX 賽事：${race.title}，${dateLabel}${
      place ? `，${place}` : ""
    }。`,
    alternates: { canonical: `/races/${race.slug}` },
    openGraph: {
      title: race.title,
      description: `${dateLabel}${place ? ` · ${place}` : ""}`,
    },
  };
}

/* =====================================================================
 * 頁面
 * ===================================================================== */

export default async function RacePage({ params }: PageProps) {
  const { slug } = await params;
  const race = await getRace(slug);
  if (!race) notFound();

  const albumLinks = await getRaceAlbumLinks(race.id);

  /*
   * §14.2.1：登入者才查自己那一筆（user.id 由 session 來，冇任何 query param 可指定別人）；
   * getMyRaceRegistrations 內部再 .eq("user_id", uid)，RLS 只放行本人。
   * 訪客（user === null）唔發任何 race_registrations 查詢。
   * 只取本場：getMyRaceRegistrations 回傳上限 50 筆，本地按 event_id 篩選
   * （唔依賴 lib/races 的額外 params，日後它加了 eventId 選項都照兼容）。
   */
  const user = await getCurrentUser();
  const myRegistrations = user ? await getMyRaceRegistrations(user.id) : [];
  const myRegistration = user
    ? (myRegistrations.find((r) => r.event_id === race.id) ?? null)
    : null;

  const dateLabel = formatRaceDate(race);
  const parsedBody = parseRaceBody(race.body);
  const structuredNotices = parsedBody.notices;
  const feeText = race.feeNote ?? parsedBody.legacyText;
  const hasAnyNotice = structuredNotices.length > 0 || Boolean(race.notice);
  const coverUrl = publicAssetUrl(race.coverPath);
  const over = raceIsOver(race);
  const hasAlbum = raceHasAlbum(race, albumLinks);
  const showAlbum = raceShowsAlbum(race, albumLinks) && hasAlbum;

  return (
    <main className="pub-shell container-msw pt-24 pb-16 md:pt-32 md:pb-20">
      <div className="max-w-5xl">
        {/* 返回：與列表頁互為一對 */}
        <Link
          href="/races"
          className="inline-flex min-h-11 items-center gap-1.5 text-[13px] font-semibold text-white/50 transition-colors hover:text-white"
        >
          <ChevronLeft size={16} aria-hidden />
          所有賽事
        </Link>

        {/* 封面圖（events.cover_path；有就出，冇就整塊唔渲染） */}
        {coverUrl && (
          <div className="mt-3 overflow-hidden border border-white/10 bg-white/[0.03]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={coverUrl}
              alt={`${race.title} 封面圖`}
              width={1600}
              height={900}
              decoding="async"
              className="aspect-[16/9] w-full object-cover"
            />
          </div>
        )}

        {/* 1. 標題區 */}
        <header className="mt-2">
          <div className="flex flex-wrap items-center gap-3">
            <span className="eyebrow">HYROX</span>
            <RaceStatusPill status={race.status} />
          </div>

          <h1 className="display-xl mt-4 break-words text-white">{race.title}</h1>

          <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] text-white/65">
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

        {/* 2. 我的賽事進度（§14 三段總覽：① 賽前統計 → ② 賽前準備 → ③ 賽後回顧） */}
        <RaceStagesCard
          race={race}
          albumLinks={albumLinks}
          signedIn={Boolean(user)}
          registration={myRegistration}
        />

        {/* 3. 相片回顧（§4.D／§9.3；已完賽有相簿或管理員 photos override 才出） */}
        {showAlbum && (
          <Section id="album" title="相片回顧" icon={<Camera size={15} />}>
            {race.albumUrl && (
              <a
                href={race.albumUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-base btn-vital btn-slab pub-press min-h-12 w-full !px-6 !py-3.5 text-[15px] sm:w-auto"
              >
                <Camera size={18} aria-hidden />
                {race.albumLabel ?? "睇比賽相片"}
                <ExternalLink size={15} aria-hidden />
                <span className="sr-only">（另開新視窗）</span>
              </a>
            )}
            {/* 更多相簿（event_album_links；主相簿大按鈕下面的按鈕列，一律外開新視窗） */}
            <RaceAlbumLinks links={albumLinks} />
            <p
              data-photography-partner
              className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-white/45"
            >
              <span>
                賽事影像合作 · {PHOTOGRAPHY_PARTNER.name}（{PHOTOGRAPHY_PARTNER.subtitle}）
              </span>
              <a
                href={PHOTOGRAPHY_PARTNER.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center gap-1 font-semibold text-white/70 underline-offset-4 transition hover:text-white hover:underline md:min-h-0"
              >
                {PHOTOGRAPHY_PARTNER.cta}
                <ExternalLink size={12} aria-hidden />
                <span className="sr-only">（另開新視窗）</span>
              </a>
            </p>
          </Section>
        )}

        {/* 4. 日程與組別：手機分行清單、桌面三欄（§12：唔再顯示每組人數） */}
        {race.schedule && race.schedule.length > 0 && (
          <Section title="日程與組別" icon={<CalendarDays size={15} />}>
            <div className="grid gap-3 lg:grid-cols-3">
              {race.schedule.map((day) => (
                <div
                  key={day.date}
                  className="border border-white/10 bg-white/[0.03] px-3.5 py-3"
                >
                  <p className="tnum text-[12px] font-bold tracking-wide text-vital-bright">
                    {dayLabel(day.date)}
                  </p>
                  <ul className="mt-2 divide-y divide-white/5">
                    {day.divisions.map((d) => (
                      <li
                        key={`${day.date}-${d.name}`}
                        className="flex items-baseline justify-between gap-3 py-1.5"
                      >
                        <span className="min-w-0 break-words text-[13px] text-white/80">
                          {d.name}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </Section>
        )}

        {/* 4.5 賽前須知與注意事項（多項目自由設定，取代群組重複發放；支援舊單段 notice） */}
        {hasAnyNotice && (
          <Section
            id="notices"
            title="賽前須知與注意事項"
            icon={<Info size={15} />}
          >
            <div className="space-y-3">
              {structuredNotices.map((item, idx) => (
                <article
                  key={item.id}
                  data-race-notice-card
                  className="border border-white/10 bg-white/[0.03] px-4 py-3.5 sm:px-5 sm:py-4"
                >
                  <div className="flex items-baseline gap-2.5">
                    <span className="tnum shrink-0 text-xs font-bold tracking-wider text-vital-bright">
                      {String(idx + 1).padStart(2, "0")}
                    </span>
                    <h3 className="min-w-0 break-words text-[15px] font-bold text-white">
                      {item.title}
                    </h3>
                  </div>
                  {item.content && (
                    <div className="mt-2 pl-6">
                      <FreeText text={item.content} />
                    </div>
                  )}
                </article>
              ))}

              {race.notice && (
                <div className="border border-white/10 bg-white/[0.02] px-4 py-3.5 sm:px-5 sm:py-4">
                  <FreeText text={race.notice} />
                </div>
              )}
            </div>
          </Section>
        )}

        {/* 5. 攝影收費服務說明（events.photographer_note；有值才出，§10.3／§12） */}
        {race.photographerNote && (
          <Section title="攝影收費服務說明" icon={<Camera size={15} />}>
            <FreeText text={race.photographerNote} />
            <p
              data-photography-partner
              className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-white/45"
            >
              <span>
                合作攝影團隊 · {PHOTOGRAPHY_PARTNER.name}（{PHOTOGRAPHY_PARTNER.subtitle}）
              </span>
              <a
                href={PHOTOGRAPHY_PARTNER.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center gap-1 font-semibold text-white/70 underline-offset-4 transition hover:text-white hover:underline md:min-h-0"
              >
                {PHOTOGRAPHY_PARTNER.cta}
                <ExternalLink size={12} aria-hidden />
                <span className="sr-only">（另開新視窗）</span>
              </a>
            </p>
          </Section>
        )}

        {/* 6. 費用說明 */}
        {feeText && (
          <Section title="費用說明" icon={<Wallet size={15} />}>
            <FreeText text={feeText} />
          </Section>
        )}

        {/* 8. 資料來源（events.source_url／source_name；有來源連結才出） */}
        {race.sourceUrl && (
          <p
            data-race-source
            className="mt-10 border-t border-white/10 pt-6 text-xs leading-relaxed text-white/50"
          >
            資料來源：
            <a
              href={race.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-1 align-middle font-semibold text-white/70 underline-offset-4 transition hover:text-white hover:underline"
            >
              {race.sourceName ?? "官方網站"}
              <ExternalLink size={12} aria-hidden />
              <span className="sr-only">（另開新視窗）</span>
            </a>
          </p>
        )}

        {/* 方案一：若本場賽事尚未上傳相簿亦未填攝影備註，仍在賽事頁低調顯示 1 行合作攝影署名（不重複） */}
        {albumLinks.length === 0 && !race.photographerNote && (
          <p
            data-photography-partner="race-footer"
            className="mt-6 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-white/10 pt-5 text-xs text-white/45"
          >
            <Camera size={13} aria-hidden className="shrink-0 text-white/40" />
            <span>
              賽事影像合作 · {PHOTOGRAPHY_PARTNER.name}（{PHOTOGRAPHY_PARTNER.subtitle}）
            </span>
            <a
              href={PHOTOGRAPHY_PARTNER.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-1 font-semibold text-white/70 underline-offset-4 transition hover:text-white hover:underline md:min-h-0"
            >
              {PHOTOGRAPHY_PARTNER.cta}
              <ExternalLink size={12} aria-hidden />
              <span className="sr-only">（另開新視窗）</span>
            </a>
          </p>
        )}

        {/* 9. 底部 CTA：依狀態切換（§4.D 賽後三態） */}
        <div className="mt-12 border-t border-white/10 pt-8">
          {race.status === "open" && (
            <>
              <Link
                href={`/races/${race.slug}/register`}
                className="btn-base btn-vital btn-slab pub-press min-h-12 w-full !px-6 !py-3.5 text-[15px] sm:w-auto"
              >
                報名 <ArrowRight size={18} aria-hidden />
              </Link>
              <p className="mt-4 flex items-center gap-1.5 text-[12px] text-white/45">
                <ClipboardList size={13} aria-hidden className="flex-shrink-0" />
                名額與組別以報名頁為準。
              </p>
            </>
          )}

          {race.status === "closed" && !over && (
            <p className="inline-flex items-center gap-2 border border-white/10 bg-white/[0.03] px-4 py-3 text-sm font-bold text-white/70">
              <Info size={16} aria-hidden className="flex-shrink-0" />
              報名已截止
            </p>
          )}

          {over && (
            <>
              <p
                data-race-ended
                className="inline-flex items-center gap-2 border border-white/10 bg-white/[0.03] px-4 py-3 text-sm font-bold text-white/70"
              >
                <Info size={16} aria-hidden className="flex-shrink-0" />
                賽事已結束
              </p>
              {!showAlbum && (
                <p className="mt-3 text-sm font-semibold text-white/55">
                  相片整理中，稍後公佈
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  );
}
