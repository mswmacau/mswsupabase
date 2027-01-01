/**
 * src/app/dashboard/records/page.tsx — 我的紀錄（2026-12-14 站主要求）
 *
 * 站主要求：
 *   1. 個人頁永久顯示全部報名＋過往紀錄＋上載的跑步／HYROX 數據；
 *      用分頁展示，不以筆數截走任何紀錄。
 *   2. 班表活動（Metal 固定班＋戶外 HYROX）2026-12-17 起可在此自行取消：
 *      即時釋放名額，開始前 1 小時截止（之後只能聯絡教練）。
 *   3. HYROX 成績可在此編輯；已上榜的修改需管理員核對才生效。
 *
 * 守衛：/dashboard/* 由 src/proxy.ts matcher 保護（未登入導去 /login）。
 * 所有查詢都帶 user_id 條件，RLS 再擋一層；本頁不顯示他人資料。
 *
 * 為什麼用 select("*")：本頁要顯示管理員核實後才出現的取消／待核欄位；
 * 用 * 可以讓「migration 未貼」時照常運作（欄位不存在就不會出現在回傳），
 * 不會整頁 400。
 */

import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { createClient, getCurrentProfile } from "@/lib/supabase/server";
import { attachImageUrls } from "@/lib/queries";
import { RunSubmissionList } from "@/components/RunSubmissionList";
import { formatDate, weekdayLabel } from "@/lib/utils";
import { isCancelTooLate } from "@/lib/cancel-window";
import { formatFinish } from "@/lib/hyrox-format";
import type { MyHyroxResultRow, RunSubmission } from "@/lib/types";
import { CancelBookingButton } from "@/components/member/CancelBookingButton";
import { entryLabels, photographerLine } from "@/lib/race-stages";
import { HyroxResultEditDialog } from "./_components/HyroxResultEditDialog";
import "../../public-ui.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "我的紀錄" };

const TABS = [
  { key: "races", label: "賽事報名" },
  { key: "hyrox", label: "HYROX 報名" },
  { key: "runs", label: "跑步紀錄" },
  { key: "results", label: "HYROX 成績" },
  { key: "training", label: "訓練紀錄" },
] as const;
type TabKey = (typeof TABS)[number]["key"];

const PAGE_SIZE = 20;

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function Pill({
  tone = "neutral",
  children,
}: {
  tone?: "neutral" | "ok" | "warn" | "danger" | "muted";
  children: React.ReactNode;
}) {
  const cls =
    tone === "ok"
      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
      : tone === "warn"
        ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
        : tone === "danger"
          ? "border-red-500/40 bg-red-500/10 text-red-300"
          : tone === "muted"
            ? "border-white/15 bg-white/5 text-white/50"
            : "border-white/20 bg-white/5 text-white/70";
  return (
    <span className={`slab inline-flex items-center border px-2.5 py-1 text-[11px] font-semibold ${cls}`}>
      {children}
    </span>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <li className="border border-[var(--line-fine)] bg-white/[0.03] p-4 md:p-5">{children}</li>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <div className="border border-dashed border-white/15 px-4 py-14 text-center">
      <p className="text-sm text-white/70">{text}</p>
    </div>
  );
}

function Pager({
  tab,
  page,
  pageCount,
  total,
}: {
  tab: TabKey;
  page: number;
  pageCount: number;
  total: number;
}) {
  if (pageCount <= 1) {
    return (
      <p className="text-xs text-white/45">
        共 {total} 筆
      </p>
    );
  }
  const href = (p: number) => `/dashboard/records?tab=${tab}&page=${p}`;
  return (
    <nav aria-label="分頁" className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-xs text-white/50">
        共 {total} 筆 · 第 {page} / {pageCount} 頁
      </p>
      <div className="flex gap-2">
        {page > 1 && (
          <Link href={href(page - 1)} className="btn-base btn-ghost min-h-11 px-4 text-sm">
            上一頁
          </Link>
        )}
        {page < pageCount && (
          <Link href={href(page + 1)} className="btn-base btn-ghost min-h-11 px-4 text-sm">
            下一頁 <ArrowRight size={14} />
          </Link>
        )}
      </div>
    </nav>
  );
}

/* ------------------------------------------------------------------ */
/* 頁面                                                                */
/* ------------------------------------------------------------------ */

export default async function RecordsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; page?: string }>;
}) {
  const sp = await searchParams;
  const profile = await getCurrentProfile();
  // 第二道防線（proxy 已處理未登入）：登入後要回到同一個分頁，
  // 不能只帶 /dashboard/records，否則 ?tab=hyrox 會掉回預設「賽事報名」。
  if (!profile) {
    const qs = sp.tab ? `?tab=${encodeURIComponent(sp.tab)}` : "";
    redirect(`/login?next=${encodeURIComponent(`/dashboard/records${qs}`)}`);
  }

  const tab: TabKey = (TABS as readonly { key: string }[]).some((t) => t.key === sp.tab)
    ? (sp.tab as TabKey)
    : "races";
  const page = Math.max(1, Math.floor(Number(sp.page ?? "1")) || 1);
  const from = (page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;

  const supabase = await createClient();
  if (!supabase) {
    return (
      <div className="pub-shell pub-band-0 pub-pad">
        <div className="container-msw max-w-3xl">
          <p className="text-sm text-white/70">尚未連接資料庫，暫時無法顯示紀錄。</p>
        </div>
      </div>
    );
  }

  let body: React.ReactNode = null;
  let total = 0;

  /* ---------------- 賽事報名 ---------------- */
  if (tab === "races") {
    /*
     * §14.3.3／§14.6 降級：needs_photographer 係 migration-20261221a 新欄。
     * 未貼時 select 會整支 42703／PGRST204 → 剝走該欄用原字串重試一次
     * （唔可以照抄 lib/races.ts，嗰邊係自己一支；呢度係 raw select，要自己退）。
     */
    const RACES_SELECT_BASE =
      "id,event_id,full_name,status,payment_status,needs_bus,bus_seats," +
      "needs_lodging,lodging_people,lodging_nights,created_at," +
      "race_entries(id,category_id,teammate_names,race_categories(name,day))";
    const RACES_SELECT_WITH_PHOTOGRAPHER =
      "id,event_id,full_name,status,payment_status,needs_bus,bus_seats," +
      "needs_lodging,lodging_people,lodging_nights,needs_photographer,created_at," +
      "race_entries(id,category_id,teammate_names,race_categories(name,day))";
    const isMissingColumn = (err: unknown): boolean => {
      if (typeof err !== "object" || err === null) return false;
      const code = (err as { code?: unknown }).code;
      if (code === "42703" || code === "PGRST204") return true;
      const msg = String((err as { message?: unknown }).message ?? "");
      return /column .* does not exist|could not find the .*column/i.test(msg);
    };
    const runRaces = (cols: string) =>
      supabase
        .from("race_registrations")
        .select(cols, { count: "exact" })
        .eq("user_id", profile.id)
        .order("created_at", { ascending: false })
        .range(from, to);

    let raceRes = await runRaces(RACES_SELECT_WITH_PHOTOGRAPHER);
    if (raceRes.error && isMissingColumn(raceRes.error)) {
      raceRes = await runRaces(RACES_SELECT_BASE);
    }
    const { data, count } = raceRes;

    total = count ?? 0;

    type Row = {
      id: string;
      event_id: string;
      full_name: string | null;
      status: string;
      payment_status: string | null;
      needs_bus: boolean | null;
      bus_seats: number | null;
      needs_lodging: boolean | null;
      lodging_people: number | null;
      lodging_nights: number | null;
      /** a 檔未貼 → undefined（唔顯示「攝影收費服務」該行，唔顯示假「不需要」） */
      needs_photographer?: boolean | null;
      created_at: string;
      race_entries?: Array<{
        id: string;
        teammate_names: string | null;
        race_categories?: { name: string | null; day?: string | null } | null;
      }>;
    };
    const rows = (data as unknown as Row[]) ?? [];

    const eventIds = Array.from(new Set(rows.map((r) => r.event_id)));
    const titles = new Map<
      string,
      {
        title: string;
        event_date: string;
        end_date: string | null;
        /** 對外短網址代稱（SQL 未貼／未設 → null，連結 fallback event_id） */
        slug: string | null;
      }
    >();
    if (eventIds.length > 0) {
      const readEvents = (cols: string) =>
        supabase.from("events").select(cols).in("id", eventIds);
      let evRes = await readEvents("id,title,event_date,end_date,slug");
      if (evRes.error) {
        // events.slug 未貼（42703／PGRST204）→ 用原本欄位清單重試一次
        evRes = await readEvents("id,title,event_date,end_date");
      }
      for (const e of (evRes.data as unknown as Array<{
        id: string;
        title: string;
        event_date: string;
        end_date: string | null;
        slug?: string | null;
      }>) ?? []) {
        titles.set(e.id, { ...e, slug: e.slug ?? null });
      }
    }

    const STATUS: Record<string, { label: string; tone: "ok" | "warn" | "danger" | "muted" }> = {
      submitted: { label: "待確認", tone: "warn" },
      confirmed: { label: "已確認", tone: "ok" },
      needs_info: { label: "需補資料", tone: "danger" },
      cancelled: { label: "已取消", tone: "muted" },
    };

    body = rows.length === 0 ? (
      <Empty text="暫未報名任何賽事。" />
    ) : (
      <ul className="space-y-3">
        {rows.map((r) => {
          const ev = titles.get(r.event_id) ?? null;
          const badge = STATUS[r.status] ?? { label: r.status, tone: "muted" as const };
          /* §14.3.3：參賽項目帶日期（name · 1 月 9 日）；攝影收費服務行用共用 helper 出字
             （needs_photographer 非 boolean＝a 檔未貼 → 唔出該行，唔顯示假「不需要」） */
          const mappedEntries = (r.race_entries ?? []).map((e) => ({
            teammate_names: e.teammate_names,
            category: e.race_categories ?? null,
          }));
          const entriesLabel =
            mappedEntries.length > 0 ? entryLabels(mappedEntries) : "—";
          const photoLine = photographerLine(r.needs_photographer);
          return (
            <Card key={r.id}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="break-words font-bold">{ev?.title ?? "賽事資料暫未公開"}</p>
                  <p className="mt-0.5 text-xs text-white/55">
                    {ev
                      ? ev.end_date && ev.end_date !== ev.event_date
                        ? `${formatDate(ev.event_date)}–${formatDate(ev.end_date)}`
                        : formatDate(ev.event_date)
                      : "日期未公開"}
                    {" · "}報名於 {formatDate(r.created_at)}
                  </p>
                </div>
                <Pill tone={badge.tone}>{badge.label}</Pill>
              </div>

              <dl className="mt-3 grid gap-x-5 gap-y-1.5 text-sm sm:grid-cols-2">
                <div className="flex min-w-0 gap-2 sm:col-span-2">
                  <dt className="flex-none text-white/45">參賽項目</dt>
                  <dd className="min-w-0 break-words text-white/80">
                    {entriesLabel}
                  </dd>
                </div>
                {/* §12／§14.3.3：換走「巴士」「住宿」兩格 → 攝影收費服務（需要／不需要） */}
                {photoLine && (
                  <div className="flex min-w-0 gap-2 sm:col-span-2">
                    <dd className="min-w-0 break-words text-white/80">
                      {photoLine}
                    </dd>
                  </div>
                )}
              </dl>

              {r.status !== "cancelled" && (
                <div className="mt-3">
                  <Link
                    href={`/races/${ev?.slug ?? r.event_id}/register`}
                    className="btn-base btn-ghost min-h-11 px-4 text-sm"
                  >
                    查看／修改報名
                  </Link>
                </div>
              )}
            </Card>
          );
        })}
      </ul>
    );
  }

  /* ---------------- HYROX 報名 ---------------- */
  if (tab === "hyrox") {
    const { data, count } = await supabase
      .from("event_registrations")
      .select(
        "*, event:events!inner(id,title,series,event_date,start_time,end_time,location,fee_cents)",
        { count: "exact" }
      )
      .eq("user_id", profile.id)
      .eq("event.series", "hyrox")
      .order("created_at", { ascending: false })
      .range(from, to);

    total = count ?? 0;

    type Row = {
      id: string;
      status: string;
      payment_status: string | null;
      selected_tier_label?: string | null;
      created_at: string;
      cancel_requested_at?: string | null;
      cancel_reason?: string | null;
      cancel_decided_at?: string | null;
      cancel_admin_note?: string | null;
      event: {
        id: string;
        title: string;
        event_date: string | null;
        start_time: string | null;
        end_time: string | null;
        location: string | null;
      } | null;
    };
    const rows = (data as unknown as Row[]) ?? [];

    body = rows.length === 0 ? (
      <Empty text="暫未報名任何 HYROX 場次。" />
    ) : (
      <ul className="space-y-3">
        {rows.map((r) => {
          const ev = r.event;
          const date = ev?.event_date ?? "";
          // 2026-12-17：截止線改為「開始前 1 小時」（澳門時區），唔再係當日一刀切
          const tooLate = !date || isCancelTooLate(date, ev?.start_time ?? null);
          const badge =
            r.status === "cancelled"
              ? { label: "已取消（名額已釋放）", tone: "muted" as const }
              : r.status === "cancel_requested"
                ? { label: "已申請取消 · 待管理員核實", tone: "warn" as const }
                : { label: "已報名", tone: "ok" as const };
          return (
            <Card key={r.id}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="break-words font-bold">{ev?.title ?? "HYROX 場次"}</p>
                  <p className="mt-0.5 text-xs text-white/55">
                    {date
                      ? `${formatDate(date)}（週${weekdayLabel(date)}）${
                          ev?.start_time ? ` · ${String(ev.start_time).slice(0, 5)}` : ""
                        }`
                      : "日期待定"}
                    {ev?.location ? ` · ${ev.location}` : ""}
                  </p>
                </div>
                <Pill tone={badge.tone}>{badge.label}</Pill>
              </div>

              <dl className="mt-3 grid gap-x-5 gap-y-1.5 text-sm sm:grid-cols-2">
                <div className="flex min-w-0 gap-2">
                  <dt className="flex-none text-white/45">方案</dt>
                  <dd className="text-white/80">{r.selected_tier_label ?? "—"}</dd>
                </div>
                <div className="flex min-w-0 gap-2">
                  <dt className="flex-none text-white/45">付款</dt>
                  <dd className="text-white/80">
                    {r.payment_status === "confirmed"
                      ? "已確認"
                      : r.payment_status === "pending_review"
                        ? "待核對"
                        : r.payment_status === "not_required"
                          ? "免費"
                          : r.payment_status === "rejected"
                            ? "已退回"
                            : "—"}
                  </dd>
                </div>
              </dl>

              {r.cancel_requested_at && (
                <p className="mt-2 break-words text-xs text-amber-300/90">
                  {r.status === "cancelled"
                    ? `已於 ${formatDate(r.cancel_requested_at)} 取消`
                    : `已於 ${formatDate(r.cancel_requested_at)} 申請取消`}
                  {r.cancel_reason ? `：${r.cancel_reason}` : ""}
                </p>
              )}
              {r.cancel_admin_note && (
                <p className="mt-1 break-words text-xs text-white/55">
                  管理員備註：{r.cancel_admin_note}
                </p>
              )}

              {(r.status === "registered" || r.status === "cancel_requested") && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {tooLate ? (
                    <p className="text-xs text-white/45">
                      已過取消截止時間（開始前 1 小時），請直接聯絡教練。
                    </p>
                  ) : (
                    <CancelBookingButton
                      kind="hyrox"
                      id={r.id}
                      title={`${ev?.title ?? "HYROX 場次"} ${date ? `（${date}）` : ""}`}
                    />
                  )}
                </div>
              )}
            </Card>
          );
        })}
      </ul>
    );
  }

  /* ---------------- 跑步紀錄 ---------------- */
  if (tab === "runs") {
    const { data, count } = await supabase
      .from("run_submissions")
      .select("*", { count: "exact" })
      .eq("user_id", profile.id)
      .order("created_at", { ascending: false })
      .range(from, to);

    total = count ?? 0;
    const rows = await attachImageUrls((data as RunSubmission[]) ?? []);

    body =
      rows.length === 0 ? (
        <Empty text="尚未上載跑步紀錄。" />
      ) : (
        <RunSubmissionList items={rows} />
      );
  }

  /* ---------------- HYROX 成績 ---------------- */
  if (tab === "results") {
    const { data, count } = await supabase
      .from("hyrox_results")
      .select("*, division:hyrox_divisions(label,team_size)", { count: "exact" })
      .eq("user_id", profile.id)
      .order("created_at", { ascending: false })
      .range(from, to);

    total = count ?? 0;

    type Row = MyHyroxResultRow & {
      division?: { label: string | null; team_size: number | null } | null;
    };
    const rows = (data as unknown as Row[]) ?? [];

    const STATUS: Record<
      string,
      { label: string; tone: "ok" | "warn" | "danger" }
    > = {
      approved: { label: "已確認（已上榜）", tone: "ok" },
      pending: { label: "待確認", tone: "warn" },
      rejected: { label: "已拒絕", tone: "danger" },
    };

    body = rows.length === 0 ? (
      <Empty text="尚未提交 HYROX 成績。" />
    ) : (
      <ul className="space-y-3">
        {rows.map((r) => {
          const badge = STATUS[r.status] ?? { label: r.status, tone: "warn" as const };
          const edit = r.pending_edit ?? null;
          const teamSize = Number(r.division?.team_size ?? (r.teammates.length + 1));
          return (
            <Card key={r.id}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="slab border border-white/15 bg-white/5 px-2 py-0.5 text-[11px] font-semibold text-white/80">
                      {r.division?.label ?? r.division_code}
                    </span>
                    <Pill tone={badge.tone}>{badge.label}</Pill>
                    <span className="stat-figure tnum text-base font-black text-white">
                      {formatFinish(r.finish_seconds)}
                    </span>
                  </div>
                  <p className="mt-1 break-words text-xs text-white/60">
                    {r.race_name} · {formatDate(r.race_date)}
                    {r.team_name ? ` · ${r.team_name}` : ""}
                    {r.teammates.length ? ` · 隊友：${r.teammates.join("、")}` : ""}
                  </p>
                  {r.note && (
                    <p className="mt-1 break-words text-xs text-white/50">備註：{r.note}</p>
                  )}
                  {r.status === "rejected" && r.admin_note && (
                    <p className="mt-1 break-words text-xs text-red-300">
                      退回原因：{r.admin_note}
                    </p>
                  )}
                </div>

                {!edit && (
                  <HyroxResultEditDialog row={r} teamSize={teamSize} />
                )}
              </div>

              {edit && (
                <div className="mt-3 border-l-2 border-amber-500/60 bg-amber-500/[0.08] px-3 py-2 text-xs text-amber-100">
                  <p className="font-semibold">
                    修改待管理員核實 ·{" "}
                    {r.edit_requested_at ? formatDate(r.edit_requested_at) : ""}
                  </p>
                  <p className="mt-1 break-words text-amber-100/80">
                    新時間 {edit.finish_seconds ? formatFinish(edit.finish_seconds) : "（不變）"}
                    {edit.race_name ? ` · ${edit.race_name}` : ""}
                    {edit.race_date ? ` · ${edit.race_date}` : ""}
                    {"；批准前排行榜仍顯示舊成績。"}
                  </p>
                </div>
              )}
              {r.edit_admin_note && !edit && (
                <p className="mt-2 break-words text-xs text-white/55">
                  修改申請備註：{r.edit_admin_note}
                </p>
              )}
            </Card>
          );
        })}
      </ul>
    );
  }

  /* ---------------- 訓練紀錄 ---------------- */
  if (tab === "training") {
    const { data, count } = await supabase
      .from("training_checkins")
      .select(
        "*, session:training_sessions(id,session_date,start_time,end_time,title,status,location,location_override,event_id)",
        { count: "exact" }
      )
      .eq("user_id", profile.id)
      .order("created_at", { ascending: false })
      .range(from, to);

    total = count ?? 0;

    type Row = {
      id: string;
      status: string;
      created_at: string;
      admin_note: string | null;
      cancel_requested_at?: string | null;
      cancel_reason?: string | null;
      cancel_decided_at?: string | null;
      cancel_admin_note?: string | null;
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
    const rows = (data as unknown as Row[]) ?? [];

    const STATUS: Record<string, { label: string; tone: "ok" | "warn" | "danger" | "muted" }> = {
      approved: { label: "已確認", tone: "ok" },
      pending: { label: "待確認", tone: "warn" },
      rejected: { label: "已駁回", tone: "danger" },
      cancel_requested: { label: "已申請取消 · 待核實", tone: "warn" },
      cancelled: { label: "已取消（名額已釋放）", tone: "muted" },
    };

    body = rows.length === 0 ? (
      <Empty text="暫未報名任何訓練場次。" />
    ) : (
      <ul className="space-y-3">
        {rows.map((r) => {
          const s = r.session;
          const badge = STATUS[r.status] ?? { label: r.status, tone: "warn" as const };
          const date = s?.session_date ?? "";
          // 2026-12-17：截止線改為「開始前 1 小時」（澳門時區），唔再係當日一刀切
          const sessionCancelled = s?.status === "cancelled";
          const tooLate =
            !date || isCancelTooLate(date, s?.start_time ?? null) || sessionCancelled;
          // 收費活動同步建立的班表列：取消要走「HYROX 報名」頁籤（活動報名本體）
          const viaEvent = Boolean(s?.event_id);
          const canRequest =
            (r.status === "pending" ||
              r.status === "approved" ||
              r.status === "cancel_requested") &&
            !viaEvent;
          return (
            <Card key={r.id}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="break-words font-bold">
                    {s?.title ?? "訓練場次"}
                  </p>
                  <p className="mt-0.5 text-xs text-white/55">
                    {date ? `${formatDate(date)}（週${weekdayLabel(date)}）` : "日期未定"}
                    {s?.start_time ? ` · ${String(s.start_time).slice(0, 5)}` : ""}
                    {s?.end_time ? `–${String(s.end_time).slice(0, 5)}` : ""}
                    {s?.location_override || s?.location
                      ? ` · ${s.location_override ?? s.location}`
                      : ""}
                  </p>
                  <p className="mt-0.5 text-xs text-white/40">
                    報名於 {formatDate(r.created_at)}
                  </p>
                </div>
                <Pill tone={badge.tone}>{badge.label}</Pill>
              </div>

              {r.cancel_requested_at && (
                <p className="mt-2 break-words text-xs text-amber-300/90">
                  {r.status === "cancelled"
                    ? `已於 ${formatDate(r.cancel_requested_at)} 取消`
                    : `已於 ${formatDate(r.cancel_requested_at)} 申請取消`}
                  {r.cancel_reason ? `：${r.cancel_reason}` : ""}
                </p>
              )}
              {r.cancel_admin_note && (
                <p className="mt-1 break-words text-xs text-white/55">
                  管理員備註：{r.cancel_admin_note}
                </p>
              )}
              {r.admin_note && r.status !== "cancel_requested" && (
                <p className="mt-1 break-words text-xs text-white/55">
                  管理員備註：{r.admin_note}
                </p>
              )}

              {viaEvent && (r.status === "pending" || r.status === "approved") && (
                <p className="mt-3 text-xs text-white/50">
                  此場次屬活動報名，請到{" "}
                  <Link
                    href="/dashboard/records?tab=hyrox"
                    className="font-semibold text-accent-blue underline underline-offset-4 hover:text-white"
                  >
                    HYROX 報名
                  </Link>{" "}
                  頁籤取消。
                </p>
              )}

              {canRequest && (
                <div className="mt-3">
                  {tooLate ? (
                    <p className="text-xs text-white/45">
                      {sessionCancelled
                        ? "此場次已取消，名額已釋放。"
                        : "已過取消截止時間（開始前 1 小時），請直接聯絡教練。"}
                    </p>
                  ) : (
                    <CancelBookingButton
                      kind="training"
                      id={r.id}
                      title={`${s?.title ?? "訓練場次"}（${date}）`}
                    />
                  )}
                </div>
              )}
            </Card>
          );
        })}
      </ul>
    );
  }

  return (
    <div className="pub-shell pub-band-0 pub-pad">
      <div className="container-msw max-w-3xl">
        <Link
          href="/dashboard"
          className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-white/65 transition hover:text-white"
        >
          <ArrowLeft size={15} aria-hidden /> 回我的帳戶
        </Link>

        <h1 className="mt-4 text-2xl font-black tracking-tight md:text-3xl">我的紀錄</h1>
        <p className="mt-2 text-sm leading-relaxed text-white/60">
          全部報名與紀錄都在這裡。班表與 HYROX 報名可自行取消（開始前 1 小時截止，之後請聯絡教練）。
        </p>

        <nav aria-label="紀錄分類" className="mt-5 -mx-1 overflow-x-auto px-1 pb-1">
          <ul className="flex w-max min-w-full gap-1 border border-white/10 bg-black/20 p-1">
            {TABS.map((t) => {
              const active = t.key === tab;
              return (
                <li key={t.key} className="flex-none">
                  <Link
                    href={`/dashboard/records?tab=${t.key}`}
                    aria-current={active ? "page" : undefined}
                    className={`inline-flex min-h-11 items-center whitespace-nowrap px-3.5 text-sm font-semibold transition ${
                      active
                        ? "bg-vital text-white"
                        : "text-white/65 hover:bg-white/5 hover:text-white"
                    }`}
                  >
                    {t.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="mt-5 space-y-4">
          {body}
          <Pager tab={tab} page={page} pageCount={Math.max(1, Math.ceil(total / PAGE_SIZE))} total={total} />
        </div>
      </div>
    </div>
  );
}
