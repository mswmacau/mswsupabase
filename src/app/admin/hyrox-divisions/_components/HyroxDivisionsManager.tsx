"use client";

/**
 * src/app/admin/hyrox-divisions/_components/HyroxDivisionsManager.tsx
 *
 * 完賽榜類別管理（站主 2026-12-02）。API 由白客提供（fdb27b0）：
 *   GET    /api/admin/hyrox/divisions              → { ok, divisions[] }
 *   POST   { code, label, team_size, sort_order? } → 201
 *   PATCH  { code, label?, team_size?, sort_order?, is_active? } → 200（code 不可改）
 *   DELETE → 405（類別不可刪除，請改為停用。）
 *
 * 文案全部用 team-lead 逐字批准的那組；沒有自創長句。
 */

import { useCallback, useEffect, useState } from "react";
import { Loader2, Pencil, Plus, Power } from "lucide-react";
import {
  AdminError,
  AdminModal,
  AdminNotice,
  ConfirmDialog,
  Field,
} from "@/components/admin/ui";
import { FetchError, patchJson, postJson } from "@/lib/fetch-json";
import { divisionEn } from "@/lib/hyrox-division-en";
import { useRouter } from "next/navigation";

interface Division {
  code: string;
  label: string;
  team_size: number;
  sort_order: number;
  is_active: boolean;
  ref_count: number;
}

interface Draft {
  code: string;
  label: string;
  team_size: string;
  sort_order: string;
}

const EMPTY: Draft = { code: "", label: "", team_size: "1", sort_order: "" };

export function HyroxDivisionsManager() {
  const router = useRouter();
  const [rows, setRows] = useState<Division[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editing, setEditing] = useState<Division | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const [confirmOff, setConfirmOff] = useState<Division | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch("/api/admin/hyrox/divisions", { cache: "no-store" });
      const json = (await res.json()) as { ok: boolean; divisions?: Division[]; error?: string };
      if (!res.ok || !json.ok) throw new Error(json.error ?? "載入失敗，請稍後再試。");
      setRows(json.divisions ?? []);
    } catch (e) {
      setRows([]);
      setError(e instanceof Error ? e.message : "載入失敗，請稍後再試。");
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/admin/hyrox/divisions", { cache: "no-store" });
        const json = (await res.json()) as { ok: boolean; divisions?: Division[]; error?: string };
        if (!res.ok || !json.ok) throw new Error(json.error ?? "載入失敗，請稍後再試。");
        if (!cancelled) setRows(json.divisions ?? []);
      } catch (e) {
        if (!cancelled) {
          setRows([]);
          setError(e instanceof Error ? e.message : "載入失敗，請稍後再試。");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function openCreate() {
    setDraft(EMPTY);
    setFieldErrors({});
    setCreating(true);
    setEditing(null);
  }

  function openEdit(row: Division) {
    setDraft({
      code: row.code,
      label: row.label,
      team_size: String(row.team_size),
      sort_order: String(row.sort_order),
    });
    setFieldErrors({});
    setEditing(row);
    setCreating(false);
  }

  function closeModal() {
    if (saving) return;
    setCreating(false);
    setEditing(null);
  }

  async function save() {
    setSaving(true);
    setFieldErrors({});
    setError(null);
    const payload: Record<string, unknown> = {
      label: draft.label.trim(),
      team_size: Number(draft.team_size),
      ...(draft.sort_order.trim() === "" ? {} : { sort_order: Number(draft.sort_order) }),
    };
    try {
      const res = creating
        ? await postJson<{ ok: true; message?: string }>("/api/admin/hyrox/divisions", {
            code: draft.code.trim(),
            ...payload,
          })
        : await patchJson<{ ok: true; message?: string }>("/api/admin/hyrox/divisions", {
            code: draft.code,
            ...payload,
          });
      setNotice(res.message ?? "已儲存。");
      setCreating(false);
      setEditing(null);
      await load();
      router.refresh();
    } catch (e) {
      if (e instanceof FetchError) {
        setFieldErrors(e.fields ?? {});
        setError(e.message);
      } else {
        setError("儲存失敗，請稍後再試。");
      }
    } finally {
      setSaving(false);
    }
  }

  async function setActive(row: Division, next: boolean) {
    setError(null);
    try {
      const res = await patchJson<{ ok: true; message?: string }>(
        "/api/admin/hyrox/divisions",
        { code: row.code, is_active: next }
      );
      setNotice(res.message ?? "已儲存。");
      setConfirmOff(null);
      await load();
      router.refresh();
    } catch (e) {
      setError(e instanceof FetchError ? e.message : "儲存失敗，請稍後再試。");
    }
  }

  const total = rows?.length ?? 0;

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-white/60">共 {total} 個類別</p>
        <button
          type="button"
          onClick={openCreate}
          className="btn-base btn-vital min-h-11 px-4 text-sm"
        >
          <Plus size={16} /> 新增類別
        </button>
      </div>

      {notice && <AdminNotice message={notice} onDismiss={() => setNotice(null)} />}
      {error && <AdminError message={error} />}

      {rows === null ? (
        <div className="card-dark flex items-center gap-2 p-6 text-sm text-white/60">
          <Loader2 size={16} className="animate-spin" /> 載入中…
        </div>
      ) : (
        <>
          {/* 桌機表格 */}
          <div className="card-dark hidden overflow-x-auto md:block">
            <table className="w-full min-w-[720px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-[var(--color-ink-line)] text-left text-[11px] uppercase tracking-[0.14em] text-white/40">
                  <th className="px-4 py-3 font-semibold">中文名稱</th>
                  <th className="px-4 py-3 font-semibold">英文副標</th>
                  <th className="px-4 py-3 font-semibold">代碼</th>
                  <th className="px-4 py-3 font-semibold">人數</th>
                  <th className="px-4 py-3 font-semibold">排序</th>
                  <th className="px-4 py-3 font-semibold">狀態</th>
                  <th className="px-4 py-3 font-semibold">引用</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.code} className="h-14 border-b border-[var(--color-ink-line)] last:border-0">
                    <td className="px-4 py-3 font-semibold text-white/90">{row.label}</td>
                    <td className="px-4 py-3 text-xs text-white/40">
                      {divisionEn(row.code, row.label) ?? "—"}
                    </td>
                    <td className="tnum px-4 py-3 font-mono text-xs text-white/60">{row.code}</td>
                    <td className="tnum px-4 py-3 text-white/75">{row.team_size}</td>
                    <td className="tnum px-4 py-3 text-white/75">{row.sort_order}</td>
                    <td className="px-4 py-3">
                      <span className={row.is_active ? "text-emerald-300" : "text-white/45"}>
                        {row.is_active ? "已啟用" : "已停用"}
                      </span>
                    </td>
                    <td className="tnum px-4 py-3 text-white/60">{row.ref_count}</td>
                    <td className="px-4 py-3">
                      <RowActions
                        row={row}
                        onEdit={() => openEdit(row)}
                        onToggle={() => (row.is_active && row.ref_count > 0 ? setConfirmOff(row) : void setActive(row, !row.is_active))}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* 手機卡片列 */}
          <ul className="space-y-3 md:hidden">
            {rows.map((row) => (
              <li key={row.code} className="card-dark min-h-[56px] space-y-2 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-bold text-white/90">{row.label}</p>
                    <p className="text-[11px] text-white/40">{divisionEn(row.code, row.label) ?? "—"}</p>
                  </div>
                  <span className={`shrink-0 text-xs ${row.is_active ? "text-emerald-300" : "text-white/45"}`}>
                    {row.is_active ? "已啟用" : "已停用"}
                  </span>
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-white/55">
                  <div className="flex gap-1">
                    <dt className="text-white/35">代碼</dt>
                    <dd className="tnum truncate font-mono">{row.code}</dd>
                  </div>
                  <div className="flex gap-1">
                    <dt className="text-white/35">人數</dt>
                    <dd className="tnum">{row.team_size}</dd>
                  </div>
                  <div className="flex gap-1">
                    <dt className="text-white/35">排序</dt>
                    <dd className="tnum">{row.sort_order}</dd>
                  </div>
                  <div className="flex gap-1">
                    <dt className="text-white/35">引用</dt>
                    <dd className="tnum">{row.ref_count}</dd>
                  </div>
                </dl>
                <RowActions
                  row={row}
                  onEdit={() => openEdit(row)}
                  onToggle={() => (row.is_active && row.ref_count > 0 ? setConfirmOff(row) : void setActive(row, !row.is_active))}
                />
              </li>
            ))}
          </ul>
        </>
      )}

      {(creating || editing) && (
        <AdminModal
          title={creating ? "新增類別" : "編輯"}
          onClose={closeModal}
          footer={
            <>
              <button
                type="button"
                onClick={closeModal}
                disabled={saving}
                className="btn-base btn-ghost min-h-11 px-4 text-sm disabled:opacity-60"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void save()}
                disabled={saving}
                className="btn-base btn-vital min-h-11 px-4 text-sm disabled:opacity-60"
              >
                {saving ? <Loader2 size={15} className="animate-spin" /> : null} 儲存
              </button>
            </>
          }
        >
          <div className="space-y-4">
            <Field label="代碼" htmlFor="dv-code" error={fieldErrors.code}>
              <input
                id="dv-code"
                className="field min-h-11 font-mono"
                value={draft.code}
                onChange={(e) => setDraft((d) => ({ ...d, code: e.target.value }))}
                disabled={!creating}
                maxLength={40}
                required
              />
            </Field>
            <Field label="中文名稱" htmlFor="dv-label" error={fieldErrors.label}>
              <input
                id="dv-label"
                className="field min-h-11"
                value={draft.label}
                onChange={(e) => setDraft((d) => ({ ...d, label: e.target.value }))}
                maxLength={40}
                required
              />
            </Field>
            <Field label="人數" htmlFor="dv-team" error={fieldErrors.team_size}>
              <input
                id="dv-team"
                type="number"
                min={1}
                max={4}
                className="field tnum min-h-11"
                value={draft.team_size}
                onChange={(e) => setDraft((d) => ({ ...d, team_size: e.target.value }))}
              />
            </Field>
            <Field label="排序" htmlFor="dv-sort" error={fieldErrors.sort_order}>
              <input
                id="dv-sort"
                type="number"
                className="field tnum min-h-11"
                value={draft.sort_order}
                onChange={(e) => setDraft((d) => ({ ...d, sort_order: e.target.value }))}
                placeholder="留空＝自動"
              />
            </Field>
            {error && <AdminError message={error} />}
          </div>
        </AdminModal>
      )}

      {confirmOff && (
        <ConfirmDialog
          title="停用"
          description={`已停用，歷史成績仍保留（引用 ${confirmOff.ref_count} 筆）。`}
          confirmLabel="停用"
          pending={false}
          onCancel={() => setConfirmOff(null)}
          onConfirm={() => void setActive(confirmOff, false)}
        />
      )}
    </div>
  );
}

/** 列的兩個動作：編輯／停用（或啟用）；沒有刪除 */
function RowActions({
  row,
  onEdit,
  onToggle,
}: {
  row: Division;
  onEdit: () => void;
  onToggle: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={onEdit}
        className="clip-slab inline-flex min-h-9 items-center gap-1 border border-white/20 px-2.5 text-[11px] text-white/70"
      >
        <Pencil size={13} /> 編輯
      </button>
      <button
        type="button"
        onClick={onToggle}
        className="clip-slab inline-flex min-h-9 items-center gap-1 border border-white/20 px-2.5 text-[11px] text-white/70"
      >
        <Power size={13} /> {row.is_active ? "停用" : "啟用"}
      </button>
    </div>
  );
}
