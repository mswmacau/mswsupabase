"use client";

/**
 * src/components/admin/ClockMaskInput.tsx — 後台「時:分」輸入框（24 小時制）
 *
 * 與會員成績時間欄同一個原則：只填數字，冒號自動插入（1930 → 19:30），
 * 字母／過長／小時 > 23／分鐘 > 59 一律顯示中文錯誤，不靜默吞掉。
 * 解析與格式化規則全部來自 src/lib/time-input-mask.ts。
 *
 * 2026-12-13 第三方驗證修正：
 *   · 貼上前先 trim、全形冒號轉半形（` 9：30 ` → 09:30）
 *   · 外層已顯示同一欄錯誤時（invalid=true）不再重複印紅字
 */

import { useState } from "react";
import {
  applyClockMaskEdit,
  parseClockMask,
} from "@/lib/time-input-mask";

export function ClockMaskInput({
  id,
  name,
  value,
  onChange,
  onBlur,
  className,
  invalid = false,
  disabled = false,
  ariaDescribedBy,
  placeholder = "19:30",
}: {
  id?: string;
  name?: string;
  /** 顯示值（`19:30`／`9`／空字串） */
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  className?: string;
  /** 是否標紅框（由外層驗證結果決定） */
  invalid?: boolean;
  disabled?: boolean;
  ariaDescribedBy?: string;
  placeholder?: string;
}) {
  const [touched, setTouched] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const parsed = parseClockMask(value);

  /*
   * 外層已用表單驗證結果顯示錯誤時（invalid=true），不再重複印同一句；
   * 使用者一改欄位、外層清掉錯誤後，這裡就恢復即時格式提示。
   */
  const error = invalid
    ? null
    : editError ??
      (touched && parsed.state === "invalid" ? parsed.error : null);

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
        placeholder={placeholder}
        onChange={(e) => {
          const result = applyClockMaskEdit(e.target.value, value);
          if (result.state === "invalid") {
            // 保留原值（例如貼上歧義的 19:3），明確報錯，不靜默接受
            setEditError(result.error);
            return;
          }
          setEditError(null);
          onChange(result.value);
        }}
        onBlur={() => {
          setTouched(true);
          // 合法值一律補成 HH:MM（9 → 09:00），送 API 與顯示同一種寫法
          const now = parseClockMask(value);
          if (now.state === "ok" && now.value !== value) onChange(now.value);
          onBlur?.();
        }}
        aria-invalid={invalid || error ? true : undefined}
        aria-describedby={error ? `${id ?? "clock-mask"}-err` : ariaDescribedBy}
        className={`tnum ${className ?? ""}`}
      />
      {error && (
        <p
          id={`${id ?? "clock-mask"}-err`}
          role="alert"
          className="mt-1 break-words text-[11px] leading-snug text-red-300"
        >
          {error}
        </p>
      )}
    </div>
  );
}
