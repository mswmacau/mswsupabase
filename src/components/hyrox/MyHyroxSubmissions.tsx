"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Loader2, Trash2 } from "lucide-react";
import type { MyHyroxResultRow } from "@/lib/types";
import { formatFinish } from "@/lib/hyrox-format";
import { formatDate } from "@/lib/utils";

const STATUS_STYLE: Record<
  string,
  { label: string; cls: string }
> = {
  pending: {
    label: "待確認",
    cls: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  },
  approved: {
    label: "已確認",
    cls: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  },
  rejected: {
    label: "已駁回",
    cls: "border-red-500/40 bg-red-500/10 text-red-300",
  },
};

export function MyHyroxSubmissions({
  initialItems,
  compact = false,
}: {
  initialItems: MyHyroxResultRow[];
  compact?: boolean;
}) {
  const router = useRouter();
  const [items, setItems] = useState<MyHyroxResultRow[]>(initialItems);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (items.length === 0) return null;

  const visible = compact ? items.slice(0, 5) : items;

  async function handleDelete(id: string) {
    if (busyId) return;
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch("/api/hyrox/results", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string }
        | null;
      if (!res.ok || !data?.ok) {
        setError(data?.error ?? "刪除失敗，請稍後再試。");
        return;
      }
      setItems((prev) => prev.filter((item) => item.id !== id));
      router.refresh();
    } catch {
      setError("網路錯誤，請稍後再試。");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="card-dark p-4 md:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line-fine)] pb-3">
        <div>
          <h2 className="text-base font-black tracking-tight text-white">
            我的 HYROX 完賽提交
          </h2>
          <p className="mt-0.5 text-xs text-white/55">
            共 {items.length} 筆紀錄；待確認的提交可自行刪除，被駁回時可查看原因後重新提交。
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <Link
            href="/hyrox/submit"
            className="inline-flex min-h-10 items-center gap-1 font-semibold text-vital-bright hover:underline"
          >
            提交新成績 <ArrowRight size={13} aria-hidden />
          </Link>
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-3 text-xs text-red-300">
          {error}
        </p>
      )}

      <ul className="mt-3 divide-y divide-[var(--line-fine)]">
        {visible.map((row) => {
          const badge = STATUS_STYLE[row.status] ?? {
            label: row.status,
            cls: "border-white/20 text-white/60",
          };
          const isBusy = busyId === row.id;
          return (
            <li
              key={row.id}
              className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-1 last:pb-1"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="slab border border-white/15 bg-white/5 px-2 py-0.5 text-[11px] font-semibold text-white/80">
                    {row.division_label}
                  </span>
                  <span
                    className={`slab border px-2 py-0.5 text-[11px] font-semibold ${badge.cls}`}
                  >
                    {badge.label}
                  </span>
                  <span className="stat-figure tnum text-sm font-black text-white">
                    {formatFinish(row.finish_seconds)}
                  </span>
                </div>
                <p className="text-xs text-white/65">
                  {row.race_name} · {formatDate(row.race_date)}
                  {row.team_name ? ` · ${row.team_name}` : ""}
                </p>
                {row.status === "rejected" && (
                  <div className="mt-1.5 border-l-2 border-red-500/60 bg-red-500/[0.08] px-3 py-2 text-xs text-red-200">
                    <p>
                      退回原因：{row.admin_note?.trim() || "請確認截圖與成績資料後重新提交。"}
                    </p>
                    <Link
                      href="/hyrox/submit"
                      className="mt-1 inline-flex items-center gap-1 font-semibold text-white underline underline-offset-4 hover:text-vital-bright"
                    >
                      更正並重新提交 <ArrowRight size={12} aria-hidden />
                    </Link>
                  </div>
                )}
              </div>

              {row.status === "pending" && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleDelete(row.id)}
                  className="clip-slab inline-flex min-h-10 flex-none items-center gap-1.5 border border-white/20 bg-white/5 px-3 text-xs text-white/75 transition hover:border-red-400/60 hover:text-red-300 disabled:opacity-50"
                >
                  {isBusy ? (
                    <Loader2 size={13} className="animate-spin" aria-hidden />
                  ) : (
                    <Trash2 size={13} aria-hidden />
                  )}
                  刪除
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
