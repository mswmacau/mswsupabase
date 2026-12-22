"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Loader2, RotateCw } from "lucide-react";
import { FetchError, patchJson } from "@/lib/fetch-json";

/**
 * src/app/admin/errors/ErrorsClient.tsx — 錯誤紀錄列表（client）
 *
 * 契約（與白客-錯誤表對齊，2026-12-11）：
 *   GET   /api/admin/errors?limit=200
 *         → { ok, items: ErrorLogRow[], total_unresolved }
 *   PATCH /api/admin/errors { ids: number[], resolved: true }
 *         → { ok, updated }
 *
 * 這裡刻意不重用 server 的資料：篩選、勾選、批次標記都是互動，
 * 全部走 API 才能與 PATCH 的權限／稽核一致（頁面 server component 只負責擋人）。
 *
 * 手機 390px 用卡片（與 /admin/audit-log 同一套做法），桌面才出表格；
 * 錯誤訊息很長，表格版可能橫向滾動，卡片版直接換行。
 */

export interface ErrorLogRow {
  id: number;
  created_at: string;
  source: string;
  path: string | null;
  message: string;
  stack: string | null;
  digest: string | null;
  resolved: boolean;
  /** 是否為已登入會員觸發（API 刻意不回 UUID，見白客契約） */
  has_user?: boolean;
}

type Filter = "all" | "unresolved" | string;

const SOURCE_LABELS: Record<string, string> = {
  client: "前端",
  boundary: "錯誤邊界",
  server: "伺服器",
};

const SOURCE_OPTIONS = ["client", "boundary", "server"] as const;

/** 澳門時區（UTC+8，全年無日光節約）：2026/12/11 14:05 */
const MACAU_OFFSET_MS = 8 * 60 * 60 * 1000;

function formatMacauDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const macau = new Date(d.getTime() + MACAU_OFFSET_MS);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${macau.getUTCFullYear()}/${pad(macau.getUTCMonth() + 1)}/${pad(
    macau.getUTCDate()
  )} ${pad(macau.getUTCHours())}:${pad(macau.getUTCMinutes())}`;
}

function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
}

interface ApiListResponse {
  ok?: boolean;
  items?: ErrorLogRow[];
  total_unresolved?: number;
  error?: string;
}

/**
 * @param canWrite 只有第一級管理員（access === "full"）看得到批次按鈕；
 *                 第二級在 API 端 PATCH 會 403，UI 不給他按。
 */
export function ErrorsClient({ canWrite }: { canWrite: boolean }) {
  const [rows, setRows] = useState<ErrorLogRow[] | null>(null);
  const [totalUnresolved, setTotalUnresolved] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [saving, setSaving] = useState(false);

  /* 重試一律走事件處理器：effect 內同步 setState 會觸發連鎖 render
     （react-hooks/set-state-in-effect，同 /training/[date] 的做法）。 */
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;

    /* setState 全部在 promise 回呼裡，effect 本體不做同步更新 */
    fetch("/api/admin/errors?limit=200", { cache: "no-store" })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as ApiListResponse | null;
        if (!res.ok || !json || json.ok !== true) {
          throw new Error(
            json?.error ?? `載入失敗（HTTP ${res.status}），請稍後再試。`
          );
        }
        return json;
      })
      .then((json) => {
        if (!alive) return;
        const items = Array.isArray(json.items) ? json.items : [];
        setRows(items);
        setTotalUnresolved(
          typeof json.total_unresolved === "number"
            ? json.total_unresolved
            : items.filter((r) => !r.resolved).length
        );
        setLoadError(null);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setRows([]);
        setLoadError(e instanceof Error ? e.message : "載入失敗，請稍後再試。");
      });

    return () => {
      alive = false;
    };
  }, [attempt]);

  const reload = () => {
    setRows(null);
    setLoadError(null);
    setAttempt((n) => n + 1);
  };

  const unresolvedInView = useMemo(
    () => (rows ?? []).filter((r) => !r.resolved),
    [rows]
  );

  const visible = useMemo(() => {
    const list = rows ?? [];
    if (filter === "all") return list;
    if (filter === "unresolved") return list.filter((r) => !r.resolved);
    return list.filter((r) => r.source === filter);
  }, [rows, filter]);

  const visibleUnresolvedIds = useMemo(
    () => visible.filter((r) => !r.resolved).map((r) => r.id),
    [visible]
  );

  const selectedVisibleIds = useMemo(
    () => visibleUnresolvedIds.filter((id) => selected.has(id)),
    [visibleUnresolvedIds, selected]
  );

  const changeFilter = (next: Filter) => {
    setFilter(next);
    setSelected(new Set());
  };

  const allVisibleSelected =
    visibleUnresolvedIds.length > 0 &&
    visibleUnresolvedIds.every((id) => selected.has(id));

  const toggleOne = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllVisible = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const id of visibleUnresolvedIds) next.delete(id);
      } else {
        for (const id of visibleUnresolvedIds) next.add(id);
      }
      return next;
    });
  };

  const toggleExpanded = (id: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const markResolved = async () => {
    if (!canWrite || selectedVisibleIds.length === 0 || saving) return;
    const ids = selectedVisibleIds;
    setSaving(true);
    setActionError(null);
    setNotice(null);
    try {
      await patchJson<{ ok: true; updated?: number }>("/api/admin/errors", {
        ids,
        resolved: true,
      });
      setRows((prev) =>
        (prev ?? []).map((r) => (ids.includes(r.id) ? { ...r, resolved: true } : r))
      );
      setTotalUnresolved((prev) => Math.max(0, prev - ids.length));
      setSelected(new Set());
      setNotice(`已將 ${ids.length} 筆標記為已處理。`);
    } catch (e) {
      setActionError(
        e instanceof FetchError
          ? e.message
          : "標記失敗，請稍後再試；若持續失敗請重新整理頁面。"
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-w-0 space-y-5">
      {/* ===== 工具列：篩選 + 未處理計數 + 批次 ===== */}
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <FilterChip
            active={filter === "all"}
            onClick={() => changeFilter("all")}
            label="全部"
          />
          <FilterChip
            active={filter === "unresolved"}
            onClick={() => changeFilter("unresolved")}
            label="未處理"
          />
          {SOURCE_OPTIONS.map((source) => (
            <FilterChip
              key={source}
              active={filter === source}
              onClick={() => changeFilter(source)}
              label={sourceLabel(source)}
            />
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-white/75">
            未處理 <strong className="text-white">{totalUnresolved}</strong> 筆
          </span>
          {canWrite ? (
            <button
              type="button"
              onClick={() => void markResolved()}
              disabled={selectedVisibleIds.length === 0 || saving}
              className="btn-base btn-vital min-h-10 px-4 py-2 text-xs"
            >
              {saving ? <Loader2 size={14} className="animate-spin" /> : null}
              標記已處理（{selectedVisibleIds.length}）
            </button>
          ) : (
            <span className="text-xs text-white/55">唯讀：只有站主可標記已處理</span>
          )}
        </div>
      </div>

      {notice ? (
        <p
          role="status"
          className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-2 text-sm text-emerald-200"
        >
          {notice}
        </p>
      ) : null}
      {actionError ? (
        <p
          role="alert"
          className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm text-amber-200"
        >
          {actionError}
        </p>
      ) : null}

      {loadError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200"
        >
          <span>{loadError}</span>
          <button
            type="button"
            onClick={reload}
            className="btn-base btn-ghost min-h-9 px-3 py-1.5 text-xs"
          >
            <RotateCw size={13} /> 重新載入
          </button>
        </div>
      ) : rows === null ? (
        <div className="flex items-center gap-2 rounded-xl border border-[var(--line-fine)] px-4 py-10 text-sm text-white/70">
          <Loader2 size={16} className="animate-spin" /> 載入中…
        </div>
      ) : visible.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/15 px-4 py-14 text-center text-sm text-white/70">
          {rows.length === 0
            ? "目前沒有錯誤紀錄"
            : "沒有符合篩選條件的錯誤紀錄"}
        </div>
      ) : (
        <>
          {/* ===== 手機（<768px）：卡片 ===== */}
          <div className="space-y-3 md:hidden">
            {canWrite && visibleUnresolvedIds.length > 0 && (
              <label className="flex items-center gap-2 text-xs text-white/70">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={toggleAllVisible}
                  className="h-4 w-4 accent-[var(--color-vital)]"
                />
                全選未處理（{visibleUnresolvedIds.length}）
              </label>
            )}
            {visible.map((row) => {
              const isOpen = expanded.has(row.id);
              return (
                <article
                  key={row.id}
                  className="space-y-2 rounded-xl border border-[var(--line-fine)] bg-black/25 p-3"
                >
                  <div className="flex items-start gap-2">
                    {canWrite && !row.resolved ? (
                      <input
                        type="checkbox"
                        checked={selected.has(row.id)}
                        onChange={() => toggleOne(row.id)}
                        aria-label={`選取錯誤 #${row.id}`}
                        className="mt-1 h-4 w-4 shrink-0 accent-[var(--color-vital)]"
                      />
                    ) : null}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-white/60">
                        <span className="font-mono">{formatMacauDateTime(row.created_at)}</span>
                        <SourceBadge source={row.source} />
                        <ResolvedBadge resolved={row.resolved} />
                      </div>
                      <p className="mt-1 break-words text-sm text-white/90">
                        {row.message}
                      </p>
                      <p className="mt-1 break-all font-mono text-[11px] text-white/50">
                        {row.path ?? "—"}
                      </p>
                      {row.stack || row.digest ? (
                        <button
                          type="button"
                          onClick={() => toggleExpanded(row.id)}
                          aria-expanded={isOpen}
                          className="mt-1 inline-flex items-center gap-1 text-[11px] text-white/60 underline underline-offset-2"
                        >
                          <ChevronDown
                            size={12}
                            className={isOpen ? "rotate-180 transition-transform" : "transition-transform"}
                          />
                          {isOpen ? "收起詳情" : "展開 stack"}
                        </button>
                      ) : null}
                      {isOpen ? <ErrorDetail row={row} /> : null}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {/* ===== 桌面（≥768px）：表格（訊息過長時可橫向滾動） ===== */}
          <div className="hidden overflow-x-auto rounded-xl border border-[var(--line-fine)] md:block">
            <table className="w-full min-w-[820px] text-sm">
              <caption className="sr-only">
                錯誤紀錄（最近 200 筆，依時間倒序）
              </caption>
              <thead>
                <tr className="border-b border-[var(--line-fine)] text-left text-xs uppercase tracking-[0.14em] text-white/70">
                  <th className="w-10 py-3 pl-4 pr-2">
                    {canWrite ? (
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        onChange={toggleAllVisible}
                        aria-label="全選未處理"
                        className="h-4 w-4 accent-[var(--color-vital)]"
                      />
                    ) : null}
                  </th>
                  <th className="whitespace-nowrap py-3 pr-4">時間</th>
                  <th className="whitespace-nowrap py-3 pr-4">來源</th>
                  <th className="whitespace-nowrap py-3 pr-4">路徑</th>
                  <th className="py-3 pr-4">訊息</th>
                  <th className="whitespace-nowrap py-3 pr-4">狀態</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line-fine)]">
                {visible.map((row) => {
                  const isOpen = expanded.has(row.id);
                  return (
                    <tr key={row.id} className="align-top">
                      <td className="py-3 pl-4 pr-2">
                        {canWrite && !row.resolved ? (
                          <input
                            type="checkbox"
                            checked={selected.has(row.id)}
                            onChange={() => toggleOne(row.id)}
                            aria-label={`選取錯誤 #${row.id}`}
                            className="h-4 w-4 accent-[var(--color-vital)]"
                          />
                        ) : null}
                      </td>
                      <td className="whitespace-nowrap py-3 pr-4 font-mono text-xs text-white/75">
                        {formatMacauDateTime(row.created_at)}
                      </td>
                      <td className="whitespace-nowrap py-3 pr-4">
                        <SourceBadge source={row.source} />
                      </td>
                      <td className="max-w-[220px] break-all py-3 pr-4 font-mono text-[11px] text-white/60">
                        {row.path ?? "—"}
                      </td>
                      <td className="py-3 pr-4 text-white/90">
                        <p className="break-words">{row.message}</p>
                        {row.stack || row.digest ? (
                          <>
                            <button
                              type="button"
                              onClick={() => toggleExpanded(row.id)}
                              aria-expanded={isOpen}
                              className="mt-1 inline-flex items-center gap-1 text-[11px] text-white/60 underline underline-offset-2"
                            >
                              <ChevronDown
                                size={12}
                                className={isOpen ? "rotate-180 transition-transform" : "transition-transform"}
                              />
                              {isOpen ? "收起詳情" : "展開 stack"}
                            </button>
                            {isOpen ? <ErrorDetail row={row} /> : null}
                          </>
                        ) : null}
                      </td>
                      <td className="whitespace-nowrap py-3 pr-4">
                        <ResolvedBadge resolved={row.resolved} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {unresolvedInView.length > 0 && !canWrite ? (
            <p className="text-xs text-white/55">
              共 {unresolvedInView.length} 筆未處理；只有第一級管理員可以批次標記。
            </p>
          ) : null}
        </>
      )}

      <p className="text-xs leading-relaxed text-white/55">
        時間以澳門時間計，來源「前端」為瀏覽器即時回報、「錯誤邊界」為頁面渲染失敗、
        「伺服器」為 API 例外。同一訊息同路徑 60 秒內只記一次。
      </p>
    </div>
  );
}

function FilterChip({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`btn-base min-h-9 px-3 py-1.5 text-xs ${
        active ? "btn-vital" : "btn-ghost"
      }`}
    >
      {label}
    </button>
  );
}

function SourceBadge({ source }: { source: string }) {
  const tone =
    source === "server"
      ? "border-sky-500/40 bg-sky-500/10 text-sky-200"
      : source === "boundary"
        ? "border-fuchsia-500/40 bg-fuchsia-500/10 text-fuchsia-200"
        : "border-white/20 bg-white/5 text-white/80";
  return (
    <span
      className={`inline-flex items-center border px-2 py-0.5 text-[11px] font-semibold ${tone}`}
    >
      {sourceLabel(source)}
    </span>
  );
}

function ResolvedBadge({ resolved }: { resolved: boolean }) {
  return resolved ? (
    <span className="inline-flex items-center border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-200">
      已處理
    </span>
  ) : (
    <span className="inline-flex items-center border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-200">
      未處理
    </span>
  );
}

function ErrorDetail({ row }: { row: ErrorLogRow }) {
  return (
    <div className="mt-2 space-y-2 border-t border-[var(--line-fine)] pt-2">
      {row.digest ? (
        <p className="font-mono text-[11px] text-white/55">錯誤代號：{row.digest}</p>
      ) : null}
      {row.stack ? (
        <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black/40 p-3 font-mono text-[11px] leading-relaxed text-white/65">
          {row.stack}
        </pre>
      ) : (
        <p className="text-[11px] text-white/45">沒有 stack 資訊</p>
      )}
    </div>
  );
}
