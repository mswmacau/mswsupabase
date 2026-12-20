"use client";

import { registrationRef } from "@/lib/ref-code";

/**
 * src/components/hyrox/RegisterWizard.tsx — 三步報名流程（client）
 *
 * Step 1 確認資料（姓名／性別／電話／Instagram 選填）＋ 收費方案單選 ＋ 動態問卷
 *        （2026-12-17 站主：取消「身份證後四位」必填，改收 Instagram 帳號（選填））
 * Step 2 免責聲明（條款全文 ＋ 必勾）
 * Step 3 方案摘要 ＋ 付款（付費→掃碼／上傳截圖；免費→直接確認）→ 提交
 *
 * 設計決定：
 *  - 三步的狀態都放在本元件，切步驟不重設（回到上一步資料還在）
 *  - 姓名／性別／電話若原本有缺，Step 1 標紅提示並擋下一步；Instagram 選填，
 *    只有填了格式不對才標紅；全部會隨報名一併送出，
 *    由 POST /api/hyrox/register 寫回會員檔（前端不另呼叫 profile API）
 *  - 收費方案與題目全部由 event.registration_config 驅動（後台可改）；
 *    **金額一律由伺服器依 selected_tier_id 決定**，前端只送 selected_tier_id 與
 *    answers，payload 內沒有任何金額欄位（避免前端改價）
 *  - 前端驗證直接呼叫 src/lib/hyrox-form-config.ts 的 validateAndNormalizeSubmission，
 *    與 POST /api/hyrox/register 同一份規則（必填／選項白名單／字數上限），
 *    不在前端另寫一套，避免「前端放行、後端退回」
 *  - 所選方案 price_cents === 0 → 隱藏 QR 與截圖上傳，按鈕改「確認免費報名」，
 *    送出時不帶 proof_path
 *  - 錯誤一律顯示可讀中文＋可行動連結（依契約 code 分流），不靜默失敗
 */

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Send,
  Smartphone,
} from "lucide-react";
import type { Gender, PaymentStatus } from "@/lib/types";
// 驗證規則與後端共用同一份（src/lib/profile-fields.ts），避免前端放行、後端退回
import {
  FULL_NAME_MAX,
  normalizeInstagram,
  normalizePhone,
} from "@/lib/profile-fields";
import {
  validateAndNormalizeSubmission,
  type HyroxFormField,
  type HyroxPricingOption,
  type HyroxRegistrationConfig,
} from "@/lib/hyrox-form-config";
import { StepIndicator } from "./StepIndicator";
import { UPLOAD_LIMIT_HINT } from "@/lib/upload";
import { DisclaimerText } from "./DisclaimerText";
import { ProofUploader } from "./ProofUploader";
import { postHyrox, type RegisterResponse } from "./api";
import { fireConfettiFrom } from "@/components/fx/confetti";

type Step = 1 | 2 | 3;

/** 單題答案：單選／文字／數字存字串，多選存陣列 */
type AnswerMap = Record<string, string | string[]>;

export interface RegisterWizardProps {
  event: {
    id: string;
    title: string;
    event_date: string | null;
    start_time: string | null;
    location: string | null;
    fee_cents: number | null;
    payment_phone: string | null;
    payment_note: string | null;
  };
  /** 場次報名設定（resolveRegistrationConfig 正規化後的完整結構） */
  config: HyroxRegistrationConfig;
  /** 收款 QR 的完整網址；null = 後台未上傳 */
  qrUrl: string | null;
  profile: {
    full_name: string | null;
    gender: Gender | null;
    phone: string | null;
    /** Instagram 帳號（選填；2026-12-17 取代 id_last4） */
    instagram: string | null;
  };
  paidEventBonus?: number;
}

const GENDER_OPTIONS: { value: Gender; label: string }[] = [
  { value: "male", label: "男" },
  { value: "female", label: "女" },
  { value: "undisclosed", label: "不透露" },
];

/** 控制字元與 HTML 角括號（與後端 src/lib/profile-fields.ts 同口徑） */
const UNSAFE_NAME_RE = /[\u0000-\u001f\u007f<>]/;

/** 分 → 大字金額（MOP 50 / MOP 62.50） */
function mopText(cents: number): string {
  const mop = Math.trunc(cents) / 100;
  return `MOP ${Number.isInteger(mop) ? mop : mop.toFixed(2)}`;
}

export function RegisterWizard({
  event,
  config,
  qrUrl,
  profile,
  paidEventBonus = 30,
}: RegisterWizardProps) {
  const [step, setStep] = useState<Step>(1);

  // Step 1：會員資料（可改，隨報名一併送出）
  const [fullName, setFullName] = useState(profile.full_name ?? "");
  const [gender, setGender] = useState<Gender | "">(profile.gender ?? "");
  const [phone, setPhone] = useState(profile.phone ?? "");
  const [instagram, setInstagram] = useState(profile.instagram ?? "");

  // Step 1：收費方案（預設不預選——避免手快按下一步就誤送一個方案）
  const [tierId, setTierId] = useState("");
  const [tierTouched, setTierTouched] = useState(false);

  // Step 1：動態問卷答案（依 config.fields 的 id 對應）
  const [answers, setAnswers] = useState<AnswerMap>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [showAllErrors, setShowAllErrors] = useState(false);

  // Step 2
  const [agreed, setAgreed] = useState(false);

  // Step 3
  const [proofPath, setProofPath] = useState<string | null>(null);

  // 提交狀態
  const [pending, setPending] = useState(false);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [done, setDone] = useState<{
    id: string;
    payment_status: PaymentStatus;
  } | null>(null);
  /** 成功卡（報名成功彩帶由它標題列爆發，方案書 §5.3-D） */
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (done) fireConfettiFrom(cardRef.current, { origin: "top" });
  }, [done]);

  const tiers: HyroxPricingOption[] = useMemo(
    () => config.pricing_options.filter((o) => o.enabled),
    [config.pricing_options]
  );
  const hasTiers = tiers.length > 0;
  const selectedTier = tiers.find((t) => t.id === tierId) ?? null;

  /**
   * 應付金額（僅用於顯示；送出時不帶）：
   *   · 有選方案 → 該方案價
   *   · 沒有方案設定的舊場次 → 沿用 events.fee_cents
   */
  const payableCents = selectedTier
    ? Math.trunc(selectedTier.price_cents)
    : Math.trunc(event.fee_cents ?? 0);
  const isFree = payableCents === 0;
  const planLabel = selectedTier?.label ?? (hasTiers ? "—" : "標準報名");
  const planDescription = selectedTier?.description ?? null;

  /** 與後端同一支驗證器（必填／白名單／字數）；回傳逐題錯誤訊息 */
  const validation = useMemo(
    () => validateAndNormalizeSubmission(config, { selected_tier_id: tierId, answers }),
    [config, tierId, answers]
  );
  const fieldErrors: Record<string, string> = validation.ok
    ? {}
    : validation.fields;
  const firstFieldError = Object.values(fieldErrors)[0] ?? null;

  // 超過 3 秒給文字說明，而不是只有轉圈
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(t);
  }, [pending]);

  /** 哪幾欄沒填（Step 1 標紅用）；規則對齊後端 src/lib/profile-fields.ts */
  const trimmedFullName = fullName.trim();
  const fullNameLen = Array.from(trimmedFullName).length;
  const missing = {
    full_name:
      fullNameLen < 2 ||
      fullNameLen > FULL_NAME_MAX ||
      UNSAFE_NAME_RE.test(trimmedFullName),
    gender: gender === "",
    // 8 位澳門手機（可帶 +853）；規則直接用後端的 normalizePhone
    phone: normalizePhone(phone.trim()) === null,
    // Instagram 選填（2026-12-17 取代身份證後四位）：可以空，填了就要合格式
    instagram:
      instagram.trim() !== "" && normalizeInstagram(instagram) === null,
  };
  const missingKeys = Object.entries(missing)
    .filter(([, v]) => v)
    .map(([k]) => k);
  const hasMissing = missingKeys.length > 0;

  function scrollTop() {
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  function goStep(next: Step) {
    setError(null);
    setStep(next);
    scrollTop();
  }

  function setAnswer(id: string, value: string | string[]) {
    setAnswers((prev) => ({ ...prev, [id]: value }));
  }

  function markTouched(id: string) {
    setTouched((prev) => (prev[id] ? prev : { ...prev, [id]: true }));
  }

  function handleNext() {
    if (step === 1) {
      if (hasMissing) {
        setError({
          code: "VALIDATION",
          message:
            "請先補齊標紅的欄位：姓名（2–40 字）、性別、8 位澳門電話（Instagram 有填就要格式正確）。",
        });
        return;
      }
      if (!validation.ok) {
        setShowAllErrors(true);
        setError({
          code: "VALIDATION",
          message: firstFieldError ?? "請先完成標紅的題目再繼續。",
        });
        return;
      }
      goStep(2);
      return;
    }
    if (step === 2) {
      if (!agreed) return; // 按鈕本身已 disabled，這裡只是雙保險
      goStep(3);
    }
  }

  async function submit() {
    if (pending) return;
    if (!isFree && !proofPath) return;
    setPending(true);
    setSlow(false);
    setError(null);

    // 只送題目 id → 純值（後端會再跑同一支驗證；金額一律由後端依方案決定）
    const plainAnswers: Record<string, string | string[]> = {};
    for (const field of config.fields) {
      const value = answers[field.id];
      if (Array.isArray(value)) {
        if (value.length > 0) plainAnswers[field.id] = value;
      } else if (typeof value === "string" && value.trim() !== "") {
        plainAnswers[field.id] = value.trim();
      }
    }

    const res = await postHyrox<RegisterResponse>("/api/hyrox/register", {
      event_id: event.id,
      profile: {
        full_name: fullName.trim(),
        gender: gender as Gender,
        phone: phone.trim(),
        instagram: instagram.trim(),
      },
      // 有啟用方案才送 selected_tier_id；沒有方案設定的場次不送（後端沿用 fee_cents）
      ...(hasTiers && selectedTier ? { selected_tier_id: selectedTier.id } : {}),
      answers: plainAnswers,
      disclaimer_accepted: agreed,
      // 免費方案不送 proof_path（後端應視為免付款）
      ...(isFree ? {} : { proof_path: proofPath }),
    });

    if (res.ok) {
      setDone(res.registration);
      scrollTop();
    } else {
      setError({ code: res.code, message: res.error });
      // 依錯誤碼把使用者帶回該修的步驟（P3-5：DISCLAIMER_REQUIRED 回 Step 2）
      if (res.code === "VALIDATION") setStep(1);
      if (res.code === "DISCLAIMER_REQUIRED") setStep(2);
      if (res.code === "PROOF_REQUIRED") setStep(3);
    }
    setPending(false);
    setSlow(false);
  }

  /* ================= 成功卡 ================= */
  if (done) {
    return (
      <div ref={cardRef} className="card-dark p-6 md:p-8">
        <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-emerald-300">
          <CheckCircle2 size={15} /> 已提交
        </div>
        <h2 className="mt-3 break-words text-xl font-black tracking-tight md:text-2xl">
          {config.copy.success_title}
        </h2>
        <p className="mt-3 break-words text-sm leading-relaxed text-white/70">
          {config.copy.success_message}
        </p>
        {!isFree && (
          <p className="mt-2 break-words text-xs leading-relaxed text-white/55">
            確認付款後會加 {paidEventBonus} 積分。
          </p>
        )}

        {/* M-09：報名編號。沒有電郵通知，至少給一組可以對帳／報給管理員的編號 */}
        {registrationRef(done.id) ? (
          <div className="mt-5 border-l-2 border-vital/60 bg-white/[0.03] px-4 py-3">
            <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-white/45">
              報名編號
            </p>
            <p className="mt-1 select-all font-mono text-lg font-black tracking-wider text-white">
              {registrationRef(done.id)}
            </p>
            <p className="mt-1 text-xs leading-relaxed text-white/55">
              請截圖或記下這組編號。轉帳對帳、查詢報名狀態時報給管理員，
              就不必重複轉帳。
            </p>
          </div>
        ) : null}

        {/* 所選方案明細：讓會員之後對帳時看得到自己買了什麼 */}
        <dl className="mt-5 grid gap-2 border-t border-[var(--line-fine)] pt-4 text-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <dt className="text-xs uppercase tracking-[0.16em] text-white/45">方案</dt>
            <dd className="min-w-0 break-words font-semibold text-white/85">
              {planLabel}
            </dd>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <dt className="text-xs uppercase tracking-[0.16em] text-white/45">金額</dt>
            <dd className="stat-figure text-lg font-black text-white">
              {isFree ? "免費" : mopText(payableCents)}
            </dd>
          </div>
        </dl>

        <div className="mt-6 flex flex-col gap-2 sm:flex-row">
          <Link
            href="/hyrox"
            className="btn-base btn-vital btn-slab min-h-11 w-full sm:w-auto"
          >
            返回 HYROX 主頁
          </Link>
          <Link
            href="/dashboard"
            className="btn-base btn-ghost btn-slab min-h-11 w-full sm:w-auto"
          >
            我的帳戶
          </Link>
        </div>
      </div>
    );
  }

  /* ================= 三步流程 ================= */
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (step === 3) void submit();
        else handleNext();
      }}
      method="post"
      action="/hyrox/register"
      className="min-w-0 space-y-5"
    >
      {/*
        契約第 5 點：?event= 要一路帶到送出。
        頁面顯示的是哪一場，送出的 event_id 就必須是那一場——
        這裡用 hidden field 把「這一頁在報哪一場」固定在 DOM 上，
        submit() 的 body 也用同一個 event.id，兩邊不可能走鐘。
      */}
      <input type="hidden" name="event_id" value={event.id} />

      <StepIndicator current={step} labels={config.copy.step_labels} />

      {/* 錯誤區：可讀訊息 + 依 code 的下一步 */}
      {error && (
        <div
          role="alert"
          aria-live="polite"
          className="slab border border-red-500/40 bg-red-500/10 px-4 py-3"
        >
          <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-red-300">
            <AlertCircle size={14} /> 未能提交
          </div>
          <p className="mt-2 break-words text-sm leading-relaxed text-red-200">
            {error.message}
          </p>
          {error.code === "ALREADY_REGISTERED" && (
            <Link
              href={`/hyrox/register?event=${event.id}`}
              className="mt-2 inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-red-100 underline underline-offset-4"
            >
              重新整理查看報名狀態 <ExternalLink size={12} />
            </Link>
          )}
          {error.code === "UNAUTHENTICATED" && (
            <Link
              href={`/login?next=${encodeURIComponent(
                `/hyrox/register?event=${event.id}`
              )}`}
              className="mt-2 inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-red-100 underline underline-offset-4"
            >
              重新登入 <ExternalLink size={12} />
            </Link>
          )}
          {error.code === "EVENT_CLOSED" && (
            <Link
              href="/hyrox"
              className="mt-2 inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-red-100 underline underline-offset-4"
            >
              回 HYROX 主頁看下一場 <ExternalLink size={12} />
            </Link>
          )}
        </div>
      )}

      {/* ================= Step 1 ================= */}
      {step === 1 && (
        <section className="card-dark p-6 md:p-8">
          <h2 className="break-words text-lg font-black tracking-tight">
            {config.copy.step1_title}
          </h2>
          <p className="mt-1.5 break-words text-xs leading-relaxed text-white/55">
            {config.copy.step1_profile_hint}
          </p>

          {hasMissing && (
            <p
              role="alert"
              className="mt-4 break-words text-sm font-semibold text-red-300"
            >
              請先補齊：{missingKeys.map(fieldLabel).join("、")}
            </p>
          )}

          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <label className="label" htmlFor="full_name">
                姓名
              </label>
              <input
                id="full_name"
                name="full_name"
                type="text"
                autoComplete="name"
                maxLength={FULL_NAME_MAX}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                aria-invalid={missing.full_name || undefined}
                className={`field ${missing.full_name ? "border-red-500/70" : ""}`}
                placeholder="與身份證明文件相同"
              />
            </div>

            <div className="min-w-0">
              <label className="label" htmlFor="gender">
                性別
              </label>
              <select
                id="gender"
                name="gender"
                value={gender}
                onChange={(e) => setGender(e.target.value as Gender | "")}
                aria-invalid={missing.gender || undefined}
                className={`field ${missing.gender ? "border-red-500/70" : ""}`}
              >
                <option value="">請選擇</option>
                {GENDER_OPTIONS.map((g) => (
                  <option key={g.value} value={g.value}>
                    {g.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0">
              <label className="label" htmlFor="phone">
                電話
              </label>
              <input
                id="phone"
                name="phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                maxLength={30}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                aria-invalid={missing.phone || undefined}
                className={`field ${missing.phone ? "border-red-500/70" : ""}`}
                placeholder="例如 6612 3456"
              />
            </div>

            <div className="min-w-0">
              <label className="label" htmlFor="instagram">
                Instagram 帳號（選填）
              </label>
              <input
                id="instagram"
                name="instagram"
                type="text"
                autoComplete="off"
                maxLength={31}
                value={instagram}
                onChange={(e) => setInstagram(e.target.value)}
                aria-invalid={missing.instagram || undefined}
                aria-describedby="instagram_hint"
                className={`field ${missing.instagram ? "border-red-500/70" : ""}`}
                placeholder="@msw_street_workout"
              />
              <p
                id="instagram_hint"
                className="mt-1.5 break-words text-[11px] leading-relaxed text-white/50"
              >
                選填，方便教練聯絡你；不填不影響報名。
              </p>
            </div>
          </div>

          {/* 收費方案（後台有啟用方案時才顯示；預設不預選） */}
          {hasTiers && (
            <div className="mt-8 border-t border-[var(--line-fine)] pt-6">
              <h3 className="break-words text-[11px] font-bold uppercase tracking-[0.22em] text-white/45">
                {config.copy.pricing_section_title}
              </h3>
              <p className="mt-1.5 break-words text-xs leading-relaxed text-white/55">
                {config.copy.pricing_section_hint}
              </p>

              <fieldset className="mt-4 min-w-0">
                <legend className="sr-only">
                  {config.copy.pricing_section_title}
                </legend>
                <div className="grid gap-3">
                  {tiers.map((tier) => {
                    const checked = tierId === tier.id;
                    return (
                      <label
                        key={tier.id}
                        className={`slab min-w-0 cursor-pointer border p-4 transition ${
                          checked
                            ? "border-vital/60 bg-vital/10"
                            : "border-[var(--line-fine)] bg-white/[0.02] hover:border-white/30"
                        }`}
                      >
                        <div className="flex min-w-0 items-start gap-3">
                          <input
                            type="radio"
                            name="selected_tier_id"
                            value={tier.id}
                            checked={checked}
                            onChange={() => setTierId(tier.id)}
                            onBlur={() => setTierTouched(true)}
                            className="mt-1 h-4 w-4 flex-none accent-[var(--color-vital)]"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="min-w-0 break-words text-sm font-bold text-white">
                                {tier.label}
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
                              {tier.price_cents === 0 ? "免費" : mopText(tier.price_cents)}
                            </p>
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              {(tierTouched || showAllErrors) && fieldErrors.selected_tier_id && (
                <p className="mt-2 break-words text-xs font-semibold text-red-300">
                  {fieldErrors.selected_tier_id}
                </p>
              )}
            </div>
          )}

          {/* 動態問卷（依 config.fields 順序；支援 6 種題型） */}
          {config.fields.length > 0 && (
            <div className="mt-8 border-t border-[var(--line-fine)] pt-6">
              <h3 className="break-words text-[11px] font-bold uppercase tracking-[0.22em] text-white/45">
                {config.copy.questions_section_title}
              </h3>

              <div className="mt-4 space-y-5">
                {config.fields.map((field) => (
                  <QuestionField
                    key={field.id}
                    field={field}
                    value={answers[field.id]}
                    error={
                      touched[field.id] || showAllErrors
                        ? fieldErrors[field.id]
                        : undefined
                    }
                    onChange={(value) => setAnswer(field.id, value)}
                    onBlur={() => markTouched(field.id)}
                  />
                ))}
              </div>
            </div>
          )}

          <div className="mt-7 flex justify-end">
            <button
              type="button"
              onClick={handleNext}
              className="btn-base btn-vital btn-slab min-h-11 w-full sm:w-auto"
            >
              下一步：{config.copy.step_labels[1]}{" "}
              <ArrowRight size={16} />
            </button>
          </div>
        </section>
      )}

      {/* ================= Step 2 ================= */}
      {step === 2 && (
        <section className="card-dark p-6 md:p-8">
          <h2 className="break-words text-lg font-black tracking-tight">
            {config.copy.step2_title}
          </h2>
          <p className="mt-1.5 break-words text-xs leading-relaxed text-white/55">
            {config.copy.step2_subtitle}
          </p>

          <div className="mt-4 border border-[var(--line-fine)] bg-black/25 p-4 md:p-5">
            <DisclaimerText customText={config.copy.disclaimer_text} />
          </div>

          <label className="mt-5 flex min-h-11 cursor-pointer items-start gap-3 border border-[var(--line-fine)] bg-white/[0.03] px-4 py-3">
            <input
              type="checkbox"
              checked={agreed}
              onChange={(e) => setAgreed(e.target.checked)}
              className="mt-0.5 h-4 w-4 flex-none accent-[var(--color-vital)]"
              required
            />
            <span className="min-w-0 break-words text-sm leading-relaxed text-white/85">
              {config.copy.disclaimer_agree_label}
            </span>
          </label>

          <p className="mt-3 break-words text-xs text-white/55">
            另外請參閱{" "}
            <Link
              href="/privacy"
              className="inline-flex min-h-11 items-center font-semibold text-vital-bright underline underline-offset-4 transition hover:text-white"
            >
              私隱政策
            </Link>
            。
          </p>

          <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-between">
            <button
              type="button"
              onClick={() => goStep(1)}
              className="btn-base btn-ghost btn-slab min-h-11 w-full sm:w-auto"
            >
              <ArrowLeft size={16} /> 上一步
            </button>
            <button
              type="button"
              onClick={handleNext}
              disabled={!agreed}
              className="btn-base btn-vital btn-slab min-h-11 w-full sm:w-auto disabled:cursor-not-allowed disabled:opacity-50"
            >
              下一步：{config.copy.step_labels[2]} <ArrowRight size={16} />
            </button>
          </div>
          {!agreed && (
            <p className="mt-3 break-words text-right text-xs text-white/45">
              勾選「{config.copy.disclaimer_agree_label}」後才能繼續。
            </p>
          )}
        </section>
      )}

      {/* ================= Step 3 ================= */}
      {step === 3 && (
        <section className="card-dark p-6 md:p-8">
          <h2 className="break-words text-lg font-black tracking-tight">
            {config.copy.step3_title}
          </h2>

          {/* 已選方案摘要卡：名稱／包含內容／應付金額（大字），避免轉錯金額 */}
          <div className="slab mt-4 border border-vital/40 bg-vital/[0.07] p-4 md:p-5">
            <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-white/50">
              已選方案
            </p>
            <p className="mt-1.5 break-words text-sm font-bold text-white">
              {planLabel}
            </p>
            {planDescription && (
              <p className="mt-1 whitespace-pre-line break-words text-xs leading-relaxed text-white/60">
                {planDescription}
              </p>
            )}
            <p className="mt-4 text-[11px] font-bold uppercase tracking-[0.22em] text-white/50">
              應付金額
            </p>
            <p className="stat-figure mt-1 break-words text-3xl font-black text-white">
              {isFree ? "免費" : mopText(payableCents)}
            </p>
          </div>

          {isFree ? (
            /* 0 元方案：不顯示 QR、不要求截圖 */
            <div className="mt-5 border border-emerald-500/35 bg-emerald-500/10 px-4 py-3">
              <p className="break-words text-sm leading-relaxed text-emerald-100/90">
                這個方案免費，不需要轉帳或上傳截圖，按下面按鈕即完成報名。
              </p>
            </div>
          ) : (
            <>
              <div className="mt-5 grid gap-5 sm:grid-cols-[auto_1fr] sm:items-start">
                {/* 收款 QR／佔位框 */}
                <div className="min-w-0 sm:w-44">
                  {qrUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={qrUrl}
                      alt="MSW 街健館收款 QR Code"
                      loading="lazy"
                      decoding="async"
                      className="w-full max-w-[220px] border border-[var(--line-fine)] bg-white object-contain p-2"
                    />
                  ) : (
                    <div className="flex aspect-square w-full max-w-[220px] flex-col items-center justify-center gap-2 border border-dashed border-white/25 bg-black/30 px-3 text-center">
                      <span className="text-xs font-semibold text-white/70">
                        收款碼未上架
                      </span>
                      <span className="break-words text-[11px] leading-relaxed text-white/50">
                        請向管理員索取收款碼
                      </span>
                    </div>
                  )}
                </div>

                <div className="min-w-0">
                  <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-white/45">
                    MSW 街健館收款碼
                  </p>
                  <p className="stat-figure mt-2 break-words text-xl font-black text-white">
                    費用：{mopText(payableCents)}
                  </p>
                  <p className="mt-1 break-words text-xs text-white/60">
                    （轉帳後請截圖上傳轉帳證明）
                  </p>

                  <div className="mt-4 space-y-1.5 border-t border-[var(--line-fine)] pt-4 text-sm">
                    <p className="break-words text-white/75">
                      收款電話：
                      <span className="stat-figure ml-1 text-white">
                        {event.payment_phone ?? "請向管理員索取"}
                      </span>
                    </p>
                    {event.payment_note && (
                      <p className="break-words text-xs leading-relaxed text-white/55">
                        {event.payment_note}
                      </p>
                    )}
                  </div>

                  <p className="mt-3 flex items-start gap-2 break-words text-xs leading-relaxed text-white/60">
                    <Smartphone
                      size={14}
                      className="mt-0.5 flex-none text-vital-bright"
                    />
                    {config.copy.step3_payment_guide}
                  </p>
                </div>
              </div>

              {/* 上傳區（只有付費方案才需要） */}
              <div className="mt-7 border-t border-[var(--line-fine)] pt-6">
                <label className="label" htmlFor="hyrox-proof">
                  轉帳證明上傳
                </label>
                <p className="mb-2 break-words text-xs text-white/55">
                  {UPLOAD_LIMIT_HINT}
                </p>
                <ProofUploader
                  value={proofPath}
                  onChange={setProofPath}
                  disabled={pending}
                />
              </div>
            </>
          )}

          {/* 提交 */}
          {pending && (
            <div
              role="status"
              aria-live="polite"
              className="slab mt-5 border border-cobalt/40 bg-cobalt/10 px-4 py-3"
            >
              <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-blue-200">
                <Loader2 size={14} className="animate-spin" /> 正在提交報名
              </div>
              {slow && (
                <p className="mt-2 break-words text-xs text-blue-200/80">
                  網路較慢時會需要多一點時間，請保持頁面開啟不要關閉。
                </p>
              )}
            </div>
          )}

          <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-between">
            <button
              type="button"
              onClick={() => goStep(2)}
              disabled={pending}
              className="btn-base btn-ghost btn-slab min-h-11 w-full sm:w-auto"
            >
              <ArrowLeft size={16} /> 上一步
            </button>
            <button
              type="submit"
              disabled={(!isFree && !proofPath) || pending}
              className="btn-base btn-vital btn-slab min-h-11 w-full sm:w-auto disabled:cursor-not-allowed disabled:opacity-50"
            >
              {pending ? (
                <>
                  <Loader2 size={16} className="animate-spin" /> 提交中…
                </>
              ) : isFree ? (
                <>
                  <CheckCircle2 size={16} /> 確認免費報名
                </>
              ) : (
                <>
                  <Send size={16} /> 提交報名
                </>
              )}
            </button>
          </div>
          {!isFree && !proofPath && (
            <p className="mt-3 break-words text-right text-xs text-white/45">
              上傳轉帳截圖後才能提交。
            </p>
          )}
        </section>
      )}
    </form>
  );
}

/* =============================================================
 * 單一題目（6 種題型）
 * ============================================================= */

function QuestionField({
  field,
  value,
  error,
  onChange,
  onBlur,
}: {
  field: HyroxFormField;
  value: string | string[] | undefined;
  error?: string;
  onChange: (value: string | string[]) => void;
  onBlur: () => void;
}) {
  const inputId = `q_${field.id}`;
  const describedBy = field.description ? `${inputId}_desc` : undefined;
  const errorClasses = error ? "border-red-500/70" : "";

  const description = field.description ? (
    <p
      id={`${inputId}_desc`}
      className="mt-1 break-words text-xs leading-relaxed text-white/50"
    >
      {field.description}
    </p>
  ) : null;

  const errorText = error ? (
    <p className="mt-1.5 break-words text-xs font-semibold text-red-300">
      {error}
    </p>
  ) : null;

  const title = (
    <>
      {field.label}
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

  /* ---- 單選（卡片式） ---- */
  if (field.type === "radio") {
    const current = typeof value === "string" ? value : "";
    return (
      <fieldset className="min-w-0">
        <legend className="label">{title}</legend>
        {field.required && <span className="sr-only">（必填）</span>}
        {description}
        <div className="mt-1.5 grid gap-2 sm:grid-cols-2">
          {(field.options ?? []).map((option) => {
            const checked = current === option.value;
            return (
              <label
                key={option.value}
                className={`flex min-h-11 cursor-pointer items-center gap-2.5 border px-3 py-2 text-sm transition ${
                  checked
                    ? "border-vital/60 bg-vital/10 text-white"
                    : "border-[var(--line-fine)] bg-white/[0.02] text-white/75 hover:border-white/30"
                }`}
              >
                <input
                  type="radio"
                  name={inputId}
                  value={option.value}
                  checked={checked}
                  onChange={() => onChange(option.value)}
                  onBlur={onBlur}
                  aria-describedby={describedBy}
                  className="h-4 w-4 flex-none accent-[var(--color-vital)]"
                />
                <span className="min-w-0 break-words">{option.label}</span>
              </label>
            );
          })}
        </div>
        {errorText}
      </fieldset>
    );
  }

  /* ---- 多選（存陣列） ---- */
  if (field.type === "checkbox") {
    const current = Array.isArray(value) ? value : [];
    return (
      <fieldset className="min-w-0">
        <legend className="label">{title}</legend>
        {field.required && <span className="sr-only">（必填）</span>}
        {description}
        <div className="mt-1.5 grid gap-2 sm:grid-cols-2">
          {(field.options ?? []).map((option) => {
            const checked = current.includes(option.value);
            return (
              <label
                key={option.value}
                className={`flex min-h-11 cursor-pointer items-center gap-2.5 border px-3 py-2 text-sm transition ${
                  checked
                    ? "border-vital/60 bg-vital/10 text-white"
                    : "border-[var(--line-fine)] bg-white/[0.02] text-white/75 hover:border-white/30"
                }`}
              >
                <input
                  type="checkbox"
                  name={inputId}
                  value={option.value}
                  checked={checked}
                  onChange={() =>
                    onChange(
                      checked
                        ? current.filter((v) => v !== option.value)
                        : [...current, option.value]
                    )
                  }
                  onBlur={onBlur}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={describedBy}
                  className="h-4 w-4 flex-none accent-[var(--color-vital)]"
                />
                <span className="min-w-0 break-words">{option.label}</span>
              </label>
            );
          })}
        </div>
        {errorText}
      </fieldset>
    );
  }

  /* ---- 下拉選單 ---- */
  if (field.type === "select") {
    const current = typeof value === "string" ? value : "";
    return (
      <div className="min-w-0">
        <label className="label" htmlFor={inputId}>
          {title}
        </label>
        {description}
        <select
          id={inputId}
          name={inputId}
          value={current}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`field ${errorClasses}`}
        >
          <option value="">請選擇</option>
          {(field.options ?? []).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {errorText}
      </div>
    );
  }

  /* ---- 多行詳答 ---- */
  if (field.type === "long_text") {
    return (
      <div className="min-w-0">
        <label className="label" htmlFor={inputId}>
          {title}
        </label>
        {description}
        <textarea
          id={inputId}
          name={inputId}
          rows={4}
          maxLength={2000}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          placeholder={field.placeholder ?? undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`field ${errorClasses}`}
        />
        {errorText}
      </div>
    );
  }

  /* ---- 單行簡答 / 數字 ---- */
  if (field.type === "short_text" || field.type === "number") {
    const isNumber = field.type === "number";
    return (
      <div className="min-w-0">
        <label className="label" htmlFor={inputId}>
          {title}
        </label>
        {description}
        <input
          id={inputId}
          name={inputId}
          type="text"
          // 數字題用 inputMode 帶出鍵盤，但不靠 input type=number 的原生限制，
          // 讓「-1.5」「+3」等格式與後端 NUMBER_RE 完全一致。
          // 不能用 decimal：手機 decimal 鍵盤沒有「-／+」，需要負數或正號時打不出來。
          inputMode={isNumber ? "text" : undefined}
          maxLength={isNumber ? 40 : 200}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          placeholder={field.placeholder ?? undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`field ${errorClasses}`}
        />
        {errorText}
      </div>
    );
  }

  // 後台把題型打錯時（不在 6 種之內）寧可不渲染，也不要丟一個壞掉的輸入框
  return null;
}

/** 缺欄位提示用的中文名稱 */
function fieldLabel(key: string): string {
  switch (key) {
    case "full_name":
      return "姓名";
    case "gender":
      return "性別";
    case "phone":
      return "電話";
    case "instagram":
      return "Instagram 帳號（選填；格式：英文字母、數字、底線與點）";
    default:
      return key;
  }
}
