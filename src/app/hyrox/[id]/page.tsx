/**
 * src/app/hyrox/[id]/page.tsx — 往期場次詳情頁（相片回顧）
 *
 * Server Component，公開可看、不需要登入。
 * 內容順序：標題區（日期／時間／地點／費用／狀態）→ 相片回顧 → 活動資訊 → 底部返回＋報名。
 *
 * 資料：src/components/hyrox/data.ts（後端相片查詢落地前後都能跑，見該檔註解）。
 * 邊界：沒有相片 → 「相片整理中，稍後補上」；id 不存在 → notFound()（走站內 404）。
 */

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Camera,
  Clock,
  ExternalLink,
  MapPin,
  UserRound,
  Users,
  Wallet,
} from "lucide-react";
import { publicAssetUrl } from "@/lib/assets";
import { PHOTOGRAPHY_PARTNER } from "@/lib/config";
import { getCurrentUser } from "@/lib/supabase/server";
import { formatDate, isEventStarted, todayISO, weekdayLabel } from "@/lib/utils";
import { PhotoGallery } from "@/components/hyrox/PhotoGallery";
import { AlbumEmbed } from "@/components/hyrox/AlbumEmbed";
import { loadEventPhotos, loadPastEvent } from "@/components/hyrox/data";
import { RegisterBar, type RegisterBarState } from "./RegisterBar";
import {
  HYROX_GROUP_OPTIONS,
  HYROX_STATIONS,
  eventDateValue,
} from "@/components/hyrox/shared";
import {
  formatEventFeeSummary,
  resolveRegistrationConfig,
} from "@/lib/hyrox-form-config";

export const dynamic = "force-dynamic";

type PageProps = { params: Promise<{ id: string }> };

/** 場次狀態 → 徽章文字（往期詳情頁只分「已結束」與「報名中」兩種講法） */
function statusMeta(
  status: string,
  date: string | null,
  startTime?: string | null
): {
  label: string;
  className: string;
} {
  // H-01：活動日已到開始時間 → 對外就是「已結束」，不再顯示「報名中」
  const ended =
    status === "archived" ||
    (date !== null && date < todayISO()) ||
    isEventStarted(date, startTime);
  return ended
    ? {
        label: "已結束",
        className: "border-white/15 bg-white/5 text-white/55",
      }
    : {
        label: "報名中",
        className: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
      };
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { id } = await params;
  const event = await loadPastEvent(id);
  // M-10：不存在的場次在 metadata 階段 404，不要回 200 的空殼頁
  if (!event) notFound();

  const date = eventDateValue(event.event_date);
  return {
    title: `${event.title}｜HYROX 回顧`,
    description:
      `${date ? formatDate(date) : "日期待定"} 的 MSW 戶外 HYROX 場次回顧與活動資訊。` +
      "相片、訓練內容與分組一次睇完。",
    /* plan-20270101 §2.9：canonical 一律指 slug 版（slug 未設 → fallback id） */
    alternates: { canonical: `/hyrox/${event.slug ?? event.id}` },
  };
}

export default async function HyroxEventDetailPage({ params }: PageProps) {
  const { id } = await params;
  const event = await loadPastEvent(id);
  if (!event) notFound();

  const photos = await loadEventPhotos(event.id);
  // 公開網址拿不到（環境未設定）就不渲染那張，不要放破圖
  const galleryPhotos = photos.flatMap((p) => {
    const url = publicAssetUrl(p.path);
    return url ? [{ id: p.id, url, caption: p.caption }] : [];
  });

  const date = eventDateValue(event.event_date);
  const badge = statusMeta(event.status, date, event.start_time);
  const timeText =
    [event.start_time, event.end_time].filter(Boolean).join(" – ") || "待公布";

  /* 費用：後台設定多個啟用方案時顯示區間，並列出可選方案（名稱 + MOP） */
  const feeSummary = formatEventFeeSummary(event.fee_cents, event.registration_config);
  const tiers = resolveRegistrationConfig(
    event.registration_config,
    event.fee_cents
  ).pricing_options.filter((o) => o.enabled);

  // 場次是否已結束：已封存、日期已過，或活動日已到開始時間（H-01；日期待定不算結束）
  const ended =
    event.status === "archived" ||
    (date !== null && date < todayISO()) ||
    isEventStarted(date, event.start_time);

  /**
   * 名額判定
   *
   * 「已滿」需要兩個數字：capacity（活動自帶）與已報名人數。
   * 已報名人數目前**拿不到**：`event_registrations` 的 RLS 只放行
   * 「自己的列或 admin」（supabase/migration-event-registrations.sql:98），
   * 正式環境也只配置 anon key，公開頁無法取得聚合人數。
   *
   * 所以 seatsTaken 傳 null（未知）→ 不顯示「名額已滿」，也不假裝還有位；
   * 名額與報名狀態一律以報名頁／後端為準（頁尾既有說明文字）。
   * 後端一旦提供公開聚合數（security definer RPC 或 service role 的 count），
   * 只要把下面這行換成該查詢，full 與「名額已滿」的 CTA 就會自動生效。
   */
  const seatsTaken: number | null = null;
  const capacity = event.capacity ?? null;
  const full = capacity !== null && seatsTaken !== null && seatsTaken >= capacity;

  // 未登入 → 先登入再回報名頁；已登入且可報名 → 直接進報名頁
  const isLoggedIn = Boolean(await getCurrentUser());
  const barState: RegisterBarState = ended
    ? "ended"
    : full
      ? "full"
      : isLoggedIn
        ? "open"
        : "guest";

  return (
    <div className="pb-24 pt-24 md:pb-20 md:pt-28">
      {/* ===== 標題區 ===== */}
      <section className="relative overflow-hidden">
        <div className="grid-lines absolute inset-0" />
        <div className="noise-overlay" />
        <div className="container-msw relative z-10 pb-10 pt-6 md:pb-12">
          <Link
            href="/hyrox"
            className="inline-flex min-h-11 items-center gap-1.5 text-sm text-white/60 transition hover:text-white"
          >
            <ArrowLeft size={15} /> 返回 HYROX
          </Link>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <span className="slab border border-vital/50 bg-vital/90 px-3 py-1 text-[11px] font-bold tracking-[0.06em] text-white">
              HYROX
            </span>
            <span
              className={`slab border px-3 py-1 text-[11px] font-bold ${badge.className}`}
            >
              {badge.label}
            </span>
          </div>

          <h1 className="mt-4 break-words text-2xl font-black leading-snug tracking-tight md:text-4xl">
            {event.title}
          </h1>
          {event.subtitle && (
            <p className="mt-2 break-words text-sm leading-relaxed text-white/65 md:text-base">
              {event.subtitle}
            </p>
          )}

          <dl className="mt-6 grid gap-x-6 gap-y-3 border-t border-[var(--line-fine)] pt-5 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <Meta
              icon={<CalendarDays size={15} />}
              label="日期"
              value={
                date
                  ? `${formatDate(date)}（週${weekdayLabel(date)}）`
                  : "日期待定"
              }
            />
            <Meta icon={<Clock size={15} />} label="時間" value={timeText} />
            <Meta
              icon={<MapPin size={15} />}
              label="地點"
              value={event.location ?? "待公布"}
            />
            <Meta
              icon={<Wallet size={15} />}
              label="費用"
              value={feeSummary}
            />
          </dl>

          {tiers.length > 1 && (
            <ul className="mt-4 space-y-1.5 border-t border-[var(--line-fine)] pt-3 text-xs">
              {tiers.map((tier) => (
                <li
                  key={tier.id}
                  className="flex items-start justify-between gap-3"
                >
                  <span className="min-w-0 break-words text-white/70">
                    {tier.label}
                  </span>
                  <span className="stat-figure flex-none font-bold text-white">
                    {tier.price_cents === 0 ? "免費" : mopShort(tier.price_cents)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* ===== 相片回顧 =====
          M-04：活動未結束且一張相都未有 → 整段不渲染。
          原本無條件顯示，12/16 的場次在 12/10 就寫「當日相片正在整理」。
          2026-12-17：後台填了「相簿網址」（album_url）→ 用 iframe 嵌入攝影師相簿
          （拍立享），相簿本身已含全部相片；標題列副標改成「當日攝影師相片」。
          沒填相簿網址 → 照舊用站內上傳的 PhotoGallery。 */}
      {ended || galleryPhotos.length > 0 || event.album_url ? (
        <section className="section-pad container-msw">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 className="flex items-center gap-2 text-2xl font-black tracking-tight md:text-3xl">
              <Camera size={22} className="text-white/45" /> 相片回顧
            </h2>
            <p className="text-xs text-white/50">
              {event.album_url
                ? "當日攝影師相片"
                : galleryPhotos.length > 0
                  ? `共 ${galleryPhotos.length} 張，點相片睇大圖`
                  : "相片陸續補上"}
            </p>
          </div>

          {event.album_url ? (
            <AlbumEmbed
              url={event.album_url}
              title={`${event.title}${date ? ` ${date}` : ""} 攝影師相片回顧`}
              linkLabel={event.album_label}
            />
          ) : (
            <div className="mt-6">
              <PhotoGallery photos={galleryPhotos} />
            </div>
          )}

          {/* 方案一：相片回顧下方 1 行低調攝影合作署名（不干擾主內容） */}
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
        </section>
      ) : null}

      {/* ===== 活動資訊 ===== */}
      <section className="section-pad container-msw">
        <h2 className="text-2xl font-black tracking-tight md:text-3xl">
          活動資訊
        </h2>

        <div className="card-dark mt-6 min-w-0 p-6 md:p-8">
          <h3 className="text-[11px] font-bold uppercase tracking-[0.22em] text-white/45">
            訓練內容
          </h3>
          <dl className="mt-4 divide-y divide-[var(--line-fine)]">
            {HYROX_STATIONS.map((s) => (
              <div
                key={s.k}
                className="flex flex-col gap-1 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6"
              >
                <dt className="min-w-0 shrink-0 text-sm font-semibold text-white/85">
                  {s.k}
                </dt>
                <dd className="min-w-0 break-words text-sm text-white/60 sm:text-right">
                  {s.v}
                </dd>
              </div>
            ))}
          </dl>

          <div className="mt-6 grid gap-4 border-t border-[var(--line-fine)] pt-5 sm:grid-cols-2">
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-white/45">
                分組
              </p>
              <ul className="mt-2 space-y-1 text-sm text-white/70">
                {HYROX_GROUP_OPTIONS.map((g) => (
                  <li key={g.value} className="break-words">
                    {g.label}
                  </li>
                ))}
              </ul>
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-white/45">
                教練
              </p>
              <p className="mt-2 break-words text-sm leading-relaxed text-white/70">
                MSW 教練團隊帶熱身、動作示範與計時。全程有教練在場，不適即停。
              </p>
              <Link
                href="/coaches"
                className="mt-2 inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-vital-bright transition hover:text-white"
              >
                <UserRound size={13} /> 教練團隊介紹 <ArrowRight size={13} />
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* ===== 底部：返回（報名入口統一由下方固定報名條提供） ===== */}
      <section className="container-msw">
        <div className="flex flex-col gap-3 border-t border-[var(--line-fine)] pt-6 sm:flex-row sm:items-center sm:justify-between">
          <Link
            href="/hyrox"
            className="btn-base btn-ghost btn-slab min-h-11 w-full sm:w-auto"
          >
            <ArrowLeft size={16} /> 返回 HYROX
          </Link>
        </div>

        <p className="mt-5 flex items-center gap-1.5 text-xs text-white/45">
          <Users size={13} />
          名額與報名狀態以報名頁為準。
        </p>
      </section>

      {/* ===== 固定報名條：手機 fixed 滿寬、桌面同寬但內層對齊 container =====
          條子是 fixed，會蓋住站尾最後一行，所以在這一頁輸出一個 scoped <style>，
          給 footer 補上與條子等高的 padding（桌面實測條高 73px，取 80px 保險）。
          規則只在本頁 mount 期間存在，其他頁不受影響；純 CSS，不依賴 JS。 */}
      <style>{`footer{padding-bottom:calc(80px + env(safe-area-inset-bottom))}`}</style>
      <RegisterBar
        eventId={event.id}
        dateText={
          date ? `${formatDate(date)}（週${weekdayLabel(date)}）` : "日期待定"
        }
        feeText={feeSummary}
        state={barState}
      />
    </div>
  );
}

/** 分 → 簡短金額（MOP 50 / MOP 62.50），供方案清單右側對齊使用 */
function mopShort(cents: number): string {
  const mop = Math.trunc(cents) / 100;
  return `MOP ${Number.isInteger(mop) ? mop : mop.toFixed(2)}`;
}

/** 標題區的一行資料（icon + label + value），value 一律可換行 */
function Meta({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="flex min-w-0 items-baseline gap-2">
      <span className="flex-none text-vital-bright">{icon}</span>
      <dt className="flex-none text-xs uppercase tracking-[0.16em] text-white/40">
        {label}
      </dt>
      <dd className="min-w-0 break-words text-white/80">{value}</dd>
    </div>
  );
}
