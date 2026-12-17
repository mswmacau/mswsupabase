# 2026-12-18 會員註冊欄位調整（電話後 4 位／姓名中英均可／取消顯示名稱輸入）

## 1. 需求（站主原文）

> 會員註冊中，修改如下：
> 1. 電話號碼改為後 4 位數字
> 2. 姓名（真實姓名）改為 姓名（中英均可）
> 3. 取消 顯示名稱（排行榜上顯示）的輸入框

## 2. 範圍

只改**會員註冊路徑**（註冊頁 `/signup`、完成註冊頁 `/complete-profile`、`POST /api/auth/signup`、`POST /api/profile/complete`、`handle_new_user()`）。

不動：HYROX 報名（`/api/hyrox/register` 仍要求完整 8 位澳門電話）、會員個人資料頁（改用 `normalizePhoneIntl`）、後台會員建立／編輯、舊會員已存的電話資料。

## 3. 設計

- `src/lib/profile-fields.ts`
  - 新增 `PHONE_LAST4_RE = /^[0-9]{4}$/`、`type PhoneRule = "full" | "last4"`、`normalizePhoneLast4(raw)`。
  - `normalizePhoneLast4`：去空白／連字號／括號 → 若長度 > 8 先剝 `+?853` 前綴 → 若為 8 位數字取後 4 位 → 必須剛好 4 位數字，否則 `null`。
  - `parseRealNameFields(body, mode, options?: { phoneRule?: PhoneRule })`，預設 `"full"`（向後相容）；`"last4"` 時電話用後 4 位口徑。`full_name` 必填訊息改「請填寫姓名（中英均可）。」
- API：`/api/auth/signup` 與 `/api/profile/complete` 傳 `{ phoneRule: "last4" }`；HYROX 不傳（預設 `full`）。
- 前端：`SignupForm.tsx`、`CompleteProfileForm.tsx`
  - 姓名標籤「姓名（中英均可）」、placeholder「陳大文 / Tai Man Chan」、2–40 字。
  - 電話標籤「電話號碼（後 4 位數字）」、`type="text" inputMode="numeric" pattern="[0-9]*" maxLength={4}`、placeholder「例如：5678」、提示「只填電話號碼最後 4 位數字（例如 6688 1234 → 填 1234）。」，以 `normalizePhoneLast4` 驗證並送出 4 位。
  - 移除「顯示名稱（排行榜上顯示）」輸入框；請求 body 不再送 `display_name`（後端保底順序：姓名 → 電郵前綴）。
- 內容管理：`SitePageSignup`／`DEFAULT_PAGES.signup`／`ContentManager` 的 `PAGE_FIELD_LABELS.signup` 移除已無對應輸入框的 `display_name_label`／`display_name_placeholder`（DB 舊 JSON 多出的鍵會被 `coercePages` 忽略）。
- 私隱政策：註冊收集項目加註「電話（會員註冊只收後 4 位數字）」。
- DB：`supabase/migration-20261218-registration-fields.sql` 重寫 `handle_new_user()` 電話清洗（4 位照收；8 位／`+853` 取後 4 位；其餘 null）；其餘不變。

## 4. 驗收

| 編號 | 場景 | 預期 |
|---|---|---|
| A1 | `/signup` 頁面 | 有「姓名（中英均可）」與「電話號碼（後 4 位數字）」，**無**「顯示名稱（排行榜上顯示）」輸入框 |
| A2 | 註冊送 `phone:"5678"` | 成功，`profiles.phone = "5678"` |
| A3 | 註冊送 `phone:"6612 3456"` 或 `"+853 6612 3456"` | 成功，`profiles.phone = "3456"` |
| A4 | 註冊送 `phone:"123"` / `"abcd"` / `""` | 400 + `fields.phone` 訊息 |
| A5 | 註冊送中文姓名「陳大文」／英文「Tai Man Chan」 | 成功 |
| A6 | 註冊不送 `display_name` | `profiles.display_name` = 姓名（無姓名時電郵 @ 前綴） |
| A7 | `/complete-profile` 補填 | 電話後 4 位可成功提交；8 位完整號碼自動取後 4 位；首位標籤「姓名（中英均可）」 |
| A8 | HYROX 報名 | 仍要求完整 8 位澳門電話（行為不變） |
| A9 | `/dashboard/profile`、後台會員編輯 | 電話欄位仍接受完整／國際號碼（行為不變） |
| A10 | SQL 執行後 | 4 個驗證欄位皆 true；新註冊 `@nokiatest.com` 帳號 `is_test=true` |
