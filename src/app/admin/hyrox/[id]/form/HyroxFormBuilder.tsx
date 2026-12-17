"use client";

/**
 * src/app/admin/hyrox/[id]/form/HyroxFormBuilder.tsx — 後台「報名表單與流程編輯器」
 *
 * 四個分頁：
 *   1. 收費方案      —— 方案名稱／金額（MOP 元 → price_cents）／徽章／內容／啟用／排序
 *   2. 自訂問卷      —— 6 種題型、選項編輯、複製／排序／刪除、還原預設三題
 *   3. 文案與免責    —— 逐欄編輯，每欄標明對應前台哪一頁／哪一步
 *   4. 即時預覽      —— Step1 / Step2 / Step3 / 成功頁，與前台同一套視覺（不呼叫 API）
 *
 * 儲存：POST /api/admin/hyrox/events，payload 沿用 Wave 3 形狀
 *   { action: "update", id, registration_config }
 * 儲存前先跑 validateRegistrationConfig()（與後端同一份規則），錯誤逐條列出，
 * 不讓「前端放行、後端退回」的情況發生。
 *
 * 刻意不做的事：
 *   · 不用 Server Actions（本專案的寫入一律走 API 路由，audit log 與 revalidate 都在那裡）
 *   · 不改 API、不改 hyrox-form-config.ts、不改前台 RegisterWizard
 *   · 不引入任何新套件（圖示沿用 lucide-react，樣式沿用 .btn-base / .clip-slab / .field）
 */

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Copy,
  Loader2,
  Plus,
  QrCode,
  RotateCcw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { postHyrox } from "@/components/hyrox/api";
import { DisclaimerText } from "@/components/hyrox/DisclaimerText";
import { feeLabel } from "@/components/hyrox/shared";
import {
  HYROX_FORM_FIELD_TYPES,
  HYROX_MAX_FIELDS,
  HYROX_MAX_FIELD_OPTIONS,
  HYROX_MAX_PRICING_OPTIONS,
  buildDefaultRegistrationConfig,
  formatEventFeeSummary,
  validateRegistrationConfig,
  type HyroxFormField,
  type HyroxFormFieldType,
  type HyroxPricingOption,
  type HyroxRegistrationConfig,
  type HyroxRegistrationCopy,
} from "@/lib/hyrox-form-config";

/* =============================================================
 * 對外型別（page.tsx 傳進來的資料）
 * ============================================================= */

export interface BuilderEvent {
  id: string;
  title: string;
  eventDate: string | null;
  startTime: string | null;
  location: string | null;
  feeCents: number;
  status: string;
  /** 收款 QR 的完整網址；null = 後台未上傳 */
  paymentQrUrl: string | null;
  paymentPhone: string | null;
  paymentNote: string | null;
}

export interface BuilderEventSummary {
  id: string;
  title: string;
  eventDate: string | null;
  feeCents: number;
  /** null = 該場次尚未自訂（等於系統預設） */
  config: HyroxRegistrationConfig | null;
}

type Tab = "pricing" | "fields" | "copy" | "preview";
type PreviewStep = 1 | 2 | 3 | 4;

/* =============================================================
 * 純工具
 * ============================================================= */

/** 以 code point 計長（中文／emoji 不會被算成 2 個字） */
function cpLen(value: string): number {
  return Array.from(value).length;
}

function randomToken(len = 8): string {
  return Math.random().toString(36).slice(2, 2 + len);
}

/** 題目 ID：f_ + 隨機；舊三題（group_pref / weekly_freq / longest_run）沿用不動 */
function newFieldId(): string {
  return `f_${randomToken(8)}`;
}

function newTierId(): string {
  return `tier_${randomToken(8)}`;
}

/** 分 → 輸入框顯示的「元」字串（6000 → "60"；6050 → "60.5"） */
function centsToInput(cents: number): string {
  if (!Number.isFinite(cents)) return "";
  const yuan = Math.trunc(cents) / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

/** 輸入框「元」→ 分；空白 = 0（免費）；格式不對回 NaN 讓驗證器報錯 */
function inputToCents(raw: string): number {
  const trimmed = raw.replace(/,/g, "").trim();
  if (trimmed === "") return 0;
  if (!/^\d+(?:\.\d{0,2})?$/.test(trimmed)) return Number.NaN;
  return Math.round(Number(trimmed) * 100);
}

function nowHHMM(): string {
  return new Date().toLocaleTimeString("zh-MO", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** 2026-12-20 → 2026/12/20；null = 日期待定 */
function dateText(value: string | null): string {
  if (!value) return "日期待定";
  return value.replace(/-/g, "/");
}

/** 選項值：opt_1 / opt_2 …（同一題內不重複） */
function nextOptionValue(field: HyroxFormField): string {
  const used = new Set((field.options ?? []).map((o) => o.value));
  let index = (field.options ?? []).length + 1;
  while (used.has(`opt_${index}`)) index += 1;
  return `opt_${index}`;
}

const TYPE_LABEL: Record<HyroxFormFieldType, string> = {
  radio: "單選題（卡片式）",
  checkbox: "多選題（可勾多個）",
  select: "下拉選單",
  short_text: "單行簡答",
  long_text: "多行詳答",
  number: "數字輸入",
};

function typeNeedsOptions(type: HyroxFormFieldType): boolean {
  return type === "radio" || type === "checkbox" || type === "select";
}

/* =============================================================
 * 文案欄位規格（分頁 3）
 * 每一欄都寫清楚「前台哪一頁／哪一步」，站主才知道改了會在哪裡出現。
 * ============================================================= */

type CopyTextKey = Exclude<keyof HyroxRegistrationCopy, "step_labels">;

interface CopyFieldSpec {
  key: CopyTextKey;
  label: string;
  where: string;
  multiline?: boolean;
  rows?: number;
  maxLength: number;
  /** 還原預設的按鈕（只有免責聲明全文有） */
  restorable?: boolean;
}

interface CopyGroup {
  key: string;
  title: string;
  intro: string;
  fields: CopyFieldSpec[];
}

const COPY_GROUPS: CopyGroup[] = [
  {
    key: "landing",
    title: "報名頁頁首（Step 1 之前）",
    intro:
      "會員從場次頁按「立即報名」進來看到的第一屏。標題留白也能存，但前台會沒有主標題，不建議。",
    fields: [
      {
        key: "page_title",
        label: "頁面主標題",
        where: "前台 /hyrox/register 頁面最上方的 H1",
        maxLength: 120,
      },
      {
        key: "page_intro",
        label: "頁面公告／活動介紹",
        where: "主標題下方的說明段落（可留白；支援多行，空一行分段）",
        multiline: true,
        rows: 4,
        maxLength: 2000,
      },
    ],
  },
  {
    key: "step1",
    title: "Step 1 確認資料",
    intro:
      "這一頁的上半部是會員實名資料（唯讀帶出、可修改），下半部才是你設定的收費方案與問卷。",
    fields: [
      {
        key: "step1_title",
        label: "區塊標題",
        where: "Step 1 卡片的大標題",
        maxLength: 120,
      },
      {
        key: "step1_profile_hint",
        label: "實名資料說明",
        where: "Step 1 標題下方的灰字（說明資料用途）",
        multiline: true,
        rows: 3,
        maxLength: 300,
      },
      {
        key: "pricing_section_title",
        label: "收費方案區塊標題",
        where: "Step 1「收費方案」小標（有啟用方案時才出現）",
        maxLength: 80,
      },
      {
        key: "pricing_section_hint",
        label: "收費方案提示",
        where: "Step 1 收費方案標題下方的說明",
        multiline: true,
        rows: 3,
        maxLength: 300,
      },
      {
        key: "questions_section_title",
        label: "問卷區塊標題",
        where: "Step 1 自訂題目上方的標題",
        maxLength: 120,
      },
    ],
  },
  {
    key: "step2",
    title: "Step 2 免責聲明",
    intro:
      "免責聲明是保險與法律文件，改動前請與教練確認用字。會員必須勾選同意才進得了付款步驟。",
    fields: [
      {
        key: "step2_title",
        label: "標題",
        where: "Step 2 卡片的大標題",
        maxLength: 120,
      },
      {
        key: "step2_subtitle",
        label: "副標",
        where: "Step 2 標題下方的一行提示",
        maxLength: 300,
      },
      {
        key: "disclaimer_text",
        label: "免責聲明全文",
        where: "Step 2 卡片內框的全文（空一行分段，段內換行保留）",
        multiline: true,
        rows: 14,
        maxLength: 20000,
        restorable: true,
      },
      {
        key: "disclaimer_agree_label",
        label: "同意勾選框文字",
        where: "Step 2 勾選框右邊那句「我已閱讀並同意…」",
        maxLength: 200,
      },
    ],
  },
  {
    key: "step3",
    title: "Step 3 付款",
    intro:
      "付款頁的收款 QR、收款電話與付款說明**不在這裡改**（那是場次本身的設定）。這裡只改標題與掃碼指引。",
    fields: [
      {
        key: "step3_title",
        label: "標題",
        where: "Step 3 卡片的大標題",
        maxLength: 80,
      },
      {
        key: "step3_payment_guide",
        label: "掃碼付款指引",
        where: "Step 3 收款 QR 下方的操作說明",
        multiline: true,
        rows: 3,
        maxLength: 300,
      },
    ],
  },
  {
    key: "success",
    title: "提交成功頁",
    intro:
      "會員送出報名後看到的那一屏。請講清楚「接下來會發生什麼」（例如：等管理員核對轉帳截圖）。",
    fields: [
      {
        key: "success_title",
        label: "標題",
        where: "成功頁的大標題",
        maxLength: 120,
      },
      {
        key: "success_message",
        label: "說明文字",
        where: "成功頁標題下方的說明（支援多行）",
        multiline: true,
        rows: 4,
        maxLength: 600,
      },
    ],
  },
];

/* =============================================================
 * 主元件
 * ============================================================= */

export function HyroxFormBuilder({
  event,
  initialConfig,
  otherEvents,
  readOnly,
  registrationCount,
}: {
  event: BuilderEvent;
  initialConfig: HyroxRegistrationConfig;
  otherEvents: BuilderEventSummary[];
  readOnly: boolean;
  registrationCount: number;
}) {
  const router = useRouter();

  const [config, setConfig] = useState<HyroxRegistrationConfig>(initialConfig);
  /**
   * 「已儲存」的基準（JSON 字串）。
   * 用字串比對而不是逐欄 deep-equal：設定結構是純資料、無 undefined 鍵，
   * JSON.stringify 的鍵序在我們每次產生新物件時都一致，成本又低。
   */
  const [baseline, setBaseline] = useState<string>(() =>
    JSON.stringify(initialConfig)
  );

  /** 金額輸入框的原始字串（cents ↔ 元 來回換算會讓「6」「60」這種輸入卡住） */
  const [priceDraft, setPriceDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      initialConfig.pricing_options.map((option) => [
        option.id,
        centsToInput(option.price_cents),
      ])
    )
  );

  const [tab, setTab] = useState<Tab>("pricing");
  const [previewStep, setPreviewStep] = useState<PreviewStep>(1);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [copySourceId, setCopySourceId] = useState<string>("");
  const [pending, setPending] = useState<{
    title: string;
    body: string;
    confirmLabel: string;
    onConfirm: () => void;
  } | null>(null);

  const dirty = useMemo(
    () => JSON.stringify(config) !== baseline,
    [config, baseline]
  );

  const feeSummary = formatEventFeeSummary(event.feeCents, config);
  const enabledTiers = config.pricing_options.filter((option) => option.enabled);
  const enabledPrices = enabledTiers
    .filter((option) => Number.isFinite(option.price_cents))
    .map((option) => Math.trunc(option.price_cents));
  // 後端會把場次報名費同步成「最低方案金額」，這裡先算給站主看
  const syncedFeeCents =
    enabledPrices.length > 0 ? Math.min(...enabledPrices) : event.feeCents;
  // Step 3 摘要卡是「單一所選方案」，所以示範第一個啟用方案的單價，不是區間
  const sampleTier = enabledTiers[0] ?? null;
  const sampleTierFee =
    sampleTier && Number.isFinite(sampleTier.price_cents)
      ? feeLabel(sampleTier.price_cents)
      : feeLabel(event.feeCents);

  /* ---------------- 共用小工具 ---------------- */

  function clearMessages() {
    setError(null);
    setErrors([]);
    setNotice(null);
  }

  function applyConfig(next: HyroxRegistrationConfig) {
    if (readOnly) return;
    setConfig(next);
    setPriceDraft(
      Object.fromEntries(
        next.pricing_options.map((option) => [
          option.id,
          centsToInput(option.price_cents),
        ])
      )
    );
    clearMessages();
  }

  function updateCopyText(key: CopyTextKey, value: string) {
    if (readOnly) return;
    setConfig((current) => ({
      ...current,
      copy: { ...current.copy, [key]: value } as HyroxRegistrationCopy,
    }));
    clearMessages();
  }

  function updateStepLabel(index: 0 | 1 | 2, value: string) {
    if (readOnly) return;
    setConfig((current) => {
      const labels: [string, string, string] = [...current.copy.step_labels];
      labels[index] = value;
      return { ...current, copy: { ...current.copy, step_labels: labels } };
    });
    clearMessages();
  }

  /* ---------------- 儲存 ---------------- */

  async function save() {
    if (readOnly || saving) return;
    clearMessages();

    const result = validateRegistrationConfig(config);
    if (!result.ok) {
      setErrors(result.errors);
      setTab(result.errors.some((message) => message.includes("方案")) ? "pricing" : "fields");
      return;
    }

    setSaving(true);
    const response = await postHyrox<{
      event?: Record<string, unknown> | null;
      message?: string;
    }>("/api/admin/hyrox/events", {
      action: "update",
      id: event.id,
      registration_config: result.config,
    });
    setSaving(false);

    if (!response.ok) {
      setError(response.error);
      if (response.fields) {
        // 把 API 的欄位鍵一起顯示，站主才知道是哪一欄被退回
        setErrors(
          Object.entries(response.fields).map(
            ([key, message]) => `${key}：${message}`
          )
        );
      }
      return;
    }

    setConfig(result.config);
    setPriceDraft(
      Object.fromEntries(
        result.config.pricing_options.map((option) => [
          option.id,
          centsToInput(option.price_cents),
        ])
      )
    );
    setBaseline(JSON.stringify(result.config));
    setSavedAt(nowHHMM());

    /*
     * 目前環境的 API 若還沒把 registration_config 納入白名單，會回「沒有需要更新的欄位」
     * 卻仍是 200。那種情況不能假裝成功 —— 用回應裡有沒有這個鍵來判斷，並如實提示。
     */
    const returned = response.event ?? null;
    const echoesConfig =
      returned !== null &&
      Object.prototype.hasOwnProperty.call(returned, "registration_config");
    if (!echoesConfig) {
      setNotice(
        "已送出，但伺服器回應沒有帶回 registration_config —— 這個環境的 API 可能還沒接通此欄位（Wave 3）。請重新載入頁面核對是否真的存進去。"
      );
    }

    router.refresh();
  }

  /* ---------------- 分頁 1：收費方案 ---------------- */

  function addTier(preset?: {
    label?: string;
    price_cents?: number;
    badge?: string | null;
    description?: string;
    atFront?: boolean;
  }) {
    if (readOnly) return;
    if (config.pricing_options.length >= HYROX_MAX_PRICING_OPTIONS) return;
    const option: HyroxPricingOption = {
      id: newTierId(),
      label: preset?.label ?? "",
      price_cents: preset?.price_cents ?? 0,
      description: preset?.description ?? "",
      badge: preset?.badge ?? null,
      enabled: true,
    };
    setConfig((current) => ({
      ...current,
      pricing_options: preset?.atFront
        ? [option, ...current.pricing_options]
        : [...current.pricing_options, option],
    }));
    setPriceDraft((current) => ({
      ...current,
      [option.id]: centsToInput(option.price_cents),
    }));
    clearMessages();
  }

  function updateTier(id: string, patch: Partial<HyroxPricingOption>) {
    if (readOnly) return;
    setConfig((current) => ({
      ...current,
      pricing_options: current.pricing_options.map((option) =>
        option.id === id ? { ...option, ...patch } : option
      ),
    }));
    clearMessages();
  }

  function moveTier(index: number, direction: -1 | 1) {
    if (readOnly) return;
    const target = index + direction;
    if (target < 0 || target >= config.pricing_options.length) return;
    setConfig((current) => {
      const options = [...current.pricing_options];
      const [moved] = options.splice(index, 1);
      options.splice(target, 0, moved);
      return { ...current, pricing_options: options };
    });
    clearMessages();
  }

  function removeTier(index: number) {
    if (readOnly) return;
    const option = config.pricing_options[index];
    if (!option) return;

    const apply = () => {
      setConfig((current) => ({
        ...current,
        pricing_options: current.pricing_options.filter((_, i) => i !== index),
      }));
      setPriceDraft((current) => {
        const next = { ...current };
        delete next[option.id];
        return next;
      });
      clearMessages();
    };

    if (registrationCount > 0) {
      setPending({
        title: "刪除收費方案？",
        body: `此場次已有 ${registrationCount} 筆報名，刪除不會抹除歷史報名與 CSV，但新報名者將不再看到這個方案。`,
        confirmLabel: "仍要刪除",
        onConfirm: () => {
          apply();
          setPending(null);
        },
      });
      return;
    }
    apply();
  }

  /* ---------------- 分頁 2：自訂問卷 ---------------- */

  function addField(afterIndex?: number) {
    if (readOnly) return;
    if (config.fields.length >= HYROX_MAX_FIELDS) return;
    const field: HyroxFormField = {
      id: newFieldId(),
      type: "short_text",
      label: "",
      description: null,
      placeholder: null,
      required: false,
      options: [],
    };
    setConfig((current) => {
      if (afterIndex === undefined) {
        return { ...current, fields: [...current.fields, field] };
      }
      const fields = [...current.fields];
      fields.splice(afterIndex + 1, 0, field);
      return { ...current, fields };
    });
    setTab("fields");
    clearMessages();
  }

  function updateField(id: string, patch: Partial<HyroxFormField>) {
    if (readOnly) return;
    setConfig((current) => ({
      ...current,
      fields: current.fields.map((field) =>
        field.id === id ? { ...field, ...patch } : field
      ),
    }));
    clearMessages();
  }

  /** 題型切換：選項型若還沒有選項，補一個（否則一存就被驗證器擋下，站主會困惑） */
  function changeFieldType(id: string, type: HyroxFormFieldType) {
    if (readOnly) return;
    setConfig((current) => ({
      ...current,
      fields: current.fields.map((field) => {
        if (field.id !== id) return field;
        if (typeNeedsOptions(type) && (field.options ?? []).length === 0) {
          return {
            ...field,
            type,
            options: [{ value: "opt_1", label: "選項 1" }],
          };
        }
        // 切回文字題時保留 options（改回選項型不必重打一次）
        return { ...field, type };
      }),
    }));
    clearMessages();
  }

  function moveField(index: number, direction: -1 | 1) {
    if (readOnly) return;
    const target = index + direction;
    if (target < 0 || target >= config.fields.length) return;
    setConfig((current) => {
      const fields = [...current.fields];
      const [moved] = fields.splice(index, 1);
      fields.splice(target, 0, moved);
      return { ...current, fields };
    });
    clearMessages();
  }

  function duplicateField(index: number) {
    if (readOnly) return;
    if (config.fields.length >= HYROX_MAX_FIELDS) return;
    const source = config.fields[index];
    if (!source) return;
    const clone: HyroxFormField = {
      ...source,
      id: newFieldId(),
      // 用 code point 截斷，避免把 emoji／罕見字切成半個
      label: Array.from(`${source.label}（複本）`).slice(0, 120).join(""),
      options: (source.options ?? []).map((option) => ({ ...option })),
    };
    setConfig((current) => {
      const fields = [...current.fields];
      fields.splice(index + 1, 0, clone);
      return { ...current, fields };
    });
    clearMessages();
  }

  function removeField(index: number) {
    if (readOnly) return;
    const field = config.fields[index];
    if (!field) return;

    const apply = () => {
      setConfig((current) => ({
        ...current,
        fields: current.fields.filter((_, i) => i !== index),
      }));
      clearMessages();
    };

    if (registrationCount > 0) {
      setPending({
        title: "刪除這道題目？",
        body: `此場次已有 ${registrationCount} 筆報名，刪除不會抹除歷史報名與 CSV，但新報名者將不再看到此題。`,
        confirmLabel: "仍要刪除",
        onConfirm: () => {
          apply();
          setPending(null);
        },
      });
      return;
    }
    apply();
  }

  function restoreDefaultFields() {
    if (readOnly) return;
    const defaults = buildDefaultRegistrationConfig(event.feeCents).fields;
    setPending({
      title: "還原成預設三題？",
      body: "目前的題目清單會被「希望參與的組別／每週運動次數／最長跑步距離」三題取代，未儲存的其他題目變更會一併消失。",
      confirmLabel: "還原三題",
      onConfirm: () => {
        setConfig((current) => ({ ...current, fields: defaults }));
        setPending(null);
        clearMessages();
      },
    });
  }

  function addOption(fieldId: string) {
    if (readOnly) return;
    setConfig((current) => ({
      ...current,
      fields: current.fields.map((field) => {
        if (field.id !== fieldId) return field;
        const options = field.options ?? [];
        if (options.length >= HYROX_MAX_FIELD_OPTIONS) return field;
        return {
          ...field,
          options: [
            ...options,
            { value: nextOptionValue(field), label: `選項 ${options.length + 1}` },
          ],
        };
      }),
    }));
    clearMessages();
  }

  function updateOption(fieldId: string, optionIndex: number, label: string) {
    if (readOnly) return;
    setConfig((current) => ({
      ...current,
      fields: current.fields.map((field) => {
        if (field.id !== fieldId) return field;
        const options = (field.options ?? []).map((option, index) =>
          index === optionIndex ? { ...option, label } : option
        );
        return { ...field, options };
      }),
    }));
    clearMessages();
  }

  function moveOption(fieldId: string, index: number, direction: -1 | 1) {
    if (readOnly) return;
    setConfig((current) => ({
      ...current,
      fields: current.fields.map((field) => {
        if (field.id !== fieldId) return field;
        const options = [...(field.options ?? [])];
        const target = index + direction;
        if (target < 0 || target >= options.length) return field;
        const [moved] = options.splice(index, 1);
        options.splice(target, 0, moved);
        return { ...field, options };
      }),
    }));
    clearMessages();
  }

  function removeOption(fieldId: string, optionIndex: number) {
    if (readOnly) return;
    setConfig((current) => ({
      ...current,
      fields: current.fields.map((field) => {
        if (field.id !== fieldId) return field;
        const options = [...(field.options ?? [])];
        // 至少留 1 個選項（驗證器也這樣要求）
        if (options.length <= 1) return field;
        options.splice(optionIndex, 1);
        return { ...field, options };
      }),
    }));
    clearMessages();
  }

  /* ---------------- 工具列：從其他場次複製 ---------------- */

  function copyFromOtherEvent() {
    if (readOnly) return;
    const source = otherEvents.find((item) => item.id === copySourceId);
    if (!source) return;
    const next = source.config ?? buildDefaultRegistrationConfig(source.feeCents);
    const sourceKind = source.config ? "自訂設定" : "系統預設設定";

    setPending({
      title: "覆蓋目前的編輯內容？",
      body: `將載入「${source.title}」的${sourceKind}。目前未儲存的修改會被覆蓋（場次本身的報名費、收款資訊不受影響）。`,
      confirmLabel: "覆蓋並載入",
      onConfirm: () => {
        applyConfig({
          version: 1,
          copy: { ...next.copy, step_labels: [...next.copy.step_labels] },
          pricing_options: next.pricing_options.map((option) => ({ ...option })),
          fields: next.fields.map((field) => ({
            ...field,
            options: (field.options ?? []).map((option) => ({ ...option })),
          })),
        });
        setCopySourceId("");
        setPending(null);
        setNotice("已載入其他場次的設定（尚未儲存）。");
      },
    });
  }

  /* ---------------- 儲存列狀態文字 ---------------- */

  const statusText = readOnly
    ? "唯讀模式"
    : saving
      ? "儲存中…"
      : error
        ? "上次儲存失敗"
        : dirty
          ? "有未儲存變更"
          : savedAt
            ? `已儲存 ${savedAt}`
            : "未變更";

  const statusTone = readOnly
    ? "border-white/15 bg-white/5 text-white/55"
    : saving
      ? "border-sky-400/40 bg-sky-400/10 text-sky-200"
      : error
        ? "border-red-500/40 bg-red-500/10 text-red-200"
        : dirty
          ? "border-amber-400/40 bg-amber-400/10 text-amber-200"
          : savedAt
            ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-200"
            : "border-[var(--line-fine)] bg-white/[0.03] text-white/55";

  /* =========================================================== */

  return (
    <div className="min-w-0 space-y-4">
      {/* ============ 固定儲存列 ============ */}
      <div className="sticky top-16 z-30 rounded-xl border border-[var(--line-fine)] bg-ink/95 px-3 py-3 backdrop-blur md:top-20 md:px-4">
        <div className="flex min-w-0 flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-white/40">
              報名表單與流程
            </p>
            <h2 className="mt-0.5 truncate text-base font-black tracking-tight md:text-lg">
              {event.title}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-white/45">
              <span className={`slab inline-flex items-center gap-1 border px-2 py-0.5 font-bold ${statusTone}`}>
                {saving && <Loader2 size={11} className="animate-spin" />}
                {!saving && savedAt && !dirty && !error && (
                  <CheckCircle2 size={11} />
                )}
                {statusText}
              </span>
              <span>
                {dateText(event.eventDate)}
                {event.startTime ? ` ${event.startTime}` : ""}
              </span>
              {event.location && (
                <span className="min-w-0 truncate">· {event.location}</span>
              )}
              <span>· 目前報名費 {feeLabel(event.feeCents)}</span>
            </div>
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {!readOnly && (
              <button
                type="button"
                onClick={save}
                disabled={saving}
                className="btn-base btn-vital min-h-11 px-4 text-sm"
              >
                {saving ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : (
                  <Save size={15} />
                )}
                {saving ? "儲存中…" : "儲存並立即生效"}
              </button>
            )}
            <Link
              href="/admin/events?tab=hyrox"
              className="btn-base btn-ghost min-h-11 px-4 text-sm"
            >
              返回場次列表
            </Link>
          </div>
        </div>

        {readOnly && (
          <p className="mt-2 flex items-start gap-1.5 break-words border-t border-[var(--line-fine)] pt-2 text-[11px] leading-relaxed text-white/55">
            <AlertTriangle size={12} className="mt-0.5 flex-none text-amber-300" />
            你的帳號對「活動」模組只有讀取權限，可以查看設定與預覽，但無法儲存。
          </p>
        )}

        {error && (
          <p className="mt-2 break-words border-t border-red-500/30 pt-2 text-xs font-semibold text-red-200">
            儲存失敗：{error}
          </p>
        )}
        {errors.length > 0 && (
          <ul className="mt-2 space-y-1 border-t border-red-500/30 pt-2 text-xs text-red-200">
            {errors.map((message) => (
              <li key={message} className="flex items-start gap-1.5 break-words">
                <AlertTriangle size={12} className="mt-0.5 flex-none" />
                <span>{message}</span>
              </li>
            ))}
          </ul>
        )}
        {notice && !error && (
          <p className="mt-2 break-words border-t border-amber-400/30 pt-2 text-[11px] leading-relaxed text-amber-200">
            {notice}
          </p>
        )}
      </div>

      {/* ============ 工具列：從其他場次複製 ============ */}
      {!readOnly && (
        <div className="rounded-xl border border-[var(--line-fine)] bg-white/[0.03] p-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <label className="min-w-0 flex-1">
              <span className="label">從其他場次複製設定</span>
              <select
                className="field"
                value={copySourceId}
                onChange={(event_) => setCopySourceId(event_.target.value)}
              >
                <option value="">選擇一個 HYROX 場次…</option>
                {otherEvents.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                    {item.eventDate ? `（${dateText(item.eventDate)}）` : ""}
                    {item.config ? "" : "・沿用系統預設"}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={copyFromOtherEvent}
              disabled={copySourceId === "" || otherEvents.length === 0}
              className="btn-base btn-ghost min-h-11 px-4 text-sm"
            >
              <Copy size={15} /> 載入設定
            </button>
          </div>
          <p className="mt-1.5 break-words text-[11px] leading-relaxed text-white/45">
            只會複製表單設定（文案／方案／題目），不會改到本場次的報名費、日期與收款資訊。
          </p>
        </div>
      )}

      {/* ============ 分頁 ============ */}
      <div
        role="tablist"
        aria-label="報名表單設定分頁"
        className="flex min-w-0 gap-1 overflow-x-auto rounded-xl border border-[var(--line-fine)] bg-white/[0.03] p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {(
          [
            { key: "pricing", label: "收費方案" },
            { key: "fields", label: `自訂問卷${config.fields.length ? `（${config.fields.length}）` : ""}` },
            { key: "copy", label: "文案與免責" },
            { key: "preview", label: "即時預覽" },
          ] as { key: Tab; label: string }[]
        ).map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            id={`tab-${item.key}`}
            aria-selected={tab === item.key}
            aria-controls={`panel-${item.key}`}
            onClick={() => setTab(item.key)}
            className={`inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg px-3 text-sm font-semibold transition ${
              tab === item.key
                ? "bg-vital text-white"
                : "text-white/65 hover:bg-white/5 hover:text-white"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* ============ 分頁 1：收費方案 ============ */}
      {tab === "pricing" && (
        <section
          role="tabpanel"
          id="panel-pricing"
          aria-labelledby="tab-pricing"
          className="min-w-0 space-y-4"
        >
          <div className="rounded-xl border border-[var(--line-fine)] bg-white/[0.03] p-4">
            <p className="break-words text-xs leading-relaxed text-white/60">
              不新增任何方案時，系統使用場次單一報名費；新增 1 個以上方案時，會員報名時必須單選其中一項（N 選 1），付款頁會自動顯示對應金額。
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => addTier()}
                disabled={
                  readOnly ||
                  config.pricing_options.length >= HYROX_MAX_PRICING_OPTIONS
                }
                className="btn-base btn-vital min-h-11 px-4 text-sm"
              >
                <Plus size={15} /> 新增收費方案
              </button>
              <button
                type="button"
                onClick={() =>
                  addTier({
                    label: "標準報名",
                    price_cents: Math.trunc(event.feeCents),
                    atFront: true,
                  })
                }
                disabled={
                  readOnly ||
                  config.pricing_options.length >= HYROX_MAX_PRICING_OPTIONS
                }
                className="btn-base btn-ghost min-h-11 px-4 text-sm"
              >
                <Copy size={15} /> 從目前報名費建立第一個標準方案
              </button>
            </div>
            <p className="mt-2 break-words text-[11px] leading-relaxed text-white/45">
              場次單一報名費目前是 {feeLabel(event.feeCents)}（在場次基本設定編輯）。
              儲存後系統會把場次報名費同步為最低方案金額；上限 {HYROX_MAX_PRICING_OPTIONS} 個方案。
            </p>
          </div>

          <div className="rounded-xl border border-emerald-400/25 bg-emerald-400/[0.06] p-4">
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-emerald-300/80">
              會員端會看到的費用
            </p>
            <p className="mt-1 break-words text-xl font-black tracking-tight text-white">
              {feeSummary}
            </p>
            <p className="mt-1 break-words text-[11px] leading-relaxed text-white/50">
              {enabledTiers.length > 0
                ? `來自 ${enabledTiers.length} 個啟用方案（${feeLabel(syncedFeeCents)} 起）；停用的方案不列入，也不會被會員選到。`
                : "目前沒有啟用方案，沿用場次單一報名費。"}
            </p>
          </div>

          {config.pricing_options.length === 0 && (
            <p className="rounded-xl border border-dashed border-[var(--line-fine)] bg-white/[0.02] p-5 text-center text-xs leading-relaxed text-white/45">
              還沒有收費方案。會員會直接以場次單一報名費 {feeLabel(event.feeCents)} 付款。
            </p>
          )}

          <div className="space-y-3">
            {config.pricing_options.map((option, index) => (
              <div
                key={option.id}
                className={`rounded-xl border p-4 ${
                  option.enabled
                    ? "border-[var(--line-fine)] bg-white/[0.03]"
                    : "border-white/10 bg-white/[0.01] opacity-70"
                }`}
              >
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="slab border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] font-bold text-white/55">
                      方案 {index + 1}
                    </span>
                    {option.badge ? (
                      <span className="slab border border-vital/40 bg-vital/15 px-2 py-0.5 text-[10px] font-bold tracking-[0.08em] text-vital-bright">
                        {option.badge}
                      </span>
                    ) : null}
                    {!option.enabled && (
                      <span className="text-[10px] font-bold text-white/40">
                        已停用
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => moveTier(index, -1)}
                      disabled={readOnly || index === 0}
                      aria-label={`方案 ${index + 1} 上移`}
                      className="inline-flex h-11 w-11 items-center justify-center border border-[var(--line-fine)] text-white/60 transition hover:border-white/30 hover:text-white disabled:opacity-30"
                    >
                      <ArrowUp size={15} />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveTier(index, 1)}
                      disabled={
                        readOnly || index === config.pricing_options.length - 1
                      }
                      aria-label={`方案 ${index + 1} 下移`}
                      className="inline-flex h-11 w-11 items-center justify-center border border-[var(--line-fine)] text-white/60 transition hover:border-white/30 hover:text-white disabled:opacity-30"
                    >
                      <ArrowDown size={15} />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeTier(index)}
                      disabled={readOnly}
                      aria-label={`刪除方案 ${index + 1}`}
                      className="inline-flex h-11 w-11 items-center justify-center border border-red-500/30 text-red-300 transition hover:border-red-400/70 hover:bg-red-500/10 disabled:opacity-30"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>

                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label className="min-w-0">
                    <span className="label">方案名稱（1–80 字）</span>
                    <input
                      type="text"
                      className="field"
                      value={option.label}
                      maxLength={80}
                      disabled={readOnly}
                      onChange={(event_) =>
                        updateTier(option.id, { label: event_.target.value })
                      }
                      placeholder="例如：聖誕全套組"
                    />
                    <span className="mt-1 block text-[10px] text-white/35">
                      {cpLen(option.label)}/80
                    </span>
                  </label>

                  <label className="min-w-0">
                    <span className="label">價格（MOP 元，0 = 免費，上限 10,000）</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      className="field"
                      value={priceDraft[option.id] ?? ""}
                      disabled={readOnly}
                      onChange={(event_) => {
                        const raw = event_.target.value;
                        setPriceDraft((current) => ({
                          ...current,
                          [option.id]: raw,
                        }));
                        updateTier(option.id, {
                          price_cents: inputToCents(raw),
                        });
                      }}
                      placeholder="例如：60"
                    />
                    <span className="mt-1 block text-[10px] text-white/35">
                      會員端顯示：
                      {Number.isFinite(option.price_cents)
                        ? feeLabel(option.price_cents)
                        : "金額格式錯誤"}
                    </span>
                  </label>
                </div>

                <div className="mt-3 grid gap-3">
                  <label className="min-w-0">
                    <span className="label">徽章（選填，0–20 字）</span>
                    <input
                      type="text"
                      className="field"
                      value={option.badge ?? ""}
                      maxLength={20}
                      disabled={readOnly}
                      onChange={(event_) =>
                        updateTier(option.id, {
                          badge:
                            event_.target.value.trim() === ""
                              ? null
                              : event_.target.value,
                        })
                      }
                      placeholder="例如：聖誕限定、名額有限"
                    />
                  </label>

                  <label className="min-w-0">
                    <span className="label">包含內容說明（0–300 字）</span>
                    <textarea
                      className="field min-h-24 resize-y"
                      rows={3}
                      value={option.description}
                      maxLength={300}
                      disabled={readOnly}
                      onChange={(event_) =>
                        updateTier(option.id, { description: event_.target.value })
                      }
                      placeholder="例如：含號碼布、完賽獎牌、賽後補給"
                    />
                    <span className="mt-1 block text-[10px] text-white/35">
                      {cpLen(option.description)}/300
                    </span>
                  </label>
                </div>

                <label className="mt-3 flex min-h-11 cursor-pointer items-center gap-2.5 border border-[var(--line-fine)] bg-white/[0.03] px-3 py-2 text-sm">
                  <input
                    type="checkbox"
                    checked={option.enabled}
                    disabled={readOnly}
                    onChange={(event_) =>
                      updateTier(option.id, { enabled: event_.target.checked })
                    }
                    className="h-4 w-4 flex-none accent-[var(--color-vital)]"
                  />
                  <span className="min-w-0 break-words text-xs leading-relaxed text-white/75">
                    啟用（停用 = 保留設定但會員看不到，也不能選）
                  </span>
                </label>

                <p className="mt-2 break-words text-[10px] text-white/30">
                  方案 ID：{option.id}（存檔對照用，不影響前台顯示）
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ============ 分頁 2：自訂問卷 ============ */}
      {tab === "fields" && (
        <section
          role="tabpanel"
          id="panel-fields"
          aria-labelledby="tab-fields"
          className="min-w-0 space-y-4"
        >
          <div className="rounded-xl border border-[var(--line-fine)] bg-white/[0.03] p-4">
            <p className="break-words text-xs leading-relaxed text-white/60">
              會員基本資料（姓名／性別／電話必填、Instagram 帳號選填）固定顯示在 Step 1 最上方、不在這裡增刪；其餘題目由這裡自由增刪。
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => addField()}
                disabled={readOnly || config.fields.length >= HYROX_MAX_FIELDS}
                className="btn-base btn-vital min-h-11 px-4 text-sm"
              >
                <Plus size={15} /> 新增題目
              </button>
              <button
                type="button"
                onClick={restoreDefaultFields}
                disabled={readOnly}
                className="btn-base btn-ghost min-h-11 px-4 text-sm"
              >
                <RotateCcw size={15} /> 還原預設三題
              </button>
            </div>
            <p className="mt-2 break-words text-[11px] leading-relaxed text-white/45">
              上限 {HYROX_MAX_FIELDS} 題。題目順序就是會員看到的順序；
              內建三題的 ID（group_pref / weekly_freq / longest_run）請勿改動，歷史報名對照靠它。
            </p>
          </div>

          {config.fields.length === 0 && (
            <p className="rounded-xl border border-dashed border-[var(--line-fine)] bg-white/[0.02] p-5 text-center text-xs leading-relaxed text-white/45">
              目前沒有任何自訂題目，會員只需填實名資料與所選方案即可報名。
            </p>
          )}

          <div className="space-y-3">
            {config.fields.map((field, index) => {
              const options = field.options ?? [];
              return (
                <div
                  key={field.id}
                  className="rounded-xl border border-[var(--line-fine)] bg-white/[0.03] p-4"
                >
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="slab border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] font-bold text-white/55">
                        第 {index + 1} 題
                      </span>
                      <span className="min-w-0 break-words text-[10px] text-white/30">
                        id: {field.id}
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => duplicateField(index)}
                        disabled={readOnly}
                        aria-label={`複製第 ${index + 1} 題`}
                        className="inline-flex h-11 w-11 items-center justify-center border border-[var(--line-fine)] text-white/60 transition hover:border-white/30 hover:text-white disabled:opacity-30"
                      >
                        <Copy size={15} />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveField(index, -1)}
                        disabled={readOnly || index === 0}
                        aria-label={`第 ${index + 1} 題上移`}
                        className="inline-flex h-11 w-11 items-center justify-center border border-[var(--line-fine)] text-white/60 transition hover:border-white/30 hover:text-white disabled:opacity-30"
                      >
                        <ArrowUp size={15} />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveField(index, 1)}
                        disabled={readOnly || index === config.fields.length - 1}
                        aria-label={`第 ${index + 1} 題下移`}
                        className="inline-flex h-11 w-11 items-center justify-center border border-[var(--line-fine)] text-white/60 transition hover:border-white/30 hover:text-white disabled:opacity-30"
                      >
                        <ArrowDown size={15} />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeField(index)}
                        disabled={readOnly}
                        aria-label={`刪除第 ${index + 1} 題`}
                        className="inline-flex h-11 w-11 items-center justify-center border border-red-500/30 text-red-300 transition hover:border-red-400/70 hover:bg-red-500/10 disabled:opacity-30"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>

                  <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_200px]">
                    <label className="min-w-0">
                      <span className="label">題目標題（1–120 字）</span>
                      <input
                        type="text"
                        className="field"
                        value={field.label}
                        maxLength={120}
                        disabled={readOnly}
                        onChange={(event_) =>
                          updateField(field.id, { label: event_.target.value })
                        }
                        placeholder="例如：請問您目前每週運動次數？"
                      />
                      <span className="mt-1 block text-[10px] text-white/35">
                        {cpLen(field.label)}/120
                      </span>
                    </label>

                    <label className="min-w-0">
                      <span className="label">題型</span>
                      <select
                        className="field"
                        value={field.type}
                        disabled={readOnly}
                        onChange={(event_) =>
                          changeFieldType(
                            field.id,
                            event_.target.value as HyroxFormFieldType
                          )
                        }
                      >
                        {HYROX_FORM_FIELD_TYPES.map((type) => (
                          <option key={type} value={type}>
                            {TYPE_LABEL[type]}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <div className="mt-3 grid gap-3">
                    <label className="min-w-0">
                      <span className="label">補充說明（選填，0–300 字）</span>
                      <textarea
                        className="field min-h-20 resize-y"
                        rows={2}
                        value={field.description ?? ""}
                        maxLength={300}
                        disabled={readOnly}
                        onChange={(event_) =>
                          updateField(field.id, {
                            description:
                              event_.target.value === ""
                                ? null
                                : event_.target.value,
                          })
                        }
                        placeholder="例如：沒有跑步習慣也可以填 0 次"
                      />
                    </label>

                    {!typeNeedsOptions(field.type) && (
                      <label className="min-w-0">
                        <span className="label">輸入提示 placeholder（選填，0–120 字）</span>
                        <input
                          type="text"
                          className="field"
                          value={field.placeholder ?? ""}
                          maxLength={120}
                          disabled={readOnly}
                          onChange={(event_) =>
                            updateField(field.id, {
                              placeholder:
                                event_.target.value === ""
                                  ? null
                                  : event_.target.value,
                            })
                          }
                          placeholder="例如：例如 10 公里"
                        />
                      </label>
                    )}

                    <label className="flex min-h-11 cursor-pointer items-center gap-2.5 border border-[var(--line-fine)] bg-white/[0.03] px-3 py-2 text-sm">
                      <input
                        type="checkbox"
                        checked={field.required}
                        disabled={readOnly}
                        onChange={(event_) =>
                          updateField(field.id, {
                            required: event_.target.checked,
                          })
                        }
                        className="h-4 w-4 flex-none accent-[var(--color-vital)]"
                      />
                      <span className="min-w-0 break-words text-xs leading-relaxed text-white/75">
                        必填（未填不能進下一步）
                      </span>
                    </label>
                  </div>

                  {typeNeedsOptions(field.type) && (
                    <div className="mt-4 border-t border-[var(--line-fine)] pt-3">
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                        <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-white/45">
                          選項（{options.length}/{HYROX_MAX_FIELD_OPTIONS}）
                        </p>
                        <button
                          type="button"
                          onClick={() => addOption(field.id)}
                          disabled={
                            readOnly || options.length >= HYROX_MAX_FIELD_OPTIONS
                          }
                          className="btn-base btn-ghost min-h-11 px-3 text-xs"
                        >
                          <Plus size={13} /> 新增選項
                        </button>
                      </div>

                      <div className="mt-2 space-y-2">
                        {options.map((option, optionIndex) => (
                          <div
                            key={`${option.value}-${optionIndex}`}
                            className="flex min-w-0 items-center gap-2"
                          >
                            <span className="hidden w-14 shrink-0 text-[10px] text-white/30 sm:block">
                              {option.value}
                            </span>
                            <input
                              type="text"
                              className="field min-w-0 flex-1"
                              value={option.label}
                              maxLength={120}
                              disabled={readOnly}
                              onChange={(event_) =>
                                updateOption(
                                  field.id,
                                  optionIndex,
                                  event_.target.value
                                )
                              }
                              placeholder={`選項 ${optionIndex + 1}`}
                            />
                            <button
                              type="button"
                              onClick={() =>
                                moveOption(field.id, optionIndex, -1)
                              }
                              disabled={readOnly || optionIndex === 0}
                              aria-label={`選項 ${optionIndex + 1} 上移`}
                              className="inline-flex h-11 w-11 flex-none items-center justify-center border border-[var(--line-fine)] text-white/55 transition hover:border-white/30 hover:text-white disabled:opacity-30"
                            >
                              <ArrowUp size={14} />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveOption(field.id, optionIndex, 1)}
                              disabled={
                                readOnly || optionIndex === options.length - 1
                              }
                              aria-label={`選項 ${optionIndex + 1} 下移`}
                              className="inline-flex h-11 w-11 flex-none items-center justify-center border border-[var(--line-fine)] text-white/55 transition hover:border-white/30 hover:text-white disabled:opacity-30"
                            >
                              <ArrowDown size={14} />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeOption(field.id, optionIndex)}
                              disabled={readOnly || options.length <= 1}
                              aria-label={`刪除選項 ${optionIndex + 1}`}
                              className="inline-flex h-11 w-11 flex-none items-center justify-center border border-red-500/30 text-red-300 transition hover:border-red-400/70 hover:bg-red-500/10 disabled:opacity-30"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        ))}
                      </div>
                      <p className="mt-2 break-words text-[10px] leading-relaxed text-white/35">
                        選項至少 1 個、最多 {HYROX_MAX_FIELD_OPTIONS} 個。左側英數代碼是存檔鍵值（歷史報名對照用），改了文字不會讓舊紀錄對不上。
                      </p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* ============ 分頁 3：文案與免責聲明 ============ */}
      {tab === "copy" && (
        <section
          role="tabpanel"
          id="panel-copy"
          aria-labelledby="tab-copy"
          className="min-w-0 space-y-4"
        >
          <div className="rounded-xl border border-[var(--line-fine)] bg-white/[0.03] p-4">
            <p className="break-words text-xs leading-relaxed text-white/60">
              每一欄都標了「對應前台哪一頁／哪一步」。留白會讓前台少一句話，但不會壞頁面（免責聲明全文除外：不可為空）。
            </p>
          </div>

          {/* 三步指示器 */}
          <div className="rounded-xl border border-[var(--line-fine)] bg-white/[0.03] p-4">
            <h3 className="text-sm font-black tracking-tight">三步指示器文字</h3>
            <p className="mt-1 break-words text-[11px] leading-relaxed text-white/45">
              對應前台：報名頁最上方的 1・2・3 步驟條，以及各步「下一步：…」按鈕上的字。
            </p>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              {config.copy.step_labels.map((label, index) => (
                <label key={`step-label-${index}`} className="min-w-0">
                  <span className="label">第 {index + 1} 步</span>
                  <input
                    type="text"
                    className="field"
                    value={label}
                    maxLength={20}
                    disabled={readOnly}
                    onChange={(event_) =>
                      updateStepLabel(index as 0 | 1 | 2, event_.target.value)
                    }
                    placeholder={
                      ["確認資料", "免責聲明", "付款"][index] ?? "步驟名稱"
                    }
                  />
                </label>
              ))}
            </div>
          </div>

          {COPY_GROUPS.map((group) => (
            <div
              key={group.key}
              className="rounded-xl border border-[var(--line-fine)] bg-white/[0.03] p-4"
            >
              <h3 className="text-sm font-black tracking-tight">{group.title}</h3>
              <p className="mt-1 break-words text-[11px] leading-relaxed text-white/45">
                {group.intro}
              </p>

              <div className="mt-3 space-y-3">
                {group.fields.map((spec) => {
                  const value = config.copy[spec.key];
                  return (
                    <div key={spec.key} className="min-w-0">
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                        <span className="label mb-0">{spec.label}</span>
                        {spec.restorable && (
                          <button
                            type="button"
                            onClick={() => {
                              updateCopyText(
                                "disclaimer_text",
                                buildDefaultRegistrationConfig().copy
                                  .disclaimer_text
                              );
                            }}
                            disabled={readOnly}
                            className="btn-base btn-ghost min-h-9 px-3 py-1.5 text-[11px]"
                          >
                            <RotateCcw size={12} /> 還原預設免責聲明
                          </button>
                        )}
                      </div>
                      <p className="mt-0.5 break-words text-[10px] leading-relaxed text-white/35">
                        對應前台：{spec.where}
                      </p>
                      {spec.multiline ? (
                        <textarea
                          className="field mt-1.5 resize-y"
                          rows={spec.rows ?? 3}
                          value={value}
                          maxLength={spec.maxLength}
                          disabled={readOnly}
                          onChange={(event_) =>
                            updateCopyText(spec.key, event_.target.value)
                          }
                        />
                      ) : (
                        <input
                          type="text"
                          className="field mt-1.5"
                          value={value}
                          maxLength={spec.maxLength}
                          disabled={readOnly}
                          onChange={(event_) =>
                            updateCopyText(spec.key, event_.target.value)
                          }
                        />
                      )}
                      <span className="mt-1 block text-[10px] text-white/35">
                        {cpLen(value)}/{spec.maxLength}
                      </span>
                    </div>
                  );
                })}
              </div>

              {/* Step 3 的收款資訊是場次設定，這裡唯讀帶出，避免站主以為漏了 */}
              {group.key === "step3" && (
                <div className="mt-3 border-t border-[var(--line-fine)] pt-3">
                  <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-white/45">
                    目前場次的收款資訊（唯讀）
                  </p>
                  <div className="mt-2 grid gap-2 text-[11px] leading-relaxed text-white/60 sm:grid-cols-3">
                    <div className="flex items-start gap-1.5">
                      <QrCode size={13} className="mt-0.5 flex-none text-white/40" />
                      <span className="min-w-0 break-words">
                        收款 QR：{event.paymentQrUrl ? "已上傳" : "尚未上傳"}
                      </span>
                    </div>
                    <div className="min-w-0 break-words">
                      收款電話：{event.paymentPhone || "未填"}
                    </div>
                    <div className="min-w-0 break-words">
                      付款說明：{event.paymentNote || "未填"}
                    </div>
                  </div>
                  <p className="mt-2 break-words text-[11px] leading-relaxed text-amber-200/80">
                    這三項在場次基本設定編輯（HYROX 場次列表 → 編輯場次），不在這頁。
                  </p>
                </div>
              )}
            </div>
          ))}
        </section>
      )}

      {/* ============ 分頁 4：即時預覽 ============ */}
      {tab === "preview" && (
        <section
          role="tabpanel"
          id="panel-preview"
          aria-labelledby="tab-preview"
          className="min-w-0 space-y-4"
        >
          <div className="rounded-xl border border-[var(--line-fine)] bg-white/[0.03] p-4">
            <p className="break-words text-xs leading-relaxed text-white/60">
              用目前編輯中的設定（尚未儲存也算）渲染會員端畫面。框內元件是唯讀的，不會送出任何請求。
            </p>
            <div className="mt-3 flex min-w-0 gap-1 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {(
                [
                  { step: 1, label: `Step 1 ${config.copy.step_labels[0]}` },
                  { step: 2, label: `Step 2 ${config.copy.step_labels[1]}` },
                  { step: 3, label: `Step 3 ${config.copy.step_labels[2]}` },
                  { step: 4, label: "成功頁" },
                ] as { step: PreviewStep; label: string }[]
              ).map((item) => (
                <button
                  key={item.step}
                  type="button"
                  onClick={() => setPreviewStep(item.step)}
                  className={`inline-flex min-h-11 shrink-0 items-center justify-center border px-3 text-xs font-semibold transition ${
                    previewStep === item.step
                      ? "border-vital/60 bg-vital/15 text-white"
                      : "border-[var(--line-fine)] bg-white/[0.02] text-white/65 hover:border-white/30 hover:text-white"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-[var(--line-fine)] bg-black/25 p-3 md:p-5">
            {previewStep === 1 && (
              <div className="min-w-0">
                <h3 className="break-words text-xl font-black tracking-tight md:text-2xl">
                  {config.copy.page_title || "（主標題留白）"}
                </h3>
                {config.copy.page_intro.trim() !== "" && (
                  <p className="mt-2 whitespace-pre-line break-words text-xs leading-relaxed text-white/60">
                    {config.copy.page_intro}
                  </p>
                )}

                <div className="mt-4 flex flex-wrap items-center gap-1.5 text-[10px] font-bold tracking-[0.08em] text-white/45">
                  {config.copy.step_labels.map((label, index) => (
                    <span
                      key={`preview-step-${index}`}
                      className={`inline-flex items-center gap-1 border px-2 py-1 ${
                        index === 0
                          ? "border-vital/50 bg-vital/10 text-vital-bright"
                          : "border-[var(--line-fine)] bg-white/[0.02]"
                      }`}
                    >
                      <span className="font-black">{index + 1}</span>
                      {label}
                    </span>
                  ))}
                </div>

                <section className="card-dark mt-3 p-4 md:p-6">
                  <h4 className="break-words text-base font-black tracking-tight">
                    {config.copy.step1_title || "（Step 1 標題留白）"}
                  </h4>
                  <p className="mt-1.5 whitespace-pre-line break-words text-xs leading-relaxed text-white/55">
                    {config.copy.step1_profile_hint}
                  </p>

                  <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    {["姓名", "性別", "電話", "Instagram 帳號（選填）"].map((label) => (
                      <div key={label} className="min-w-0">
                        <span className="label">{label}</span>
                        <input
                          type="text"
                          className="field"
                          disabled
                          placeholder="會員實名資料（唯讀示範）"
                          readOnly
                        />
                      </div>
                    ))}
                  </div>

                  {enabledTiers.length > 0 && (
                    <div className="mt-6 border-t border-[var(--line-fine)] pt-4">
                      <h5 className="break-words text-[11px] font-bold uppercase tracking-[0.22em] text-white/45">
                        {config.copy.pricing_section_title}
                      </h5>
                      <p className="mt-1.5 break-words text-xs leading-relaxed text-white/55">
                        {config.copy.pricing_section_hint}
                      </p>
                      <div className="mt-3 grid gap-2">
                        {enabledTiers.map((tier, index) => (
                          <div
                            key={tier.id}
                            className={`slab min-w-0 border p-3 ${
                              index === 0
                                ? "border-vital/60 bg-vital/10"
                                : "border-[var(--line-fine)] bg-white/[0.02]"
                            }`}
                          >
                            <div className="flex min-w-0 items-start gap-2.5">
                              <input
                                type="radio"
                                name="preview_tier"
                                checked={index === 0}
                                disabled
                                readOnly
                                className="mt-1 h-4 w-4 flex-none accent-[var(--color-vital)]"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="min-w-0 break-words text-sm font-bold text-white">
                                    {tier.label || "（未命名方案）"}
                                  </span>
                                  {tier.badge && (
                                    <span className="slab border border-vital/40 bg-vital/15 px-2 py-0.5 text-[10px] font-bold tracking-[0.08em] text-vital-bright">
                                      {tier.badge}
                                    </span>
                                  )}
                                </div>
                                {tier.description && (
                                  <p className="mt-1.5 whitespace-pre-line break-words text-xs leading-relaxed text-white/60">
                                    {tier.description}
                                  </p>
                                )}
                                <p className="stat-figure mt-2 break-words text-2xl font-black leading-none text-white">
                                  {Number.isFinite(tier.price_cents) &&
                                  tier.price_cents === 0
                                    ? "免費"
                                    : Number.isFinite(tier.price_cents)
                                      ? `MOP ${centsToInput(tier.price_cents)}`
                                      : "金額錯誤"}
                                </p>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {config.fields.length > 0 && (
                    <div className="mt-6 border-t border-[var(--line-fine)] pt-4">
                      <h5 className="break-words text-[11px] font-bold uppercase tracking-[0.22em] text-white/45">
                        {config.copy.questions_section_title}
                      </h5>
                      <div className="mt-3 space-y-4">
                        {config.fields.map((field) => (
                          <PreviewField key={field.id} field={field} />
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="mt-5 flex justify-end">
                    <button
                      type="button"
                      disabled
                      className="btn-base btn-vital min-h-11 w-full text-sm sm:w-auto"
                    >
                      下一步：{config.copy.step_labels[1]}
                    </button>
                  </div>
                </section>
              </div>
            )}

            {previewStep === 2 && (
              <section className="card-dark min-w-0 p-4 md:p-6">
                <h3 className="break-words text-lg font-black tracking-tight">
                  {config.copy.step2_title || "（Step 2 標題留白）"}
                </h3>
                <p className="mt-1.5 whitespace-pre-line break-words text-xs leading-relaxed text-white/55">
                  {config.copy.step2_subtitle}
                </p>

                <div className="mt-4 border border-[var(--line-fine)] bg-black/25 p-4 md:p-5">
                  <DisclaimerText customText={config.copy.disclaimer_text} />
                </div>

                <label className="mt-4 flex min-h-11 items-start gap-3 border border-[var(--line-fine)] bg-white/[0.03] px-4 py-3">
                  <input
                    type="checkbox"
                    disabled
                    readOnly
                    className="mt-0.5 h-4 w-4 flex-none accent-[var(--color-vital)]"
                  />
                  <span className="min-w-0 break-words text-sm leading-relaxed text-white/85">
                    {config.copy.disclaimer_agree_label}
                  </span>
                </label>
                <p className="mt-2 break-words text-xs text-white/55">
                  另外請參閱私隱政策。
                </p>

                <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-between">
                  <button
                    type="button"
                    disabled
                    className="btn-base btn-ghost min-h-11 w-full text-sm sm:w-auto"
                  >
                    上一步
                  </button>
                  <button
                    type="button"
                    disabled
                    className="btn-base btn-vital min-h-11 w-full text-sm sm:w-auto"
                  >
                    下一步：{config.copy.step_labels[2]}
                  </button>
                </div>
              </section>
            )}

            {previewStep === 3 && (
              <section className="card-dark min-w-0 p-4 md:p-6">
                <h3 className="break-words text-lg font-black tracking-tight">
                  {config.copy.step3_title || "（Step 3 標題留白）"}
                </h3>

                {/* 所選方案摘要卡（示例） */}
                <div className="mt-3 border border-[var(--line-fine)] bg-white/[0.03] p-3">
                  <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-white/40">
                    你選擇的方案
                  </p>
                  <div className="mt-1 flex min-w-0 flex-wrap items-baseline justify-between gap-2">
                    <span className="min-w-0 break-words text-sm font-bold text-white">
                      {sampleTier?.label || "（場次單一報名費）"}
                    </span>
                    <span className="stat-figure text-xl font-black text-white">
                      {sampleTierFee}
                    </span>
                  </div>
                  {sampleTier?.description && (
                    <p className="mt-1 whitespace-pre-line break-words text-[11px] leading-relaxed text-white/55">
                      {sampleTier.description}
                    </p>
                  )}
                </div>

                <div className="mt-4 border border-[var(--line-fine)] bg-black/25 p-4 text-center">
                  <QrCode size={28} className="mx-auto text-white/35" />
                  <p className="mt-2 break-words text-[11px] text-white/45">
                    {event.paymentQrUrl
                      ? "收款 QR 已上傳（預覽不載入圖片）"
                      : "場次尚未上傳收款 QR"}
                  </p>
                </div>

                <p className="mt-3 whitespace-pre-line break-words text-sm leading-relaxed text-white/75">
                  {config.copy.step3_payment_guide}
                </p>
                <p className="mt-2 break-words text-[11px] leading-relaxed text-white/45">
                  收款電話：{event.paymentPhone || "未填"}
                  {event.paymentNote ? ` ・${event.paymentNote}` : ""}
                </p>

                <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-between">
                  <button
                    type="button"
                    disabled
                    className="btn-base btn-ghost min-h-11 w-full text-sm sm:w-auto"
                  >
                    上一步
                  </button>
                  <button
                    type="button"
                    disabled
                    className="btn-base btn-vital min-h-11 w-full text-sm sm:w-auto"
                  >
                    提交報名
                  </button>
                </div>
              </section>
            )}

            {previewStep === 4 && (
              <section className="card-dark min-w-0 p-4 md:p-6">
                <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-emerald-300">
                  <CheckCircle2 size={14} /> 提交成功
                </div>
                <h3 className="mt-3 break-words text-lg font-black tracking-tight">
                  {config.copy.success_title || "（成功頁標題留白）"}
                </h3>
                <p className="mt-2 whitespace-pre-line break-words text-sm leading-relaxed text-white/70">
                  {config.copy.success_message}
                </p>
                <div className="mt-5 flex flex-col gap-2 sm:flex-row">
                  <button
                    type="button"
                    disabled
                    className="btn-base btn-vital min-h-11 w-full text-sm sm:w-auto"
                  >
                    查看我的報名
                  </button>
                  <button
                    type="button"
                    disabled
                    className="btn-base btn-ghost min-h-11 w-full text-sm sm:w-auto"
                  >
                    返回場次
                  </button>
                </div>
              </section>
            )}
          </div>
        </section>
      )}

      {/* ============ 二次確認 ============ */}
      {pending && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/65 p-3 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-title"
        >
          <div className="card-dark w-full max-w-md p-5">
            <div className="flex items-start justify-between gap-3">
              <h3
                id="confirm-title"
                className="min-w-0 break-words text-base font-black tracking-tight"
              >
                {pending.title}
              </h3>
              <button
                type="button"
                onClick={() => setPending(null)}
                aria-label="關閉"
                className="inline-flex h-11 w-11 flex-none items-center justify-center text-white/50 transition hover:text-white"
              >
                <X size={16} />
              </button>
            </div>
            <p className="mt-2 break-words text-xs leading-relaxed text-white/65">
              {pending.body}
            </p>
            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => setPending(null)}
                className="btn-base btn-ghost min-h-11 w-full text-sm sm:w-auto"
              >
                取消
              </button>
              <button
                type="button"
                onClick={pending.onConfirm}
                className="btn-base btn-vital min-h-11 w-full text-sm sm:w-auto"
              >
                {pending.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* =============================================================
 * 預覽：單一題目（6 種題型，全部唯讀）
 * ============================================================= */

function PreviewField({ field }: { field: HyroxFormField }) {
  const title = (
    <>
      {field.label || "（題目標題留白）"}
      {field.required ? (
        <span className="ml-1 text-vital-bright" aria-hidden="true">
          ＊
        </span>
      ) : (
        <span className="ml-2 text-[11px] font-normal tracking-normal text-white/40">
          選填
        </span>
      )}
    </>
  );

  const description = field.description ? (
    <p className="mt-1 break-words text-xs leading-relaxed text-white/50">
      {field.description}
    </p>
  ) : null;

  if (field.type === "radio") {
    return (
      <fieldset className="min-w-0">
        <legend className="label">{title}</legend>
        {description}
        <div className="mt-1.5 grid gap-2 sm:grid-cols-2">
          {(field.options ?? []).map((option) => (
            <label
              key={option.value}
              className="flex min-h-11 cursor-default items-center gap-2.5 border border-[var(--line-fine)] bg-white/[0.02] px-3 py-2 text-sm text-white/75"
            >
              <input
                type="radio"
                disabled
                readOnly
                className="h-4 w-4 flex-none accent-[var(--color-vital)]"
              />
              <span className="min-w-0 break-words">
                {option.label || "（選項文字留白）"}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
    );
  }

  if (field.type === "checkbox") {
    return (
      <fieldset className="min-w-0">
        <legend className="label">{title}</legend>
        {description}
        <div className="mt-1.5 grid gap-2 sm:grid-cols-2">
          {(field.options ?? []).map((option) => (
            <label
              key={option.value}
              className="flex min-h-11 cursor-default items-center gap-2.5 border border-[var(--line-fine)] bg-white/[0.02] px-3 py-2 text-sm text-white/75"
            >
              <input
                type="checkbox"
                disabled
                readOnly
                className="h-4 w-4 flex-none accent-[var(--color-vital)]"
              />
              <span className="min-w-0 break-words">
                {option.label || "（選項文字留白）"}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
    );
  }

  if (field.type === "select") {
    return (
      <div className="min-w-0">
        <span className="label">{title}</span>
        {description}
        <select className="field mt-1.5" disabled>
          <option>請選擇…</option>
          {(field.options ?? []).map((option) => (
            <option key={option.value}>
              {option.label || "（選項文字留白）"}
            </option>
          ))}
        </select>
      </div>
    );
  }

  return (
    <div className="min-w-0">
      <span className="label">{title}</span>
      {description}
      {field.type === "long_text" ? (
        <textarea
          className="field mt-1.5 min-h-24"
          rows={3}
          disabled
          readOnly
          placeholder={field.placeholder ?? ""}
        />
      ) : (
        <input
          type={field.type === "number" ? "number" : "text"}
          className="field mt-1.5"
          disabled
          readOnly
          placeholder={field.placeholder ?? ""}
        />
      )}
    </div>
  );
}
