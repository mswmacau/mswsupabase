"use client";

/**
 * src/app/admin/hyrox/HyroxEventForm.tsx — 新增／編輯 HYROX 場次
 *
 * 端點：
 *   POST  /api/admin/hyrox/events   （新增，series 由伺服器寫死 'hyrox'）
 *   POST  /api/admin/hyrox/events   （更新，body 帶 action:'update' + id）
 * 不用既有的 /api/admin/events：那支的白名單沒有 series／fee_cents／payment_*，
 * 而且強制要 event_date 與「報名連結或報名方式」，會讓「日期待定」的場次存不進去。
 *
 * 日期留空 = 日期待定（前台顯示「日期待定」，報名按鈕換成「開放報名後通知我」）。
 *
 * 版面順序（客戶反映「找不到收款 QR」後調整）：
 *   標題 → 日期時間 → 地點名額 → 費用狀態 → **收款區（QR／電話／說明）** → 回顧相片
 *   收款區從表單最底部搬到費用之後，並在標題加一句「會員報名第三步會看到這張圖」。
 *
 * 成功回饋：儲存成功後把「已儲存（狀態：…）」交給父層在列表頂部顯示
 * （父層會淡出、並即時刷新卡片狀態），這裡不再靜默關閉。
 */

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Copy, FileText, Loader2, Save } from "lucide-react";
import { AdminModal, Field, AdminError } from "@/components/admin/ui";
import { AssetUploader } from "@/components/AssetUploader";
import { EventPhotoManager } from "@/components/hyrox/EventPhotoManager";
import { postHyrox, type HyroxApiResult } from "@/components/hyrox/api";
import { eventDateValue, type HyroxEvent } from "@/components/hyrox/shared";
import {
  validateCapacity,
  validateContactPhone,
  validateFeeYuan,
  validateLocation,
  validateTitle,
} from "@/lib/admin-form-validation";
import { parseClockMask } from "@/lib/time-input-mask";
import { ClockMaskInput } from "@/components/admin/ClockMaskInput";
// 網址代稱（slug）：規則、兩句錯誤文案與自動建議演算法在 src/lib/slug.ts，同 RaceForm 共用同一份
import { suggestSlug, slugValidationError } from "@/lib/slug";

const STATUS_OPTIONS = [
  { value: "draft", label: "草稿（前台看不到）" },
  { value: "published", label: "已上架" },
  { value: "archived", label: "已下架（列入往期場次）" },
] as const;

/** 成功提示用的短標籤（不含括號說明） */
const STATUS_SHORT: Record<string, string> = {
  draft: "草稿",
  published: "已上架",
  archived: "已下架",
};

export function HyroxEventForm({
  event,
  onClose,
  onSaved,
  focus = null,
  slugAvailable = false,
  existingSlugs = [],
  previousEvent = null,
}: {
  /** null = 新增 */
  event: HyroxEvent | null;
  onClose: () => void;
  onSaved: (message: string) => void;
  /** "qr" = 開啟後直接滾到收款 QR 區並聚焦（列表的「未上傳收款碼」入口用） */
  focus?: "qr" | null;
  /**
   * 網址代稱欄是否可用（父層 HyroxAdmin 算出）：events.slug 欄未貼 SQL、
   * 資料未載入完、或列表為空 → false（保守），整欄唔顯示、送出 slug: null。
   */
  slugAvailable?: boolean;
  /** 已用嘅 slug（自動建議避開撞名；可唔傳） */
  existingSlugs?: string[];
  /**
   * 「複製上一場資料」的來源，由父層（HyroxAdmin）算好：
   * 最近一場 published／archived 的 HYROX 場次；null = 冇可複製來源（按鈕停用）。
   * 只在新模式（!isEdit）用到。optional：只開編輯模式的呼叫點（EventManager）唔傳都唔會壞。
   */
  previousEvent?: HyroxEvent | null;
}) {
  const router = useRouter();
  const isEdit = Boolean(event?.id);

  /*
   * 網址代稱欄位降級（plan-20270101-slug-urls §3.4）：SQL 未貼時 GET 回傳列冇 `slug` key
   * （undefined）→ 編輯舊場次整欄唔顯示；新增（event === null）由父層 slugAvailable 決定。
   */
  const showSlugField =
    slugAvailable && (event === null || event.slug !== undefined);

  const [title, setTitle] = useState(event?.title ?? "");
  const [eventDate, setEventDate] = useState(event?.event_date ?? "");
  const [startTime, setStartTime] = useState(event?.start_time ?? "");
  const [endTime, setEndTime] = useState(event?.end_time ?? "");
  const [location, setLocation] = useState(event?.location ?? "");
  const [capacity, setCapacity] = useState(
    event?.capacity != null ? String(event.capacity) : ""
  );
  const [feeYuan, setFeeYuan] = useState(
    event?.fee_cents != null ? String(event.fee_cents / 100) : "50"
  );
  const [paymentPhone, setPaymentPhone] = useState(event?.payment_phone ?? "");
  const [paymentNote, setPaymentNote] = useState(event?.payment_note ?? "");
  const [qrPath, setQrPath] = useState<string | null>(
    event?.payment_qr_path ?? null
  );
  // 2026-12-17：相片回顧嵌入相簿（拍立享）
  const [albumUrl, setAlbumUrl] = useState(event?.album_url ?? "");
  const [albumLabel, setAlbumLabel] = useState(event?.album_label ?? "");
  const [status, setStatus] = useState<string>(event?.status ?? "draft");
  // 網址代稱（slug）：留空＝沿用系統編號
  const [slug, setSlug] = useState(event?.slug ?? "");

  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  /** 一改欄位就收掉該欄的舊錯誤（時間兩欄互相影響，一併清掉） */
  function clearFieldError(name: string) {
    setFieldErrors((prev) => {
      if (!prev[name] && !(name === "start_time" && prev.end_time)) return prev;
      const next = { ...prev };
      delete next[name];
      if (name === "start_time") delete next.end_time;
      return next;
    });
  }

  /** 自動建議時要避開嘅已用 slug（唔計自己目前嗰個） */
  const takenSlugs = new Set(
    existingSlugs.filter(
      (s) => typeof s === "string" && s !== "" && s !== (event?.slug ?? null)
    )
  );

  /**
   * 「複製上一場資料」（docs/plan-20270101-hyrox-outdoor-flow.md §2.6）
   *
   * 只覆蓋白名單欄位，而且來源「有值」（非 null／非空字串）才覆蓋 —— 來源是 null
   * 就保留使用者現值（例：上一場冇收款 QR，唔會清走你已經揀好嘅圖）。
   *
   * 白名單：title、start_time、end_time、location、capacity、fee_cents
   *         （換算成本表單的 feeYuan 元；0 = 免費，係合法值）、
   *         payment_qr_path、payment_phone、payment_note。
   * 絕對唔覆蓋：event_date（使用者自己填嘅日期要保留）、end_date、album_url、
   *   album_label、status（維持 draft）、slug、subtitle、body、sort_order、
   *   cover_path、id、series、created_by。
   * registration_config 唔係這張表單嘅 state（屬 /admin/hyrox/<id>/form 嘅
   *   「從其他場次複製設定」），本期唔一併複製。
   *
   * 冇確認框：按一下即時套用，旁邊已寫明「會覆蓋你而家填嘅內容（日期除外）」。
   */
  function applyPrevious() {
    const src = previousEvent;
    if (!src) return;

    if (src.title.trim() !== "") setTitle(src.title);
    // 舊場次的時間可能係自由文字（例「晚上七時」）：照樣帶入，儲存時既有時間驗證會提示
    if (src.start_time && src.start_time.trim() !== "") setStartTime(src.start_time);
    if (src.end_time && src.end_time.trim() !== "") setEndTime(src.end_time);
    if (src.location && src.location.trim() !== "") setLocation(src.location);
    if (src.capacity != null) setCapacity(String(src.capacity));
    // fee_cents 係「分」；0（免費）係合法值 → 只判 null／undefined，唔可以用 truthy 判斷
    if (src.fee_cents != null) setFeeYuan(String(src.fee_cents / 100));
    if (src.payment_qr_path) setQrPath(src.payment_qr_path);
    if (src.payment_phone && src.payment_phone.trim() !== "") {
      setPaymentPhone(src.payment_phone);
    }
    if (src.payment_note && src.payment_note.trim() !== "") {
      setPaymentNote(src.payment_note);
    }

    // 套用後清走先前嘅錯誤提示（欄位值已換，舊錯誤唔再對應）
    setFieldErrors({});
    setError(null);
  }

  /** 「自動建議」掣：由標題／日期算 slug（同 RaceForm 同一份演算法；HYROX 系列 fallback 前綴 hyrox-） */
  function applySuggestedSlug() {
    setSlug(
      suggestSlug({
        title,
        series: "hyrox",
        eventDate,
        taken: takenSlugs,
      })
    );
    clearFieldError("slug");
  }

  /** 收款區的定位與短暫高亮（從列表「未上傳收款碼」跳過來時看得到） */
  const qrRef = useRef<HTMLDivElement>(null);
  const [highlightQr, setHighlightQr] = useState(false);

  useEffect(() => {
    if (focus !== "qr") return;
    const el = qrRef.current;
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.querySelector<HTMLElement>("button, input")?.focus({ preventScroll: true });
    setHighlightQr(true);
    const timer = setTimeout(() => setHighlightQr(false), 2000);
    return () => clearTimeout(timer);
  }, [focus]);

  async function submit() {
    setError(null);
    setFieldErrors({});

    const localFields: Record<string, string> = {};
    // D-07：三個表單共用同一組規則與逐字文案（src/lib/admin-form-validation.ts）
    const titleErr = validateTitle(title);
    if (titleErr) localFields.title = titleErr;
    const feeErr = validateFeeYuan(feeYuan);
    if (feeErr) localFields.fee_cents = feeErr;
    const capErr = validateCapacity(capacity);
    if (capErr) localFields.capacity = capErr;
    const locErr = validateLocation(location);
    if (locErr) localFields.location = locErr;

    /*
     * 開始／結束時間是選填，但填了就要是 24 小時制（HH:MM）。
     * 原本只限 20 字，`abc` 會靜靜入庫。
     *
     * 2026-12-13 第三方驗證：舊場次的時間可能是自由文字（例：「晚上七時」）。
     * 編輯時未改動就放行並原樣送回，只有管理員真的改了才驗新格式；
     * 否則只改標題／狀態也會被舊資料卡死。
     */
    const originalStartTime = (event?.start_time ?? "").trim();
    const originalEndTime = (event?.end_time ?? "").trim();
    const startUnchanged = isEdit && startTime.trim() === originalStartTime;
    const endUnchanged = isEdit && endTime.trim() === originalEndTime;

    const startClock = parseClockMask(startTime);
    if (!startUnchanged && startClock.state === "invalid") {
      localFields.start_time = startClock.error;
    }
    const endClock = parseClockMask(endTime);
    if (!endUnchanged && endClock.state === "invalid") {
      localFields.end_time = endClock.error;
    }
    if (
      (!startUnchanged || !endUnchanged) &&
      startClock.state === "ok" &&
      endClock.state === "ok" &&
      endClock.value < startClock.value
    ) {
      localFields.end_time = "結束時間不可早於開始時間。";
    }

    const phoneErr = validateContactPhone(paymentPhone);
    if (phoneErr) localFields.payment_phone = phoneErr;

    // 相簿網址：選填；填了必須是 http(s)
    if (albumUrl.trim() && !/^https?:\/\//i.test(albumUrl.trim())) {
      localFields.album_url = "相簿網址必須是 http／https 開頭的網址。";
    }

    // 網址代稱：選填；格式／保留字規則同後端 parseRaceFields 同一份（slugValidationError）
    if (showSlugField) {
      const slugErr = slugValidationError(slug);
      if (slugErr) localFields.slug = slugErr;
    }

    const feeNum = Number(feeYuan);
    if (Object.keys(localFields).length > 0) {
      setFieldErrors(localFields);
      return;
    }

    const payload = {
      // 後端契約：{ action:'create' | 'update', ...欄位 }；series 由伺服器寫死 'hyrox'
      action: isEdit ? "update" : "create",
      ...(isEdit ? { id: event?.id } : {}),
      title: title.trim(),
      // 空字串 → null（= 日期待定）
      event_date: eventDate.trim() === "" ? null : eventDate.trim(),
      // 未改動的舊值原樣保留（含自由文字），避免順手把舊資料洗成 null
      start_time: startUnchanged
        ? event?.start_time ?? null
        : startClock.state === "ok"
          ? startClock.value
          : null,
      end_time: endUnchanged
        ? event?.end_time ?? null
        : endClock.state === "ok"
          ? endClock.value
          : null,
      location: location.trim() === "" ? null : location.trim(),
      capacity: capacity.trim() === "" ? null : Number(capacity),
      fee_cents: Math.round(feeNum * 100),
      payment_qr_path: qrPath,
      payment_phone: paymentPhone.trim() === "" ? null : paymentPhone.trim(),
      payment_note: paymentNote.trim() === "" ? null : paymentNote.trim(),
      album_url: albumUrl.trim() === "" ? null : albumUrl.trim(),
      album_label: albumLabel.trim() === "" ? null : albumLabel.trim(),
      /*
       * 網址代稱（plan-20270101-slug-urls §3.4）：
       *   · 欄顯示（showSlugField=true）：空字串 → null＝沿用系統編號
       *   · 欄唔顯示（SQL 未貼／降級／loading 窗口）：完全唔放 `slug` key＝唔碰該欄，
       *     唔會靜默清空站主已設定嘅 slug（P1-1）；亦唔會觸發未貼 SQL 時嘅 42703 重試。
       */
      ...(showSlugField
        ? { slug: slug.trim() !== "" ? slug.trim() : null }
        : {}),
      status,
    };

    setPending(true);
    const res: HyroxApiResult<{ message?: string }> = await postHyrox(
      "/api/admin/hyrox/events",
      payload
    );
    setPending(false);

    if (res.ok) {
      // 明確講「已儲存 + 目前狀態」：客戶之前以為按了沒反應。
      // 只用自己組的訊息（後端的 message 內容相近，接在後面會變重複兩句）。
      onSaved(
        `已儲存「${title.trim()}」（狀態：${STATUS_SHORT[status] ?? status}）`
      );
      router.refresh();
      onClose();
      return;
    }

    setError(res.error);
    if (res.fields) setFieldErrors(res.fields);
  }

  const hasDate = eventDateValue(eventDate) !== null;
  const showPhotos = isEdit && Boolean(event?.id) && (status === "archived" || hasDate);

  return (
    <AdminModal
      title={isEdit ? "編輯場次" : "新增 HYROX 場次"}
      description="日期留空即為「日期待定」：前台會顯示待定，報名按鈕換成通知我。"
      onClose={() => {
        if (!pending) onClose();
      }}
      dismissible={!pending}
      width="max-w-2xl"
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            disabled={pending}
            className="btn-base btn-ghost"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={pending}
            className="btn-base btn-vital"
          >
            {pending ? (
              <>
                <Loader2 size={16} className="animate-spin" /> 儲存中…
              </>
            ) : (
              <>
                <Save size={16} /> 儲存
              </>
            )}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {error && <AdminError message={error} />}

        {/* 「複製上一場資料」只在新模式出現（編輯模式避免誤覆蓋現有場次）。
            沒有可複製來源（previousEvent = null，例：全部場次都係 draft 或 0 場）→ 停用。 */}
        {!isEdit && (
          <div
            data-section="copy-last"
            className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3"
          >
            <button
              type="button"
              data-act="copy-last"
              onClick={applyPrevious}
              disabled={!previousEvent || pending}
              aria-describedby="hx-copy-last-hint"
              className="btn-base btn-ghost min-h-11 w-full px-3 py-2 text-sm sm:w-auto"
            >
              <Copy size={15} /> 複製上一場資料
            </button>
            <p
              id="hx-copy-last-hint"
              className="min-w-0 break-words text-xs leading-relaxed text-white/50"
            >
              {previousEvent
                ? "會覆蓋你而家填嘅內容（日期除外）"
                : "暫時冇上一場可以複製"}
            </p>
          </div>
        )}

        {/* 入口②（Wave 4A）：這個彈窗只管場次基本資料，表單題目／價格方案／文案
            在另一個專用編輯器；已存在的場次才給這顆入口（新增時還沒有 id）。 */}
        {isEdit && event?.id && (
          <Link
            href={`/admin/hyrox/${event.id}/form`}
            className="btn-base btn-ghost flex min-h-11 w-full items-center justify-center gap-2 px-3 py-2 text-sm"
          >
            <FileText size={15} />
            前往編輯報名表單、價格方案與文案 →
          </Link>
        )}

        <Field label="場次標題" htmlFor="hx-title" error={fieldErrors.title}>
          <input
            id="hx-title"
            className="field"
            value={title}
            maxLength={120}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例如 MSW 戶外 HYROX 11 月場"
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-3">
          <Field
            label="活動日期"
            htmlFor="hx-date"
            hint="留空 = 日期待定"
            error={fieldErrors.event_date}
          >
            <input
              id="hx-date"
              type="date"
              className="field"
              value={eventDate}
              onChange={(e) => setEventDate(e.target.value)}
            />
          </Field>
          <Field label="開始時間" htmlFor="hx-start" hint="24 小時制，只填數字（1930 → 19:30）" error={fieldErrors.start_time}>
            <ClockMaskInput
              id="hx-start"
              className="field"
              value={startTime}
              onChange={(v) => {
                setStartTime(v);
                clearFieldError("start_time");
              }}
              invalid={Boolean(fieldErrors.start_time)}
            />
          </Field>
          <Field label="結束時間" htmlFor="hx-end" hint="24 小時制，只填數字（2130 → 21:30）" error={fieldErrors.end_time}>
            <ClockMaskInput
              id="hx-end"
              className="field"
              value={endTime}
              onChange={(v) => {
                setEndTime(v);
                clearFieldError("end_time");
              }}
              invalid={Boolean(fieldErrors.end_time)}
            />
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="地點" htmlFor="hx-loc" className="sm:col-span-2" error={fieldErrors.location}>
            <input
              id="hx-loc"
              className="field"
              value={location}
              maxLength={120}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="例如 氹仔中央公園"
            />
          </Field>
          <Field
            label="名額"
            htmlFor="hx-cap"
            hint="留空 = 不限"
            error={fieldErrors.capacity}
          >
            <input
              id="hx-cap"
              type="number"
              min={1}
              className="field"
              value={capacity}
              onChange={(e) => setCapacity(e.target.value)}
              placeholder="30"
            />
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="費用（澳門幣）"
            htmlFor="hx-fee"
            hint="以元輸入，系統換算成分儲存；0 = 免費"
            error={fieldErrors.fee_cents}
          >
            <input
              id="hx-fee"
              type="number"
              min={0}
              step="0.01"
              inputMode="decimal"
              className="field"
              value={feeYuan}
              onChange={(e) => setFeeYuan(e.target.value)}
            />
          </Field>
          <Field label="狀態" htmlFor="hx-status">
            <select
              id="hx-status"
              className="field"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              {STATUS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>
        </div>

        {/* ===== 網址代稱（plan-20270101-slug-urls §3.4）：SQL 未貼／降級 → 整欄唔顯示 ===== */}
        {showSlugField && (
          <div data-section="slug">
            <label className="label" htmlFor="hf-slug">
              網址代稱
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id="hf-slug"
                data-field="slug"
                className="field min-h-11 min-w-0 flex-1"
                value={slug}
                onChange={(e) => {
                  setSlug(e.target.value.toLowerCase());
                  clearFieldError("slug");
                }}
                maxLength={60}
                placeholder="例：hk-hyrox-2027"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                aria-invalid={fieldErrors.slug ? true : undefined}
              />
              <button
                type="button"
                data-act="suggest-slug"
                onClick={applySuggestedSlug}
                className="inline-flex min-h-11 flex-none items-center justify-center rounded-lg border border-white/20 px-3 text-xs font-semibold text-white/80 transition hover:border-white/40 hover:bg-white/5"
              >
                自動建議
              </button>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-white/50">
              留空＝沿用系統編號；一旦發出去就唔建議再改。
            </p>
            <p data-slug-preview className="mt-1 break-all text-xs text-white/45">
              網址預覽：https://www.mswmacau.com/hyrox/
              {slug.trim() !== "" ? slug.trim() : "（系統編號）"}
            </p>
            {fieldErrors.slug && (
              <p role="alert" className="mt-1 text-xs text-red-300">
                {fieldErrors.slug}
              </p>
            )}
          </div>
        )}

        {/* ===== 收款區（緊接費用之後，客戶反映原本在最底部找不到） ===== */}
        <div
          ref={qrRef}
          id="hx-qr"
          className={`rounded-xl border p-4 transition ${
            highlightQr
              ? "border-amber-400/70 bg-amber-400/[0.06] ring-2 ring-amber-400/40"
              : "border-ink-line bg-black/20"
          }`}
        >
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <p className="text-sm font-semibold text-white/85">收款</p>
            <p className="min-w-0 break-words text-xs text-white/50">
              會員報名第三步會看到這張圖
            </p>
          </div>

          <div className="mt-3">
            <p className="label">收款 QR 圖</p>
            <AssetUploader
              kind="event"
              aspect="1/1"
              value={qrPath}
              onChange={setQrPath}
              disabled={pending}
              hint="收款 QR；建議正方形 800×800。留空時前台顯示「請向管理員索取收款碼」。"
            />
          </div>

          {!qrPath && (
            <p
              role="status"
              className="mt-2 flex items-start gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-200"
            >
              <AlertTriangle size={14} className="mt-0.5 flex-none" />
              <span className="min-w-0 break-words">
                未上傳收款碼，會員無法付款。上傳後前台報名第三步才會顯示 QR。
              </span>
            </p>
          )}

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field
              label="收款電話"
              htmlFor="hx-phone"
              hint="轉帳／行動支付用，最長 30 字"
            >
              <input
                id="hx-phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                className="field"
                value={paymentPhone}
                maxLength={30}
                onChange={(e) => {
                  setPaymentPhone(e.target.value);
                  clearFieldError("payment_phone");
                }}
                placeholder="例如 6612 3456"
                aria-invalid={fieldErrors.payment_phone ? true : undefined}
                aria-describedby={fieldErrors.payment_phone ? "hx-phone-err" : undefined}
              />
              {fieldErrors.payment_phone && (
                <p id="hx-phone-err" className="mt-1 text-xs text-red-300">
                  {fieldErrors.payment_phone}
                </p>
              )}
            </Field>
            <Field label="收款說明" htmlFor="hx-note" hint="最長 300 字">
              <input
                id="hx-note"
                className="field"
                value={paymentNote}
                maxLength={300}
                onChange={(e) => setPaymentNote(e.target.value)}
                placeholder="例如 轉帳後上傳截圖，兩個工作日內審核"
              />
            </Field>
          </div>
        </div>

        {/* ===== 相片回顧相簿（外部連結；2026-12-17） =====
            填了網址，前台詳情頁「相片回顧」會用 iframe 嵌入相簿（拍立享）；
            留空則照舊用下面上傳的站內相片。任何狀態都顯示，方便先填網址。 */}
        {isEdit && (
          <div className="rounded-xl border border-ink-line bg-black/20 p-4">
            <p className="text-sm font-semibold text-white/85">
              相片回顧相簿（外部連結）
            </p>
            <p className="mt-1 break-words text-xs leading-relaxed text-white/50">
              填寫後，前台詳情頁「相片回顧」會嵌入這個相簿（例如拍立享）。留空則用站內上傳的相片。
            </p>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <Field
                label="相簿網址"
                htmlFor="hx-album-url"
                hint="https:// 開頭，最長 500 字"
                error={fieldErrors.album_url}
                className="sm:col-span-2"
              >
                <input
                  id="hx-album-url"
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  className="field"
                  value={albumUrl}
                  maxLength={500}
                  onChange={(e) => {
                    setAlbumUrl(e.target.value);
                    clearFieldError("album_url");
                  }}
                  placeholder="https://live.pailixiang.com/album/…"
                  aria-invalid={fieldErrors.album_url ? true : undefined}
                />
              </Field>
              <Field
                label="連結文字"
                htmlFor="hx-album-label"
                hint="留空 = 在新視窗開啟相簿（最長 20 字）"
                error={fieldErrors.album_label}
              >
                <input
                  id="hx-album-label"
                  className="field"
                  value={albumLabel}
                  maxLength={20}
                  onChange={(e) => {
                    setAlbumLabel(e.target.value);
                    clearFieldError("album_label");
                  }}
                  placeholder="在新視窗開啟相簿"
                />
              </Field>
            </div>
          </div>
        )}

        {/* ===== 回顧相片（存過一次、且已下架或有日期才顯示） ===== */}
        {showPhotos && event?.id && (
          <div className="rounded-xl border border-ink-line bg-black/20 p-4">
            <EventPhotoManager eventId={event.id} disabled={pending} />
            {status !== "archived" && (
              <p className="mt-2 text-xs leading-relaxed text-white/45">
                這一場還沒下架。相片可以先傳，前台要等場次列入往期（已下架）才看到。
              </p>
            )}
          </div>
        )}

        {isEdit && !showPhotos && (
          <p className="rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-3 text-xs leading-relaxed text-white/50">
            場次結束後（狀態設為「已下架」，或先填活動日期）就可以在這裡上傳回顧相片。
          </p>
        )}

        {!isEdit && (
          <p className="rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-3 text-xs leading-relaxed text-white/50">
            回顧相片要等場次存好之後才能上傳：先按「儲存」，再從列表按「編輯」進來。
          </p>
        )}
      </div>
    </AdminModal>
  );
}
