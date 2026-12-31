"use client";

import { useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Loader2,
  Lock,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { AdminError, AdminModal, AdminNotice, ConfirmDialog } from "@/components/admin/ui";
import {
  SCHEDULE_COLORS,
  getScheduleColorLabel,
  resolveScheduleColorHex,
} from "@/lib/schedule-colors";
import {
  createTrainingClass,
  deleteTrainingClass,
  toMessage,
  updateTrainingClass,
  type TrainingClass,
  type TrainingClassPayload,
} from "./api";

const CATEGORIES: Array<{ value: TrainingClassPayload["category"]; label: string }> = [
  { value: "strength", label: "街健力量" },
  { value: "skill", label: "街健花式／動態" },
  { value: "hyrox", label: "HYROX 訓練" },
  { value: "running", label: "跑步 Running Club" },
  { value: "internal", label: "內訓／精英班" },
  { value: "outdoor", label: "戶外專場" },
];

function categoryLabel(cat: string | null): string {
  return CATEGORIES.find((c) => c.value === cat)?.label ?? cat ?? "—";
}

function suggestSlug(name: string): string {
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  if (ascii.length >= 2) return ascii;
  return `class-${Math.abs(hashCode(name)).toString(36).slice(0, 6)}`;
}

function hashCode(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h;
}

interface ClassFormState {
  name: string;
  slug: string;
  category: TrainingClassPayload["category"];
  color_key: string;
  duration_min: string;
  capacity: string;
  coach_name: string;
  location: string;
  is_active: boolean;
}

function normalizeColorKey(k: string | null | undefined): string {
  return (k ?? "").trim().toLowerCase();
}

function findFirstUnusedColor(classes: TrainingClass[]): string {
  const used = new Set(
    classes
      .filter((c) => c.is_active !== false)
      .map((c) => normalizeColorKey(c.color_key))
      .filter(Boolean)
  );
  const free = SCHEDULE_COLORS.find((c) => !used.has(c.key));
  return free?.key ?? SCHEDULE_COLORS[0].key;
}

function toFormState(
  item: TrainingClass | null,
  allClasses: TrainingClass[]
): ClassFormState {
  if (!item) {
    return {
      name: "",
      slug: "",
      category: "strength",
      color_key: findFirstUnusedColor(allClasses),
      duration_min: "60",
      capacity: "20",
      coach_name: "",
      location: "澳門街健館",
      is_active: true,
    };
  }
  const cat = CATEGORIES.some((c) => c.value === item.category)
    ? (item.category as TrainingClassPayload["category"])
    : "strength";
  return {
    name: item.name ?? "",
    slug: item.slug ?? "",
    category: cat,
    color_key: normalizeColorKey(item.color_key) || findFirstUnusedColor(allClasses),
    duration_min: item.duration_min != null ? String(item.duration_min) : "",
    capacity: item.capacity != null ? String(item.capacity) : "",
    coach_name: item.coach_name ?? "",
    location: item.location ?? "",
    is_active: item.is_active !== false,
  };
}

/**
 * 後台「課程項目管理」（training_classes CRUD）。
 * 14 種高對比專屬色＋已選顏色自動鎖定（避免不同課程同色令會員混淆）。
 */
export function ClassManager({
  classes,
  loading,
  onChanged,
}: {
  classes: TrainingClass[];
  loading: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<TrainingClass | "create" | null>(null);
  const [form, setForm] = useState<ClassFormState>(() => toFormState(null, classes));
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<TrainingClass | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [notice, setNotice] = useState<string | null>(null);

  /** 全部啟用中課程佔用的色票統計（供列表總覽顯示） */
  const activeColorOwners = useMemo(() => {
    const map = new Map<string, TrainingClass[]>();
    for (const c of classes) {
      if (c.is_active === false) continue;
      const k = normalizeColorKey(c.color_key);
      if (!k) continue;
      const list = map.get(k) ?? [];
      list.push(c);
      map.set(k, list);
    }
    return map;
  }, [classes]);

  /** 正在編輯／新增的表單內：被「其他」啟用課程佔用的色票（不可重複選用） */
  const lockedColorsForForm = useMemo(() => {
    const currentId = editing && editing !== "create" ? editing.id : null;
    const map = new Map<string, string[]>();
    for (const c of classes) {
      if (c.is_active === false) continue;
      if (currentId && c.id === currentId) continue;
      const k = normalizeColorKey(c.color_key);
      if (!k) continue;
      const list = map.get(k) ?? [];
      list.push(c.name);
      map.set(k, list);
    }
    return map;
  }, [classes, editing]);

  const usedColorCount = activeColorOwners.size;
  const freeColorCount = Math.max(SCHEDULE_COLORS.length - usedColorCount, 0);

  function openCreate() {
    setForm(toFormState(null, classes));
    setFormError(null);
    setEditing("create");
  }

  function openEdit(item: TrainingClass) {
    setForm(toFormState(item, classes));
    setFormError(null);
    setEditing(item);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (saving || !editing) return;

    const name = form.name.trim();
    if (!name) {
      setFormError("請填寫課程名稱。");
      return;
    }

    const isCreate = editing === "create";
    const colorKey = normalizeColorKey(form.color_key);
    const prevColorKey =
      !isCreate ? normalizeColorKey(editing.color_key) : "";
    const owners = lockedColorsForForm.get(colorKey);

    if (form.is_active && owners && owners.length > 0 && (isCreate || colorKey !== prevColorKey)) {
      setFormError(
        `「${getScheduleColorLabel(colorKey)}」已被「${owners.join("、")}」使用，請改選其他尚未使用的專屬色。`
      );
      return;
    }

    const slug = (form.slug.trim() || suggestSlug(name)).toLowerCase();
    const durationNum = form.duration_min.trim() ? Number(form.duration_min) : null;
    const capacityNum = form.capacity.trim() ? Number(form.capacity) : null;

    const payload: TrainingClassPayload = {
      name,
      slug,
      category: form.category,
      color_key: colorKey || null,
      duration_min:
        durationNum !== null && Number.isFinite(durationNum) ? durationNum : null,
      capacity:
        capacityNum !== null && Number.isFinite(capacityNum) ? capacityNum : null,
      coach_name: form.coach_name.trim() || null,
      location: form.location.trim() || null,
      is_active: form.is_active,
    };

    setSaving(true);
    setFormError(null);
    try {
      const res = isCreate
        ? await createTrainingClass(payload)
        : await updateTrainingClass(editing.id, payload);
      setEditing(null);
      setNotice(res.message);
      onChanged();
    } catch (err) {
      setFormError(toMessage(err, "儲存課程失敗，請稍後再試。"));
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await deleteTrainingClass(deleteTarget.id);
      setDeleteTarget(null);
      setNotice(res.message);
      onChanged();
    } catch (err) {
      setDeleteError(toMessage(err, "刪除課程失敗，請稍後再試。"));
    } finally {
      setDeleting(false);
    }
  }

  const editingColorSharedOwners =
    editing && editing !== "create"
      ? lockedColorsForForm.get(normalizeColorKey(form.color_key)) ?? []
      : [];

  return (
    <section className="overflow-hidden rounded-xl border border-ink-line">
      <h3>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls="class-manager-body"
          className="flex w-full items-center gap-2.5 border-b border-ink-line bg-white/[0.03] px-4 py-3 text-left text-sm font-bold text-white/85 transition hover:bg-white/[0.06]"
        >
          {open ? (
            <ChevronDown size={15} className="shrink-0 text-white/50" />
          ) : (
            <ChevronRight size={15} className="shrink-0 text-white/50" />
          )}
          課程項目管理（新增／編輯／刪除）
          <span className="ml-auto shrink-0 text-xs font-normal text-white/45">
            {loading
              ? "載入中…"
              : `${classes.length} 門課 · 尚餘 ${freeColorCount}/${SCHEDULE_COLORS.length} 色 · ${open ? "收合" : "展開管理"}`}
          </span>
        </button>
      </h3>

      {open && (
        <div id="class-manager-body" className="space-y-3 px-4 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs leading-relaxed text-white/55">
              內建 {SCHEDULE_COLORS.length} 種高對比專屬色（全部避開比賽洋紅色）。已被其他啟用課程使用的顏色會自動鎖定不可重複選擇，並即時同步到前台月曆圖例與匯出圖片。
            </p>
            <button
              type="button"
              onClick={openCreate}
              className="btn-slab inline-flex min-h-10 shrink-0 items-center gap-1.5 bg-vital px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-vital-bright"
            >
              <Plus size={14} aria-hidden />
              新增課程項目
            </button>
          </div>

          {notice && <AdminNotice message={notice} onDismiss={() => setNotice(null)} />}

          {classes.length === 0 ? (
            <p className="rounded-lg border border-dashed border-white/15 px-4 py-6 text-center text-xs text-white/55">
              目前尚未建立任何課程項目，按上方「新增課程項目」即可建立。
            </p>
          ) : (
            <ul className="divide-y divide-ink-line rounded-xl border border-ink-line">
              {classes.map((c) => {
                const ck = normalizeColorKey(c.color_key);
                const sharedCount =
                  c.is_active !== false ? (activeColorOwners.get(ck)?.length ?? 0) : 0;
                return (
                  <li
                    key={c.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5"
                  >
                    <span
                      className="h-3.5 w-3.5 shrink-0 rounded-[3px]"
                      style={{ backgroundColor: resolveScheduleColorHex(c.color_key) }}
                      aria-hidden
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`text-sm font-semibold ${
                            c.is_active ? "text-white" : "text-white/45 line-through"
                          }`}
                        >
                          {c.name}
                        </span>
                        <span className="rounded border border-white/15 bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-white/60">
                          {getScheduleColorLabel(c.color_key)}
                        </span>
                        <span className="rounded border border-white/15 bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-white/60">
                          {categoryLabel(c.category)}
                        </span>
                        {sharedCount > 1 && (
                          <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                            與他課共用色 · 可按編輯改專屬色
                          </span>
                        )}
                        {!c.is_active && (
                          <span className="rounded border border-white/20 bg-white/5 px-1.5 py-0.5 text-[10px] text-white/50">
                            已停用
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 flex flex-wrap gap-x-3 text-[11px] text-white/50">
                        <span>預設教練：{c.coach_name || "—"}</span>
                        <span>預設場地：{c.location || "—"}</span>
                        {c.duration_min != null && <span>{c.duration_min} 分鐘</span>}
                        {c.capacity != null && <span>名額 {c.capacity}</span>}
                      </p>
                    </div>
                    <div className="ml-auto flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openEdit(c)}
                        className="inline-flex min-h-9 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold text-white/75 transition hover:bg-white/10 hover:text-white"
                      >
                        <Pencil size={13} aria-hidden />
                        編輯
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget(c);
                        }}
                        className="inline-flex min-h-9 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold text-red-300/85 transition hover:bg-red-500/15 hover:text-red-200"
                      >
                        <Trash2 size={13} aria-hidden />
                        刪除
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {editing && (
        <AdminModal
          title={editing === "create" ? "新增課程項目" : `編輯課程：${editing.name}`}
          onClose={() => {
            if (!saving) setEditing(null);
          }}
        >
          <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
            {formError && <AdminError message={formError} onDismiss={() => setFormError(null)} />}

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="text-xs font-semibold text-white/75">課程名稱 *</span>
                <input
                  type="text"
                  required
                  maxLength={60}
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder="例如：街健團練"
                  className="mt-1 w-full rounded-lg border border-ink-line bg-ink-muted px-3 py-2 text-sm text-white outline-none focus:border-vital"
                />
              </label>

              <label className="block">
                <span className="text-xs font-semibold text-white/75">
                  課程代號（小寫英文/數字，留空自動產生）
                </span>
                <input
                  type="text"
                  maxLength={40}
                  value={form.slug}
                  onChange={(e) => setForm((f) => ({ ...f, slug: e.target.value }))}
                  placeholder="例如：street-group"
                  className="mt-1 w-full rounded-lg border border-ink-line bg-ink-muted px-3 py-2 font-mono text-sm text-white outline-none focus:border-vital"
                />
              </label>

              <label className="block sm:col-span-2">
                <span className="text-xs font-semibold text-white/75">分類</span>
                <select
                  value={form.category}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      category: e.target.value as TrainingClassPayload["category"],
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-ink-line bg-ink-muted px-3 py-2 text-sm text-white outline-none focus:border-vital"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="sm:col-span-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-xs font-semibold text-white/75">
                    月曆專屬顏色（14 色高對比，已選自動鎖定不可重複）
                  </span>
                  <span className="text-[11px] text-white/45">
                    尚餘 {freeColorCount} 種可用專屬色
                  </span>
                </div>

                {editingColorSharedOwners.length > 0 && (
                  <p className="mt-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-200">
                    目前「{getScheduleColorLabel(form.color_key)}」同時被「
                    {editingColorSharedOwners.join("、")}」使用，建議改點下方尚未鎖定的專屬新色，讓會員一眼分辨。
                  </p>
                )}

                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {SCHEDULE_COLORS.map((c) => {
                    const active = form.color_key === c.key;
                    const owners = lockedColorsForForm.get(c.key) ?? [];
                    const isLocked = form.is_active && owners.length > 0;
                    const canKeepLegacy =
                      editing !== "create" &&
                      normalizeColorKey(editing.color_key) === c.key;
                    const disabled = isLocked && !canKeepLegacy;

                    return (
                      <button
                        key={c.key}
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          if (!disabled) setForm((f) => ({ ...f, color_key: c.key }));
                        }}
                        title={
                          owners.length > 0
                            ? `已由「${owners.join("、")}」使用`
                            : `選擇「${c.label}」`
                        }
                        className={`flex min-h-10 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs font-semibold transition ${
                          active
                            ? "border-white bg-white/15 text-white ring-1 ring-white/60"
                            : disabled
                              ? "cursor-not-allowed border-white/10 bg-white/[0.02] text-white/35 opacity-55"
                              : "cursor-pointer border-white/15 bg-white/[0.03] text-white/80 hover:border-white/40 hover:bg-white/[0.08]"
                        }`}
                      >
                        <span
                          className="h-3.5 w-3.5 shrink-0 rounded-[3px]"
                          style={{ backgroundColor: c.hex }}
                          aria-hidden
                        />
                        <span className="min-w-0 flex-1 truncate">{c.label}</span>
                        {owners.length > 0 && (
                          <span className="inline-flex max-w-[82px] shrink-0 items-center gap-0.5 truncate text-[10px] font-normal text-white/45">
                            <Lock size={10} className="shrink-0" aria-hidden />
                            <span className="truncate">{owners[0]}</span>
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <label className="block">
                <span className="text-xs font-semibold text-white/75">預設教練</span>
                <input
                  type="text"
                  maxLength={60}
                  value={form.coach_name}
                  onChange={(e) => setForm((f) => ({ ...f, coach_name: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-ink-line bg-ink-muted px-3 py-2 text-sm text-white outline-none focus:border-vital"
                />
              </label>

              <label className="block">
                <span className="text-xs font-semibold text-white/75">預設場地</span>
                <input
                  type="text"
                  maxLength={120}
                  value={form.location}
                  onChange={(e) => setForm((f) => ({ ...f, location: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-ink-line bg-ink-muted px-3 py-2 text-sm text-white outline-none focus:border-vital"
                />
              </label>

              <label className="block">
                <span className="text-xs font-semibold text-white/75">預設時長（分鐘）</span>
                <input
                  type="number"
                  min={5}
                  max={600}
                  value={form.duration_min}
                  onChange={(e) => setForm((f) => ({ ...f, duration_min: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-ink-line bg-ink-muted px-3 py-2 text-sm text-white outline-none focus:border-vital"
                />
              </label>

              <label className="block">
                <span className="text-xs font-semibold text-white/75">預設名額</span>
                <input
                  type="number"
                  min={1}
                  max={999}
                  value={form.capacity}
                  onChange={(e) => setForm((f) => ({ ...f, capacity: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-ink-line bg-ink-muted px-3 py-2 text-sm text-white outline-none focus:border-vital"
                />
              </label>
            </div>

            <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-white/80">
              <input
                type="checkbox"
                checked={form.is_active}
                onChange={(e) => setForm((f) => ({ ...f, is_active: e.target.checked }))}
                className="h-4 w-4 accent-[var(--color-vital)]"
              />
              啟用（新增場次時可選到此課程）
            </label>

            <div className="flex justify-end gap-2 border-t border-ink-line pt-4">
              <button
                type="button"
                disabled={saving}
                onClick={() => setEditing(null)}
                className="inline-flex min-h-10 items-center rounded-lg border border-white/20 px-4 text-xs font-semibold text-white/80 hover:bg-white/5"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="btn-slab inline-flex min-h-10 items-center gap-1.5 bg-vital px-4 text-xs font-semibold text-white hover:bg-vital-bright disabled:opacity-50"
              >
                {saving && <Loader2 size={14} className="animate-spin" aria-hidden />}
                儲存課程
              </button>
            </div>
          </form>
        </AdminModal>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title={`刪除課程「${deleteTarget.name}」？`}
          description={
            <p className="text-white/75">
              刪除後無法復原。若這門課程仍被月班表場次引用，系統會阻止刪除並提示尚餘場次數；那種情況可改按「編輯」取消勾選啟用。
            </p>
          }
          confirmLabel="確定刪除"
          pending={deleting}
          error={deleteError}
          onCancel={() => {
            if (deleting) return;
            setDeleteTarget(null);
            setDeleteError(null);
          }}
          onConfirm={() => void handleDelete()}
        />
      )}
    </section>
  );
}
