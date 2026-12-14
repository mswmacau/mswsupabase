"use client";

/**
 * 班表報名名單的「可編輯」清單（桌機表格＋手機卡片共用同一份狀態）
 *
 * 為什麼要拆成 client component：
 *   名單頁本來是純 Server Component（只讀）。現在每一列要能確認／駁回／
 *   撤銷／刪除，需要 dialog 與請求狀態，這些都不能在 server 端做。
 *   資料仍由 server 傳入（RosterEntry[]），這裡只負責互動，不自行查詢。
 *
 * 四個動作對應的 API（全部掛在 /api/admin/training/registrations）：
 *   approve / reject / revoke → PATCH { checkin_id, action, note }
 *   delete                    → DELETE ?checkin_id=&reason=
 *
 * 已確認的紀錄「撤銷」會退回積分；刪除已確認的紀錄同樣會先退回再刪。
 * 退回金額由 DB 按帳本實查（不是前端算的），UI 只顯示回傳值。
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, RotateCcw, Trash2, X } from "lucide-react";
import { AdminError, AdminNotice, ConfirmDialog } from "@/components/admin/ui";
import type { RosterEntry } from "@/lib/training-roster";

type Action = "approve" | "reject" | "revoke" | "delete";

const STATUS_TEXT: Record<string, string> = {
  pending: "待確認",
  approved: "已確認",
  rejected: "已駁回",
  cancel_requested: "申請取消中",
  cancelled: "已取消",
};

const ACTION_TEXT: Record<Action, { title: string; confirm: string; tone: "danger" | "warn" }> = {
  approve: { title: "確認這筆報名？", confirm: "確認並發分", tone: "warn" },
  reject: { title: "駁回這筆報名？", confirm: "駁回", tone: "warn" },
  revoke: { title: "撤銷已確認的報名？", confirm: "撤銷並退回積分", tone: "danger" },
  delete: { title: "刪除這筆報名紀錄？", confirm: "永久刪除", tone: "danger" },
};

function formatMacau(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Macau",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}/${get("month")}/${get("day")} ${get("hour")}:${get("minute")}`;
}

function StatusBadge({ status }: { status: string }) {
  const cls =
    status === "approved"
      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
      : status === "rejected"
        ? "border-red-500/40 bg-red-500/15 text-red-200"
        : "border-amber-500/40 bg-amber-500/15 text-amber-200";
  return (
    <span
      className={`inline-flex shrink-0 items-center border px-2 py-0.5 text-[11px] font-semibold ${cls}`}
    >
      {STATUS_TEXT[status] ?? status}
    </span>
  );
}

export function RosterEntryList({
  entries,
  canEdit,
}: {
  entries: RosterEntry[];
  canEdit: boolean;
}) {
  const router = useRouter();
  const [target, setTarget] = useState<{ entry: RosterEntry; action: Action } | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  function open(entry: RosterEntry, action: Action) {
    setTarget({ entry, action });
    setNote("");
    setError(null);
    setFlash(null);
  }

  function close() {
    if (busy) return;
    setTarget(null);
    setNote("");
    setError(null);
  }

  async function run() {
    if (!target) return;
    const { entry, action } = target;
    setBusy(true);
    setError(null);
    try {
      let res: Response;
      if (action === "delete") {
        const qs = new URLSearchParams({ checkin_id: entry.checkin_id });
        if (note.trim()) qs.set("reason", note.trim());
        res = await fetch(`/api/admin/training/registrations?${qs.toString()}`, {
          method: "DELETE",
        });
      } else {
        res = await fetch("/api/admin/training/registrations", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            checkin_id: entry.checkin_id,
            action,
            note: note.trim() || undefined,
          }),
        });
      }

      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string; reversed_points?: number }
        | null;

      if (!res.ok || !data?.ok) {
        setError(data?.error ?? "操作失敗，請稍後再試。");
        return;
      }

      const reversed = Number(data.reversed_points ?? 0);
      setTarget(null);
      setNote("");

      if (action === "delete") {
        setFlash(
          `已刪除 ${entry.name} 的報名${reversed ? `，退回 ${reversed} 分` : ""}。`
        );
      } else if (action === "revoke") {
        setFlash(`已撤銷 ${entry.name} 的報名${reversed ? `，退回 ${reversed} 分` : ""}。`);
      } else if (action === "approve") {
        setFlash(`已確認 ${entry.name} 的報名。`);
      } else {
        setFlash(`已駁回 ${entry.name} 的報名。`);
      }

      router.refresh();
    } catch {
      setError("網路錯誤，請稍後再試。");
    } finally {
      setBusy(false);
    }
  }

  const current = target?.entry;

  return (
    <>
      {flash && (
        <div className="px-4 pt-3">
          <AdminNotice message={flash} />
        </div>
      )}

      {/* 桌機表格 */}
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[860px] text-sm">
          <thead className="bg-white/[0.04] text-left text-xs text-white/50">
            <tr>
              <th className="px-4 py-3 font-medium">#</th>
              <th className="px-4 py-3 font-medium">姓名</th>
              <th className="px-4 py-3 font-medium">電話</th>
              <th className="px-4 py-3 font-medium">狀態</th>
              <th className="px-4 py-3 font-medium">報名時間</th>
              <th className="px-4 py-3 font-medium">備註</th>
              {canEdit && <th className="px-4 py-3 font-medium">操作</th>}
            </tr>
          </thead>
          <tbody>
            {entries.map((e, i) => (
              <tr key={e.checkin_id} className="border-t border-white/10">
                <td className="px-4 py-3 text-white/40">{i + 1}</td>
                <td className="px-4 py-3 font-semibold text-white">{e.name}</td>
                <td className="px-4 py-3 text-white/60">{e.phone ?? "—"}</td>
                <td className="px-4 py-3">
                  <StatusBadge status={e.status} />
                </td>
                <td className="px-4 py-3 text-white/55">{formatMacau(e.created_at)}</td>
                <td className="px-4 py-3 text-white/50">{e.admin_note?.trim() || "—"}</td>
                {canEdit && (
                  <td className="px-4 py-3">
                    <RowActions entry={e} onAction={open} busy={busy} />
                  </td>
                )}
              </tr>
            ))}
            {entries.length === 0 && (
              <tr>
                <td
                  colSpan={canEdit ? 7 : 6}
                  className="px-4 py-8 text-center text-white/45"
                >
                  這一場目前還沒有人報名。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* 手機卡片 */}
      <ul className="divide-y divide-white/10 md:hidden">
        {entries.map((e, i) => (
          <li key={e.checkin_id} className="px-4 py-3">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 font-semibold text-white">
                {i + 1}. {e.name}
              </span>
              <StatusBadge status={e.status} />
            </div>
            <p className="mt-1 text-xs text-white/50">
              {e.phone ?? "—"} · 報名 {formatMacau(e.created_at)}
            </p>
            {e.admin_note?.trim() && (
              <p className="mt-1 break-words text-xs text-white/45">備註：{e.admin_note}</p>
            )}
            {canEdit && (
              <div className="mt-2">
                <RowActions entry={e} onAction={open} busy={busy} />
              </div>
            )}
          </li>
        ))}
        {entries.length === 0 && (
          <li className="px-4 py-6 text-center text-sm text-white/45">
            這一場目前還沒有人報名。
          </li>
        )}
      </ul>

      {target && current && (
        <ConfirmDialog
          title={ACTION_TEXT[target.action].title}
          tone={ACTION_TEXT[target.action].tone}
          confirmLabel={ACTION_TEXT[target.action].confirm}
          pending={busy}
          error={error}
          onCancel={close}
          onConfirm={run}
          description={
            <div className="space-y-3">
              <p>
                {current.name}
                {current.phone ? `（${current.phone}）` : ""} · {current.session_date}{" "}
                {current.start_time ? String(current.start_time).slice(0, 5) : ""} ·{" "}
                {current.session_title}
              </p>
              <p className="text-xs text-white/60">
                {target.action === "approve" &&
                  "確認後會立即發放簽到分與活動出席分，並標記為已確認。"}
                {target.action === "reject" && "駁回後不發分，紀錄會保留在名單中。"}
                {target.action === "revoke" &&
                  "撤銷後狀態改為已駁回，並按積分帳本實際寫入的金額退回（目前一次確認約 60 分）。"}
                {target.action === "delete" &&
                  "刪除後這筆報名不會再出現在名單；若原本已確認，會先退回已發積分。此操作無法復原。"}
              </p>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-white/70">
                  備註（選填，會寫入稽核紀錄）
                </span>
                <input
                  type="text"
                  value={note}
                  maxLength={200}
                  onChange={(ev) => setNote(ev.target.value)}
                  disabled={busy}
                  placeholder={
                    target.action === "delete" ? "例：重複報名、資料錯誤" : "例：現場現金繳費"
                  }
                  className="w-full border border-white/20 bg-black/30 px-3 py-2 text-sm text-white placeholder:text-white/35 focus:border-vital focus:outline-none"
                />
              </label>
            </div>
          }
        />
      )}
    </>
  );
}

/** 每一列的操作按鈕（依狀態給不同組合） */
function RowActions({
  entry,
  onAction,
  busy,
}: {
  entry: RosterEntry;
  onAction: (entry: RosterEntry, action: Action) => void;
  busy: boolean;
}) {
  const btn =
    "inline-flex min-h-8 items-center gap-1 border px-2 text-[11px] font-semibold transition disabled:opacity-40";

  return (
    <div className="flex flex-wrap gap-1.5">
      {entry.status === "pending" && (
        <>
          <button
            type="button"
            disabled={busy}
            onClick={() => onAction(entry, "approve")}
            className={`${btn} border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/15`}
          >
            <Check size={12} aria-hidden />
            確認
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onAction(entry, "reject")}
            className={`${btn} border-amber-500/40 text-amber-200 hover:bg-amber-500/15`}
          >
            <X size={12} aria-hidden />
            駁回
          </button>
        </>
      )}

      {entry.status === "approved" && (
        <button
          type="button"
          disabled={busy}
          onClick={() => onAction(entry, "revoke")}
          className={`${btn} border-amber-500/40 text-amber-200 hover:bg-amber-500/15`}
        >
          <RotateCcw size={12} aria-hidden />
          撤銷
        </button>
      )}

      <button
        type="button"
        disabled={busy}
        onClick={() => onAction(entry, "delete")}
        className={`${btn} border-red-500/40 text-red-200 hover:bg-red-500/15`}
      >
        <Trash2 size={12} aria-hidden />
        刪除
      </button>

      {busy && <Loader2 size={14} className="animate-spin text-white/50" aria-hidden />}
    </div>
  );
}
