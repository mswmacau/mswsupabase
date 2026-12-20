/**
 * src/app/admin/review/tabs/member-requests.tsx
 *
 * 「會員申請」分頁（2026-12-14 站主要求）：
 *   · 班表（Metal 固定班等）取消申請
 *   · 戶外 HYROX 報名取消申請
 *   · HYROX 成績修改待核（含新舊值對照與兩張截圖）
 *
 * 只讀清單；批准／駁回在 MemberRequestActions（client）→
 * POST /api/admin/member-requests → DB RPC（狀態機、名額釋放、套用修改）。
 *
 * 降級：migration-20261214 未貼時三支查詢都回空／錯誤，頁面顯示空狀態，
 * 不 500（pending_edit 欄位不存在只在成績區顯示提示）。
 */

import Link from "next/link";
import { CheckCircle2, ImageIcon } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { formatDate, weekdayLabel } from "@/lib/utils";
import { formatFinish } from "@/lib/hyrox-format";
import { MemberRequestActions } from "./member-requests-actions";

type TrainingRow = {
  id: string;
  cancel_requested_at: string | null;
  cancel_reason: string | null;
  created_at: string;
  session: {
    session_date: string | null;
    start_time: string | null;
    title: string | null;
  } | null;
  profile: { display_name: string | null } | null;
};

type EventRow = {
  id: string;
  cancel_requested_at: string | null;
  cancel_reason: string | null;
  payment_status: string | null;
  payment_amount_cents: number | null;
  event: {
    id: string;
    title: string | null;
    event_date: string | null;
    start_time: string | null;
  } | null;
  profile: { display_name: string | null } | null;
};

type EditPayload = {
  image_path?: string;
  finish_seconds?: number;
  race_name?: string;
  race_date?: string;
  team_name?: string | null;
  teammates?: string[];
  note?: string | null;
};

type ResultRow = {
  id: string;
  race_name: string;
  race_date: string;
  finish_seconds: number;
  team_name: string | null;
  teammates: string[] | null;
  note: string | null;
  image_path: string;
  pending_edit: EditPayload | null;
  edit_requested_at: string | null;
  division: { label: string | null } | null;
  profile: { display_name: string | null } | null;
};

const PAYMENT_STATUS_LABELS: Record<string, string> = {
  not_required: "免付款",
  pending_review: "待審核",
  confirmed: "已確認",
  rejected: "已退回",
  pending: "待審核",
  approved: "已通過",
};

function formatPaymentStatus(status: string | null | undefined): string {
  if (!status) return "—";
  return PAYMENT_STATUS_LABELS[status] ?? "狀態未知";
}

function Section({
  title,
  count,
  children,
  empty,
}: {
  title: string;
  count: number;
  children: React.ReactNode;
  empty: string;
}) {
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-base font-black tracking-tight">{title}</h3>
        <p className="text-xs text-white/55">待處理 {count} 筆</p>
      </div>
      {count === 0 ? (
        <div className="border border-dashed border-white/15 px-4 py-10 text-center text-sm text-white/60">
          {empty}
        </div>
      ) : (
        <ul className="space-y-3">{children}</ul>
      )}
    </section>
  );
}

export default async function MemberRequestsTab() {
  const supabase = await createClient();
  if (!supabase) {
    return <p className="text-sm text-white/70">尚未連接資料庫，暫時無法讀取申請。</p>;
  }

  const [trainingRes, eventRes, editRes] = await Promise.all([
    supabase
      .from("training_checkins")
      .select(
        "id,cancel_requested_at,cancel_reason,created_at," +
          "session:training_sessions(session_date,start_time,title)," +
          "profile:profiles!training_checkins_user_id_fkey(display_name)"
      )
      .eq("status", "cancel_requested")
      .order("cancel_requested_at", { ascending: true }),
    supabase
      .from("event_registrations")
      .select(
        "id,cancel_requested_at,cancel_reason,payment_status,payment_amount_cents," +
          "event:events(id,title,event_date,start_time)," +
          "profile:profiles!event_registrations_user_id_fkey(display_name)"
      )
      .eq("status", "cancel_requested")
      .order("cancel_requested_at", { ascending: true }),
    supabase
      .from("hyrox_results")
      .select(
        "id,race_name,race_date,finish_seconds,team_name,teammates,note,image_path," +
          "pending_edit,edit_requested_at," +
          "division:hyrox_divisions(label)," +
          "profile:profiles!hyrox_results_user_id_fkey(display_name)"
      )
      .not("pending_edit", "is", null)
      .order("edit_requested_at", { ascending: true }),
  ]);

  const training = (trainingRes.data as unknown as TrainingRow[]) ?? [];
  const events = (eventRes.data as unknown as EventRow[]) ?? [];
  const edits = (editRes.data as unknown as ResultRow[]) ?? [];
  const editsUnavailable = Boolean(editRes.error);

  // 成績修改的兩張截圖（舊／新）一次簽好（1 小時）
  const paths = new Set<string>();
  for (const r of edits) {
    if (r.image_path) paths.add(r.image_path);
    if (r.pending_edit?.image_path) paths.add(r.pending_edit.image_path);
  }
  const signed = new Map<string, string>();
  if (paths.size > 0) {
    const { data } = await supabase.storage
      .from("run-screenshots")
      .createSignedUrls(Array.from(paths), 60 * 60);
    for (const item of data ?? []) {
      if (item.path && item.signedUrl) signed.set(item.path, item.signedUrl);
    }
  }

  const total = training.length + events.length + edits.length;

  return (
    <div className="min-w-0 space-y-8">
      <p className="text-sm leading-relaxed text-white/70">
        會員在個人頁提出的取消與成績修改都在這裡核實。批准取消後才會釋放名額；
        成績修改批准後才會套用到排行榜。駁回必須填原因，會員會看到。
        {total > 0 ? `（共 ${total} 筆待處理）` : ""}
      </p>

      <Section
        title="班表取消申請（Metal 固定班等）"
        count={training.length}
        empty="目前沒有班表取消申請。"
      >
        {training.map((r) => {
          const name = r.profile?.display_name ?? "會員";
          const date = r.session?.session_date ?? "";
          return (
            <li
              key={r.id}
              className="flex flex-col gap-3 border border-[var(--line-fine)] bg-white/[0.03] p-4 md:flex-row md:items-start md:justify-between"
            >
              <div className="min-w-0">
                <p className="break-words font-bold">
                  {name} · {r.session?.title ?? "訓練場次"}
                </p>
                <p className="mt-1 text-xs text-white/60">
                  {date ? `${formatDate(date)}（週${weekdayLabel(date)}）` : "日期未定"}
                  {r.session?.start_time ? ` · ${String(r.session.start_time).slice(0, 5)}` : ""}
                  {" · "}申請於 {r.cancel_requested_at ? formatDate(r.cancel_requested_at) : formatDate(r.created_at)}
                </p>
                {r.cancel_reason && (
                  <p className="mt-1 break-words text-xs text-white/70">
                    原因：{r.cancel_reason}
                  </p>
                )}
              </div>
              <MemberRequestActions
                kind="training"
                id={r.id}
                label={`${name} · ${date} ${r.session?.title ?? "訓練場次"}`}
              />
            </li>
          );
        })}
      </Section>

      <Section
        title="HYROX 報名取消申請（戶外場）"
        count={events.length}
        empty="目前沒有 HYROX 報名取消申請。"
      >
        {events.map((r) => {
          const name = r.profile?.display_name ?? "會員";
          const date = r.event?.event_date ?? "";
          const fee = Number(r.payment_amount_cents ?? 0);
          return (
            <li
              key={r.id}
              className="flex flex-col gap-3 border border-[var(--line-fine)] bg-white/[0.03] p-4 md:flex-row md:items-start md:justify-between"
            >
              <div className="min-w-0">
                <p className="break-words font-bold">
                  {name} · {r.event?.title ?? "HYROX 場次"}
                </p>
                <p className="mt-1 text-xs text-white/60">
                  {date ? formatDate(date) : "日期待定"}
                  {r.event?.start_time ? ` · ${String(r.event.start_time).slice(0, 5)}` : ""}
                  {" · "}申請於 {r.cancel_requested_at ? formatDate(r.cancel_requested_at) : "—"}
                  {" · "}付款：{formatPaymentStatus(r.payment_status)}
                  {fee > 0 ? `（澳門幣 ${(fee / 100).toFixed(0)} 元）` : ""}
                </p>
                {r.cancel_reason && (
                  <p className="mt-1 break-words text-xs text-white/70">
                    原因：{r.cancel_reason}
                  </p>
                )}
                {fee > 0 && (
                  <p className="mt-1 break-words text-xs text-amber-300/85">
                    已收費場次：批准取消後請自行處理退款（本站不自動退款）。
                  </p>
                )}
              </div>
              <MemberRequestActions
                kind="hyrox"
                id={r.id}
                label={`${name} · ${date} ${r.event?.title ?? "HYROX 場次"}`}
              />
            </li>
          );
        })}
      </Section>

      <Section
        title="HYROX 成績修改待核"
        count={edits.length}
        empty={
          editsUnavailable
            ? "成績修改功能尚未啟用（請先執行 migration-20261214-member-requests.sql）。"
            : "目前沒有成績修改待核。"
        }
      >
        {edits.map((r) => {
          const name = r.profile?.display_name ?? "會員";
          const edit = r.pending_edit ?? {};
          const oldUrl = signed.get(r.image_path) ?? null;
          const newUrl = edit.image_path ? signed.get(edit.image_path) ?? null : null;
          return (
            <li
              key={r.id}
              className="flex flex-col gap-4 border border-[var(--line-fine)] bg-white/[0.03] p-4 md:flex-row md:items-start md:justify-between"
            >
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="slab border border-white/15 bg-white/5 px-2 py-0.5 text-[11px] font-semibold text-white/80">
                    {r.division?.label ?? "—"}
                  </span>
                  <span className="stat-figure tnum text-sm font-black text-white">
                    {formatFinish(r.finish_seconds)} → {edit.finish_seconds ? formatFinish(edit.finish_seconds) : "（不變）"}
                  </span>
                </div>
                <p className="break-words font-bold">
                  {name} · {r.team_name ?? "—"}
                </p>
                <dl className="grid gap-x-4 gap-y-1 text-xs text-white/65 sm:grid-cols-2">
                  <div className="min-w-0">
                    <dt className="inline text-white/45">賽事 </dt>
                    <dd className="inline break-words">
                      {r.race_name} · {formatDate(r.race_date)}
                      {edit.race_name || edit.race_date ? (
                        <span className="block text-amber-200/90">
                          改為：{edit.race_name ?? r.race_name} ·{" "}
                          {edit.race_date ?? r.race_date}
                        </span>
                      ) : null}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="inline text-white/45">隊友 </dt>
                    <dd className="inline break-words">
                      {(edit.teammates ?? r.teammates ?? []).join("、") || "—"}
                    </dd>
                  </div>
                  {edit.note !== undefined && (
                    <div className="min-w-0 sm:col-span-2">
                      <dt className="inline text-white/45">新備註 </dt>
                      <dd className="inline break-words">{edit.note || "（清空）"}</dd>
                    </div>
                  )}
                </dl>
                <p className="text-xs text-white/45">
                  申請於 {r.edit_requested_at ? formatDate(r.edit_requested_at) : "—"}
                </p>
                <div className="flex flex-wrap gap-3 text-xs">
                  {oldUrl && (
                    <a
                      href={oldUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-11 items-center gap-1 font-semibold text-white/70 underline underline-offset-4 hover:text-white"
                    >
                      <ImageIcon size={13} /> 舊截圖
                    </a>
                  )}
                  {newUrl && (
                    <a
                      href={newUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-11 items-center gap-1 font-semibold text-vital-bright underline underline-offset-4 hover:text-white"
                    >
                      <ImageIcon size={13} /> 新截圖（請核對）
                    </a>
                  )}
                  {!newUrl && (
                    <span className="inline-flex min-h-11 items-center gap-1 text-amber-300">
                      <CheckCircle2 size={13} /> 找不到新截圖連結
                    </span>
                  )}
                </div>
              </div>

              <MemberRequestActions
                kind="hyrox_edit"
                id={r.id}
                label={`${name} · ${r.race_name} ${formatFinish(r.finish_seconds)}`}
              />
            </li>
          );
        })}
      </Section>

      <p className="text-xs leading-relaxed text-white/45">
        想看全部報名名單（含已取消）？
        <Link
          href="/admin/schedule/roster"
          className="ml-1 font-semibold text-blue-200 underline decoration-white/25 underline-offset-2 hover:text-blue-100"
        >
          班表 → 報名名單
        </Link>
        保留所有狀態、可匯出 CSV。
      </p>
    </div>
  );
}
