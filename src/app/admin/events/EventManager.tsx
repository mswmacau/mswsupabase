"use client";

/**
 * src/app/admin/events/EventManager.tsx — 活動 CRUD + 上下架 + 軟刪除 + 復原
 *
 * Owner：方砚。對齊 SPEC-R6.md §2.3–2.5、FE-6：
 *  - 列表顯示全部非 archived 活動（含 status 徽章）
 *  - 新增後列表立即出現（router.refresh）
 *  - 上架/下架/復原按鈕即時變換
 *  - 「已下架」篩選器可看到 archived 並一鍵復原
 *  - 刪除需勾選「確認下架此活動」才能執行
 *  - 封面「確認移除封面？」對話框 + 送 removeCover:true
 *
 * T-26：每張卡顯示「站內報名：N 人」（GET /api/admin/event-registrations
 * 一次取齊全部活動人數）；N > 0 可點擊展開報名名單（會員暱稱 + 報名時間，
 * 暱稱為空顯示「匿名會員」）；N = 0 不展開；取數失敗顯示可重試提示，
 * 不影響既有 CRUD 操作。
 */

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Archive,
  ArchiveRestore,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  FileText,
  Loader2,
  Pencil,
  Plus,
  Rocket,
  Trash2,
  Users,
} from "lucide-react";
import Link from "next/link";
import type { Event, EventStatus } from "@/lib/types";
import { AssetUploader } from "@/components/AssetUploader";
import { HyroxEventForm } from "../hyrox/HyroxEventForm";
import type { HyroxEvent } from "@/components/hyrox/shared";
import {
  validateCapacity,
  validateContactPhone,
  validateEndNotBeforeStart,
  validateFeeYuan,
  validateLocation,
  validateSortOrder,
  validateStartDate,
  validateTitle,
  timesNeedOrderCheck,
} from "@/lib/admin-form-validation";
import { parseClockMask } from "@/lib/time-input-mask";
import { ClockMaskInput } from "@/components/admin/ClockMaskInput";
import { ConfirmDialog } from "@/components/admin/ui";
import {
  deleteJson,
  FetchError,
  patchJson,
  postJson,
  requestJson,
} from "@/lib/fetch-json";
import { formatDate, formatDateTime } from "@/lib/utils";

interface FormState {
  title: string;
  subtitle: string;
  body: string;
  event_date: string;
  end_date: string;
  start_time: string;
  end_time: string;
  location: string;
  capacity: string;
  registration_url: string;
  registration_note: string;
  fee_yuan: string;
  payment_phone: string;
  payment_note: string;
  payment_qr_path: string | null;
  cover_path: string | null;
  status: "draft" | "published";
  sort_order: string;
}

function emptyForm(): FormState {
  return {
    title: "",
    subtitle: "",
    body: "",
    event_date: "",
    end_date: "",
    start_time: "",
    end_time: "",
    location: "",
    capacity: "",
    registration_url: "",
    registration_note: "",
    fee_yuan: "0",
    payment_phone: "",
    payment_note: "",
    payment_qr_path: null,
    cover_path: null,
    status: "draft",
    sort_order: "0",
  };
}

/**
 * 狀態徽章對照表。
 *
 * 【2026-11-23 修復 P0】原本是 Record<EventStatus, …>，只有
 * draft/published/archived 三個鍵。`events.status` 的 check 約束早已放寬為
 * 六個值（加 open/closed/photos 給賽事用），於是任何一筆 status='photos'
 * 的活動被塞進這張表 → `STATUS_BADGE[status]` 是 undefined → 讀 `.cls`
 * 直接拋 TypeError，整頁變成「This page couldn't load」。
 *
 * 兩層修正：
 *   1. 這裡改成 Record<string, …> 並補齊六個值，再加 fallback，
 *      以後任何新狀態都不會再讓頁面崩潰。
 *   2. `getAdminEvents()` 同時加上 series≠race 過濾（賽事有自己的分頁），
 *      避免賽事列出現在這張表單裡被誤改狀態。
 */
const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  draft: {
    label: "草稿",
    cls: "border-white/25 bg-white/10 text-white/70",
  },
  published: {
    label: "已上架",
    cls: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
  },
  archived: {
    label: "已下架",
    cls: "border-red-500/40 bg-red-500/15 text-red-300",
  },
  // 賽事（series='race'）用的三個狀態。正常情況下不會出現在這一頁，
  // 但資料層若日後有別的路徑帶進來，也要看得懂而不是崩潰。
  open: {
    label: "報名中",
    cls: "border-sky-500/40 bg-sky-500/15 text-sky-300",
  },
  closed: {
    label: "已截止",
    cls: "border-amber-500/40 bg-amber-500/15 text-amber-300",
  },
  photos: {
    label: "相片模式",
    cls: "border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-300",
  },
};

/** 未知狀態的保底徽章：寧可顯示原文，也不讓整頁白屏 */
const UNKNOWN_BADGE = {
  label: "未知狀態",
  cls: "border-white/15 bg-white/5 text-white/60",
};

/**
 * 活動表單彈窗外層（ISSUE-11）。
 *
 * 之前是裸 div：按 Escape 關不掉、也沒有 dialog 語意（讀屏不知道這是彈窗）。
 * 這裡補三件事：
 *   1. Escape 關閉（與 RedeemPanel / ReviewActions 的既有做法一致）
 *   2. role="dialog" + aria-modal，讓輔助技術知道焦點被限制住
 *   3. 打開時鎖住 body 捲動，關閉時還原（避免背景偷偷滾動）
 *
 * 刻意不做焦點迴圈（focus trap）：本彈窗表單欄位多，Tab 到瀏覽器網址列
 * 再回來是常見操作；鎖住反而更難用。關閉後焦點由呼叫端按鈕自然接回。
 */
function EventFormOverlay({
  onClose,
  children,
}: {
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[70] overflow-y-auto bg-ink/80 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="活動表單"
    >
      <div className="mx-auto my-10 w-full max-w-3xl px-4">{children}</div>
    </div>
  );
}

function buildPayload(form: FormState, editing: Event | null) {
  const payload: Record<string, unknown> = {};
  const textKeys = [
    "title",
    "subtitle",
    "body",
    "event_date",
    "end_date",
    "start_time",
    "end_time",
    "location",
    "registration_url",
    "registration_note",
    "payment_phone",
    "payment_note",
  ] as const;
  for (const k of textKeys) {
    const v = (form[k] ?? "").trim();
    payload[k] = v === "" ? null : v;
  }
  const feeNum = form.fee_yuan.trim() === "" ? 0 : Number(form.fee_yuan);
  payload.fee_cents = Number.isFinite(feeNum) && feeNum >= 0 ? Math.round(feeNum * 100) : 0;
  /* 時:分 一律以 HH:MM 入庫（使用者只打數字，遮罩已在輸入框補冒號） */
  for (const k of ["start_time", "end_time"] as const) {
    const clock = parseClockMask(form[k]);
    if (clock.state === "ok") payload[k] = clock.value;
  }
  payload.payment_qr_path = form.payment_qr_path ?? null;
  payload.capacity =
    form.capacity === "" || form.capacity == null ? null : Number(form.capacity);
  payload.sort_order =
    form.sort_order === "" || form.sort_order == null
      ? 0
      : Number(form.sort_order);
  payload.cover_path = form.cover_path ?? null;
  payload.status = form.status;
  if (editing) {
    payload.id = editing.id;
    if (
      form.cover_path === null &&
      (editing.cover_path ?? null) !== null
    ) {
      payload.removeCover = true;
    }
  }
  return payload;
}

/** T-26：管理端取數端點回傳的單場人數列 */
interface RegCountRow {
  event_id: string;
  registered: number;
}

export function EventManager({ events }: { events: Event[] }) {
  const router = useRouter();
  const [showArchived, setShowArchived] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Event | null>(null);
  const [hyroxEditing, setHyroxEditing] = useState<HyroxEvent | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [success, setSuccess] = useState<string | null>(null);

  /** T-26：各活動站內報名人數（event_id → 人數）；null = 尚未取到 */
  const [regCounts, setRegCounts] = useState<Record<string, number> | null>(null);
  const [regError, setRegError] = useState(false);

  const loadRegCounts = useCallback(async (isActive: () => boolean = () => true) => {
    setRegError(false);
    try {
      const data = await requestJson<{ ok: true; events: RegCountRow[] }>(
        "/api/admin/event-registrations",
        { method: "GET" }
      );
      if (!isActive()) return;
      const map: Record<string, number> = {};
      for (const row of data.events ?? []) {
        map[row.event_id] = Number(row.registered ?? 0);
      }
      setRegCounts(map);
    } catch {
      // 人數取數失敗不影響 CRUD；顯示可重試提示，卡片照常操作
      if (!isActive()) return;
      setRegError(true);
    }
  }, []);

  // 沿用 ContentManager 的「async IIFE + cancelled」模式（避免 effect 內
  // 同步 setState；卸載後不再 setState）
  useEffect(() => {
    let cancelled = false;
    (async () => {
      await loadRegCounts(() => !cancelled);
    })();
    return () => {
      cancelled = true;
    };
  }, [loadRegCounts]);

  const visible = showArchived ? events : events.filter((e) => e.status !== "archived");
  const archivedCount = events.filter((e) => e.status === "archived").length;

  /*
   * 網址代稱欄降級（plan-20270101-slug-urls §3.4；P1-1）：
   * `events` prop 來自 getAdminEvents（同一張 events 表、`select("*")`）——SQL 已貼時每列
   * 都有 `slug` key（值可為 null），未貼時全部列都冇 `slug` key（undefined）。
   * 保守規則同 HyroxAdmin：HYROX 列表為空或全部列都冇 slug key → false
   * （HyroxEventForm 整欄唔顯示，payload 亦完全唔放 `slug` key＝唔碰該欄）。
   */
  const hyroxEvents = events.filter((e) => e.series === "hyrox");
  const slugAvailable =
    hyroxEvents.length > 0 && hyroxEvents.some((e) => e.slug !== undefined);
  const existingSlugs = hyroxEvents
    .map((e) => e.slug)
    .filter((s): s is string => typeof s === "string" && s !== "");

  function openCreate() {
    setEditing(null);
    setForm(emptyForm());
    setFields({});
    setError(null);
    setSuccess(null);
    setFormOpen(true);
  }

  function openEdit(ev: Event) {
    // HYROX 系列場次（例如 MSW 戶外 HYROX）直接開啟含費用／收款 QR／電話／付款說明的專用編輯表單
    if (ev.series === "hyrox") {
      setError(null);
      setSuccess(null);
      setHyroxEditing({
        ...ev,
        event_date: ev.event_date ?? null,
        series: ev.series ?? "hyrox",
        fee_cents: ev.fee_cents ?? 5000,
        payment_qr_path: ev.payment_qr_path ?? null,
        payment_phone: ev.payment_phone ?? null,
        payment_note: ev.payment_note ?? null,
      });
      return;
    }
    setEditing(ev);
    setForm({
      title: ev.title,
      subtitle: ev.subtitle ?? "",
      body: ev.body ?? "",
      event_date: ev.event_date,
      end_date: ev.end_date ?? "",
      start_time: ev.start_time ?? "",
      end_time: ev.end_time ?? "",
      location: ev.location ?? "",
      capacity: ev.capacity == null ? "" : String(ev.capacity),
      registration_url: ev.registration_url ?? "",
      registration_note: ev.registration_note ?? "",
      fee_yuan: ev.fee_cents != null ? String(ev.fee_cents / 100) : "0",
      payment_phone: ev.payment_phone ?? "",
      payment_note: ev.payment_note ?? "",
      payment_qr_path: ev.payment_qr_path ?? null,
      cover_path: ev.cover_path ?? null,
      status: ev.status === "published" ? "published" : "draft",
      sort_order: String(ev.sort_order),
    });
    setFields({});
    setError(null);
    setSuccess(null);
    setFormOpen(true);
  }

  function onCoverChange(next: string | null) {
    const original = editing?.cover_path ?? null;
    if (next === null && original) {
      if (!window.confirm("確認移除封面？此動作會在儲存後刪除舊圖。")) return;
    }
    setForm((f) => ({ ...f, cover_path: next }));
  }

  async function submit() {
    /*
     * D-07：活動表單原本沒有前端驗證，空標題要等 API 回「請填寫活動標題（1–120 字）。」。
     * 現在先跟賽事／HYROX 場次用同一組規則與逐字文案驗一次（伺服器仍是最終防線）。
     * 排序只在有填時驗：新增時留空代表「用預設」。
     */
    const local: Record<string, string> = {};
    const titleErr = validateTitle(form.title);
    if (titleErr) local.title = titleErr;
    const dateErr = validateStartDate(form.event_date);
    if (dateErr) local.event_date = dateErr;
    const rangeErr = validateEndNotBeforeStart(form.event_date, form.end_date);
    if (rangeErr) local.end_date = rangeErr;

    /*
     * 開始／結束時間是選填，但填了就要是 24 小時制。
     * 原本只檢 20 字元，`abc` 也會靜靜入庫；前台再用 slice(0,5) 顯示。
     *
     * 兩個例外（2026-12-13 第三方驗證）：
     *   · 舊資料可能是自由文字（例：「晚上七時」），編輯時未改動就放行，
     *     否則管理員只改標題／狀態也會被卡死；改咗先驗新格式。
     *   · 跨日活動（end_date 晚於 event_date）的結束時間本來就會早於開始，
     *     只有同日（或未填結束日期）才比較時鐘，不准誤擋。
     */
    const originalStartTime = (editing?.start_time ?? "").trim();
    const originalEndTime = (editing?.end_time ?? "").trim();
    const startUnchanged =
      editing !== null && form.start_time.trim() === originalStartTime;
    const endUnchanged =
      editing !== null && form.end_time.trim() === originalEndTime;

    const startClock = parseClockMask(form.start_time);
    if (!startUnchanged && startClock.state === "invalid") {
      local.start_time = startClock.error;
    }
    const endClock = parseClockMask(form.end_time);
    if (!endUnchanged && endClock.state === "invalid") {
      local.end_time = endClock.error;
    }
    if (
      timesNeedOrderCheck(form.event_date, form.end_date) &&
      (!startUnchanged || !endUnchanged) &&
      startClock.state === "ok" &&
      endClock.state === "ok" &&
      endClock.value < startClock.value
    ) {
      local.end_time = "結束時間不可早於開始時間。";
    }

    const phoneErr = validateContactPhone(form.payment_phone);
    if (phoneErr) local.payment_phone = phoneErr;

    const locErr = validateLocation(form.location);
    if (locErr) local.location = locErr;
    const capErr = validateCapacity(form.capacity);
    if (capErr) local.capacity = capErr;
    const feeErr = validateFeeYuan(form.fee_yuan);
    if (feeErr) local.fee_cents = feeErr;
    if (form.sort_order.trim() !== "") {
      const sortErr = validateSortOrder(form.sort_order);
      if (sortErr) local.sort_order = sortErr;
    }
    if (Object.keys(local).length > 0) {
      setFields(local);
      return;
    }

    setPending(true);
    setError(null);
    setFields({});
    try {
      const payload = buildPayload(form, editing);
      const res = editing
        ? await patchJson<{ ok: true; message: string }>(
            "/api/admin/events",
            payload
          )
        : await postJson<{ ok: true; message: string }>(
            "/api/admin/events",
            payload
          );
      setSuccess(res.message ?? "已儲存。");
      setFormOpen(false);
      setEditing(null);
      router.refresh();
    } catch (e) {
      if (e instanceof FetchError && e.fields) setFields(e.fields);
      setError(e instanceof Error ? e.message : "儲存失敗，請稍後再試。");
    } finally {
      setPending(false);
    }
  }

  function setField<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((f) => ({ ...f, [key]: value }));
    // 一改欄位就收掉該欄的舊錯誤；時間兩個欄位互相影響，一併清掉
    setFields((prev) => {
      if (!prev[key] && !(key === "start_time" && prev.end_time)) return prev;
      const next = { ...prev };
      delete next[key];
      if (key === "start_time") delete next.end_time;
      return next;
    });
  }

  const inputCls =
    "field";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={openCreate}
            className="btn-base btn-vital text-sm"
          >
            <Plus size={16} /> 新增活動
          </button>
          <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-white/70 md:min-h-0">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
              className="h-4 w-4 accent-[var(--color-vital)]"
            />
            顯示已下架（{archivedCount}）
          </label>
        </div>
        {success && (
          <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-sm text-emerald-200">
            {success}
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {/* 「發布 ≠ 生效」的斷點提示：一般活動發布後，前台出口在 /events 的
          「近期活動」區塊。以前沒有任何前台頁面會顯示已發布的一般活動，
          管理員發布完只看到列表多一筆「已上架」，自然會懷疑沒生效。 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cobalt/40 bg-cobalt/10 px-4 py-3 text-sm text-white/85">
        <span className="min-w-0">
          已發布的活動會顯示在「活動總覽」頁的近期活動區塊
        </span>
        <Link
          href="/events"
          className="inline-flex min-h-11 shrink-0 items-center gap-1.5 border border-white/25 px-3 text-xs font-semibold text-white transition hover:border-white/50 hover:bg-white/10"
        >
          查看活動總覽 <ArrowRight size={14} />
        </Link>
      </div>

      {/* T-26：站內報名人數取數失敗——可讀提示 + 重試，不影響其他操作 */}
      {regError && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
          <span>站內報名人數暫時讀不到，活動管理功能不受影響。</span>
          <button
            type="button"
            onClick={() => void loadRegCounts()}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-amber-500/50 px-3 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/10 md:min-h-0"
          >
            重試
          </button>
        </div>
      )}

      {/* 列表 */}
      {visible.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/15 px-6 py-14 text-center text-sm text-white/70">
          {showArchived
            ? "目前沒有活動。"
            : "目前沒有上架中的活動，點擊「新增活動」開始建立。"}
        </div>
      ) : (
        <div className="space-y-3">
          {visible.map((ev) => (
            <EventRow
              key={ev.id}
              ev={ev}
              registeredCount={regCounts ? regCounts[ev.id] ?? 0 : null}
              onEdit={() => openEdit(ev)}
              onChanged={(msg) => {
                setSuccess(msg);
                router.refresh();
              }}
              onError={(msg) => setError(msg)}
            />
          ))}
        </div>
      )}

      {/* 新增 / 編輯表單 */}
      {formOpen && (
        <EventFormOverlay onClose={() => setFormOpen(false)}>
          <div className="card-dark p-6 md:p-8">
              <div className="mb-5 flex items-center justify-between">
                <h3 className="text-xl font-bold">
                  {editing ? "編輯活動" : "新增活動"}
                </h3>
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="min-h-11 rounded-lg border border-white/20 px-3 py-1.5 text-sm text-white/70 transition hover:border-white/40 md:min-h-0"
                >
                  關閉
                </button>
              </div>

              <div className="grid gap-5 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="label" htmlFor="f-title">
                    活動標題 *
                  </label>
                  <input
                    id="f-title"
                    className={inputCls}
                    value={form.title}
                    onChange={(e) => setField("title", e.target.value)}
                    maxLength={120}
                  />
                  {fields.title && (
                    <p className="mt-1 text-xs text-red-300">{fields.title}</p>
                  )}
                </div>

                <div className="sm:col-span-2">
                  <label className="label" htmlFor="f-subtitle">
                    副標（選填）
                  </label>
                  <input
                    id="f-subtitle"
                    className={inputCls}
                    value={form.subtitle}
                    onChange={(e) => setField("subtitle", e.target.value)}
                    maxLength={200}
                  />
                </div>

                <div>
                  <label className="label" htmlFor="f-date">
                    活動日期 *
                  </label>
                  <input
                    id="f-date"
                    type="date"
                    className={inputCls}
                    value={form.event_date}
                    onChange={(e) => setField("event_date", e.target.value)}
                  />
                  {fields.event_date && (
                    <p className="mt-1 text-xs text-red-300">
                      {fields.event_date}
                    </p>
                  )}
                </div>

                <div>
                  <label className="label" htmlFor="f-end">
                    結束日期（選填）
                  </label>
                  <input
                    id="f-end"
                    type="date"
                    className={inputCls}
                    value={form.end_date}
                    onChange={(e) => setField("end_date", e.target.value)}
                  />
                  {fields.end_date && (
                    <p className="mt-1 text-xs text-red-300">
                      {fields.end_date}
                    </p>
                  )}
                </div>

                <div>
                  <label className="label" htmlFor="f-start">
                    開始時間（選填）
                  </label>
                  <ClockMaskInput
                    id="f-start"
                    className={inputCls}
                    value={form.start_time}
                    onChange={(v) => setField("start_time", v)}
                    invalid={Boolean(fields.start_time)}
                    ariaDescribedBy={fields.start_time ? "f-start-err" : undefined}
                  />
                  {fields.start_time && (
                    <p id="f-start-err" className="mt-1 text-xs text-red-300">
                      {fields.start_time}
                    </p>
                  )}
                </div>

                <div>
                  <label className="label" htmlFor="f-endt">
                    結束時間（選填）
                  </label>
                  <ClockMaskInput
                    id="f-endt"
                    className={inputCls}
                    value={form.end_time}
                    onChange={(v) => setField("end_time", v)}
                    invalid={Boolean(fields.end_time)}
                    ariaDescribedBy={fields.end_time ? "f-endt-err" : undefined}
                  />
                  {fields.end_time && (
                    <p id="f-endt-err" className="mt-1 text-xs text-red-300">
                      {fields.end_time}
                    </p>
                  )}
                </div>

                <div>
                  <label className="label" htmlFor="f-loc">
                    地點（選填）
                  </label>
                  <input
                    id="f-loc"
                    className={inputCls}
                    value={form.location}
                    onChange={(e) => setField("location", e.target.value)}
                    maxLength={120}
                  />
                </div>

                <div>
                  <label className="label" htmlFor="f-cap">
                    名額（選填，空 = 不限）
                  </label>
                  <input
                    id="f-cap"
                    type="number"
                    className={inputCls}
                    value={form.capacity}
                    onChange={(e) => setField("capacity", e.target.value)}
                    min={1}
                    max={99999}
                  />
                  {fields.capacity && (
                    <p className="mt-1 text-xs text-red-300">
                      {fields.capacity}
                    </p>
                  )}
                </div>

                <div className="sm:col-span-2">
                  <label className="label" htmlFor="f-url">
                    報名連結（選填，需 https:// / mailto: / tel:）
                  </label>
                  <input
                    id="f-url"
                    type="url"
                    inputMode="url"
                    autoComplete="url"
                    className={inputCls}
                    value={form.registration_url}
                    onChange={(e) =>
                      setField("registration_url", e.target.value)
                    }
                    maxLength={500}
                    placeholder="https://…／mailto:…／tel:…"
                  />
                  {fields.registration_url && (
                    <p className="mt-1 text-xs text-red-300">
                      {fields.registration_url}
                    </p>
                  )}
                </div>

                <div className="sm:col-span-2">
                  <label className="label" htmlFor="f-note">
                    報名方式文字（選填；與連結擇一必填）
                  </label>
                  <textarea
                    id="f-note"
                    className={`${inputCls} min-h-20 resize-y`}
                    value={form.registration_note}
                    onChange={(e) =>
                      setField("registration_note", e.target.value)
                    }
                    maxLength={300}
                  />
                  {fields.registration_note && (
                    <p className="mt-1 text-xs text-red-300">
                      {fields.registration_note}
                    </p>
                  )}
                </div>

                {/* 報名付款設定（選填：費用、收款電話、付款說明、收款 QR 碼） */}
                <div className="sm:col-span-2 border-t border-ink-line pt-4">
                  <p className="text-xs font-semibold uppercase tracking-[0.14em] text-white/55">
                    報名付款設定（選填）
                  </p>
                </div>

                <div>
                  <label className="label" htmlFor="f-fee">
                    費用（澳門幣，0 = 免費）
                  </label>
                  <input
                    id="f-fee"
                    type="number"
                    min={0}
                    step="0.01"
                    inputMode="decimal"
                    className={inputCls}
                    value={form.fee_yuan}
                    onChange={(e) => setField("fee_yuan", e.target.value)}
                    placeholder="0"
                  />
                  {fields.fee_cents && (
                    <p className="mt-1 text-xs text-red-300">{fields.fee_cents}</p>
                  )}
                </div>

                <div>
                  <label className="label" htmlFor="f-pay-phone">
                    收款電話（選填）
                  </label>
                  <input
                    id="f-pay-phone"
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    className={inputCls}
                    value={form.payment_phone}
                    onChange={(e) => setField("payment_phone", e.target.value)}
                    maxLength={30}
                    placeholder="例如 +853 6612 3456"
                    aria-invalid={fields.payment_phone ? true : undefined}
                    aria-describedby={fields.payment_phone ? "f-pay-phone-err" : undefined}
                  />
                  {fields.payment_phone && (
                    <p id="f-pay-phone-err" className="mt-1 text-xs text-red-300">{fields.payment_phone}</p>
                  )}
                </div>

                <div className="sm:col-span-2">
                  <label className="label" htmlFor="f-pay-note">
                    付款說明（選填，MPay／聚易用／銀行轉帳備註）
                  </label>
                  <textarea
                    id="f-pay-note"
                    className={`${inputCls} min-h-20 resize-y`}
                    value={form.payment_note}
                    onChange={(e) => setField("payment_note", e.target.value)}
                    maxLength={300}
                  />
                  {fields.payment_note && (
                    <p className="mt-1 text-xs text-red-300">{fields.payment_note}</p>
                  )}
                </div>

                <div className="sm:col-span-2">
                  <label className="label">收款 QR 碼（選填）</label>
                  <AssetUploader
                    kind="event"
                    value={form.payment_qr_path}
                    onChange={(next) => setField("payment_qr_path", next)}
                    aspect="1/1"
                    hint="會員付費報名時顯示的收款 QR 圖片；不收費可留空。"
                  />
                  {fields.payment_qr_path && (
                    <p className="mt-1 text-xs text-red-300">{fields.payment_qr_path}</p>
                  )}
                </div>

                <div className="sm:col-span-2">
                  <label className="label" htmlFor="f-body">
                    活動內文（選填）
                  </label>
                  <textarea
                    id="f-body"
                    className={`${inputCls} min-h-24 resize-y`}
                    value={form.body}
                    onChange={(e) => setField("body", e.target.value)}
                    maxLength={5000}
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="label">封面圖片（建議 16:9，1600×900 以上）</label>
                  <AssetUploader
                    kind="event"
                    value={form.cover_path}
                    onChange={onCoverChange}
                    aspect="16/9"
                    hint="活動封面；建議 1600×900（16:9），不符比例會被裁切；長邊超過 1600px 會自動壓縮。"
                  />
                  {fields.cover_path && (
                    <p className="mt-1 text-xs text-red-300">
                      {fields.cover_path}
                    </p>
                  )}
                </div>

                <div>
                  <label className="label" htmlFor="f-status">
                    上架狀態
                  </label>
                  <select
                    id="f-status"
                    className={inputCls}
                    value={form.status}
                    onChange={(e) =>
                      setField(
                        "status",
                        e.target.value as "draft" | "published"
                      )
                    }
                  >
                    <option value="draft">草稿（不上架）</option>
                    <option value="published">直接上架</option>
                  </select>
                </div>

                <div>
                  <label className="label" htmlFor="f-sort">
                    排序（數字小者在前）
                  </label>
                  <input
                    id="f-sort"
                    type="number"
                    className={inputCls}
                    value={form.sort_order}
                    onChange={(e) => setField("sort_order", e.target.value)}
                  />
                </div>
              </div>

              <div className="mt-7 flex items-center gap-3">
                <button
                  type="button"
                  onClick={submit}
                  disabled={pending}
                  className="btn-base btn-vital"
                >
                  {pending ? (
                    <>
                      <Loader2 size={17} className="animate-spin" /> 儲存中…
                    </>
                  ) : (
                    "儲存活動"
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="btn-base btn-ghost"
                >
                  取消
                </button>
              </div>
            </div>
        </EventFormOverlay>
      )}

      {/* HYROX 場次從「一般活動」點編輯時直接開啟含費用／收款 QR 的專用表單 */}
      {hyroxEditing && (
        <HyroxEventForm
          event={hyroxEditing}
          slugAvailable={slugAvailable}
          existingSlugs={existingSlugs}
          /*
           * 這裡只會以「編輯」模式開啟（hyroxEditing 一律來自 openEdit 的既有場次），
           * 而「複製上一場資料」按鈕只在新增模式出現 → 唔需要來源，明確傳 null。
           * 新增 HYROX 場次的入口在 /admin/events?tab=hyrox（HyroxAdmin），那邊會計好傳入。
           */
          previousEvent={null}
          onClose={() => setHyroxEditing(null)}
          onSaved={(msg) => {
            setSuccess(msg);
            setHyroxEditing(null);
            router.refresh();
          }}
        />
      )}
    </div>
  );
}

function EventRow({
  ev,
  registeredCount,
  onEdit,
  onChanged,
  onError,
}: {
  ev: Event;
  /** T-26：站內報名人數；null = 人數尚未取到（不顯示） */
  registeredCount: number | null;
  onEdit: () => void;
  onChanged: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [pending, setPending] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [unpublishOpen, setUnpublishOpen] = useState(false);
  const [rosterOpen, setRosterOpen] = useState(false);
  // 未知狀態一律走保底徽章（2026-11-23：六個 status 值都補齊，另加 fallback）
  const badge = STATUS_BADGE[ev.status] ?? UNKNOWN_BADGE;

  async function act(
    fn: () => Promise<{ ok: true; message: string }>,
    key: string
  ) {
    setPending(key);
    try {
      const res = await fn();
      onChanged(res.message);
    } catch (e) {
      onError(e instanceof Error ? e.message : "操作失敗，請稍後再試。");
    } finally {
      setPending(null);
      setConfirm(false);
    }
  }

  const toggleStatus: EventStatus =
    ev.status === "published" ? "draft" : "published";

  return (
    <div className="card-dark flex flex-col gap-4 p-4 lg:flex-row lg:flex-wrap lg:items-center">
      <div className="w-full min-w-0 lg:flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 font-semibold line-clamp-2 lg:line-clamp-none">{ev.title}</span>
          {ev.series === "hyrox" && (
            <span className="rounded-full border border-orange-400/40 bg-orange-400/15 px-2.5 py-0.5 text-xs font-semibold text-orange-300">
              HYROX 付費場次
            </span>
          )}
          <span
            className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${badge.cls}`}
          >
            {badge.label}
          </span>
        </div>
        <div className="mt-1 text-xs text-white/70">
          {formatDate(ev.event_date)}
          {ev.location ? ` · ${ev.location}` : ""}
          {ev.series === "hyrox"
            ? ` · 站內付費報名（MOP ${Math.round(Number(ev.fee_cents ?? 0) / 100)}）`
            : Number(ev.fee_cents ?? 0) > 0
              ? ` · 收費 MOP ${Math.round(Number(ev.fee_cents ?? 0) / 100)}`
              : ev.registration_url || ev.registration_note
                ? " · 有報名方式"
                : " · 尚無報名方式"}
        </div>

        {/* T-26：站內報名人數；0 人不展開，> 0 人可點擊展開名單 */}
        {registeredCount !== null && (
          <div className="mt-2">
            {registeredCount > 0 ? (
              <button
                type="button"
                aria-expanded={rosterOpen}
                onClick={() => setRosterOpen((o) => !o)}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-cobalt/40 bg-cobalt/10 px-2.5 py-1 text-xs font-semibold text-blue-200 transition hover:bg-cobalt/20 md:min-h-0"
              >
                <Users size={13} />
                站內報名：{registeredCount} 人
                {rosterOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>
            ) : (
              <span className="text-xs text-white/55">站內報名：0 人</span>
            )}
          </div>
        )}
      </div>

      {/* 手機：按鈕列另起一列（w-full），唔會再擠壓上面嘅文字欄 */}
      <div className="flex w-full flex-wrap items-center gap-2 lg:w-auto">
        {/* 入口③（Wave 4A）：HYROX 系列場次的報名表單編輯器快捷入口
            （不分上下架狀態都給，已下架場次也能改文案後再上架） */}
        {ev.series === "hyrox" && (
          <Link
            href={`/admin/hyrox/${ev.id}/form`}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-cobalt/50 bg-cobalt/15 px-3 py-1.5 text-xs font-semibold text-blue-200 transition hover:bg-cobalt/25 md:min-h-0"
          >
            <FileText size={14} /> 編輯報名表
          </Link>
        )}
        {ev.status !== "archived" && (
          <>
            <button
              type="button"
              disabled={pending !== null}
              onClick={() => {
                if (ev.status === "published") {
                  setUnpublishOpen(true);
                  return;
                }
                void act(
                  () =>
                    patchJson("/api/admin/events", {
                      id: ev.id,
                      status: toggleStatus,
                      statusOnly: true,
                    }),
                  "toggle"
                );
              }}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-white/20 px-3 py-1.5 text-xs font-semibold text-white/80 transition hover:border-white/40 disabled:opacity-50 md:min-h-0"
            >
              {pending === "toggle" ? (
                <Loader2 size={14} className="animate-spin" />
              ) : ev.status === "published" ? (
                <>
                  <Archive size={14} /> 下架
                </>
              ) : (
                <>
                  <Rocket size={14} /> 上架
                </>
              )}
            </button>

            <button
              type="button"
              disabled={pending !== null}
              onClick={onEdit}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-white/20 px-3 py-1.5 text-xs font-semibold text-white/80 transition hover:border-white/40 disabled:opacity-50 md:min-h-0"
            >
              <Pencil size={14} /> 編輯
            </button>
          </>
        )}

        {ev.status === "archived" ? (
          <button
            type="button"
            disabled={pending !== null}
            onClick={() =>
              act(
                () =>
                  patchJson("/api/admin/events", {
                    id: ev.id,
                    status: "published",
                    statusOnly: true,
                  }),
                "recover"
              )
            }
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-emerald-500/40 px-3 py-1.5 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/10 disabled:opacity-50 md:min-h-0"
          >
            {pending === "recover" ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <>
                <ArchiveRestore size={14} /> 復原
              </>
            )}
          </button>
        ) : (
          <button
            type="button"
            disabled={pending !== null || !confirm}
            onClick={() =>
              act(
                () =>
                  deleteJson("/api/admin/events", {
                    id: ev.id,
                    confirm: true,
                  }),
                "del"
              )
            }
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-red-500/40 px-3 py-1.5 text-xs font-semibold text-red-300 transition hover:bg-red-500/10 disabled:opacity-50 md:min-h-0"
          >
            {pending === "del" ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <>
                <Trash2 size={14} /> 下架隱藏
              </>
            )}
          </button>
        )}
      </div>

      {ev.status !== "archived" && (
        <label className="flex min-h-11 w-full items-center gap-2 text-xs text-white/70 sm:w-auto md:min-h-0">
          <input
            type="checkbox"
            checked={confirm}
            onChange={(e) => setConfirm(e.target.checked)}
            className="h-3.5 w-3.5 accent-[var(--color-vital)]"
          />
          勾選「確認下架此活動」後才能執行
        </label>
      )}

      {/* T-26：展開後的報名名單（fetched on demand；失敗可重試） */}
      {rosterOpen && registeredCount !== null && registeredCount > 0 && (
        <EventRoster eventId={ev.id} />
      )}

      {unpublishOpen && (
        <ConfirmDialog
          title="確認下架活動？"
          description={
            <div className="space-y-1.5">
              <p className="break-words font-semibold text-white">{ev.title}</p>
              <p className="text-xs text-amber-200/90">
                下架後活動會切回草稿，並從前台列表隱藏（日後可隨時重新上架）。
              </p>
            </div>
          }
          confirmLabel="確定下架"
          tone="warn"
          pending={pending === "toggle"}
          onCancel={() => setUnpublishOpen(false)}
          onConfirm={() => {
            void act(
              () =>
                patchJson("/api/admin/events", {
                  id: ev.id,
                  status: "draft",
                  statusOnly: true,
                }),
              "toggle"
            ).finally(() => setUnpublishOpen(false));
          }}
        />
      )}
    </div>
  );
}

/** T-26：單場活動的站內報名名單（會員姓名／暱稱 + 付款狀態 + 報名時間） */
interface RosterRow {
  id: string;
  user_id: string;
  display_name: string;
  phone?: string | null;
  payment_status?: string | null;
  created_at: string;
}

function rosterPaymentLabel(status: string | null | undefined): { text: string; cls: string } | null {
  switch (status) {
    case "confirmed":
      return { text: "已確認付款", cls: "text-emerald-300" };
    case "pending_review":
      return { text: "待審付款", cls: "text-amber-300" };
    case "rejected":
      return { text: "付款被駁回", cls: "text-red-300" };
    case "not_required":
      return { text: "免費", cls: "text-white/55" };
    default:
      return null;
  }
}

function EventRoster({ eventId }: { eventId: string }) {
  const [rows, setRows] = useState<RosterRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async (isActive: () => boolean = () => true) => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await requestJson<{ ok: true; registrations: RosterRow[] }>(
        `/api/admin/event-registrations?event_id=${encodeURIComponent(eventId)}`,
        { method: "GET" }
      );
      if (!isActive()) return;
      setRows(data.registrations ?? []);
    } catch (e) {
      if (!isActive()) return;
      setRows(null);
      setLoadError(e instanceof Error ? e.message : "讀取名單失敗，請稍後再試。");
    } finally {
      if (isActive()) setLoading(false);
    }
  }, [eventId]);

  // 同 EventManager 主元件：async IIFE + cancelled（卸載後不 setState）
  useEffect(() => {
    let cancelled = false;
    (async () => {
      await load(() => !cancelled);
    })();
    return () => {
      cancelled = true;
    };
  }, [load]);

  return (
    <div className="w-full border-t border-ink-line pt-3">
      <div className="mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-white/55">
        報名名單
      </div>
      {loading ? (
        <p className="flex items-center gap-2 text-xs text-white/60">
          <Loader2 size={14} className="animate-spin" /> 讀取名單中…
        </p>
      ) : loadError ? (
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="text-red-300">{loadError}</span>
          <button
            type="button"
            onClick={() => void load()}
            className="min-h-11 rounded-lg border border-white/20 px-2.5 py-1 font-semibold text-white/80 transition hover:border-white/40 md:min-h-0"
          >
            重試
          </button>
        </div>
      ) : rows && rows.length > 0 ? (
        <ul className="divide-y divide-ink-line rounded-xl border border-ink-line">
          {rows.map((r) => {
            const pay = rosterPaymentLabel(r.payment_status);
            return (
              <li
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="text-white/85">{r.display_name || "匿名會員"}</span>
                  {r.phone && <span className="text-xs text-white/45">{r.phone}</span>}
                  {pay && <span className={`text-xs font-semibold ${pay.cls}`}>{pay.text}</span>}
                </div>
                <span className="text-xs text-white/55">
                  {formatDateTime(r.created_at)}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-xs text-white/60">目前沒有人報名。</p>
      )}
    </div>
  );
}
