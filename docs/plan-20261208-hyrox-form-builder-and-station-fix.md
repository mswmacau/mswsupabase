# 執行與修改方案：戶外 HYROX 自由化報名編輯系統 ＆ 8 站單項榜修正

- **日期**：2026-12-08
- **專案目錄**：`C:\Users\nokia\OneDrive\Desktop\mswsupabase`（Next.js `16.4.6` App Router + React `19.2.8` + Tailwind CSS 4 + Supabase）
- **正式站**：`https://www.mswmacau.com`（推送 `origin/main` 自動部署）
- **文件用途**：本方案詳列所有根因、資料庫 Migration SQL、型別定義、API 契約、前後台介面改動與驗收步驟，**可直接由 Antigravity 執行，亦可完整交接給 WorkBuddy 或其他 AI 工程師無縫接手實作**。

---

## 目錄
1. [任務總覽與架構約束](#1-任務總覽與架構約束)
2. [項目二（優先快修）：HYROX 8 站單項榜「此站暫無資料」根因與修正](#2-項目二優先快修hyrox-8-站單項榜此站暫無資料根因與修正)
3. [項目一：戶外 HYROX 自由化報名表單與流程編輯系統](#3-項目一戶外-hyrox-自由化報名表單與流程編輯系統)
   - [3.1 系統資料流架構圖](#31-系統資料流架構圖)
   - [3.2 資料庫 Migration SQL（完整可執行）](#32-資料庫-migration-sql完整可執行)
   - [3.3 共用型別與驗證模組（`hyrox-form-config.ts`）](#33-共用型別與驗證模組hyrox-form-configts)
   - [3.4 後端 API 與查詢層改動](#34-後端-api-與查詢層改動)
   - [3.5 後台管理介面與「一鍵找到編輯入口」](#35-後台管理介面與一鍵找到編輯入口)
   - [3.6 前台動態報名流程與價格呈現](#36-前台動態報名流程與價格呈現)
   - [3.7 聖誕節三選一方案實際操作範例（MOP 50 / 60 / 80）](#37-聖誕節三選一方案實際操作範例mop-50--60--80)
4. [分階段執行順序與建置／測試檢核表](#4-分階段執行順序與建置測試檢核表)

---

## 1. 任務總覽與架構約束

### 本次要解決的兩大需求
| 項目 | 問題／需求摘要 | 需跑 DB Migration？ | 預計影響檔案數 |
| :--- | :--- | :---: | :---: |
| **項目二（快修）** | `/hyrox/results` 的 8 站單項榜顯示有筆數，但點擊 8 站全部顯示「此站暫無資料」 | **否**（純前端／SSR 邏輯） | 2 檔 |
| **項目一（核心系統）** | 後台補齊**戶外 HYROX 專屬自由化編輯系統**（Google Form 風格）：可編輯報名全流程各頁文案、免責聲明、手動新增／刪除單選收費方案（如聖誕節 MOP 50 / 60 / 80 三選一）、自由增刪改排各種題型、後台完整顯示所有回答與方案統計、動態欄位輸出 CSV | **是**（1 支可重跑 SQL） | ~16 檔 |

### 專案鐵律（任何接手 AI 必須遵守）
1. **不可引入 Server Actions**：所有寫入與管理查詢一律使用 Next.js Route Handlers（`src/app/api/**`）並回傳 JSON（`{ ok: true, ... }` / `{ ok: false, error, code, fields? }`）。
2. **權限與安全閘門**：後台路由第一行必須走 `authorizeModule("events", { write: true | false })`；金額計算與選項驗證必須在**伺服器端**完成，絕不信任前端送出的金額。
3. **無縫降級保護（Migration 前不炸 500）**：任何新增 DB 欄位查詢都要處理 `42703 / PGRST204`（欄位尚未建立時安全退回舊版行為）。
4. **本地工具與指令（Windows PowerShell 5.1）**：
   - 專案根目錄存在大量歷史 `.next-stale-*` 目錄，**切勿執行 `eslint .`**，務必指定修改檔案路徑：`.\node_modules\.bin\eslint.cmd <files>`。
   - 型別與建置檢查：`.\node_modules\.bin\tsc.cmd --noEmit` 與 `.\node_modules\.bin\next.cmd build`。
5. **資料安全邊界**：實測時不得修改全站主題設定、既有網站內容、積分規則、輪播圖或正式會員資料；測試用帳號（`nokiabuddy@nokiatest.com`）產生的測試報名紀錄須於驗收後完整清理。

---

## 2. 項目二（優先快修）：HYROX 8 站單項榜「此站暫無資料」根因與修正

### 2.1 已實測確認的 100% 根因
經檢查 `src/app/hyrox/results/page.tsx` 並實際抓取正式站 `https://www.mswmacau.com/hyrox/results` 驗證：
- 目前正式資料庫中，只有 `男子單人 (men_open)` 的已確認成績帶有 8 站分段資料（1 筆：`Chan in fei`），而 `女子單人 Pro (women_open_pro)` 與 `男子雙人 (men_double)` 雖有總完賽成績但**沒有分段資料**，其餘 9 個組別為 0 筆。
- 程式碼存在 **三個連動 Bug**：
  1. **計數口徑與過濾口徑矛盾**：`stationCounts`（L111–114）統計的是 `stationAll`（**全部 12 組別加總**），所以 8 站卡片全部亮起紅字筆數（例如 `1` 筆或過去的 `3` 筆）。
  2. **連結強制鎖死當前無資料的組別**：`stationHref`（L149–152）寫成：
     ```ts
     const stationHref = (code: string) => {
       const d = active?.code ?? dParam;
       return d ? `/hyrox/results?d=${d}&s=${code}` : `/hyrox/results?s=${code}`;
     };
     ```
     只要使用者停在 `女子單人 Pro`、`男子雙人` 或其他任何沒有分段資料的組別，點擊任何一站都會被強制導向 `?d=women_open_pro&s=skierg`。
  3. **URL 帶 `?d=` 後覆蓋了自動挑組別邏輯**：L137–139 優先採用 `dParam`，接著 `stationBoard` 只過濾該組別（0 筆），結果 **8 個單站點進去全部顯示「此站暫無資料」**！同時上方 12 個「比賽類別」卡片仍顯示總完賽筆數（`countByDivision`），使用者根本不知道哪一個組別才有這站的紀錄。

### 2.2 修正設計（零矛盾、支援全組別與單組別篩選）
1. **在 8 站單項榜模式加入「全部組別（`d=all`）」視角**：
   - 當 URL 為 `?s=<station>` 或 `?d=all&s=<station>` 時，顯示**該站全部組別的所有分段成績**，按 `seconds ASC` 排序，並於 TypeScript 重新計算跨組 `dense_rank`（同秒同名次：`1, 2, 2, 4…`，避免 DB 原本按 `(station_code, division_code)` 分區造成的重複第 1 名）。
   - `StationBoard` 原本就已包含「組別」欄位，可清楚顯示每位選手所屬組別（例如 `男子單人 Open Men`、`女子單人 Pro Pro Women`）。
2. **修正 `stationHref(code)` 點擊邏輯**：
   - 從**總完賽榜**點擊任一站點時：預設導向 `/hyrox/results?d=all&s=${code}`，確保卡片上顯示的筆數（例如 `3`）**點進去立刻就看到完整 3 筆排名**，絕不再出現「寫有資料卻顯示空白」。
   - 若使用者已在 8 站單項榜中**主動點選了某個特定組別**（如 `男子單人`），切換其他站點時保留 `?d=men_open&s=sled_push`；若選在 `全部組別`，切換其他站點保持 `?d=all&s=sled_push`。
   - 點擊 **`總完賽榜`** 按鈕時：若 `d` 為有效組別則回 `/hyrox/results?d=${d}`，若為 `all` 則回 `/hyrox/results`。
3. **同步上方 12 組別卡片的筆數與互動**：
   - 進入 **8 站單項榜**（`activeStation !== null`）時：
     - 「比賽類別」清單最前面加上一張 **`全部組別`** 卡片（英文副標 `All Divisions`，筆數 = `stationRows.length`）。
     - 其餘 12 張比賽類別卡片的筆數，改顯示**該站實際有分段紀錄的筆數**（`stationDivisionCounts.get(dv.code) ?? 0`），讓使用者一眼看出哪些組別在此站有資料。
4. **防呆空狀態 CTA（`StationBoard.tsx`）**：
   - 若使用者手動點擊了某個在此站無分段的組別（例如 `/hyrox/results?d=women_open_pro&s=skierg`），且該站在其他組別有資料（`totalStationCount > 0`），空狀態卡片顯示：
     - 「`女子單人 Pro` 在此站暫無分段紀錄」
     - 附一顆一鍵按鈕：**`查看 SkiErg 全部組別成績（共 N 筆）`**（連結 `/hyrox/results?d=all&s=skierg`）。

### 2.3 需修改檔案清單（項目二）
- `src/app/hyrox/results/page.tsx`
- `src/components/hyrox/StationBoard.tsx`

---

## 3. 項目一：戶外 HYROX 自由化報名表單與流程編輯系統

### 3.1 系統資料流架構圖

```mermaid
flowchart TD
  A["後台入口（4 處皆可進入）\n/admin/events?tab=hyrox · /admin/events\n/admin/event-roster · /admin/review?tab=hyrox"] --> B["專屬全頁表單編輯器\n/admin/hyrox/[id]/form"]
  B -->|"POST /api/admin/hyrox/events\n儲存 registration_config + 同步最低 fee_cents"| C[("Supabase: events\nregistration_config (jsonb)")]
  C -->|"getHyroxEvents / getHyroxEventById"| D["前台 /hyrox · /hyrox/[id]\n顯示單一價格或價格區間（如 MOP 50 – 80）"]
  C -->|"resolveRegistrationConfig()"| E["前台 /hyrox/register\n動態三步報名精靈（RegisterWizard）"]
  E -->|"Step 1: 實名 + 收費方案單選 + Google Form 自訂題\nStep 2: 可編輯免責聲明\nStep 3: 帶出方案與應付金額 + 上傳截圖"| F["POST /api/hyrox/register\n伺服器端驗算方案金額 + 動態題目驗證 + 寫快照"]
  F --> G[("Supabase: event_registrations\nselected_tier_id · selected_tier_label\npayment_amount_cents · custom_answers (jsonb)")]
  G -->|"GET /api/admin/hyrox/registrations"| H["後台審核與活動名單\n方案備貨統計 + 完整題目回答顯示"]
  G -->|"GET /api/admin/hyrox/registrations/export"| I["動態欄位 CSV 下載（UTF-8 BOM）\n固定欄 + 方案/金額 + 每題自訂欄位"]
```

---

### 3.2 資料庫 Migration SQL（完整可執行）

建立新檔案：`supabase/migration-20261208-hyrox-form-builder.sql`（100% 可重跑，不影響既有資料）：

```sql
-- =============================================================
-- MSW 街健館 — 戶外 HYROX 自由化報名表單與多方案定價系統
-- 檔名：supabase/migration-20261208-hyrox-form-builder.sql
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上 → Run
-- 可重跑：全部使用 add column if not exists / drop constraint if exists / create or replace
-- =============================================================

-- 1) events.registration_config：每場活動獨立的報名流程文案、收費方案、自訂問卷設定
alter table public.events
  add column if not exists registration_config jsonb;

comment on column public.events.registration_config is
  '戶外 HYROX 報名流程與表單設定（jsonb）：含各步驟文案、免責聲明、多方案收費選項（單選）、Google Form 風格自訂題目清單。null = 沿用系統預設三步與預設三題。';

alter table public.events
  drop constraint if exists events_registration_config_object;
alter table public.events
  add constraint events_registration_config_object
  check (registration_config is null or jsonb_typeof(registration_config) = 'object');

-- 2) event_registrations：所選收費方案快照 + 自訂問卷回答（含題目標題快照）
alter table public.event_registrations
  add column if not exists selected_tier_id    text,
  add column if not exists selected_tier_label text,
  add column if not exists custom_answers      jsonb;

comment on column public.event_registrations.selected_tier_id is
  '會員所選收費方案 ID（對應 events.registration_config.pricing_options[].id）；單一價格場次為 null。';
comment on column public.event_registrations.selected_tier_label is
  '會員所選收費方案名稱快照（例如「聖誕全套組（MOP 80）」），避免日後後台改名或刪方案導致歷史紀錄遺失。';
comment on column public.event_registrations.custom_answers is
  '自訂表單所有題目回答（jsonb），格式：{"<field_id>": {"label": "題目名稱快照", "type": "radio|checkbox|...", "value": "回答或陣列"}}。';

alter table public.event_registrations
  drop constraint if exists event_registrations_custom_fields_check;
alter table public.event_registrations
  add constraint event_registrations_custom_fields_check
  check (
    (selected_tier_id is null or char_length(selected_tier_id) <= 80)
    and (selected_tier_label is null or char_length(selected_tier_label) <= 200)
    and (custom_answers is null or jsonb_typeof(custom_answers) = 'object')
  );

-- 3) 升級 before-insert trigger：優先依據該筆報名的實際應付金額 payment_amount_cents 決定付款狀態
--    原因：多方案場次中，不同方案可能有不同價格（例如免費 0 元 vs 付費 50/60/80 元），
--    不能只看 events.fee_cents。
create or replace function public.trg_event_registration_payment_default()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event_fee integer;
  v_effective_fee integer;
begin
  -- 呼叫端已明確指定非預設值時尊重不覆蓋
  if new.payment_status is not null and new.payment_status <> 'not_required' then
    return new;
  end if;

  if new.payment_amount_cents is not null then
    v_effective_fee := new.payment_amount_cents;
  else
    select coalesce(ev.fee_cents, 0) into v_event_fee
      from public.events ev
     where ev.id = new.event_id;
    v_effective_fee := coalesce(v_event_fee, 0);
  end if;

  if v_effective_fee > 0 then
    new.payment_status := 'pending_review';
  else
    new.payment_status := 'not_required';
  end if;

  return new;
end;
$$;

revoke all on function public.trg_event_registration_payment_default()
  from public, anon, authenticated;

-- 4) 立即通知 PostgREST 重新載入 schema cache
notify pgrst, 'reload schema';

-- =============================================================
-- 驗證 SQL（執行後可單獨跑以確認）
-- select column_name, data_type from information_schema.columns
--  where table_schema = 'public'
--    and ((table_name = 'events' and column_name = 'registration_config')
--      or (table_name = 'event_registrations'
--          and column_name in ('selected_tier_id', 'selected_tier_label', 'custom_answers')));
-- 期望回傳 4 列。
-- =============================================================
```

> **歷史相容性保證**：原本 `event_registrations` 的 `group_pref`、`weekly_freq`、`longest_run` 三欄完全保留不刪。若場次仍保留對應 ID 的題目，寫入時會**雙寫**到舊三欄與 `custom_answers`；若某場次刪除這三題，舊三欄自然存 `null`（既有 DB schema 本就允許 null）。

---

### 3.3 共用型別與驗證模組（`hyrox-form-config.ts`）

新建檔案：`src/lib/hyrox-form-config.ts`（純 TypeScript，無 server-only import，前後端共用同一份定義與驗證邏輯）。

#### 1) `HyroxRegistrationConfig` JSON 結構設計

```ts
export type HyroxFormFieldType =
  | "radio"       // 單選題（類似 Google Form 選擇題）
  | "checkbox"    // 多選題（核取方塊）
  | "select"      // 下拉選單
  | "short_text"  // 單行簡答
  | "long_text"   // 多行詳答
  | "number";     // 數字輸入

export interface HyroxPricingOption {
  /** 穩定識別碼（如 "tier_50" / "tier_honey" / nanoid），不隨改文字變動 */
  id: string;
  /** 方案名稱（手動輸入，1–80 字，例如「聖誕全套組」） */
  label: string;
  /** 費用（整數分；0 = 免費，6000 = MOP 60，8000 = MOP 80） */
  price_cents: number;
  /** 方案包含內容說明（手動輸入，0–300 字，例如「包括戶外 HYROX 賽事參加資格、蜂蜜水以及聖誕帽裝飾」） */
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
  /** 穩定欄位 ID（內建舊三題沿用 "group_pref" | "weekly_freq" | "longest_run"，新題用 "f_<random>"） */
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
  /** 報名頁頂部活動介紹／公告（支援多行，選填，例如聖誕節特別場說明） */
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
  /** Step 3 標題、掃碼付款指引（QR/收款電話/收款說明仍沿用場次主欄位，並同步於此顯示） */
  step3_title: string;
  step3_payment_guide: string;
  /** 提交成功頁標題與說明 */
  success_title: string;
  success_message: string;
}

export interface HyroxRegistrationConfig {
  version: 1;
  copy: HyroxRegistrationCopy;
  /** 空陣列 = 沿用場次單一 fee_cents；有 ≥1 個啟用方案 = 強制單選（三選一／N 選一） */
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
```

#### 2) 核心共用純函式（均寫於 `src/lib/hyrox-form-config.ts`）
- `buildDefaultRegistrationConfig(eventFeeCents?: number): HyroxRegistrationConfig`：回傳完全等價於現行系統的預設設定（含現行文案、現行 `DISCLAIMER_TEXT`、現行三題 `group_pref` / `weekly_freq` / `longest_run`、空的 `pricing_options`）。
- `resolveRegistrationConfig(raw: unknown, eventFeeCents?: number): HyroxRegistrationConfig`：將 DB 讀出的 `registration_config`（可能為 `null` 或部分欄位）安全合併預設值，確保任何舊場次零故障。
- `formatEventFeeSummary(feeCents: number | null | undefined, config: unknown): string`：
  - 無 `pricing_options` → 沿用 `feeLabel(feeCents)`（如 `澳門幣 50 元`）。
  - 有多個啟用方案 → 自動顯示範圍，如 `澳門幣 50 – 80 元`（若全同價則顯示單價）。
- `validateRegistrationConfig(raw: unknown)`：後台儲存前驗證（題數 ≤ 30、方案數 ≤ 20、金額 `0..1000000` 分、ID 唯一且格式合法、各欄位字數上限、`radio`/`checkbox`/`select` 至少 1 個非空選項）。
- `validateAndNormalizeSubmission(config: HyroxRegistrationConfig, input: { selected_tier_id?: unknown; answers?: unknown })`：前台與 `POST /api/hyrox/register` 共用，逐題檢核必填、選項白名單、數字格式、字數上限，並回傳標準化 `HyroxStoredAnswersMap` 與伺服器端判定的方案金額。

---

### 3.4 後端 API 與查詢層改動

| 檔案 | 具體改動內容 |
| :--- | :--- |
| `src/lib/types.ts` | `Event` 與 `HyroxEvent` 加上 `registration_config?: HyroxRegistrationConfig \| null`；`HyroxRegistration` 與 `HyroxAdminRegistrationRow` 加上 `selected_tier_id`、`selected_tier_label`、`custom_answers`。 |
| `src/lib/queries.ts` | 1. `HYROX_EVENT_COLUMNS` 加入 `registration_config`（搭配 `isMissingColumn` fallback，migration 前不會報錯）。<br>2. `getMyHyroxRegistrations` 補選 `selected_tier_id, selected_tier_label, custom_answers`（同樣帶 fallback）。 |
| `src/app/api/admin/hyrox/events/route.ts` | 1. `EVENT_COLUMNS` 加入 `registration_config`（含 `isMissingColumn` fallback）。<br>2. `POST` (`create`/`update`) 接受並以 `validateRegistrationConfig()` 驗證 `registration_config`。<br>3. 若 `registration_config.pricing_options` 含有啟用方案，自動把 `events.fee_cents` 同步設為**最低啟用方案金額**（例如 MOP 50 / 60 / 80 → `fee_cents = 5000`），確保舊列表與摘要永遠正確。<br>4. `revalidateHyrox()` 補上 `revalidatePath("/hyrox/register")` 與 `revalidatePath("/hyrox/[id]", "page")`。 |
| `src/app/api/hyrox/register/route.ts` | 1. 查詢活動時多選 `registration_config`。<br>2. 呼叫 `resolveRegistrationConfig(event.registration_config, event.fee_cents)`。<br>3. **價格防篡改**：若有啟用方案，強制要求 `body.selected_tier_id` 命中其中一個 `enabled: true` 方案，由**伺服器決定** `effectiveFeeCents = tier.price_cents` 與 `selected_tier_label = "${tier.label}（${feeLabel(tier.price_cents)}）"`；絕不接受前端自傳金額。<br>4. **動態題目驗證**：改用 `validateAndNormalizeSubmission()` 驗證 `body.answers`（支援 6 種題型，含必填／選填與選項白名單），組出 `custom_answers` 快照。<br>5. **免費方案處理**：若 `effectiveFeeCents === 0`，允許 `proof_path` 為空（免上傳截圖）；`effectiveFeeCents > 0` 時維持強制上傳截圖。<br>6. **雙寫相容**：若答案中有 `group_pref` / `weekly_freq` / `longest_run`（字串），同步填入原三欄；其餘一律完整寫入 `custom_answers`、`selected_tier_id`、`selected_tier_label`、`payment_amount_cents`。 |
| `src/app/api/admin/hyrox/registrations/route.ts` | 1. 連同場次的 `registration_config` 一併回傳，讓後台知道目前最新題目順序與所有方案清單。<br>2. 查詢 `event_registrations` 補上 `selected_tier_id, selected_tier_label, custom_answers`（帶 `isMissingColumn` 降級）。<br>3. 計算並回傳 `tier_summary`（各方案已報名／已確認人數統計，方便主辦方統計需準備幾支蜂蜜水、幾頂聖誕帽）。 |
| `src/app/api/admin/hyrox/registrations/export/route.ts` | 1. 讀取該場次 `registration_config` 與所有報名列的 `selected_tier_id, selected_tier_label, payment_amount_cents, custom_answers, admin_note`。<br>2. **動態產生 CSV 表頭（類似 Google Forms 匯出）**：<br>&nbsp;&nbsp;- 前段固定欄：`會員名稱`、`姓名`、`性別`、`電話`、`證件後四碼`、`所選方案`、`應付金額 (MOP)`<br>&nbsp;&nbsp;- 中段動態欄：先依目前 `registration_config.fields` 順序逐題展開（欄名＝題目標題）；再掃描所有報名列的 `custom_answers` 與舊三欄（`group_pref`、`weekly_freq`、`longest_run`），把「後來被刪除或舊版留下」的題目自動補在後方（標註 `[歷史欄位]` 或原題名），保證 100% 不漏任何一筆回答。<br>&nbsp;&nbsp;- 後段固定欄：`付款狀態`、`免責聲明同意時間`、`報名時間`、`出席`、`管理員備註`<br>3. 多選題（`checkbox` 陣列）以 `、` 串接；所有文字皆經 `csvCell()` 防 Excel 公式注入、UTF-8 BOM 直開無亂碼。 |

---

### 3.5 後台管理介面與「一鍵找到編輯入口」

#### A. 解決「在後台找不到編輯入口」——4 處明確入口
為了讓你從後台任何相關頁面都能一步點到編輯系統（不增加側欄混亂度）：
1. **`/admin/events?tab=hyrox`（`HyroxAdmin.tsx`）**：每張 HYROX 場次卡片提供兩顆清晰按鈕：
   - **`編輯報名表單與流程`**（主色按鈕，直接跳轉 `/admin/hyrox/[id]/form`）
   - **`場次基本設定`**（開啟 `HyroxEventForm` 編輯日期、時間、地點、名額、收款 QR、相片）
   - 並在 `HyroxEventForm` 編輯彈窗內也放一顆「前往編輯報名表單、價格方案與文案 →」按鈕。
2. **`/admin/events`（`EventManager.tsx`）**：一般活動列表中凡是 `series === "hyrox"` 的項目，操作列同時顯示 **`編輯報名表`** 快捷連結。
3. **`/admin/event-roster`（`src/app/admin/event-roster/page.tsx`）**：當選中的活動屬於 HYROX 系列時，活動摘要條右側直接提供 **`編輯報名表單`** 與 **`匯出完整 CSV`** 兩顆按鈕，並在名單表格中補上**所選方案、應付金額與問卷回答摘要**！
4. **`/admin/review?tab=hyrox`（`PaymentReview.tsx`）**：場次下拉選單旁加上 **`編輯此場次報名表`** 快捷連結。

#### B. 專屬全頁「戶外 HYROX 報名表單與流程編輯器」
新增路由與元件：
- `src/app/admin/hyrox/[id]/form/page.tsx`（Server Component，驗證 `authorizeModule("events", { write: false })` 與讀取 `isReadOnly` 權限、載入該場次＋其他 HYROX 場次清單供「一鍵複製表單」使用）
- `src/app/admin/hyrox/[id]/form/HyroxFormBuilder.tsx`（Client Component，Google Form 級別自由編輯器）

**編輯器 4 大分頁／區塊設計（支援桌機雙欄＋手機單欄，附「即時預覽」切換與頂部固定儲存列）**：
1. **分頁 1：收費方案（單選價格選項，如聖誕節 50 / 60 / 80 MOP）**
   - 顯示說明：「不新增任何方案時，系統使用場次單一報名費；新增 1 個以上方案時，會員報名時必須**單選其中一項（N 選 1）**，付款頁會自動顯示對應金額。」
   - 支援「**＋ 新增收費方案**」、上下調整排序、啟用／停用開關、刪除方案。
   - 每個方案卡片可手動輸入：
     - 方案名稱（例：`聖誕全套組`）
     - 價格（澳門元 MOP，支援 `0` 元免費，例：`80`）
     - 徽章（選填，例：`聖誕限定`）
     - 包含內容說明（多行輸入，例：`包括戶外 HYROX 賽事參加資格、蜂蜜水以及聖誕帽裝飾`）
   - 提供一顆貼心按鈕：「**從目前報名費建立第一個標準方案**」（例如自動把現有的 MOP 50 帶入成為第一個選項，讓你接著手動新增 MOP 60 和 MOP 80）。
2. **分頁 2：自訂報名問卷（Google Form 風格題目編輯器）**
   - 頂部提示：會員基本實名資料（姓名、性別、電話、身份證後四位）為保險登記必填，其餘題目全由這裡自由增刪！
   - 支援「**＋ 新增題目**」、複製題目、上下移動排序、刪除題目、「還原預設三題」。
   - 每張題目卡片可設定：
     - **題型切換**：單選題（radio）／多選題（checkbox）／下拉選單（select）／單行簡答／多行詳答／數字題
     - **題目標題**、**補充說明（選填）**、**輸入提示 placeholder（選填）**、**必填／選填開關**
     - 當題型為單選／多選／下拉時，提供**選項列表編輯器**（可逐行新增選項、修改文字、上下排序、刪除選項）
   - 若該場次已有報名紀錄，刪除題目或方案時彈出溫馨提醒：「此場次已有 N 筆報名，刪除不會抹除歷史報名紀錄與 CSV，但新報名者將不再看到此題。」
3. **分頁 3：報名各頁文案與免責聲明**
   - 清楚標示對應前台哪一頁，讓你逐頁編輯：
     - **頁頂與步驟名稱**：報名頁主標題、頁頂公告／活動介紹（多行）、步驟 1/2/3 名稱
     - **Step 1 文案**：Step 1 主標題、實名區塊說明、收費方案區標題／副標、問卷區標題
     - **Step 2 免責聲明頁**：Step 2 標題、副標、**免責聲明全文大輸入框**（附「還原預設免責聲明」按鈕）、同意勾選框文字
     - **Step 3 付款頁 ＆ 完成頁**：Step 3 標題、付款掃碼指引文案（並顯示目前場次 QR／收款電話／說明，且可在此直接跳改或就地編輯）、提交成功頁標題與說明文案
4. **工具列功能**：
   - **從其他場次複製設定**：下拉選擇過往場次（例如明年直接複製去年聖誕場的表單），一鍵載入再微調！
   - **即時預覽（Preview）**：可在後台直接切換檢視 Step 1 / Step 2 / Step 3 / 成功頁 的實際呈現畫面，確認美觀無誤再按「儲存並立即上架生效」。

#### C. 後台報名名單顯示升級（`PaymentReview.tsx` ＆ `/admin/event-roster`）
- **`PaymentReview.tsx`（同時服務 `/admin/events?tab=hyrox` 與 `/admin/review?tab=hyrox`）**：
  - 頂部新增「**各方案人數統計條**」（例如：`總計 18 人｜標準報名 MOP 50：6 人｜蜂蜜水套票 MOP 60：5 人｜聖誕全套組 MOP 80：7 人`），方便對帳與現場備貨。
  - 每張報名卡（`ReviewCard`）醒目呈現：
    - **所選方案徽章 + 應付金額**（如 `聖誕全套組 · 應付 MOP 80`），管理員核對轉帳截圖金額時一目了然！
    - **所有自訂表單回答**：動態渲染所有題目與回答（包含新增的聖誕題目、多選題項目、備註等）；若無 `custom_answers`（舊報名紀錄），自動平滑顯示原本的 `組別 / 每週運動 / 最長跑距`。
- **`/admin/event-roster/page.tsx`**：
  - 表格與手機卡片新增「方案／金額」與「表單回答摘要」（點擊展開完整回答），並對 HYROX 場次提供右上角 **`編輯報名表單`** 與 **`匯出完整 CSV`** 按鈕。

---

### 3.6 前台動態報名流程與價格呈現

| 前台檔案 | 具體改動內容 |
| :--- | :--- |
| `src/app/hyrox/register/page.tsx` | 1. 讀取 `target.registration_config` 並以 `resolveRegistrationConfig()` 解析完整設定。<br>2. 頁頂主標題與活動介紹改吃 `config.copy.page_title` 與 `config.copy.page_intro`。<br>3. 費用提醒自動支援單價或區間（如 `費用 澳門幣 50 – 80 元（報名時擇一方案）`）。<br>4. 若會員已報名（狀態卡），顯示他當時選擇的**方案名稱、應付金額與部分報名摘要**。 |
| `src/components/hyrox/StepIndicator.tsx` | 接收選用 prop `labels?: [string, string, string]`，預設沿用 `["確認資料", "免責聲明", "付款"]`。 |
| `src/components/hyrox/DisclaimerText.tsx` | 接收選用 prop `customText?: string`，有值時按空行／換行渲染管理員自訂條款；空值時沿用原本 `DISCLAIMER_INTRO` + `DISCLAIMER_CLAUSES`。 |
| `src/components/hyrox/RegisterWizard.tsx` | 1. **Step 1**：<br>&nbsp;&nbsp;- 標題與實名提示改吃 `config.copy`。<br>&nbsp;&nbsp;- **收費方案單選區**（有啟用方案時顯示）：以高對比暗黑單選卡片（`type="radio"`）呈現每個方案的名稱、徽章、**大字體價格（MOP 50 / 60 / 80）**與包含內容說明；未選不可進入下一步。<br>&nbsp;&nbsp;- **動態問卷區**：依 `config.fields` 渲染 6 種題型（`radio` / `checkbox` / `select` / `short_text` / `long_text` / `number`），逐題顯示必填標記與即時錯誤提示。<br>2. **Step 2**：標題、副標、免責聲明全文、同意勾選文案全由 `config.copy` 驅動。<br>3. **Step 3**：<br>&nbsp;&nbsp;- 頂部高亮「**已選方案摘要卡**」（方案名稱、包含項目、**應付金額 MOP XX**），避免會員轉錯金額！<br>&nbsp;&nbsp;- 若所選方案為 **0 元（免費）**：隱藏轉帳 QR 與截圖上傳要求，按鈕直接顯示「確認免費報名」。<br>&nbsp;&nbsp;- 若所選方案 > 0 元：維持掃碼轉帳＋上傳截圖流程。<br>4. **成功卡**：顯示 `config.copy.success_title` / `success_message` 與所選方案明細。 |
| `src/app/hyrox/page.tsx` & `src/app/hyrox/[id]/page.tsx` | 費用顯示改用 `formatEventFeeSummary(event.fee_cents, event.registration_config)`（例如多方案時顯示 `澳門幣 50 – 80 元`），且在費用卡下方簡要列出可選方案名稱與價格。 |

---

### 3.7 聖誕節三選一方案實際操作範例（MOP 50 / 60 / 80）

系統上線後，你在後台進入「活動 → HYROX 場次 → **`編輯報名表單與流程`** → 收費方案」，只需手動填入以下三個選項並按「儲存」：

| 方案順序 | 方案名稱 | 費用 (MOP) | 徽章（選填） | 包含內容說明 |
| :---: | :--- | :---: | :--- | :--- |
| 1 | 標準報名 | `50` | 基本 | 包括戶外 HYROX 賽事參加資格 |
| 2 | 蜂蜜水套票 | `60` | 推薦 | 包括戶外 HYROX 賽事參加資格，以及一支蜂蜜水 |
| 3 | 聖誕全套組 | `80` | 聖誕限定 | 包括戶外 HYROX 賽事參加資格、蜂蜜水以及聖誕帽裝飾 |

- **會員端效果**：Step 1 必須三選一（radio 單選，無法複選）→ Step 3 自動高亮對應轉帳金額（`MOP 50` / `MOP 60` / `MOP 80`）→ 送出後鎖定金額寫入資料庫。
- **後台與 CSV 效果**：後台自動統計「標準幾人、蜂蜜水幾人、聖誕全套幾人」，每筆報名同時顯示方案、應付金額與所有自訂問題回答，一鍵匯出完整 CSV！
- **未來其他節日（如農曆新年、復活節、萬聖節）**：直接新建下一場或編輯表單，自由增減方案與問題，完全不需再改程式碼。

---

## 4. 分階段執行順序與建置／測試檢核表

若交由 Antigravity 或 WorkBuddy 分步執行，請嚴格依以下順序推進：

### Wave 1：快修項目二（8 站單項榜）
1. 修改 `src/app/hyrox/results/page.tsx` 與 `src/components/hyrox/StationBoard.tsx`。
2. 執行靜態檢查：
   ```powershell
   .\node_modules\.bin\tsc.cmd --noEmit
   .\node_modules\.bin\eslint.cmd src/app/hyrox/results/page.tsx src/components/hyrox/StationBoard.tsx
   ```

### Wave 2：資料庫 Migration ＆ 共用層
1. 建立 `supabase/migration-20261208-hyrox-form-builder.sql`（如 3.2 完整 SQL）。
2. 建立 `src/lib/hyrox-form-config.ts` 並更新 `src/lib/types.ts`、`src/lib/queries.ts`。
3. 請站主至 Supabase SQL Editor 執行 `supabase/migration-20261208-hyrox-form-builder.sql`（若先部署程式碼再跑 SQL，系統亦已做降級保護不會 500）。

### Wave 3：後端 API（場次儲存、動態報名、名單讀取與 CSV 匯出）
1. 更新 `src/app/api/admin/hyrox/events/route.ts`。
2. 更新 `src/app/api/hyrox/register/route.ts`。
3. 更新 `src/app/api/admin/hyrox/registrations/route.ts`。
4. 更新 `src/app/api/admin/hyrox/registrations/export/route.ts`。

### Wave 4：前後台 UI 與編輯系統
1. 建立後台全頁表單編輯器：`src/app/admin/hyrox/[id]/form/page.tsx`、`src/app/admin/hyrox/[id]/form/HyroxFormBuilder.tsx`。
2. 更新後台入口與名單顯示：`HyroxAdmin.tsx`、`HyroxEventForm.tsx`、`EventManager.tsx`、`PaymentReview.tsx`、`src/app/admin/event-roster/page.tsx`。
3. 更新前台動態報名與價格呈現：`src/app/hyrox/register/page.tsx`、`RegisterWizard.tsx`、`StepIndicator.tsx`、`DisclaimerText.tsx`、`src/app/hyrox/page.tsx`、`src/app/hyrox/[id]/page.tsx`。

### 建置與真實環境端對端驗收清單
- [ ] **本地靜態驗證**：`tsc --noEmit` 0 錯、指定路徑 `eslint` 0 錯、`next build` 全頁通過。
- [ ] **項目二實測（`/hyrox/results`）**：
  - 停留在 `女子單人 Pro` 或 `男子雙人`（無分段資料組別）→ 點擊 8 個單項任一站 → 均能立刻顯示有分段紀錄的排名（不再顯示「此站暫無資料」）。
  - 切換 `全部組別` 與單一組別皆正確，點選無分段組別時顯示一鍵切換「查看全部組別」按鈕；點「總完賽榜」可順利返回。
- [ ] **項目一實測（後台編輯 → 前台報名 → 後台審核與 CSV → 清理）**：
  - 使用第一級管理員進入 `/admin/events?tab=hyrox`（並驗證從 `/admin/event-roster`、`/admin/events` 也能找到入口），開啟「編輯報名表單與流程」。
  - 手動設定 3 個收費方案（MOP 50 / 60 / 80）、新增 2 道不同題型題目（例：單選＋多選或簡答）、微調 Step 1/2/3 文案並儲存。
  - 使用測試會員（`nokiabuddy@nokiatest.com`）走完 `/hyrox/register` 完整三步：確認三選一互斥、選 MOP 80 後 Step 3 正確顯示 MOP 80 與套票內容、上傳截圖提交成功。
  - 使用管理員於 `/admin/review?tab=hyrox` 與 `/admin/event-roster` 確認看得到所選方案、MOP 80、所有自訂題目回答與方案統計條。
  - 下載 CSV，用 UTF-8 檢視確認包含「所選方案」、「應付金額 (MOP)」與動態展開的每一道自訂題目欄位，中文無亂碼。
  - **測試後清理**：刪除測試會員的該筆測試報名紀錄，並依站主需求決定是否保留聖誕節三方案或還原場次設定。
