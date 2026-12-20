/**
 * src/components/EventCard.tsx — 前台活動卡
 *
 * Owner：方砚。對齊 SPEC-R6.md FE-14：
 *  - 封面 16:9、日期徽章（含星期）、地點、名額、報名按鈕
 *  - 報名連結開新分頁並帶 rel="noopener noreferrer"
 *  - 報名連結為空時改顯示報名方式文字，不渲染空連結
 *  - 封面 loading="lazy"、decoding="async"、明確寬高比（aspect-[16/9]）防 CLS
 *
 * 2026 視覺升級：髮絲描邊 + 斜切角、hover 景深抬升、斜切日期徽章、
 * 大寫寬字距標籤。顏色全部由 --color-* 變數衍生。
 *
 * T-26：報名區改為「外部連結／報名方式文字」+「站內報名按鈕」兩個並存入口；
 *       前者一行未動（回歸紅線），後者由 EventRegisterAction 渲染。
 */

import Link from "next/link";
import {
  ArrowRight,
  CalendarDays,
  MapPin,
  Ticket,
  Users,
  Wallet,
} from "lucide-react";
import type { Event } from "@/lib/types";
import { feeLabel, type HyroxEvent } from "@/components/hyrox/shared";
import { DEFAULT_PAGES, type SitePageEvents } from "@/lib/content";
import { publicAssetUrl } from "@/lib/assets";
import { formatDate, weekdayLabel } from "@/lib/utils";
import { EventRegisterAction } from "@/components/EventRegisterAction";

/**
 * 報名連結防呆：若 registration_url 指向本站自己（正式網域、當前
 * NEXT_PUBLIC_SITE_URL、localhost），就不渲染成連結——
 * 避免後台誤填自家網址時，訪客點「報名」又跳回同一頁的空循環
 * （2026-09 實測事故：DB 填了 https://msw-street-workout.vercel.app/events）。
 *
 * 2026-11-23 域名切換到 mswmacau.com：舊的 vercel.app 仍然保留判斷，
 * 因為「已經貼在舊活動資料裡的網址」不會因為換域名而自動改變。
 */
function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.toString();
  } catch {
    return null;
  }
}

function isSelfUrl(raw: string): boolean {
  let host: string;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    host = u.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return false; // 非 URL 格式交由既有渲染邏輯處理
  }

  /* 兩個都是本站的正式入口（新域名與舊 vercel 域名並存一段時間） */
  if (host === "msw-street-workout.vercel.app" || host === "mswmacau.com") {
    return true;
  }
  if (host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0") {
    return true;
  }
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL;
  if (siteUrl) {
    try {
      const siteHost = new URL(siteUrl).hostname
        .toLowerCase()
        .replace(/^www\./, "");
      if (host === siteHost) return true;
    } catch {
      // env 格式異常時忽略，不影響其他判斷
    }
  }
  return false;
}

function dateLabel(e: Event): string {
  const start = formatDate(e.event_date);
  if (e.end_date && e.end_date !== e.event_date) {
    return `${start} – ${formatDate(e.end_date)}`;
  }
  return `${start}（週${weekdayLabel(e.event_date)}）`;
}

export function EventCard({
  event,
  labels = DEFAULT_PAGES.events,
  isLoggedIn = false,
  registered = false,
}: {
  event: Event;
  labels?: SitePageEvents;
  /** T-26：會員登入狀態；未登入顯示「登入後報名」連結 */
  isLoggedIn?: boolean;
  /** T-26：該會員是否已報名此活動（顯示「已報名」＋取消報名） */
  registered?: boolean;
}) {
  const cover = publicAssetUrl(event.cover_path);
  const registrationUrl = safeHttpUrl(event.registration_url);
  // 報名連結指向本站時不渲染連結，一律走報名方式文字（無 note 給預設文案）
  const selfPointing = registrationUrl ? isSelfUrl(registrationUrl) : false;
  // 維持原行為：連結與 note 皆為空時整塊不渲染
  const showNote = selfPointing || Boolean(event.registration_note);

  /**
   * HYROX 系列：站內報名入口改連到系列主頁（/hyrox），不走行內報名——
   * HYROX 有自己的三步報名流程（實名資料＋免責聲明＋付款截圖），
   * 行內那個一鍵報名不適用。上方「外部報名連結／報名方式文字」維持原樣。
   * series 只定義在 HyroxEvent（@/lib/types），Event 本身沒有這個欄位，
   * 所以這裡取交集型別讀它；一般活動（series 為 null）行為完全不變。
   */
  const isHyrox = ((event as HyroxEvent).series ?? null) === "hyrox";

  return (
    // fx-weight-card：hover 時下沉＋斜向掃光（街健＝重量感，故意不用上浮）
    // 觸控裝置與 reduced-motion 會自動停用，見 globals.css
    <article className="group relative flex flex-col overflow-hidden border border-white/10 bg-ink-soft z-raise clip-notch-br fx-weight-card">
      <div className="relative aspect-[16/9] overflow-hidden border-b border-white/10 bg-gradient-to-br from-cobalt/40 via-ink-soft to-ink">
        {cover ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={cover}
            alt={event.title}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-cover transition-transform duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-[1.04]"
          />
        ) : (
          <div className="hero-grid absolute inset-0 opacity-40 transition-opacity duration-500 group-hover:opacity-70" />
        )}
        {/* 底部漸層：與內文銜接，避免硬切 */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-ink-soft to-transparent" />
        {/* 斜切日期徽章 */}
        <div className="slab absolute left-3 top-3 inline-flex items-center gap-1.5 border border-vital/50 bg-vital/90 px-3 py-1 text-[11px] font-bold tracking-[0.06em] text-white backdrop-blur-sm">
          <CalendarDays size={13} /> {dateLabel(event)}
        </div>
      </div>

      <div className="flex flex-1 flex-col p-6">
        <h2 className="text-xl font-black leading-snug tracking-tight transition-colors duration-500 group-hover:text-vital-bright">
          {event.title}
        </h2>
        {event.subtitle && (
          <p className="mt-2 text-sm text-white/65">{event.subtitle}</p>
        )}
        {event.body && (
          <p className="mt-3 line-clamp-3 whitespace-pre-line text-sm leading-relaxed text-white/70">
            {event.body}
          </p>
        )}

        <div className="mt-5 space-y-2 border-t border-white/10 pt-4 text-sm text-white/70">
          {event.location && (
            <div className="flex items-center gap-2">
              <MapPin size={15} className="shrink-0 text-vital-bright" />
              <span className="truncate">{event.location}</span>
            </div>
          )}
          <div className="flex items-center gap-2">
            <Users size={15} className="shrink-0 text-vital-bright" />
            {event.capacity ? `名額 ${event.capacity} 人` : "名額未定"}
          </div>
          {/* 費用：一般活動 fee_cents 為 null／0 → 「免費」；HYROX 有實際金額 */}
          <div className="flex items-center gap-2">
            <Wallet size={15} className="shrink-0 text-vital-bright" />
            <span className="min-w-0 truncate">{feeLabel(event.fee_cents)}</span>
          </div>
          {(event.start_time || event.end_time) && (
            <div className="flex items-center gap-2">
              <CalendarDays size={15} className="shrink-0 text-vital-bright" />
              {[event.start_time, event.end_time].filter(Boolean).join(" – ")}
            </div>
          )}
        </div>

        <div className="mt-auto space-y-3 pt-6">
          {/* 既有報名入口：外部連結按鈕／報名方式文字——行為完全不變（回歸紅線） */}
          {registrationUrl && !selfPointing ? (
            <a
              href={registrationUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-base btn-cobalt btn-slab w-full text-sm"
            >
              <Ticket size={16} /> {labels.card_register_label}
            </a>
          ) : showNote ? (
            <div className="border-l-2 border-vital/60 bg-white/[0.03] px-4 py-3 text-sm leading-relaxed text-white/70">
              <span className="mb-1 flex items-center gap-1.5 font-semibold text-white/85">
                <Ticket size={14} className="text-vital-bright" /> {labels.card_note_title}
              </span>
              {event.registration_note ?? labels.card_note_fallback}
            </div>
          ) : null}

          {/* T-26：站內報名入口（與外部連結並存，不互相影響） */}
          {isHyrox ? (
            <Link
              href="/hyrox"
              className="btn-base btn-vital btn-slab min-h-11 w-full text-sm"
            >
              了解 HYROX 系列與報名 <ArrowRight size={16} />
            </Link>
          ) : (
            <EventRegisterAction
              eventId={event.id}
              isLoggedIn={isLoggedIn}
              registered={registered}
            />
          )}
        </div>
      </div>
    </article>
  );
}
