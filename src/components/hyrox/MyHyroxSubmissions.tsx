"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";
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

/**
 * 我的 HYROX 完賽提交（只讀）。
 *
 * 2026-12-14 站主要求：會員不可自行刪除成績；更正一律在「我的紀錄」
 * 用「編輯成績」重新附上成績證明，管理員核實後生效。
 */
export function MyHyroxSubmissions({
  initialItems,
  compact = false,
  moreHref,
}: {
  initialItems: MyHyroxResultRow[];
  compact?: boolean;
  /** 「查看全部」連結（compact 模式顯示；帶去我的紀錄頁） */
  moreHref?: string;
}) {
  if (initialItems.length === 0) return null;

  const visible = compact ? initialItems.slice(0, 5) : initialItems;

  return (
    <div className="card-dark p-4 md:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line-fine)] pb-3">
        <div>
          <h2 className="text-base font-black tracking-tight text-white">
            我的 HYROX 完賽提交
          </h2>
          <p className="mt-0.5 text-xs text-white/55">
            {compact
              ? `最近 ${visible.length} 筆，共 ${initialItems.length} 筆。`
              : `共 ${initialItems.length} 筆；更正請到我的紀錄編輯。`}
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs">
          {compact && moreHref && (
            <Link
              href={moreHref}
              className="inline-flex min-h-10 items-center gap-1 font-semibold text-white/70 hover:text-white"
            >
              全部紀錄 <ArrowRight size={13} aria-hidden />
            </Link>
          )}
          <Link
            href="/hyrox/submit"
            className="inline-flex min-h-10 items-center gap-1 font-semibold text-vital-bright hover:underline"
          >
            提交新成績 <ArrowRight size={13} aria-hidden />
          </Link>
        </div>
      </div>

      <ul className="mt-3 divide-y divide-[var(--line-fine)]">
        {visible.map((row) => {
          const badge = STATUS_STYLE[row.status] ?? {
            label: row.status,
            cls: "border-white/20 text-white/60",
          };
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
                      退回原因：{row.admin_note?.trim() || "請確認成績證明與資料後重新提交。"}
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
            </li>
          );
        })}
      </ul>
    </div>
  );
}
