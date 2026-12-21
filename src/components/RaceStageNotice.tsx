/**
 * src/components/RaceStageNotice.tsx — 登入後賽事階段提示條（§14.1.4）
 *
 * Owner：方砚（frontend-engineer）｜規格：plan §14.1.4、§14.5 #112–#113
 *
 * 同 ProfileCompletionNotice 同一個做法：
 *   · 一條提示條（唔擋操作、唔係彈窗）
 *   · 一次只出一條（優先序由呼叫端決定：P1 needs_info ＞ P2 有 open 賽事未報名）
 *   · 唔可關、唔用 localStorage、零 client state（Server Component 直接渲染）
 *   · 唔含姓名／電話（P1 固定文案；P2 用賽事名，屬公開資料）
 *
 * 顯示與否（資料已在手）由呼叫端（dashboard/page.tsx）判斷；本元件只負責畫面。
 */

import Link from "next/link";
import { BellRing } from "lucide-react";

export type RaceStageNoticeProps = {
  /** needs_info＝P1（補資料）；open＝P2（有 open 賽事未報名） */
  kind: "needs_info" | "open";
  /** 一句話文案（例：「你的賽事報名需要補資料」／「{賽事名稱} 現正接受報名」） */
  message: string;
  /** 右邊連結文字（「去補資料」／「去報名」） */
  ctaLabel: string;
  /** 連結目標：P1 → /races/{event_id}/register；P2 → /races/{slug} */
  href: string;
};

export function RaceStageNotice({
  kind,
  message,
  ctaLabel,
  href,
}: RaceStageNoticeProps) {
  return (
    <div
      role="region"
      aria-label="賽事提示"
      data-race-stage-notice={kind}
      className="slab mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border border-cobalt/40 bg-cobalt/10 px-4 py-3"
    >
      <p className="flex min-w-0 items-start gap-2 text-sm leading-relaxed text-blue-100">
        <BellRing
          size={17}
          aria-hidden
          className="mt-0.5 shrink-0 text-accent-blue"
        />
        <span className="min-w-0 break-words">{message}</span>
      </p>
      <Link
        href={href}
        className="inline-flex min-h-11 shrink-0 items-center text-sm font-semibold text-accent-blue underline-offset-4 transition hover:text-white hover:underline"
      >
        {ctaLabel}
      </Link>
    </div>
  );
}
