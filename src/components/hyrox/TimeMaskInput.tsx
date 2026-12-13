"use client";

/**
 * src/components/hyrox/TimeMaskInput.tsx — 成績時間輸入框（分:秒／時:分:秒）
 *
 * 使用者只打數字，冒號自動插入（1111 → 11:11、630 → 6:30、45 → 0:45）；
 * 字母／過長／秒數超過 59 一律即時顯示中文錯誤，而且**錯誤值不會留在框裡**：
 * 被擋下的按鍵／貼上，輸入框保留上一個合法值，使用者直接重打即可。
 * 解析與格式化規則全部來自 src/lib/time-input-mask.ts，會員表單與後台共用。
 *
 * 2026-12-14 店主要求（截圖 170:70 留在 8 站輸入框）：
 *   · 分:秒 模式（站點／跑步／完賽數據）秒數永不 ≥ 60，貼上 170:70 直接擋
 *   · 完賽時間欄設 allowHours：同時收 75:30 與 1:15:30，60 進位、上限 24 小時
 *   · 有 maxSeconds 的欄位（站點 40:00、跑步 60:00…）超限即時擋，不等提交
 */

import { useState } from "react";
import {
  TIME_MASK_MAX_DIGITS,
  editTimeInput,
  parseTimeMask,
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
  allowHours = false,
  maxSeconds,
  showConversion = false,
  disabled = false,
  ariaDescribedBy,
}: {
  id?: string;
  name?: string;
  /** 正規化的顯示值（`11:11`／`0:45`／`1:15:30`／空字串） */
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  className?: string;
  /** 是否標紅框（由外層驗證結果決定） */
  invalid?: boolean;
  maxDigits?: number;
  /** 完賽時間欄：允許「時:分:秒」，60 進位、上限 24 小時 */
  allowHours?: boolean;
  /** 秒數上限（站點 2400、跑步 3600…）；超限即時擋，錯值不入框 */
  maxSeconds?: number;
  /** 在輸入框下顯示「＝ 1 小時 15 分 30 秒」的換算（完賽時間欄用） */
  showConversion?: boolean;
  disabled?: boolean;
  ariaDescribedBy?: string;
}) {
  const [editError, setEditError] = useState<string | null>(null);

  /*
   * 外層已用表單驗證結果顯示錯誤時（invalid=true），不再重複印同一句；
   * 使用者一改欄位、外層清掉錯誤後，這裡就恢復即時格式提示。
   */
  const error = invalid ? null : editError;

  /*
   * 5 位以上數字一律讀成「時:分:秒」（10000 → 1:00:00），與「分:秒」
   * 的讀法只差一個位數就會差 40 分鐘；這裡把換算結果直接印出來，
   * 使用者一眼看得出系統是怎樣理解的，不會靜默存錯。
   */
  const converted = (() => {
    if (!showConversion) return null;
    const parsed = parseTimeMask(value);
    if (parsed.state !== "ok") return null;
    const h = Math.floor(parsed.seconds / 3600);
    const m = Math.floor((parsed.seconds % 3600) / 60);
    const s = parsed.seconds % 60;
    return `＝ ${h} 小時 ${m} 分 ${s} 秒`;
  })();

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
          const result = editTimeInput(e.target.value, value, {
            allowHours,
            maxDigits,
            maxSeconds,
          });
          if (result.state === "invalid") {
            // 保留上一個合法值（錯值不入框），即時報錯讓使用者重打
            setEditError(result.error);
            return;
          }
          setEditError(null);
          onChange(result.value);
        }}
        onBlur={() => {
          /*
           * 失焦前先驗一次形狀：退格只剩「11」「11:」「17:0」這類半成品，
           * 以前會被 parseTimeMask 當成 11 秒／17 分 0 秒送出（靜默改寫）。
           * 現在即時報錯、保留原值讓使用者補完，不會靜默變成另一個時間。
           */
          if (value !== "") {
            const parsed = parseTimeMask(value);
            setEditError(parsed.state === "invalid" ? parsed.error : null);
          }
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
      {!error && converted && (
        <p className="mt-1 break-words text-[11px] leading-snug text-white/45">
          {converted}
        </p>
      )}
    </div>
  );
}
