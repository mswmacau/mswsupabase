"use client";

/**
 * src/app/admin/races/_components/RacesManager.tsx — 後台「賽事名單」的列表與編輯（client）
 *
 * 端點契約（白客）：
 *   GET   /api/admin/hyrox/races        → { ok:true, races:[…] }
 *   POST  /api/admin/hyrox/races        → { name, city?, held_on, held_until?, season? }
 *   PATCH /api/admin/hyrox/races        → { id, …可改欄位, status:'active'|'archived' }
 *
 * 這張表是「會員提交完賽成績時的下拉選項」的唯一來源：
 * 同一場 HYROX 只錄一次，改名會同步影響已提交的成績顯示。
 *
 * 【沒有刪除】
 * 已被成績引用的賽事不可刪除，只能封存。封存＝不再出現在會員下拉，
 * 但既有成績仍能顯示賽事名。
 *
 * 【版面】
 * ≥768px 用表格（工單要求）；<768px 改成卡片列，避免 390／375 出現橫向滾動。
 * 兩份 DOM 共用同一組 state 與 handler，不重複邏輯。
 *
 * 文案只用工單凍結清單的字：新增賽事／賽事名稱／城市／日期／結束日期／賽季／
 * 狀態／已開放／已封存／被引用／封存／恢復／儲存／取消／編輯。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Pencil, Plus } from "lucide-react";
import { AdminError, AdminModal, ConfirmDialog } from "@/components/admin/ui";
import { FetchError, requestJson } from "@/lib/fetch-json";

export interface AdminRace {
  id: string;
  name: string;
  city?: string | null;
  held_on?: string | null;
  held_until?: string | null;
  season?: string | null;
  status?: "active" | "archived" | null;
  /** 被成績引用的筆數（後端回傳；未提供時顯示 —） */
  ref_count?: number | null;
}

/** 錯誤 → 可直接顯示的句子（有欄位級錯誤取第一個） */
function errorMessage(err: unknown): string {
  if (err instanceof FetchError) {
    const first = err.fields ? Object.values(err.fields)[0] : undefined;
    return first ?? err.message;
  }
  if (err instanceof Error) return err.message;
  return "操作失敗，請稍後再試。";
}

/** 日期顯示：多日賽事顯示「起 – 迄」 */
function dateText(race: AdminRace): string {
  const start = race.held_on ?? "";
  const end = race.held_until ?? "";
  if (!start) return "—";
  if (end && end !== start) return `${start} – ${end}`;
  return start;
}

/** 表單草稿（新增與編輯共用） */
interface Draft {
  name: string;
  city: string;
  held_on: string;
  held_until: string;
  season: string;
}

const EMPTY_DRAFT: Draft = {
  name: "",
  city: "",
  held_on: "",
  held_until: "",
  season: "",
};

export function RacesManager() {
  const [races, setRaces] = useState<AdminRace[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<AdminRace | null>(null);
  const [archiving, setArchiving] = useState<AdminRace | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await requestJson<{ races?: AdminRace[] }>(
        "/api/admin/hyrox/races",
        { method: "GET" }
      );
      if (!aliveRef.current) return;
      setRaces(Array.isArray(data.races) ? data.races : []);
    } catch (err) {
      if (!aliveRef.current) return;
      setRaces([]);
      setError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const data = await requestJson<{ races?: AdminRace[] }>(
          "/api/admin/hyrox/races",
          { method: "GET" }
        );
        if (cancelled) return;
        setRaces(Array.isArray(data.races) ? data.races : []);
      } catch (err) {
        if (cancelled) return;
        setRaces([]);
        setError(errorMessage(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function openCreate() {
    setEditing(null);
    setDraft(EMPTY_DRAFT);
    setCreating(true);
  }

  function openEdit(race: AdminRace) {
    setCreating(false);
    setEditing(race);
    setDraft({
      name: race.name ?? "",
      city: race.city ?? "",
      held_on: race.held_on ?? "",
      held_until: race.held_until ?? "",
      season: race.season ?? "",
    });
  }

  function closeForm() {
    setCreating(false);
    setEditing(null);
  }

  async function submitForm() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const body = {
        name: draft.name.trim(),
        city: draft.city.trim() === "" ? null : draft.city.trim(),
        held_on: draft.held_on,
        held_until:
          draft.held_until.trim() === "" ? null : draft.held_until.trim(),
        season: draft.season.trim() === "" ? null : draft.season.trim(),
      };
      if (editing) {
        await requestJson("/api/admin/hyrox/races", {
          method: "PATCH",
          body: { id: editing.id, ...body },
        });
      } else {
        await requestJson("/api/admin/hyrox/races", {
          method: "POST",
          body,
        });
      }
      if (!aliveRef.current) return;
      closeForm();
      await load();
    } catch (err) {
      if (aliveRef.current) setError(errorMessage(err));
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  }

  async function toggleStatus(race: AdminRace) {
    if (busy) return;
    const next = race.status === "archived" ? "active" : "archived";
    setBusy(true);
    setError(null);
    try {
      await requestJson("/api/admin/hyrox/races", {
        method: "PATCH",
        body: { id: race.id, status: next },
      });
      if (!aliveRef.current) return;
      await load();
    } catch (err) {
      if (aliveRef.current) setError(errorMessage(err));
    } finally {
      if (aliveRef.current) {
        setBusy(false);
        setArchiving(null);
      }
    }
  }

  const rows = races ?? [];
  const loading = races === null;

  return (
    <div className="min-w-0 space-y-4">
      {/* 工具列：右上「新增賽事」 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={openCreate}
          className="btn-base btn-vital min-h-11 px-4 text-sm"
        >
          <Plus size={16} /> 新增賽事
        </button>
        {loading && <Loader2 size={16} className="animate-spin text-white/50" />}
      </div>

      {error && (
        <AdminError message={error} onDismiss={() => setError(null)} />
      )}

      {/* ===== 桌面：表格 ===== */}
      {!loading && rows.length > 0 && (
        <div className="hidden min-w-0 overflow-x-auto rounded-xl border border-ink-line md:block">
          <table className="w-full min-w-0 border-collapse text-sm">
            <thead>
              <tr className="border-b border-ink-line text-left text-[11px] uppercase tracking-[0.18em] text-white/45">
                <th className="px-3 py-2.5 font-semibold">賽事名稱</th>
                <th className="px-3 py-2.5 font-semibold">城市</th>
                <th className="px-3 py-2.5 font-semibold">日期</th>
                <th className="px-3 py-2.5 font-semibold">狀態</th>
                <th className="px-3 py-2.5 text-right font-semibold">被引用</th>
                <th className="px-3 py-2.5 text-right font-semibold">操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((race) => {
                const archived = race.status === "archived";
                return (
                  <tr
                    key={race.id}
                    className="border-b border-ink-line/70 last:border-b-0"
                  >
                    <td className="min-w-0 px-3 py-3">
                      <span className="block break-words font-semibold text-white/90">
                        {race.name}
                      </span>
                      {race.season && (
                        <span className="mt-0.5 block text-xs text-white/45">
                          {race.season}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-white/70">{race.city ?? "—"}</td>
                    <td className="whitespace-nowrap px-3 py-3 tabular-nums text-white/70">
                      {dateText(race)}
                    </td>
                    <td className="px-3 py-3">
                      <span
                        className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-semibold ${
                          archived
                            ? "border-white/25 text-white/50"
                            : "border-emerald-500/50 text-emerald-300"
                        }`}
                      >
                        {archived ? "已封存" : "已開放"}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums text-white/70">
                      {typeof race.ref_count === "number" ? race.ref_count : "—"}
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => openEdit(race)}
                          disabled={busy}
                          className="btn-base btn-ghost min-h-9 px-3 text-xs disabled:opacity-50"
                        >
                          <Pencil size={14} /> 編輯
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (archived) {
                              void toggleStatus(race);
                            } else {
                              setArchiving(race);
                            }
                          }}
                          disabled={busy}
                          className="btn-base btn-ghost min-h-9 px-3 text-xs disabled:opacity-50"
                        >
                          {archived ? "恢復" : "封存"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* ===== 手機：卡片列（不產生橫向滾動） ===== */}
      {!loading && rows.length > 0 && (
        <ul className="space-y-2 md:hidden">
          {rows.map((race) => {
            const archived = race.status === "archived";
            return (
              <li
                key={race.id}
                className="min-w-0 rounded-xl border border-ink-line bg-black/25 p-3"
              >
                <p className="break-words text-sm font-semibold text-white/90">
                  {race.name}
                </p>
                <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-white/55">
                  <span>{race.city ?? "—"}</span>
                  <span className="tabular-nums">{dateText(race)}</span>
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${
                      archived
                        ? "border-white/25 text-white/50"
                        : "border-emerald-500/50 text-emerald-300"
                    }`}
                  >
                    {archived ? "已封存" : "已開放"}
                  </span>
                  <span className="tabular-nums">
                    被引用 {typeof race.ref_count === "number" ? race.ref_count : "—"}
                  </span>
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => openEdit(race)}
                    disabled={busy}
                    className="btn-base btn-ghost min-h-11 px-3 text-xs disabled:opacity-50"
                  >
                    <Pencil size={14} /> 編輯
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (archived) {
                        void toggleStatus(race);
                      } else {
                        setArchiving(race);
                      }
                    }}
                    disabled={busy}
                    className="btn-base btn-ghost min-h-11 px-3 text-xs disabled:opacity-50"
                  >
                    {archived ? "恢復" : "封存"}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* ===== 空狀態（2026-12-01） ===== */}
      {!loading && rows.length === 0 && !error && (
        <p className="rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-5 text-center text-xs leading-relaxed text-white/60">
          尚未新增賽事
        </p>
      )}

      {/* ===== 新增／編輯表單 ===== */}
      {(creating || editing) && (
        <AdminModal
          title={editing ? "編輯" : "新增賽事"}
          onClose={closeForm}
          footer={
            <>
              <button
                type="button"
                onClick={closeForm}
                className="btn-base btn-ghost min-h-11 px-4 text-sm"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void submitForm()}
                disabled={busy}
                className="btn-base btn-vital min-h-11 px-4 text-sm disabled:opacity-60"
              >
                {busy ? <Loader2 size={15} className="animate-spin" /> : "儲存"}
              </button>
            </>
          }
        >
          <div className="space-y-4">
            <label className="block min-w-0">
              <span className="label">賽事名稱</span>
              <input
                value={draft.name}
                maxLength={80}
                required
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, name: e.target.value }))
                }
                className="field min-h-11"
              />
            </label>

            <label className="block min-w-0">
              <span className="label">城市</span>
              <input
                value={draft.city}
                maxLength={40}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, city: e.target.value }))
                }
                className="field min-h-11"
              />
            </label>

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block min-w-0">
                <span className="label">日期</span>
                <input
                  type="date"
                  value={draft.held_on}
                  required
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, held_on: e.target.value }))
                  }
                  className="field min-h-11 tabular-nums"
                />
              </label>
              <label className="block min-w-0">
                <span className="label">結束日期</span>
                <input
                  type="date"
                  value={draft.held_until}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      held_until: e.target.value,
                    }))
                  }
                  className="field min-h-11 tabular-nums"
                />
              </label>
            </div>

            <label className="block min-w-0">
              <span className="label">賽季</span>
              <input
                value={draft.season}
                maxLength={20}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, season: e.target.value }))
                }
                className="field min-h-11"
              />
            </label>
          </div>
        </AdminModal>
      )}

      {archiving && (
        <ConfirmDialog
          title="封存賽事？"
          description={
            <div className="space-y-1.5">
              <p className="break-words font-semibold text-white">
                {archiving.name}
              </p>
              <p className="text-xs text-amber-200/90">
                封存後將不再出現在會員提交完賽成績的下拉選單；既有成績仍會保留賽事名稱，日後可隨時恢復。
              </p>
            </div>
          }
          confirmLabel="確定封存"
          tone="warn"
          pending={busy}
          onCancel={() => setArchiving(null)}
          onConfirm={() => void toggleStatus(archiving)}
        />
      )}
    </div>
  );
}
