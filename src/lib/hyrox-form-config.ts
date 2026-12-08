/**
 * src/lib/hyrox-form-config.ts — 戶外 HYROX 報名表單設定：共用型別＋純函式
 *
 * Owner：白客（backend-engineer），Wave 2（2026-12-08）。
 *
 * 【本檔定位】
 * 後台編輯器（Wave 4）、前台報名精靈（Wave 4）、寫入與驗證 API（Wave 3）
 * 共用同一份設定結構與驗證邏輯。**純 TypeScript、零 server-only import**，
 * 前後端都能直接 import；不得在此放 React／supabase／next 依賴。
 *
 * 【單一來源】
 * 免責聲明全文、費用格式化、現行三題的選項與文案一律重用既有常數：
 *   · DISCLAIMER_TEXT / HYROX_GROUP_OPTIONS / feeLabel ← @/components/hyrox/shared.ts
 *     （該檔本來就沒有 JSX、沒有 "use client"，server / client 兩邊都能用）
 * 不在本檔複製第二份文案——否則站主改一次要改兩處，必然走樣。
 *
 * 【相容性原則】
 * DB 的 events.registration_config 可能為 null 或缺欄位（舊場次、或站主尚未貼
 * migration-20261208-hyrox-form-builder.sql）。resolveRegistrationConfig() 必須
 * 把任何形狀安全合併成完整結構，讓舊場次零故障。
 */

import {
  DISCLAIMER_TEXT,
  HYROX_GROUP_OPTIONS,
  feeLabel,
} from "@/components/hyrox/shared";

/* =============================================================
 * 1) 型別定義（與 plan §3.3 一致）
 * ============================================================= */

export type HyroxFormFieldType =
  | "radio" // 單選題（類似 Google Form 選擇題）
  | "checkbox" // 多選題（核取方塊）
  | "select" // 下拉選單
  | "short_text" // 單行簡答
  | "long_text" // 多行詳答
  | "number"; // 數字輸入

/** 所有合法題型（驗證與後台題型選單共用） */
export const HYROX_FORM_FIELD_TYPES: readonly HyroxFormFieldType[] = [
  "radio",
  "checkbox",
  "select",
  "short_text",
  "long_text",
  "number",
];

export interface HyroxPricingOption {
  /** 穩定識別碼（如 "tier_50" / "tier_honey" / nanoid），不隨改文字變動 */
  id: string;
  /** 方案名稱（手動輸入，1–80 字，例如「聖誕全套組」） */
  label: string;
  /** 費用（整數分；0 = 免費，6000 = MOP 60，8000 = MOP 80） */
  price_cents: number;
  /** 方案包含內容說明（手動輸入，0–300 字） */
  description: string;
  /** 選填徽章標籤（0–20 字，如「聖誕限定」、「推薦」） */
  badge?: string | null;
  /** 是否啟用（false = 隱藏但保留歷史紀錄對照） */
  enabled: boolean;
}

export interface HyroxFormFieldOption {
  /** 選項值／穩定鍵值 */
  value: string;
  /** 顯示給會員看的文字（例如「A組（配速 4:00-4:30/km）」） */
  label: string;
}

export interface HyroxFormField {
  /** 穩定欄位 ID（舊三題沿用 "group_pref" | "weekly_freq" | "longest_run"） */
  id: string;
  type: HyroxFormFieldType;
  /** 題目標題（1–120 字） */
  label: string;
  /** 題目補充說明（選填，0–300 字） */
  description?: string | null;
  /** 輸入提示文字（short_text / long_text / number 用，0–120 字） */
  placeholder?: string | null;
  /** 是否必填 */
  required: boolean;
  /** 僅 radio / checkbox / select 使用（至少 1 個選項，最多 30 個） */
  options?: HyroxFormFieldOption[];
}

export interface HyroxRegistrationCopy {
  /** 報名頁主標題（預設「報名 MSW 戶外 HYROX」） */
  page_title: string;
  /** 報名頁頂部活動介紹／公告（支援多行，選填） */
  page_intro: string;
  /** 三步驟指示器文字（預設 ["確認資料", "免責聲明", "付款"]） */
  step_labels: [string, string, string];
  /** Step 1 區塊標題與實名資料說明 */
  step1_title: string;
  step1_profile_hint: string;
  /** 收費方案區塊標題與提示（有設定多方案時顯示） */
  pricing_section_title: string;
  pricing_section_hint: string;
  /** 自訂問卷區塊標題 */
  questions_section_title: string;
  /** Step 2 標題、副標、完整免責聲明全文、同意勾選框文案 */
  step2_title: string;
  step2_subtitle: string;
  disclaimer_text: string;
  disclaimer_agree_label: string;
  /** Step 3 標題、掃碼付款指引 */
  step3_title: string;
  step3_payment_guide: string;
  /** 提交成功頁標題與說明 */
  success_title: string;
  success_message: string;
}

export interface HyroxRegistrationConfig {
  version: 1;
  copy: HyroxRegistrationCopy;
  /** 空陣列 = 沿用場次單一 fee_cents；有 ≥1 個啟用方案 = 強制單選（N 選一） */
  pricing_options: HyroxPricingOption[];
  /** Google Form 風格自訂題目清單（可 0–30 題，自由增刪改排） */
  fields: HyroxFormField[];
}

/** 存入 event_registrations.custom_answers 的每一題快照 */
export interface HyroxStoredAnswerEntry {
  label: string;
  type: HyroxFormFieldType;
  value: string | string[];
}
export type HyroxStoredAnswersMap = Record<string, HyroxStoredAnswerEntry>;

/* =============================================================
 * 2) 上限常數（驗證與後台 UI 共用）
 * ============================================================= */

export const HYROX_MAX_FIELDS = 30;
export const HYROX_MAX_FIELD_OPTIONS = 30;
export const HYROX_MAX_PRICING_OPTIONS = 20;
/** 金額上限（分）= MOP 10,000 */
export const HYROX_MAX_PRICE_CENTS = 1_000_000;

/** ID 格式：英數、底線、連字號，1–80 字（舊三題 group_pref 等完全符合） */
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

/** 非選項題型（文字／數字）的回答長度上限 */
const TEXT_ANSWER_MAX: Record<"short_text" | "long_text" | "number", number> = {
  short_text: 200,
  long_text: 2000,
  number: 40,
};

/** 數字題格式（允許負數與小數，例如 -1.5；「約 10 公里」這類自由文字會被擋） */
const NUMBER_RE = /^[+-]?\d+(?:\.\d+)?$/;

/* =============================================================
 * 3) 預設設定（必須與現行系統行為等價）
 * ============================================================= */

/** 現行免責聲明全文＝DISCLAIMER_INTRO ＋ DISCLAIMER_CLAUSES（shared.ts 已 join 好） */
function defaultCopy(): HyroxRegistrationCopy {
  return {
    page_title: "報名 MSW 戶外 HYROX", // /hyrox/register 的 h1
    page_intro: "",
    step_labels: ["確認資料", "免責聲明", "付款"], // StepIndicator 的 STEP_LABELS
    step1_title: "確認你的資料",
    step1_profile_hint:
      "這些資料會用於活動報名與保險登記。電話與顯示名稱之後可在「我的帳戶 → 個人資料」修改。",
    pricing_section_title: "收費方案",
    pricing_section_hint:
      "不同方案包含的內容不同，請選擇一項；付款頁會自動顯示對應金額。",
    questions_section_title: "報名問題（只用於本次活動分組）",
    step2_title: "免責聲明",
    step2_subtitle: "請完整讀一次。同意後才可進入付款步驟。",
    disclaimer_text: DISCLAIMER_TEXT,
    disclaimer_agree_label: "我已閱讀並同意上述免責聲明",
    step3_title: "付款",
    step3_payment_guide: "開啟「MPay」App 掃瞄上方 QR Code 轉賬",
    success_title: "報名已提交，等待確認付款",
    success_message:
      "管理員會在核對轉帳截圖後更新狀態。活動日前提早 10 分鐘到場報到。",
  };
}

/** 現行報名三題（逐字照抄 RegisterWizard.tsx：group_pref / weekly_freq / longest_run） */
function defaultFields(): HyroxFormField[] {
  return [
    {
      id: "group_pref",
      type: "radio",
      label: "希望參與的組別？",
      required: true,
      options: HYROX_GROUP_OPTIONS.map((g) => ({
        value: g.value,
        label: g.label,
      })),
    },
    {
      id: "weekly_freq",
      type: "short_text",
      label: "請問您目前每週運動次數？（必填）",
      placeholder: "例如 3 次",
      required: true,
    },
    {
      id: "longest_run",
      type: "short_text",
      label: "曾跑過最長的跑步距離？（必填）",
      placeholder: "例如 10 公里",
      required: true,
    },
  ];
}

/** 完全等價於現行系統的預設設定（含現行文案、現行免責聲明全文、現行三題、空 pricing_options） */
export function buildDefaultRegistrationConfig(
  eventFeeCents?: number
): HyroxRegistrationConfig {
  // 現行系統是「單一 fee_cents」——預設不建任何方案，改由 formatEventFeeSummary 顯示單價
  void eventFeeCents;
  return {
    version: 1,
    copy: defaultCopy(),
    pricing_options: [],
    fields: defaultFields(),
  };
}

/* =============================================================
 * 4) 安全解析（DB 讀出的 null／部分物件 → 完整結構）
 * ============================================================= */

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** 只接受字串；其他型別回退 default（空白字串視為管理員刻意清空，保留） */
function str(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

/** 可為 null 的字串：非字串一律當 null */
function nullableStr(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * 逐欄合併 copy。缺欄或型別不對 → 用預設，不 throw。
 * 注意空字串**保留**（page_intro 預設就是空字串；管理員清空也應該生效）。
 */
function resolveCopy(raw: unknown): HyroxRegistrationCopy {
  const d = defaultCopy();
  const r = asRecord(raw);
  if (!r) return d;

  const labels = r.step_labels;
  const stepLabels: [string, string, string] =
    Array.isArray(labels) &&
    labels.length === 3 &&
    labels.every((x) => typeof x === "string")
      ? [labels[0] as string, labels[1] as string, labels[2] as string]
      : d.step_labels;

  return {
    page_title: str(r.page_title, d.page_title),
    page_intro: str(r.page_intro, d.page_intro),
    step_labels: stepLabels,
    step1_title: str(r.step1_title, d.step1_title),
    step1_profile_hint: str(r.step1_profile_hint, d.step1_profile_hint),
    pricing_section_title: str(r.pricing_section_title, d.pricing_section_title),
    pricing_section_hint: str(r.pricing_section_hint, d.pricing_section_hint),
    questions_section_title: str(
      r.questions_section_title,
      d.questions_section_title
    ),
    step2_title: str(r.step2_title, d.step2_title),
    step2_subtitle: str(r.step2_subtitle, d.step2_subtitle),
    disclaimer_text: str(r.disclaimer_text, d.disclaimer_text),
    disclaimer_agree_label: str(
      r.disclaimer_agree_label,
      d.disclaimer_agree_label
    ),
    step3_title: str(r.step3_title, d.step3_title),
    step3_payment_guide: str(r.step3_payment_guide, d.step3_payment_guide),
    success_title: str(r.success_title, d.success_title),
    success_message: str(r.success_message, d.success_message),
  };
}

/**
 * 單一方案的寬鬆正規化。
 * 刻意「不改錯、只補形狀」：非法值（NaN 金額、空 ID）保留給 validateRegistrationConfig 回報，
 * 讓管理員看到錯誤，而不是被靜默修正。
 */
function normalizePricingOption(raw: unknown): HyroxPricingOption | null {
  const r = asRecord(raw);
  if (!r) return null;
  return {
    id: typeof r.id === "string" ? r.id : "",
    label: typeof r.label === "string" ? r.label : "",
    price_cents:
      typeof r.price_cents === "number" ? r.price_cents : Number.NaN,
    description: typeof r.description === "string" ? r.description : "",
    badge: nullableStr(r.badge),
    // 未指定時視為啟用（後台新增方案預設就要生效）
    enabled: r.enabled !== false,
  };
}

/** 單一選項的寬鬆正規化 */
function normalizeFieldOption(raw: unknown): HyroxFormFieldOption | null {
  const r = asRecord(raw);
  if (!r) return null;
  return {
    value: typeof r.value === "string" ? r.value : "",
    label: typeof r.label === "string" ? r.label : "",
  };
}

/**
 * 單一題目的寬鬆正規化。
 * 題型若不是字串 → 用 "short_text"；若是字串但不在合法清單（例如打錯），
 * 原樣 cast 讓 validateRegistrationConfig 回報「題型不合法」。
 */
function normalizeField(raw: unknown): HyroxFormField | null {
  const r = asRecord(raw);
  if (!r) return null;

  const type =
    typeof r.type === "string"
      ? (r.type as HyroxFormFieldType)
      : ("short_text" as HyroxFormFieldType);

  const options = Array.isArray(r.options)
    ? (r.options
        .map(normalizeFieldOption)
        .filter((o): o is HyroxFormFieldOption => o !== null))
    : [];

  return {
    id: typeof r.id === "string" ? r.id : "",
    type,
    label: typeof r.label === "string" ? r.label : "",
    description: nullableStr(r.description),
    placeholder: nullableStr(r.placeholder),
    required: r.required === true,
    options,
  };
}

/**
 * 把 DB 讀出的 registration_config（可能 null／缺欄／部分物件）安全合併預設值。
 *
 * 規則：
 *   · null／非物件 → 全部用預設。
 *   · copy 逐欄合併（缺 → 預設；空字串保留）。
 *   · pricing_options 不是陣列 → 用預設 []；是陣列（含空陣列）→ 原樣正規化。
 *   · fields 不是陣列 → 用預設三題；是陣列（含空陣列）→ 原樣正規化
 *     （後台刻意刪光所有題目時必須真的 0 題）。
 */
export function resolveRegistrationConfig(
  raw: unknown,
  eventFeeCents?: number
): HyroxRegistrationConfig {
  const defaults = buildDefaultRegistrationConfig(eventFeeCents);
  const r = asRecord(raw);
  if (!r) return defaults;

  const pricingRaw = r.pricing_options;
  const pricing_options = Array.isArray(pricingRaw)
    ? pricingRaw
        .map(normalizePricingOption)
        .filter((o): o is HyroxPricingOption => o !== null)
    : defaults.pricing_options;

  const fieldsRaw = r.fields;
  const fields = Array.isArray(fieldsRaw)
    ? fieldsRaw.map(normalizeField).filter((f): f is HyroxFormField => f !== null)
    : defaults.fields;

  return {
    version: 1,
    copy: resolveCopy(r.copy),
    pricing_options,
    fields,
  };
}

/* =============================================================
 * 5) 費用摘要（單價 or 區間）
 * ============================================================= */

/** 分 → 澳門元數字字串（整數不帶小數，非整數保留兩位） */
function mopNumber(cents: number): string {
  const mop = cents / 100;
  return Number.isInteger(mop) ? String(mop) : mop.toFixed(2);
}

/**
 * 場次費用摘要。
 *   · 沒有啟用方案 → 沿用 feeLabel(feeCents)（如「澳門幣 50 元」／「免費」）。
 *   · 有啟用方案 → 顯示區間，如「澳門幣 50 – 80 元」；全同價顯示單價。
 *
 * config 參數刻意收 unknown：呼叫端常直接把 DB 的 jsonb 丟進來。
 */
export function formatEventFeeSummary(
  feeCents: number | null | undefined,
  config: unknown
): string {
  const enabled = resolveRegistrationConfig(config, feeCents ?? undefined)
    .pricing_options.filter((o) => o.enabled && Number.isFinite(o.price_cents))
    .map((o) => Math.trunc(o.price_cents))
    .sort((a, b) => a - b);

  if (enabled.length === 0) return feeLabel(feeCents);

  const min = enabled[0];
  const max = enabled[enabled.length - 1];
  if (min === max) return feeLabel(min);
  return `澳門幣 ${mopNumber(min)} – ${mopNumber(max)} 元`;
}

/* =============================================================
 * 6) 設定驗證（後台儲存前）
 * ============================================================= */

export type HyroxConfigValidationResult =
  | { ok: true; config: HyroxRegistrationConfig }
  | { ok: false; errors: string[] };

/** 以 code point 計長（中文／emoji 不會被算成 2 個字） */
function cpLength(value: string): number {
  return Array.from(value).length;
}

/** 驗證單一方案；errors 直接 push 到共用陣列 */
function validatePricingOption(
  option: HyroxPricingOption,
  index: number,
  seenIds: Set<string>,
  errors: string[]
): void {
  const at = `方案 ${index + 1}`;

  if (!ID_RE.test(option.id)) {
    errors.push(`${at}：方案 ID「${option.id}」格式不合法（限英數、底線、連字號，1–80 字）。`);
  } else if (seenIds.has(option.id)) {
    errors.push(`${at}：方案 ID「${option.id}」重複。`);
  } else {
    seenIds.add(option.id);
  }

  const labelLen = cpLength(option.label);
  if (labelLen < 1 || labelLen > 80) {
    errors.push(`${at}：方案名稱需 1–80 字（目前 ${labelLen} 字）。`);
  }

  if (
    !Number.isInteger(option.price_cents) ||
    option.price_cents < 0 ||
    option.price_cents > HYROX_MAX_PRICE_CENTS
  ) {
    errors.push(
      `${at}：金額必須是 0–${HYROX_MAX_PRICE_CENTS} 的整數分（目前 ${String(option.price_cents)}）。`
    );
  }

  if (cpLength(option.description) > 300) {
    errors.push(`${at}：內容說明最多 300 字。`);
  }

  if (option.badge != null && cpLength(option.badge) > 20) {
    errors.push(`${at}：徽章最多 20 字。`);
  }
}

/** 驗證單一題目（含選項白名單結構） */
function validateField(
  field: HyroxFormField,
  index: number,
  seenIds: Set<string>,
  errors: string[]
): void {
  const at = `第 ${index + 1} 題`;

  if (!ID_RE.test(field.id)) {
    errors.push(`${at}：題目 ID「${field.id}」格式不合法（限英數、底線、連字號，1–80 字）。`);
  } else if (seenIds.has(field.id)) {
    errors.push(`${at}：題目 ID「${field.id}」重複。`);
  } else {
    seenIds.add(field.id);
  }

  if (!HYROX_FORM_FIELD_TYPES.includes(field.type)) {
    errors.push(`${at}：題型「${String(field.type)}」不合法。`);
  }

  const labelLen = cpLength(field.label);
  if (labelLen < 1 || labelLen > 120) {
    errors.push(`${at}：題目標題需 1–120 字（目前 ${labelLen} 字）。`);
  }

  if (field.description != null && cpLength(field.description) > 300) {
    errors.push(`${at}：補充說明最多 300 字。`);
  }

  if (field.placeholder != null && cpLength(field.placeholder) > 120) {
    errors.push(`${at}：輸入提示最多 120 字。`);
  }

  const needsOptions =
    field.type === "radio" || field.type === "checkbox" || field.type === "select";
  if (!needsOptions) return;

  const options = field.options ?? [];
  if (options.length < 1) {
    errors.push(`${at}：${field.type} 題型至少要 1 個選項。`);
    return;
  }
  if (options.length > HYROX_MAX_FIELD_OPTIONS) {
    errors.push(`${at}：選項最多 ${HYROX_MAX_FIELD_OPTIONS} 個。`);
  }

  const seenValues = new Set<string>();
  options.forEach((option, optionIndex) => {
    const valueLen = cpLength(option.value);
    const optionLabelLen = cpLength(option.label);
    if (valueLen < 1 || valueLen > 80) {
      errors.push(`${at} 選項 ${optionIndex + 1}：選項值需 1–80 字。`);
    }
    if (seenValues.has(option.value)) {
      errors.push(`${at} 選項 ${optionIndex + 1}：選項值「${option.value}」重複。`);
    } else {
      seenValues.add(option.value);
    }
    if (optionLabelLen < 1 || optionLabelLen > 120) {
      errors.push(`${at} 選項 ${optionIndex + 1}：選項文字需 1–120 字。`);
    }
  });
}

/**
 * 後台儲存前驗證。
 *
 * 回傳 `{ ok: true, config }` 時附上已正規化的完整設定（呼叫端可直接寫 DB）；
 * `{ ok: false, errors }` 時 errors 為可讀中文，逐條列出所有問題（不短路，
 * 讓管理員一次改完）。
 *
 * raw 可為 null／undefined（= 還原成系統預設），視為合法。
 */
export function validateRegistrationConfig(raw: unknown): HyroxConfigValidationResult {
  // null / 非物件 → 等於「還原預設」，直接合法
  if (raw == null || !asRecord(raw)) {
    return { ok: true, config: buildDefaultRegistrationConfig() };
  }

  const config = resolveRegistrationConfig(raw);
  const errors: string[] = [];

  if (config.fields.length > HYROX_MAX_FIELDS) {
    errors.push(`題目最多 ${HYROX_MAX_FIELDS} 題（目前 ${config.fields.length} 題）。`);
  }
  if (config.pricing_options.length > HYROX_MAX_PRICING_OPTIONS) {
    errors.push(
      `收費方案最多 ${HYROX_MAX_PRICING_OPTIONS} 個（目前 ${config.pricing_options.length} 個）。`
    );
  }

  const tierIds = new Set<string>();
  config.pricing_options.forEach((option, index) =>
    validatePricingOption(option, index, tierIds, errors)
  );

  const fieldIds = new Set<string>();
  config.fields.forEach((field, index) =>
    validateField(field, index, fieldIds, errors)
  );

  if (!Array.isArray(config.copy.step_labels) || config.copy.step_labels.length !== 3) {
    errors.push("三步驟名稱必須剛好 3 個。");
  }
  if (cpLength(config.copy.disclaimer_text) < 1) {
    errors.push("免責聲明全文不可為空。");
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, config };
}

/* =============================================================
 * 7) 送件驗證與正規化（前台與 POST /api/hyrox/register 共用）
 * ============================================================= */

export type HyroxSubmissionInput = {
  selected_tier_id?: unknown;
  answers?: unknown;
};

export type HyroxSubmissionResult =
  | {
      ok: true;
      /** 標準化答案快照（只含 config.fields 有定義、且有填值的題目） */
      answers: HyroxStoredAnswersMap;
      /** 伺服器端判定的方案（無方案場次為 null） */
      selected_tier_id: string | null;
      /** 方案名稱快照「名稱（澳門幣 XX 元）」；無方案場次為 null */
      selected_tier_label: string | null;
      /**
       * 伺服器端判定的應付金額（分）。
       * null = 該場次沒有啟用方案，呼叫端應沿用 events.fee_cents。
       */
      amount_cents: number | null;
    }
  | { ok: false; fields: Record<string, string> };

/**
 * 逐題檢核必填、選項白名單、數字格式、字數上限，並回傳標準化答案與伺服器判定金額。
 *
 * 安全要點：
 *   · 金額**只從 config.pricing_options 取**，input 裡送來的任何金額一律忽略。
 *   · 未知題目 id 一律忽略（不讓前端塞任意 key 進 custom_answers）。
 */
export function validateAndNormalizeSubmission(
  config: HyroxRegistrationConfig,
  input: HyroxSubmissionInput
): HyroxSubmissionResult {
  const fields: Record<string, string> = {};
  const answers: HyroxStoredAnswersMap = {};

  const rawAnswers = asRecord(input.answers) ?? {};

  /* ---- 收費方案（伺服器端決定金額） ---- */
  const enabledTiers = config.pricing_options.filter((o) => o.enabled);
  let selectedTierId: string | null = null;
  let selectedTierLabel: string | null = null;
  let amountCents: number | null = null;

  if (enabledTiers.length > 0) {
    const rawTier =
      typeof input.selected_tier_id === "string" ? input.selected_tier_id.trim() : "";
    if (!rawTier) {
      fields.selected_tier_id = "請選擇收費方案。";
    } else {
      const tier = enabledTiers.find((o) => o.id === rawTier);
      if (!tier) {
        fields.selected_tier_id = "所選方案不存在或已停用，請重新選擇。";
      } else {
        selectedTierId = tier.id;
        selectedTierLabel = `${tier.label}（${feeLabel(tier.price_cents)}）`;
        amountCents = Math.trunc(tier.price_cents);
      }
    }
  }

  /* ---- 逐題 ---- */
  for (const field of config.fields) {
    const raw = rawAnswers[field.id];
    const key = field.id;

    switch (field.type) {
      case "radio":
      case "select": {
        if (raw == null || (typeof raw === "string" && raw.trim() === "")) {
          if (field.required) fields[key] = `請填寫「${field.label}」。`;
          break;
        }
        if (typeof raw !== "string") {
          fields[key] = `「${field.label}」格式錯誤。`;
          break;
        }
        const value = raw.trim();
        const allowed = (field.options ?? []).some((o) => o.value === value);
        if (!allowed) {
          fields[key] = `「${field.label}」的選項不在允許範圍內。`;
          break;
        }
        answers[key] = { label: field.label, type: field.type, value };
        break;
      }

      case "checkbox": {
        if (raw == null) {
          if (field.required) fields[key] = `請填寫「${field.label}」。`;
          break;
        }
        if (!Array.isArray(raw) || raw.some((v) => typeof v !== "string")) {
          fields[key] = `「${field.label}」格式錯誤。`;
          break;
        }
        const values = Array.from(new Set((raw as string[]).map((v) => v.trim()))).filter(
          (v) => v !== ""
        );
        if (field.required && values.length === 0) {
          fields[key] = `請填寫「${field.label}」。`;
          break;
        }
        if (values.length === 0) break;
        const optionValues = new Set((field.options ?? []).map((o) => o.value));
        if (values.some((v) => !optionValues.has(v))) {
          fields[key] = `「${field.label}」的選項不在允許範圍內。`;
          break;
        }
        answers[key] = { label: field.label, type: field.type, value: values };
        break;
      }

      case "short_text":
      case "long_text":
      case "number": {
        if (raw == null || (typeof raw === "string" && raw.trim() === "")) {
          if (field.required) fields[key] = `請填寫「${field.label}」。`;
          break;
        }
        if (typeof raw !== "string" && typeof raw !== "number") {
          fields[key] = `「${field.label}」格式錯誤。`;
          break;
        }
        const trimmed = String(raw).trim();
        if (trimmed === "") {
          if (field.required) fields[key] = `請填寫「${field.label}」。`;
          break;
        }
        if (field.type === "number" && !NUMBER_RE.test(trimmed)) {
          fields[key] = `「${field.label}」請填寫數字。`;
          break;
        }
        const max = TEXT_ANSWER_MAX[field.type];
        if (cpLength(trimmed) > max) {
          fields[key] = `「${field.label}」最多 ${max} 個字。`;
          break;
        }
        answers[key] = { label: field.label, type: field.type, value: trimmed };
        break;
      }
    }
  }

  if (Object.keys(fields).length > 0) return { ok: false, fields };
  return {
    ok: true,
    answers,
    selected_tier_id: selectedTierId,
    selected_tier_label: selectedTierLabel,
    amount_cents: amountCents,
  };
}
