import Link from "next/link";
import { getAdminAccess } from "@/app/admin/_components/adminAccess";
import { AdminDeniedCard } from "@/app/admin/_components/AdminDeniedCard";
import { MODULE_LABELS, canView } from "@/components/adminModules";
import { HYROX_GROUP_OPTIONS } from "@/components/hyrox/shared";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "活動名單" };
export const dynamic = "force-dynamic";

/**
 * /admin/event-roster — 活動名單（活動報名 ＋ 班表報名，同一份）
 *
 * 背景（2026-12-02 站主要求）：
 *   同一個活動會有兩個入口——活動頁報名（收費）與班表報名（原本免費）。
 *   站主要求「後台統一管理、名單共用同一份、方便數據分析」。
 *
 * 資料來源：public.event_roster_summary（每個「活動＋會員」一列）
 *   via_event   = 從活動頁報名
 *   via_session = 從班表報名
 *   付費狀態仍以 event_registrations.payment_status 為準（只有活動報名才有）
 *
 * 這一頁只做「看」：不提供核准／取消（避免與 /admin/review 的簽到審核重複動作）。
 * 守衛歸 events 模組，與側欄過濾同一份對照。
 */

type RosterRow = {
  user_id: string;
  via_event: boolean;
  via_session: boolean;
  event_registered: boolean;
  event_cancelled: boolean;
  session_pending: boolean;
  session_approved: boolean;
  first_at: string | null;
};

/** 問卷單題回答（custom_answers 的一項） */
type AnswerEntry = {
  label: string;
  value: string | string[];
};

/** 一筆活動報名的補充資訊（方案／金額／問卷回答） */
type RegInfo = {
  status: string | null;
  tierLabel: string | null;
  amountCents: number | null;
  /** 依 JSON 原順序（= 報名當下的題目順序） */
  answers: Array<[string, AnswerEntry]>;
};

/** custom_answers（jsonb）→ 逐題回答；壞資料忽略該題，絕不 throw */
function readAnswerEntries(raw: unknown): Array<[string, AnswerEntry]> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return [];
  const out: Array<[string, AnswerEntry]> = [];
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== "object" || value === null) continue;
    const entry = value as { label?: unknown; value?: unknown };
    const v = entry.value;
    if (typeof v !== "string" && !Array.isArray(v)) continue;
    out.push([
      key,
      {
        label:
          typeof entry.label === "string" && entry.label.trim() !== ""
            ? entry.label
            : key,
        value: v as string | string[],
      },
    ]);
  }
  return out;
}

/** 選項值 → 顯示文字；group_pref 的 A/B/C/D 用共用對照表 */
function answerText(key: string, entry: AnswerEntry): string {
  const one = (v: string): string => {
    const t = v.trim();
    if (t === "") return "";
    if (key === "group_pref") {
      return HYROX_GROUP_OPTIONS.find((o) => o.value === t)?.label ?? t;
    }
    return t;
  };
  if (Array.isArray(entry.value)) {
    const joined = entry.value.map(one).filter((v) => v !== "").join("、");
    return joined === "" ? "—" : joined;
  }
  const text = one(entry.value);
  return text === "" ? "—" : text;
}

/** 分 → MOP 文字（整數不帶小數） */
function mopText(cents: number): string {
  const mop = cents / 100;
  return Number.isInteger(mop) ? String(mop) : mop.toFixed(2);
}

/**
 * 方案欄文字：優先用 selected_tier_label（伺服器快照，含金額），
 * 沒有就用自填金額；兩者都沒有顯示「—」。舊報名（單價場次）只會有金額。
 */
function tierCellText(reg: RegInfo | undefined): string {
  if (!reg) return "—";
  const parts: string[] = [];
  if (reg.tierLabel) parts.push(reg.tierLabel);
  if (reg.amountCents !== null) parts.push(`MOP ${mopText(reg.amountCents)}`);
  return parts.length > 0 ? parts.join(" · ") : "—";
}

function fmtTime(iso: string | null): string {
  if (!iso) return "—";
  // 只取到分鐘，澳門時間（資料庫存 UTC）
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("zh-HK", {
    timeZone: "Asia/Macau",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

function sourceLabel(r: RosterRow): string {
  if (r.via_event && r.via_session) return "活動＋班表";
  if (r.via_event) return "活動報名";
  if (r.via_session) return "班表報名";
  return "—";
}

/*
 * 付款狀態的實際允許值（migration-paid-events-1.sql:234）：
 *   not_required / pending_review / confirmed / rejected
 * 2026-12-02 修正：原本寫成 paid/pending/waived，與 DB 對不上，全部顯示「無付款紀錄」。
 */
function paymentLabel(status: string | null): { text: string; cls: string } {
  switch (status) {
    case "confirmed":
      return { text: "已確認付款", cls: "text-emerald-300" };
    case "pending_review":
      return { text: "待審付款", cls: "text-amber-300" };
    case "rejected":
      return { text: "付款被駁回", cls: "text-red-300" };
    case "not_required":
      return { text: "免費", cls: "text-white/60" };
    default:
      return { text: "無付款紀錄", cls: "text-white/35" };
  }
}

const QUERY_CHUNK_SIZE = 80;

function chunkIds<T>(list: T[], size = QUERY_CHUNK_SIZE): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < list.length; i += size) {
    chunks.push(list.slice(i, i + size));
  }
  return chunks;
}

export default async function AdminEventRosterPage({
  searchParams,
}: {
  searchParams: Promise<{ event?: string }>;
}) {
  const access = await getAdminAccess();
  if (!canView(access, "events")) {
    return <AdminDeniedCard moduleLabel={MODULE_LABELS.events} />;
  }

  const params = await searchParams;
  const selectedId = typeof params.event === "string" ? params.event : "";

  const supabase = await createClient();
  if (!supabase) {
    return (
      <div className="min-w-0 space-y-6">
        <h2 className="text-2xl font-bold">活動名單</h2>
        <p className="text-sm text-white/60">資料庫未設定，無法讀取名單。</p>
      </div>
    );
  }

  // 可選活動：未封存的活動，新的排前面
  const { data: eventsRaw } = await supabase
    .from("events")
    .select("id, title, event_date, start_time, fee_cents, status, series")
    .neq("status", "archived")
    .neq("status", "draft")
    .order("event_date", { ascending: false })
    .limit(40);

  const events = (eventsRaw ?? []) as {
    id: string;
    title: string;
    event_date: string | null;
    start_time: string | null;
    fee_cents: number | null;
    status: string;
    series: string | null;
  }[];

  const currentId = selectedId || events[0]?.id || "";
  const current = events.find((e) => e.id === currentId) ?? null;

  let rows: RosterRow[] = [];
  const names = new Map<string, { name: string; phone: string | null }>();
  const payments = new Map<string, RegInfo>();

  /** 是否為 HYROX 系列場次（決定要不要顯示表單編輯／完整匯出入口） */
  const isHyrox = current?.series === "hyrox";

  if (currentId) {
    const { data: summaryRaw } = await supabase
      .from("event_roster_summary")
      .select(
        "user_id, via_event, via_session, event_registered, event_cancelled, session_pending, session_approved, first_at"
      )
      .eq("event_id", currentId);

    rows = (summaryRaw ?? []) as RosterRow[];
    const ids = rows.map((r) => r.user_id);

    if (ids.length > 0) {
      const idBatches = chunkIds(ids);

      for (const batch of idBatches) {
        const { data: profilesRaw } = await supabase
          .from("profiles")
          .select("id, display_name, full_name, phone")
          .in("id", batch);
        for (const p of (profilesRaw ?? []) as {
          id: string;
          display_name: string | null;
          full_name: string | null;
          phone: string | null;
        }[]) {
          names.set(p.id, { name: p.full_name || p.display_name || "（未命名）", phone: p.phone });
        }
      }

      /*
       * 方案／金額／問卷回答是 migration-20261208-hyrox-form-builder.sql 才有的欄。
       * migration 未貼時整支查詢會報 42703：退回只查 payment_status，
       * 名單照常可用（方案欄顯示「—」），不要整頁 500。
       */
      const regQuery = (batch: string[], columns: string) =>
        supabase
          .from("event_registrations")
          .select(columns)
          .eq("event_id", currentId)
          .in("user_id", batch);

      let useBasicRegColumns = false;
      for (const batch of idBatches) {
        let regResult = useBasicRegColumns
          ? await regQuery(batch, "user_id, payment_status")
          : await regQuery(
              batch,
              "user_id, payment_status, selected_tier_label, payment_amount_cents, custom_answers"
            );
        if (!useBasicRegColumns && regResult.error) {
          useBasicRegColumns = true;
          regResult = await regQuery(batch, "user_id, payment_status");
        }
        for (const r of (regResult.data ?? []) as unknown as {
          user_id: string;
          payment_status: string | null;
          selected_tier_label?: string | null;
          payment_amount_cents?: number | null;
          custom_answers?: unknown;
        }[]) {
          payments.set(r.user_id, {
            status: r.payment_status,
            tierLabel:
              typeof r.selected_tier_label === "string" &&
              r.selected_tier_label.trim() !== ""
                ? r.selected_tier_label
                : null,
            amountCents:
              typeof r.payment_amount_cents === "number" &&
              Number.isFinite(r.payment_amount_cents)
                ? Math.trunc(r.payment_amount_cents)
                : null,
            answers: readAnswerEntries(r.custom_answers),
          });
        }
      }
    }

    rows.sort((a, b) => String(a.first_at ?? "").localeCompare(String(b.first_at ?? "")));
  }

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold">活動名單</h2>
          <p className="mt-1 text-sm text-white/55">
            活動報名與班表報名合併成同一份；付費狀態以活動報名為準。
          </p>
        </div>
        <span className="text-sm text-white/60">共 {rows.length} 人</span>
      </div>

      {/* 活動切換 */}
      <div className="flex flex-wrap gap-2">
        {events.map((e) => {
          const active = e.id === currentId;
          return (
            <Link
              key={e.id}
              href={`/admin/event-roster?event=${e.id}`}
              className={`inline-flex min-h-9 items-center gap-2 border px-3 text-xs ${
                active
                  ? "border-vital bg-vital/10 text-white"
                  : "border-white/15 text-white/60 hover:border-white/35 hover:text-white"
              }`}
            >
              <span>{e.title}</span>
              <span className="text-white/40">{e.event_date ?? ""}</span>
              {Number(e.fee_cents ?? 0) > 0 && (
                <span className="text-[10px] text-amber-300">收費</span>
              )}
            </Link>
          );
        })}
        {events.length === 0 && (
          <p className="text-sm text-white/50">目前沒有可列出名單的活動。</p>
        )}
      </div>

      {current && (
        <div className="flex flex-wrap items-center justify-between gap-3 border border-white/10 bg-white/[0.02] px-4 py-3 text-sm text-white/70">
          <div className="min-w-0">
            <span className="font-semibold text-white">{current.title}</span>
            <span className="ml-3 text-white/50">
              {current.event_date ?? "—"} {current.start_time ? `· ${current.start_time.slice(0, 5)}` : ""}
            </span>
            {Number(current.fee_cents ?? 0) > 0 && (
              <span className="ml-3 text-amber-300">
                費用 MOP {Math.round(Number(current.fee_cents) / 100)}
              </span>
            )}
          </div>
          {isHyrox && (
            <div className="flex flex-wrap items-center gap-2">
              {/* Wave 4A 入口⑤：名單頁直接跳到這場的報名表單編輯器 */}
              <Link
                href={`/admin/hyrox/${current.id}/form`}
                className="inline-flex min-h-9 items-center gap-1.5 border border-cobalt/50 bg-cobalt/15 px-3 text-xs font-semibold text-blue-200 transition hover:bg-cobalt/25"
              >
                編輯報名表單
              </Link>
              {/* 完整 CSV：動態欄位（含方案、金額、全部問卷回答）由匯出端點產生 */}
              <a
                href={`/api/admin/hyrox/registrations/export?event_id=${encodeURIComponent(current.id)}&type=roster`}
                download
                className="inline-flex min-h-9 items-center gap-1.5 border border-white/20 px-3 text-xs font-semibold text-white/80 transition hover:border-white/45 hover:text-white"
              >
                匯出完整 CSV
              </a>
            </div>
          )}
        </div>
      )}

      {/* 桌機表格 */}
      <div className="hidden overflow-x-auto border border-white/10 md:block">
        <table className="w-full min-w-[1000px] text-sm">
          <thead className="bg-white/[0.04] text-left text-xs text-white/50">
            <tr>
              <th className="px-4 py-3 font-medium">#</th>
              <th className="px-4 py-3 font-medium">姓名</th>
              <th className="px-4 py-3 font-medium">電話</th>
              <th className="px-4 py-3 font-medium">來源</th>
              <th className="px-4 py-3 font-medium">付款</th>
              <th className="px-4 py-3 font-medium">方案／金額</th>
              <th className="px-4 py-3 font-medium">簽到</th>
              <th className="px-4 py-3 font-medium">首次報名</th>
              <th className="px-4 py-3 font-medium">表單回答</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const person = names.get(r.user_id);
              const reg = payments.get(r.user_id);
              const pay = paymentLabel(reg?.status ?? null);
              return (
                <tr key={r.user_id} className="border-t border-white/10 align-top">
                  <td className="px-4 py-3 text-white/40">{i + 1}</td>
                  <td className="px-4 py-3 font-semibold text-white">
                    {person?.name ?? "（查無資料）"}
                  </td>
                  <td className="px-4 py-3 text-white/60">{person?.phone ?? "—"}</td>
                  <td className="px-4 py-3 text-white/60">{sourceLabel(r)}</td>
                  <td className={`px-4 py-3 ${pay.cls}`}>{pay.text}</td>
                  <td className="px-4 py-3 text-white/70">{tierCellText(reg)}</td>
                  <td className="px-4 py-3 text-white/60">
                    {r.session_approved ? "已核准" : r.session_pending ? "待審核" : "—"}
                  </td>
                  <td className="px-4 py-3 text-white/45">{fmtTime(r.first_at)}</td>
                  <td className="px-4 py-3">
                    <AnswerCell answers={reg?.answers ?? []} />
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={9} className="px-4 py-8 text-center text-white/45">
                  這個活動目前還沒有人報名。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* 手機卡片列 */}
      <ul className="space-y-3 md:hidden">
        {rows.map((r, i) => {
          const person = names.get(r.user_id);
          const reg = payments.get(r.user_id);
          const pay = paymentLabel(reg?.status ?? null);
          return (
            <li key={r.user_id} className="border border-white/10 bg-white/[0.02] px-4 py-3">
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-semibold text-white">
                  {i + 1}. {person?.name ?? "（查無資料）"}
                </span>
                <span className={`text-xs ${pay.cls}`}>{pay.text}</span>
              </div>
              <div className="mt-1 text-xs text-white/50">
                {sourceLabel(r)} · {person?.phone ?? "—"} ·{" "}
                {r.session_approved ? "已核准" : r.session_pending ? "待審核" : "未簽到"}
              </div>
              <div className="mt-1 text-xs text-white/60">
                方案／金額：{tierCellText(reg)}
              </div>
              <div className="mt-2">
                <AnswerCell answers={reg?.answers ?? []} compact />
              </div>
            </li>
          );
        })}
        {rows.length === 0 && (
          <li className="border border-white/10 px-4 py-6 text-center text-sm text-white/45">
            這個活動目前還沒有人報名。
          </li>
        )}
      </ul>
    </div>
  );
}

/**
 * 表單回答摘要：表格／卡片共用。
 * 收起時只露前兩題（一行標籤＋一行值），點「展開」用原生 <details> 看全部
 * ——伺服器元件不需要任何 JS，390 寬也不會撐破版面。
 */
function AnswerCell({
  answers,
  compact = false,
}: {
  answers: Array<[string, AnswerEntry]>;
  compact?: boolean;
}) {
  if (answers.length === 0) {
    return <span className="text-xs text-white/35">—</span>;
  }

  const preview = answers
    .slice(0, 2)
    .map(([key, entry]) => `${entry.label}：${answerText(key, entry)}`)
    .join("　");

  return (
    <details className="group">
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1.5 text-xs text-white/55 [&::-webkit-details-marker]:hidden">
        <span className={`min-w-0 break-words ${compact ? "line-clamp-2" : "line-clamp-1"}`}>
          {preview}
          {answers.length > 2 ? " …" : ""}
        </span>
        <span className="flex-none font-semibold text-blue-200 group-open:hidden">
          展開
        </span>
        <span className="hidden flex-none font-semibold text-blue-200 group-open:inline">
          收起
        </span>
      </summary>
      <dl className="mt-2 space-y-1 border-l border-white/15 pl-3 text-xs">
        {answers.map(([key, entry]) => (
          <div key={key} className="min-w-0">
            <dt className="text-[10px] uppercase tracking-[0.12em] text-white/40">
              {entry.label}
            </dt>
            <dd className="min-w-0 break-words text-white/80">
              {answerText(key, entry)}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
