/**
 * src/app/dashboard/profile/page.tsx — 個人資料（ISSUE-77，2026-12-03）
 *
 * 站主要求：「之後可以在『我的帳戶』修改」要真的能改。
 * 這頁只處理名稱／電話／密碼；其他帳戶資訊（積分、優惠券）仍在 /dashboard。
 *
 * 2026-12-17 站主要求：
 *   所有班表活動加設取消功能，放在會員的個人資料內——報名後不去可以在這裡取消，
 *   但活動開始前 1 小時內不能取消（只能聯絡教練）。
 *   → 本頁「我的班表與活動報名」列出即將參加的班表場次（Metal 固定班等）
 *     與戶外 HYROX 報名，各自有「取消報名」按鈕（CancelBookingButton）；
 *     真正的截止線與積分沖銷在 DB RPC（member_cancel_*）。
 *     活動報名同步建立的班表列，引導去「HYROX 報名」頁籤取消（同一個本體）。
 *
 * 守衛：/dashboard/* 由 src/proxy.ts 的 matcher 保護（未登入會導去 /login）。
 */

import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, ArrowRight } from "lucide-react";
import {
  createClient,
  getCurrentProfile,
  getCurrentUser,
} from "@/lib/supabase/server";
import { formatDate, todayISO, weekdayLabel } from "@/lib/utils";
import { isCancelTooLate } from "@/lib/cancel-window";
import { CancelBookingButton } from "@/components/member/CancelBookingButton";
import { ProfileForm } from "./_components/ProfileForm";
import "../../public-ui.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "個人資料",
};

/** 「我的班表與活動報名」的一列（班表 training_checkins 或 HYROX event_registrations） */
type UpcomingBooking = {
  key: string;
  kind: "training" | "hyrox";
  id: string;
  title: string;
  date: string;
  startTime: string | null;
  endTime: string | null;
  location: string | null;
  status: string;
  /** 活動報名同步建立的班表列 → 要引導去 HYROX 頁籤取消 */
  viaEvent: boolean;
};

const STATUS_LABEL: Record<string, string> = {
  pending: "待確認",
  approved: "已確認",
  cancel_requested: "已申請取消 · 待核實",
  registered: "已報名",
};

function clock(value: string | null | undefined): string {
  if (!value) return "";
  return String(value).slice(0, 5);
}

export default async function ProfilePage() {
  const [profile, user] = await Promise.all([getCurrentProfile(), getCurrentUser()]);

  /* ---- 即將參加的班表／HYROX 報名（可取消）---- */
  let upcoming: UpcomingBooking[] = [];
  if (profile) {
    const supabase = await createClient();
    if (supabase) {
      const today = todayISO();
      const [trainRes, hxRes] = await Promise.all([
        supabase
          .from("training_checkins")
          .select(
            "id,status,session:training_sessions(id,session_date,start_time,end_time,title,status,location,location_override,event_id)"
          )
          .eq("user_id", profile.id)
          .in("status", ["pending", "approved", "cancel_requested"])
          .order("created_at", { ascending: false })
          .limit(50),
        supabase
          .from("event_registrations")
          .select(
            "id,status,event:events!inner(id,title,series,event_date,start_time,location)"
          )
          .eq("user_id", profile.id)
          .eq("event.series", "hyrox")
          .in("status", ["registered", "cancel_requested"])
          .order("created_at", { ascending: false })
          .limit(50),
      ]);

      type TrainRow = {
        id: string;
        status: string;
        session: {
          id: string;
          session_date: string;
          start_time: string | null;
          end_time: string | null;
          title: string | null;
          status: string | null;
          location: string | null;
          location_override: string | null;
          event_id: string | null;
        } | null;
      };
      type HxRow = {
        id: string;
        status: string;
        event: {
          id: string;
          title: string;
          event_date: string | null;
          start_time: string | null;
          location: string | null;
        } | null;
      };

      const list: UpcomingBooking[] = [];

      /*
       * HYROX 報名時系統會同步建一條班表列（session.event_id 指回活動）。
       * 下面會把「活動報名」本體列出（有取消按鈕），所以先收集活動 id，
       * 同一場活動的班表列就不再重複列一次，避免會員見到兩行同一個活動。
       */
      const hyroxEventIds = new Set<string>();
      for (const r of ((hxRes.data as unknown as HxRow[]) ?? [])) {
        const e = r.event;
        if (!e || !e.event_date || e.event_date < today) continue;
        hyroxEventIds.add(e.id);
      }

      for (const r of ((trainRes.data as unknown as TrainRow[]) ?? [])) {
        const s = r.session;
        if (!s || s.status === "cancelled") continue;
        if (!s.session_date || s.session_date < today) continue;
        if (s.event_id && hyroxEventIds.has(s.event_id)) continue;
        list.push({
          key: `t-${r.id}`,
          kind: "training",
          id: r.id,
          title: s.title ?? "訓練場次",
          date: s.session_date,
          startTime: s.start_time,
          endTime: s.end_time,
          location: s.location_override ?? s.location ?? null,
          status: r.status,
          viaEvent: Boolean(s.event_id),
        });
      }

      for (const r of ((hxRes.data as unknown as HxRow[]) ?? [])) {
        const e = r.event;
        if (!e || !e.event_date || e.event_date < today) continue;
        list.push({
          key: `h-${r.id}`,
          kind: "hyrox",
          id: r.id,
          title: e.title,
          date: e.event_date,
          startTime: e.start_time,
          endTime: null,
          location: e.location ?? null,
          status: r.status,
          viaEvent: false,
        });
      }

      list.sort((a, b) => {
        const ad = `${a.date} ${clock(a.startTime)}`;
        const bd = `${b.date} ${clock(b.startTime)}`;
        return ad < bd ? -1 : ad > bd ? 1 : 0;
      });
      upcoming = list;
    }
  }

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

        {/* 2026-12-14：全部報名／過往紀錄／取消與成績編輯的入口 */}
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
            instagram={profile?.instagram ?? ""}
          />
        </div>

        {/* ===== 我的班表與活動報名（可取消；開始前 1 小時截止） ===== */}
        <section className="mt-10" aria-labelledby="my-bookings-title">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2
              id="my-bookings-title"
              className="text-lg font-black tracking-tight md:text-xl"
            >
              我的班表與活動報名
            </h2>
            <Link
              href="/dashboard/records"
              className="inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-white/60 transition hover:text-white"
            >
              全部紀錄 <ArrowRight size={13} aria-hidden />
            </Link>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-white/55">
            不去可以在這裡取消（開始前 1 小時截止，之後請直接聯絡教練）。
          </p>

          {upcoming.length === 0 ? (
            <p className="mt-3 border border-dashed border-white/15 px-4 py-6 text-center text-xs text-white/55">
              暫無即將參加的班表或 HYROX 場次。
            </p>
          ) : (
            <ul className="mt-3 space-y-3">
              {upcoming.map((b) => {
                const tooLate =
                  !b.date || isCancelTooLate(b.date, b.startTime);
                const timeText = [clock(b.startTime), clock(b.endTime)]
                  .filter(Boolean)
                  .join("–");
                return (
                  <li
                    key={b.key}
                    className="border border-[var(--line-fine)] bg-white/[0.03] p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="break-words text-sm font-bold text-white/90">
                          {b.title}
                        </p>
                        <p className="mt-0.5 break-words text-xs text-white/55">
                          {formatDate(b.date)}（週{weekdayLabel(b.date)}）
                          {timeText ? ` · ${timeText}` : ""}
                          {b.location ? ` · ${b.location}` : ""}
                        </p>
                      </div>
                      <span className="slab border border-white/20 bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-white/70">
                        {STATUS_LABEL[b.status] ?? b.status}
                      </span>
                    </div>

                    {b.viaEvent ? (
                      <p className="mt-2 text-xs leading-relaxed text-white/50">
                        此場次屬活動報名，請到{" "}
                        <Link
                          href="/dashboard/records?tab=hyrox"
                          className="font-semibold text-accent-blue underline underline-offset-4 hover:text-white"
                        >
                          HYROX 報名
                        </Link>{" "}
                        頁籤取消。
                      </p>
                    ) : tooLate ? (
                      <p className="mt-2 text-xs leading-relaxed text-white/45">
                        已過取消截止時間（開始前 1 小時），請直接聯絡教練。
                      </p>
                    ) : (
                      <div className="mt-3">
                        <CancelBookingButton
                          kind={b.kind}
                          id={b.id}
                          title={`${b.title}（${b.date}）`}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
