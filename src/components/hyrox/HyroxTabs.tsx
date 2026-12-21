/**
 * src/components/hyrox/HyroxTabs.tsx — HYROX hub 分頁條（§2.2／§4.F.1）
 *
 * Owner：方砚（frontend-engineer）｜規格：plan §2.2、§4.F.1、§4.F.2 #2–#3
 *
 * 兩條分頁：
 *   · 戶外 HYROX 訓練 → /hyrox（active="training"，/hyrox 頁頂）
 *   · HYROX 比賽場次 → /races（active="races"，/races 列表頁頂）
 *
 * 純 Server Component（唔使 client state）：active 由頁面傳入，直接落 aria-current="page"。
 * 觸控：每粒 min-h-12（48px ≥ 44px）；390 兩欄等寬、文字置中唔會撐爆。
 */

import Link from "next/link";
import { CalendarDays, Check } from "lucide-react";

type Props = { active: "training" | "races" };

const BASE =
  "flex min-h-12 min-w-0 items-center justify-center gap-2 border px-3 py-2 text-center text-sm font-bold leading-tight transition-colors";

const ON = "border-vital bg-vital text-white";
const OFF =
  "border-transparent text-white/70 hover:bg-white/[0.06] hover:text-white";

export function HyroxTabs({ active }: Props) {
  return (
    <nav
      aria-label="HYROX 分頁"
      data-hyrox-tabs={active}
      className="mb-6 grid grid-cols-2 gap-2 border border-white/10 bg-white/[0.03] p-2"
    >
      <Link
        href="/hyrox"
        aria-current={active === "training" ? "page" : undefined}
        className={`${BASE} ${active === "training" ? ON : OFF}`}
      >
        <Check size={15} aria-hidden className="flex-none" />
        <span className="min-w-0">戶外 HYROX 訓練</span>
      </Link>
      <Link
        href="/races"
        aria-current={active === "races" ? "page" : undefined}
        className={`${BASE} ${active === "races" ? ON : OFF}`}
      >
        <CalendarDays size={15} aria-hidden className="flex-none" />
        <span className="min-w-0">HYROX 比賽場次</span>
      </Link>
    </nav>
  );
}
