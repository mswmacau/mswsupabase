"use client";

/**
 * src/components/hyrox/TimeMaskInput.tsx — 固定「分:秒」時間輸入框
 *
 * 使用者只打數字，冒號自動插入（1111 → 11:11、630 → 6:30、45 → 0:45）；
 * 字母／過長／秒數超過 59 一律顯示中文錯誤，不會靜默吞掉。
 * 解析與格式化規則全部來自 src/lib/time-input-mask.ts，會員表單與後台共用。
 *
 * 2026-12-13 第三方驗證修正：
 *   · 貼上前先 trim、全形冒號轉半形（` 1：15：30 ` → 75:30）
 *   · `4:2` 這種秒數不足兩位的歧義貼上直接報錯，不再靜默變成 0:42
 *   · 外層（Field）已顯示同一欄錯誤時（invalid=true）不再重複印紅字
 */

import { useState } from "react";
import {
  applyTimeMaskEdit,
  TIME_MASK_MAX_DIGITS,
} from "@/lib/time-input-mask";

export function TimeMaskInput({
  id,
  name,
  value,
  onChange,
  onBlur,
  className,
  invalid = false,
  maxDigits = TIME_MASK_MAX_DIGITS,
  disabled = false,
  ariaDescribedBy,
}: {
  id?: string;
  name?: string;
  /** 正規化的顯示值（`11:11`／`0:45`／空字串） */
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  className?: string;
  /** 是否標紅框（由外層驗證結果決定） */
  invalid?: boolean;
  maxDigits?: number;
  disabled?: boolean;
  ariaDescribedBy?: string;
}) {
  const [touched, setTouched] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const digits = value.replace(/\D/g, "");
  const secondsTooBig = digits.length >= 3 && Number(digits.slice(-2)) > 59;

  /*
   * 外層已用表單驗證結果顯示錯誤時（invalid=true），不再重複印同一句；
   * 使用者一改欄位、外層清掉錯誤後，這裡就恢復即時格式提示。
   */
  const error = invalid
    ? null
    : editError ??
      (touched && secondsTooBig ? "秒數必須介乎 00–59（例：11:11）。" : null);

  return (
    <div className="min-w-0">
      <input
        id={id}
        name={name}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        value={value}
        disabled={disabled}
        onChange={(e) => {
          const result = applyTimeMaskEdit(e.target.value, maxDigits, value);
          if (result.state === "invalid") {
            // 保留原值，明確報錯，不靜默接受
            setEditError(result.error);
            return;
          }
          setEditError(null);
          onChange(result.value);
        }}
        onBlur={() => {
          setTouched(true);
          onBlur?.();
        }}
        aria-invalid={invalid || error ? true : undefined}
        aria-describedby={error ? `${id ?? "time-mask"}-err` : ariaDescribedBy}
        className={`tnum text-center ${className ?? ""}`}
      />
      {error && (
        <p
          id={`${id ?? "time-mask"}-err`}
          role="alert"
          className="mt-1 break-words text-[11px] leading-snug text-red-300"
        >
          {error}
        </p>
      )}
    </div>
  );
}
