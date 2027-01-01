/**
 * src/app/races/_components/RaceStagesCard.tsx — 賽事頁「賽事進度」三段總覽卡（§14.2）
 *
 * Owner：方砚（frontend-engineer）｜規格：plan §14.1.3、§14.2、§14.5（#84–#106、#114）
 *
 * 【只收 props，唔自己查】
 * 會員資料由頁面（Server Component）用帶 cookie 的 client 查好再傳入：
 *   · signedIn=false（訪客）→ 頁面唔查任何 race_registrations，此卡只顯示「登入後查看你的報名」
 *   · registration=null（已登入、未報名）→「尚未報名」＋（open 先有）「報名」掣
 *   · registration 有值 → 4 行摘要（參賽組別／隊友／攝影收費服務／報名狀態）＋狀態掣
 *
 * 【只顯示 4 行摘要】唔顯示姓名、電話、admin_note、payment_proof_path（要改就按掣入報名表）。
 * 【② 賽前準備推遲】固定顯示「未開放」，唔出任何連結（/prepare 未建，唔好出死連結）。
 * 【③ 賽後回顧】按 raceIsOver／raceShowsAlbum（單一事實來源：_data.ts）顯示三態。
 */

import Link from "next/link";
import { ArrowDown, ArrowRight, Camera, LogIn } from "lucide-react";
import {
  RACE_STAGE1_CANCELLED,
  RACE_STAGE1_CTA,
  RACE_STAGE2_NOTE,
  RACE_STAGE2_STATUS,
  RACE_STAGE3_ALBUM_CTA,
  RACE_STAGE3_EARLY_NOTE,
  RACE_STAGE3_STATUS,
  RACE_STAGE_LABELS,
  stage1Rows,
  type StageRegistrationLike,
} from "@/lib/race-stages";
import {
  raceHasAlbum,
  raceIsOver,
  raceShowsAlbum,
  type Race,
  type RaceAlbumLink,
} from "../_data";

type Props = {
  race: Pick<Race, "slug" | "status" | "dateStart" | "dateEnd" | "albumUrl">;
  albumLinks: readonly RaceAlbumLink[];
  /** 已登入？false = 訪客（頁面唔會查任何個人報名） */
  signedIn: boolean;
  /** 已登入者本場的報名（含已取消）；未報名／訪客 → null */
  registration: StageRegistrationLike | null;
  /** ② 賽前準備（賽前須知與注意事項）是否已上架開放按鈕 */
  prepOpen?: boolean;
};

const CARD = "flex min-w-0 flex-col border border-white/10 bg-ink-soft/70 p-3.5";
const CARD_NEXT = "flex min-w-0 flex-col border border-white/10 bg-white/[0.02] p-3.5";
const CARD_DONE = "flex min-w-0 flex-col border border-emerald-400/30 bg-ink-soft/70 p-3.5";
const STAGE_NO =
  "inline-flex h-[22px] w-[22px] flex-none items-center justify-center rounded-full border border-white/25 text-[11px] font-extrabold leading-none text-white/80";
const MUTED = "mt-2.5 text-sm font-extrabold leading-relaxed text-white/45";
const SMALL = "mt-1 text-[11.5px] leading-relaxed text-white/45";
const STATUS_PILL_DONE =
  "shrink-0 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300";

function Cta({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <div className="mt-auto flex flex-wrap gap-2 pt-3">
      <Link
        href={href}
        className="btn-base btn-vital btn-slab min-h-11 w-full text-sm"
      >
        {children}
        <ArrowRight size={15} aria-hidden />
      </Link>
    </div>
  );
}

export function RaceStagesCard({
  race,
  albumLinks,
  signedIn,
  registration,
  prepOpen = false,
}: Props) {
  const over = raceIsOver(race);
  const hasAlbum = raceHasAlbum(race, albumLinks);
  const showsAlbum = raceShowsAlbum(race, albumLinks);

  const cancelled = registration?.status === "cancelled";
  const registerHref = `/races/${race.slug}/register`;
  const loginHref = `/login?next=${encodeURIComponent(`/races/${race.slug}`)}`;
  const canEdit = race.status === "open";

  return (
    <section
      aria-labelledby="race-stages-title"
      data-race-stages=""
      className="mt-6 border border-vital/45 bg-gradient-to-br from-vital/10 via-ink-soft to-ink-soft p-4 md:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="eyebrow">我的賽事進度</span>
        {signedIn && registration && !cancelled && (
          <span
            className={
              registration.status === "confirmed"
                ? STATUS_PILL_DONE
                : "shrink-0 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-bold text-amber-200"
            }
          >
            {stage1Rows(registration).find((r) => r.label === "報名狀態")?.value ??
              registration.status}
          </span>
        )}
      </div>
      <h2
        id="race-stages-title"
        className="mt-1.5 text-base font-black tracking-tight text-white"
      >
        賽事進度
      </h2>

      <ol className="mt-3 grid gap-2.5 md:grid-cols-3">
        {/* ── ① 賽前統計 ─────────────────────────────────────── */}
        <li
          data-stage="1"
          className={
            signedIn && registration && !cancelled ? CARD_DONE : CARD
          }
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className={STAGE_NO} aria-hidden>
              ①
            </span>
            <h3 className="min-w-0 text-sm font-black text-white">
              {RACE_STAGE_LABELS[1]}
            </h3>
          </div>

          {!signedIn ? (
            <>
              <p className="mt-2.5 text-[15px] font-black leading-snug text-white/85">
                {RACE_STAGE1_CTA.signedOut}
              </p>
              <Cta href={loginHref}>
                <LogIn size={15} aria-hidden />
                {RACE_STAGE1_CTA.signIn}
              </Cta>
            </>
          ) : !registration ? (
            <>
              <p className="mt-2.5 text-[15px] font-black leading-snug text-white/85">
                {RACE_STAGE1_CTA.notRegistered}
              </p>
              {canEdit ? (
                <Cta href={registerHref}>{RACE_STAGE1_CTA.register}</Cta>
              ) : (
                <p className={SMALL}>{RACE_STAGE1_CTA.closed}</p>
              )}
            </>
          ) : cancelled ? (
            <p className="mt-2.5 text-[13px] font-semibold leading-relaxed text-white/65">
              {RACE_STAGE1_CANCELLED}
            </p>
          ) : (
            <>
              <dl className="mt-2.5 flex flex-col gap-1.5">
                {stage1Rows(registration).map((row) => (
                  <div
                    key={row.label}
                    className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-dashed border-white/[0.08] pb-1.5 last:border-b-0 last:pb-0"
                  >
                    <dt className="flex-none text-[11.5px] text-white/50">
                      {row.label}
                    </dt>
                    <dd className="m-0 min-w-0 break-words text-right text-[13px] font-extrabold text-white/90">
                      {row.value}
                    </dd>
                  </div>
                ))}
              </dl>
              <Cta href={registerHref}>
                {canEdit ? RACE_STAGE1_CTA.edit : RACE_STAGE1_CTA.readonly}
              </Cta>
            </>
          )}
        </li>

        {/* ── ② 賽前準備（由後台「賽前須知與注意事項」上架／下架控制）───────────── */}
        <li
          data-stage="2"
          className={prepOpen ? CARD_DONE : CARD_NEXT}
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className={STAGE_NO} aria-hidden>
              ②
            </span>
            <h3 className="min-w-0 text-sm font-black text-white">
              {RACE_STAGE_LABELS[2]}
            </h3>
            {prepOpen && (
              <span className={`ml-auto ${STATUS_PILL_DONE}`}>已開放</span>
            )}
          </div>
          {prepOpen ? (
            <>
              <p className="mt-2.5 text-[13px] font-semibold leading-relaxed text-white/75">
                已開放查閱註冊、場地圈數與比賽留意事項。
              </p>
              <Cta href={`/races/${race.slug}/prep`}>查看賽前須知</Cta>
            </>
          ) : (
            <>
              <p className={MUTED}>{RACE_STAGE2_STATUS}</p>
              <p className={SMALL}>{RACE_STAGE2_NOTE}</p>
            </>
          )}
        </li>

        {/* ── ③ 賽後回顧 ─────────────────────────────────────── */}
        <li
          data-stage="3"
          className={showsAlbum && hasAlbum ? CARD_DONE : CARD_NEXT}
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className={STAGE_NO} aria-hidden>
              ③
            </span>
            <h3 className="min-w-0 text-sm font-black text-white">
              {RACE_STAGE_LABELS[3]}
            </h3>
            {showsAlbum && hasAlbum && (
              <span className={`ml-auto ${STATUS_PILL_DONE}`}>
                {RACE_STAGE3_STATUS.open}
              </span>
            )}
          </div>

          {showsAlbum && hasAlbum ? (
            <div className="mt-auto flex flex-wrap gap-2 pt-3">
              <a
                href="#album"
                className="btn-base btn-vital btn-slab min-h-11 w-full text-sm"
              >
                <Camera size={15} aria-hidden />
                {RACE_STAGE3_ALBUM_CTA}
                <ArrowDown size={15} aria-hidden />
              </a>
            </div>
          ) : over || race.status === "photos" ? (
            <p className={MUTED}>{RACE_STAGE3_STATUS.pending}</p>
          ) : (
            <>
              <p className={MUTED}>{RACE_STAGE3_STATUS.early}</p>
              <p className={SMALL}>{RACE_STAGE3_EARLY_NOTE}</p>
            </>
          )}
        </li>
      </ol>
    </section>
  );
}
