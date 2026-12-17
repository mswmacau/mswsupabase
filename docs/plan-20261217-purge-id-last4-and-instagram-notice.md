# 會員「身份證後四位」資料拆除 ＋ 站內通知與 Instagram 補填 規格書

- **日期**：2026-12-17
- **專案目錄**：`C:\Users\nokia\OneDrive\Desktop\mswsupabase`（Next.js 16 App Router + React 19 + Tailwind 4 + Supabase）
- **基準 commit**：`66f0e85`（main；`b2074ca`，2026-12-17 20:37:24 +0800，已把註冊由「必填身份證後四位」改為「Instagram 選填」）
- **文件狀態**：**定稿規格，尚未實作**。前後端可只看本文件照做；除另有註明外，本文行號以 `66f0e85` 為準。
- **站主要求（原文，繁中）**：
  > 「會員資料嗰度本身註冊要填寫身份證後4位，現在已經取消了，請你將之前註冊的會員所填寫的身份證後4位資料拆除。另外，對於之前已經註冊的會員能否在網站內通知他們。身份證資料已經拆除。讓他們填寫Instagram帳號(這是選填的，就算不填也可以)」
- **本輪紅線**：本規格只做調查與撰寫文件；不寫任何程式碼、不改 DB、不 commit。實作者照本文分派執行；**DB 清理 SQL 一律由站主在 Supabase SQL Editor 貼上執行**（repo 根 `.env.local` 只有 anon 級 key，無 service_role）。

---

## 0. 決策一覽（實作者先睇這張表）

| # | 決策 | 拍板 | 理由（一句） |
|---|---|---|---|
| D1 | DB 清理方式 | **徹底拆**：清資料 → drop column `profiles.id_last4` → drop constraint → 以新版本 `create or replace function handle_new_user()` 取代（唔再提 `id_last4`） | 站主原話「拆除」；欄位留住等於將來任何舊碼／誤改可再寫入，私隱上「唔存在」比「清空但保留」乾淨；欄位真係要返可日後再開 migration 加返（無舊值可救，代價已知）。 |
| D2 | 通知對象 | **清理當刻仍有 `id_last4` 資料嘅會員**（`profiles.id_last4` 非 null 或 `auth.users.raw_user_meta_data ? 'id_last4'`），由清理 SQL 即場寫 `profiles.id_last4_purged_at = now()` 做標記 | 唔用「註冊時間 < 某個時間」做判斷：commit 時間（20:37）同實際部署時間有落差，用「當時真係有資料先至值得通知」最準確，亦唔會誤通知從來冇交過數據嘅（例如 Google 登入未補資料）會員。 |
| D3 | 通知形態 | `/dashboard` 一條**提示條**（似 `ProfileCompletionNotice`，非彈窗、唔擋操作），可關閉 | 唔打擾操作；沿用站內既有樣式語言。 |
| D4 | 關閉狀態存邊 | **DB 欄位** `profiles.id_last4_notice_dismissed_at timestamptz`（唔用 localStorage） | 全 repo 目前 `localStorage` 零使用；DB 欄跨裝置一致、清 cache 都唔會再彈；讀取用既有 `getCurrentProfile()`（`select("*")`，`src/lib/supabase/server.ts:51-66`），migration 未貼時属性只係 `undefined`，唔會 42703。 |
| D5 | 通知幾時先出 | 只喺 `profiles.id_last4_notice_dismissed_at` 欄存在（＝清理 SQL 已貼）先顯示 | 避免「SQL 未貼但提示已講資料刪咗」嘅失實陳述；部署次序 code 先、SQL 後（§3.8）時中間態自然唔顯示。 |
| D6 | 補填 Instagram 介面 | `/dashboard/profile` 新增獨立卡片（喺「個人資料」之後、「更改密碼」之前），`<form id="instagram">` 可被 `#instagram` 錨點定位 | `/complete-profile` 對已齊料會員會即時 `redirect(target)`（`complete-profile/page.tsx:57`），唔改呢個流程係最小干預；`/dashboard/profile` 係會員一定入得返嘅資料中心。 |
| D7 | 更新 Instagram 嘅 API | **新開 `PATCH /api/profile/instagram`**（唔動 ProfileForm 而家直接寫 `profiles` 嘅 display_name／phone 流程） | 伺服器端驗證同 `VALIDATION + fields.instagram` 文案可與註冊頁一致；欄位未貼時可以明確回 503 `SCHEMA_OUTDATED` 而唔連累名稱／電話更新；QA 可用 curl 驗 400/401/503。 |
| D8 | 關閉通知嘅 API | **新開 `POST /api/profile/id-last4-notice`**（body `{}`） | 只寫自己列，唔收任何 id；未登入 401；欄位未貼回 503 `SCHEMA_OUTDATED`；前端點擊即時隱藏（樂觀）。 |
| D9 | Admin 名單 API／CSV | `GET /api/admin/hyrox/registrations` 移除回應欄位 `id_last4`；CSV 移除「證件後四碼」欄；**保留**已存在嘅 Instagram 欄 | 唔可以留住「永遠空白嘅證件後四碼」；Instagram 欄本身 2026-12-17 已加咗（`export/route.ts:490-495`），唔另擴範圍。後台 UI（`PaymentReview.tsx` 等）本身冇顯示過證件後四碼，零改動。 |
| D10 | 私隱政策頁 | 更正失實陳述（唔再寫「收集身份證後四位」），改寫成「Instagram 選填」＋「身份證後四位已停收並已刪除」＋更新日期 | 現時文案已同現實不符，屬必要更正（逐句 diff 見 §5.4）。 |
| D11 | `admin_audit_log` 舊紀錄 | **唔處理** | 表只存 module／action／中文摘要（`src/lib/audit.ts:36-65`），所有呼叫點摘要只有名稱／場次／數量，從來冇寫過身份證後四位；append-only 設計唔應改。 |
| D12 | 備份 | SQL **唔保留備份表**；執行前先跑唯讀「執行前檢查」記低受影響列數；要留底請站主自行離線匯出 | 留存一份含證件資料嘅表同「拆除」目的相悖；列數＋apply 報告已足夠對帳。 |

---

## 1. 範圍與非目標

### 1.1 範圍（五件）

| 編號 | 內容 | 主要檔案 |
|---|---|---|
| A | **DB 拆除**：新 migration 清空／移除 `profiles.id_last4`、清 `auth.users.raw_user_meta_data.id_last4`（及防禦性清 `auth.identities.identity_data`）、刪 constraint、`drop column`、重寫 `handle_new_user()`；新增兩個通知欄位 | `supabase/migration-20261217-purge-id-last4.sql`（新增，全文見 §3.4） |
| B | **站內通知**：清理 SQL 貼咗之後，受影響而且未填 Instagram、未關閉通知嘅舊會員，喺 `/dashboard` 見到一條可關閉提示條 | `src/lib/member-notices.ts`、`src/components/IdLast4RemovedNotice.tsx`、`src/app/dashboard/page.tsx`、`src/app/api/profile/id-last4-notice/route.ts` |
| C | **會員自行補填／修改／清空 Instagram**：`/dashboard/profile` 新增 Instagram 欄（選填）＋API | `src/app/api/profile/instagram/route.ts`、`src/app/dashboard/profile/_components/ProfileForm.tsx`、`src/app/dashboard/profile/page.tsx` |
| D | **Admin 名單／CSV 與型別清理**：API 回應同 CSV 唔再輸出 `id_last4`；`types.ts` 移除相關欄位、`Profile` 加兩個通知欄 | `src/lib/types.ts`、`src/app/api/admin/hyrox/registrations/route.ts`、`src/app/api/admin/hyrox/registrations/export/route.ts` |
| E | **私隱政策文案更正** | `src/app/privacy/page.tsx`（逐句 diff 見 §5.4） |

### 1.2 非目標（明確唔做）

- **唔改**註冊流程：`src/app/signup/SignupForm.tsx`、`src/app/api/auth/signup/route.ts`（現版已只送 `full_name / gender / phone / instagram`，見 `signup/route.ts:74-84`）、`src/app/auth/callback/route.ts`、`src/app/complete-profile/**`、`src/app/api/profile/complete/route.ts`、`src/app/api/hyrox/register/route.ts`、`src/components/hyrox/RegisterWizard.tsx`。
- **唔改** `/complete-profile` 行為（已齊料會員仍然即時 `redirect(target)`；補填 Instagram 只經 `/dashboard/profile` 或 `/dashboard` 提示條連結）。
- **唔做**全站彈窗、頂欄／頁尾通知、電郵／推送通知（全站冇電郵發送機制；`resend-verification` 只用 GoTrue `auth.resend`）。通知只在會員登入後首頁 `/dashboard` 顯示。
- **唔改**後台會員管理（`/admin/members`、`/api/admin/members/**`）：本來就冇 select／顯示／更新 `id_last4`（見 §2.1），只改 `admin/members/page.tsx:37` 一句過時註解。
- **唔改**付款／成績審核、批量審核、點名、報名、排行榜、積分、優惠券、賽事、班表、小程式 `/api/mp/**`。
- **唔改** `admin_audit_log` 歷史紀錄（理由見 D11）。
- **唔改** `docs/plan-20261217-bulk-review.md`（歷史文件，內文提及舊 response 欄位屬當時事實，保持原文）。
- **唔保留** `id_last4` 備份表；**唔重寫** `schema.sql`（README 原則：新欄位一律開新 migration，唔改 bootstrap）。
- **唔碰** 兩個未追蹤目錄 `MuseWorkspace_shared_sql-chrome-*/`。

---

## 2. 現況事實（逐項「有／無」＋引用；已逐檔讀過）

### 2.1 `id_last4` 全站分佈總表

#### A. DB schema 與資料（**有**）

| # | 位置 | 有／無 | 證據 |
|---|---|---|---|
| A1 | `public.profiles.id_last4` 欄（`text`、nullable） | **有** | `supabase/migration-paid-events-1.sql:50-53`（`add column if not exists id_last4 text`）。基礎表 `supabase/schema.sql:45-56` 冇此欄（後補）。 |
| A2 | 欄註釋「身分證件號後四位…格式：4 位數字」 | **有** | `migration-paid-events-1.sql:59-60` |
| A3 | CHECK 約束 `profiles_id_last4_check`（`id_last4 is null or id_last4 ~ '^[0-9]{4}$'`） | **有** | `migration-paid-events-1.sql:75-83` |
| A4 | `auth.users.raw_user_meta_data` 內 `id_last4` key（舊會員） | **有（歷史）** | 舊版註冊 API 曾寫入 `options.data.id_last4`；現版 `src/app/api/auth/signup/route.ts:74-84` 只送 `display_name / full_name / gender / phone / instagram`，**新註冊唔再寫**。實際列數待 §3.3 ① 驗。 |
| A5 | `auth.identities.identity_data` 內 `id_last4` key | **推斷無（待線上驗證）** | GoTrue 唔會複製 user metadata 落 identity；清理腳本仍加防禦性清除（有就清，通常 0 列）。§3.3 ① 會實測。 |

#### B. `handle_new_user()` 三個歷史版本（**有**；跑新 migration 後只剩最新版）

| # | 檔案：行 | 備註 |
|---|---|---|
| B1 | `supabase/schema.sql:85-110` | 最初版，唔涉 id_last4（只搬 display_name／avatar_url） |
| B2 | `supabase/migration-paid-events-1.sql:501-570` | 首次引入：L512 宣告 `v_id_last4`、L528-532 清洗、L544／L554 insert、L564 comment |
| B3 | `supabase/migration-profile-auto-test-email.sql:48-116` | 加 `is_test`；保留 `v_id_last4`（L59、L75-79、L91、L101） |
| B4 | `supabase/migration-20261217-member-instagram.sql:59-136` | **現行最新版**：加 `instagram`（L70-71、L87-99、L110-121），但仍讀 `raw_user_meta_data ->> 'id_last4'` 並寫 `profiles.id_last4`（L87-91、L110、L120）。新 migration 以呢個版本為基準，只刪 id_last4 相關行。 |

#### C. 應用程式碼（**有**）

| # | 位置 | 有／無 | 證據 |
|---|---|---|---|
| C1 | `src/lib/types.ts` `HyroxAdminRegistrationRow.id_last4` | **有** | L212-213（註解「舊欄位…舊報名紀錄仍可能有值」） |
| C2 | `src/lib/types.ts` `Profile.id_last4?` | **有** | L252-253 |
| C3 | `src/app/api/admin/hyrox/registrations/route.ts` 契約註解 | **有** | L7（response 清單）、L24（個資註解） |
| C4 | 同上：`RawRow.profile.id_last4`、`PROFILE_COLUMNS`、回應映射 | **有** | L72、L105（`"display_name,full_name,gender,phone,id_last4"`）、L310（`id_last4: r.profile?.id_last4 ?? null`） |
| C5 | 同上：Instagram 支援（**已存在**，唔使新加） | 有 | L73-74、L106（`PROFILE_COLUMNS_WITH_INSTAGRAM`）、L210-232（`profileColumnExists("instagram")` 探測）、L311（`instagram: r.profile?.instagram ?? null`）、L261-274（42703 降級鏈） |
| C6 | `src/app/api/admin/hyrox/registrations/export/route.ts` 契約註解 | **有** | L9（「固定前段：…證件後四碼…」）、L490（2026-12-17 Instagram 註解） |
| C7 | 同上：`RawRow.profile.id_last4`、`PROFILE_COLUMNS` | **有** | L128、L135（含 `id_last4`） |
| C8 | 同上：CSV spec「證件後四碼」 | **有** | L496（`{ header: "證件後四碼", cell: (r) => textCell(r.profile?.id_last4 ?? "") }`） |
| C9 | 同上：CSV 已有 Instagram 欄＋探測＋降級 | **有** | L129-130、L136、L403-425、L457、L490-495 |
| C10 | `src/app/privacy/page.tsx` 文案 | **有** | L9（檔頭註解）、L22（metadata description）、L29（註冊時收集項目）、L47（用途表）、L66（保存期限） |
| C11 | `src/app/admin/members/page.tsx` 註解 | **有** | L37（「…會員名單（姓名／電話／身份證後四位）…」）——只係註解，實際 UI／API 冇 |
| C12 | `docs/plan-20261217-bulk-review.md` | 有（歷史文件） | 舊 response 欄位清單；**不改** |
| C13 | 其他註解提及（唔涉行為） | 有 | `src/app/dashboard/page.tsx:134`、`src/app/signup/SignupForm.tsx`、`src/app/auth/callback/route.ts:24`、`src/lib/profile-fields.ts` 檔頭、`src/components/hyrox/RegisterWizard.tsx`、`src/app/api/hyrox/register/route.ts`、`src/app/api/profile/complete/route.ts`、`src/app/complete-profile/**` 等（全部只係講「2026-12-17 起取代 id_last4」，可保留） |

#### D. 明確「**無**」（逐個查過，唔使改）

| 位置 | 有／無 | 查證 |
|---|---|---|
| `guard_profile_sensitive_fields()` | **無** | 最新版 `migration-schema-reconcile.sql:97-127` 只還原 `role / total_km / created_at / status / status_updated_at / is_test`（`points` 例外由 `app.points_rpc` 控制）。`instagram`、`id_last4`、`full_name`、`gender`、`phone` 都唔在保護範圍 → 會員可經 RLS 改自己嘅 instagram（與現有 display_name／phone 一致）。**新加兩個通知欄都唔使入護欄**（見 §3.1 安全註）。 |
| RLS `profiles_select_own_or_admin` / `profiles_update_own` / `profiles_insert_self` | **無**（唔提欄位） | `schema.sql:820-830`；只按 `auth.uid() = id` 判斷 → drop column 零影響。 |
| `POST/GET/DELETE /api/admin/members*`、`/api/admin/members/[id]/**` | **無** | `src/app/api/admin/members/route.ts` 全部 profiles select 只有：L318-319 `id, is_test`、L346-347 `id, admin_level`、L696-697 `admin_level`、L1110-1111 `role, display_name`、L1134-1135 `id`；全檔無 `id_last4`。 |
| RPC `admin_list_members` / `admin_get_member` / `admin_update_member` | **無** | `migration-admin-members-v2.sql:32-85,150-219`、`migration-admin-members.sql` 都係明列欄位（`member_id, display_name, email, role, points, total_km, created_at, last_sign_in_at, run_count, checkin_count, coupon_count`），唔涉 id_last4。`admin_set_member_role` 回 `public.profiles` composite（drop column 後自動跟隨，唔使改）。 |
| 後台會員管理 UI（`src/app/admin/members/**`：`MemberManager`、`MemberDrawer`、`MemberEditDialog`、`MemberCreateDialog`、`types.ts`） | **無** | grep 不見 `id_last4` / 身份證 / 證件；編輯只處理 display_name / phone / role / status。 |
| 後台 HYROX 名單／審核 UI：`src/app/admin/hyrox/PaymentReview.tsx`、`HyroxAdmin.tsx`、`src/components/hyrox/shared.ts`、`api.ts` | **無** | `PaymentReview.tsx` 顯示電話 L1541、Instagram L1541-1544；全檔無 `id_last4`。`HyroxAdminRegistrationRow` 只做 typing。 |
| `event_registrations` 表（報名快照） | **無** | 冇 `id_last4` 欄；名單係 join `profiles` 讀（`registrations/route.ts:109-114`）；問卷答案存 `custom_answers`／舊三欄。 |
| `admin_audit_log`／`writeAuditLog` 呼叫點 | **無** | `src/lib/audit.ts:36-65` 只 insert `actor_id/module/action/summary`；全部呼叫點摘要只有會員名／場次名／數量／狀態。 |
| 視圖（`public_leaderboard`、`monthly_leaderboard`、`site_stats`、`hyrox_*`、`event_roster*`、`race_*`、`session_seats` 等） | **無** | grep `supabase/*.sql` 無任何 view 引用 `id_last4` 或 `profiles.*`（全部明列欄位）。§3.3 ② `pg_depend` 會實測，預期 0 行。 |
| 其他 `from("profiles")` 查詢（44 處，`src/lib/queries.ts`、`rewards.ts`、`admin-guard.ts`、各 admin route） | **無** | grep `src` 只有 §C 列出嗰 3 個檔引用 `id_last4`。`select("*")` 查詢（如 `getCurrentProfile()`）drop column 後只係少一個 key，唔會報錯。 |
| `scripts/`、`seed.mjs`、`e2e-r6.mjs`、`package.json` | **無** | grep 0 命中。 |
| `/api/mp/**`（微信小程式） | **無** | grep 0 命中；`/api/mp/profile/route.js` 係小程式會員中心，同本項無關。 |
| `localStorage` / `sessionStorage` | **無**（全站 0 使用） | grep `src` 0 命中 → 所以 D4 揀 DB 欄，唔引入新前端儲存模式。 |
| 現成「公告／會員通知」機制 | **無** | `app_settings` 只有 `site_content / site_nav / site_contact / site_pages / site_blocks`（`migration-site-content.sql`）；`site_pages.dashboard` 只係 4 個空狀態文案（`src/lib/content.ts:507-512`，型別 L236-242）。`site_blocks` 係首頁 8 個區塊開關。→ 一次性會員通知唔適合硬塞入 CMS。 |

### 2.2 `profiles` 目前欄位（由 migrations 推導；線上現況以 §3.3 ③ 查詢為準）

| 欄位 | 來源 |
|---|---|
| `id, display_name, avatar_url, phone, role, points, total_km, is_test, created_at` | `supabase/schema.sql:45-56`（`is_test` 後補 L60-61） |
| `status, status_reason, status_updated_at` | `migration-admin-members-v2.sql:31-36` |
| `full_name, gender, id_last4` | `migration-paid-events-1.sql:50-53` |
| `admin_level` | `migration-admin-levels.sql:44-45` |
| `instagram` | `migration-20261217-member-instagram.sql:29-30` ＋ CHECK `profiles_instagram_check`（L35-52：`1–30 字 ^[A-Za-z0-9._]+$`） |

→ **冇**任何既有「提示已讀／通知已關閉」欄位可以重用；要新欄。

### 2.3 會員改自己資料嘅入口（現況）

- `/dashboard/profile`（`src/app/dashboard/profile/page.tsx`）係 Server Component：`getCurrentProfile()`（`server.ts:51-66`，`select("*")`，React `cache`）＋ `getCurrentUser()`；L206-210 傳 `email / displayName / phone` 畀 `ProfileForm`。
- `ProfileForm.tsx`（"use client"）：
  - L18-26 props `{ email, displayName, phone }`；
  - 「個人資料」form（L165-228）：L97-105 **直接** `supabase.from("profiles").update(patch).eq("id", user.id)`（patch 只有 `display_name` 同可選 `phone`），靠 RLS `profiles_update_own`，**唔經任何 API route**；
  - 「更改密碼」form（L230-290）；
  - **冇 Instagram 欄**。
- 其他會員端寫 `profiles` 嘅入口（全部已有 instagram）：`POST /api/profile/complete`（L63-84，`parseRealNameFields(body,"required")`，42703 時退回唔寫 instagram）；`POST /api/hyrox/register`（L243、L294-303，同款降級）；註冊 trigger `handle_new_user()`。
- `/complete-profile`：`page.tsx:35-40` `isComplete` 只計 `full_name / gender / phone`；L49-51 select `full_name, gender, phone, instagram`；L57 已齊料即 `redirect(target)` → **已齊料舊會員冇入口入呢頁**。
- `/api/profile/` 下目前只有 `complete/` 一支；`/api/mp/profile` 係小程式。
- 冇任何會員端通知已讀 API／元件。

### 2.4 現有提示條與可重用 UI

- `src/components/ProfileCompletionNotice.tsx:11-30`：`slab mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border border-cobalt/40 bg-cobalt/10 px-4 py-3`；`<p className="flex min-w-0 items-start gap-2 text-sm leading-relaxed text-blue-100">`；icon `IdCard`；文案 L20「補齊個人資料，報名活動時就不用再填」；連結 L22-27「去補填」。
- 呼叫端 `src/app/dashboard/page.tsx`：L28 import；L133-142 `needsProfileCompletion = !full_name || !gender`；L190 `{needsProfileCompletion && <ProfileCompletionNotice />}`。
- 頁面已 `export const dynamic = "force-dynamic"`（L38）。

### 2.5 降級慣例（實作者照抄呢套）

- `isMissingColumn(error)`：`42703` / `PGRST204` 或 message 命中 `/column .* does not exist|could not find the .*column/i`（`registrations/route.ts:126-133`、`export/route.ts:155-162`）。
- 「先探測再選欄」：`profiles` 探測 `select(column).limit(0)`（`registrations/route.ts:210-226`）。
- 寫入時 42703 退回唔寫新欄：`profile/complete/route.ts:74-84`、`hyrox/register/route.ts:294-303`。
- 功能未啟用回應：`jsonErr("<訊息>", "SCHEMA_OUTDATED", 503)`（`registrations/[id]/attendance/route.ts:183-195`）。
- 所有 Route Handler 所有方法都要回 JSON（H6）：未實作方法 `jsonMethodNotAllowed()` 405。

### 2.6 待線上驗證（只用 §3.3 唯讀查詢確認，唔改 DB）

1. `profiles.instagram`／`gender` 等欄是否存在（`migration-20261217-member-instagram.sql`、`migration-paid-events-1.sql` 有冇貼）。
2. `profiles.id_last4` 有值列數、`auth.users` metadata 有 `id_last4` 列數、`auth.identities` 列數。
3. 現行 `handle_new_user()` 原始碼有冇 `instagram`／`id_last4`。
4. SQL Editor 身分（`postgres`）對 `auth.users`／`auth.identities` 有冇 UPDATE 權限。

### 2.7 回答「後台名單／CSV 而家有冇 Instagram、有冇證件後四碼」

| 位置 | Instagram | 證件後四碼（id_last4） |
|---|---|---|
| `GET /api/admin/hyrox/registrations` | **有**（L311；有探測／降級） | **有**（L310；`PROFILE_COLUMNS` L105） |
| CSV export `GET /api/admin/hyrox/registrations/export` | **有**（L490-495） | **有**（L496，「證件後四碼」） |
| `PaymentReview.tsx`（`/admin/review?tab=hyrox`、`/admin/hyrox` 內嵌） | **有**（L1541-1544「Instagram 帳號」） | **無**（從來冇顯示） |
| 後台會員管理 `/admin/members` | 無（唔關事） | **無** |

---

## 3. DB 拆除方案

### 3.1 設計決定

- **徹底拆**（D1）：在同一個交易內完成「標記 → 清值 → 清 auth metadata → drop constraint → drop column → 換 `handle_new_user()` → `notify pgrst, 'reload schema'`」。任何一步失敗整個交易 rollback，唔會留低「清咗一半」狀態。
- **新欄位**（兩個，nullable timestamptz，唔含任何證件資料）：
  - `profiles.id_last4_purged_at`：清理當刻仍有 `id_last4` 資料嘅會員先有值（D2 標記）。用途：通知 target、事後對數。
  - `profiles.id_last4_notice_dismissed_at`：會員關閉通知（或成功補填 Instagram）嘅時間（D4）。用途：跨裝置記住已關閉。
  - **唔加入 `guard_profile_sensitive_fields()`**：呢兩欄唔係敏感資料；會員自行改自己嗰兩個 timestamp 冇任何安全影響（最多令自己唔見／見到提示）。如要經 PostgREST 直改，RLS 本身已限制只可改自己列。此決定寫明，避免實作者「順手」加護欄令 `PATCH /api/profile/instagram` 寫 `id_last4_notice_dismissed_at` 被還原。
- **前置守衛**：腳本開頭要求 `profiles` 已有 `full_name, gender, phone, instagram` 四欄（即已跑 `migration-paid-events-1.sql` 及 `migration-20261217-member-instagram.sql`）；唔齊即 `raise exception` 並 rollback，訊息直接叫站主先跑邊支。
- **可重跑（idempotent）**：第二次執行唔會報錯；`id_last4` 欄已唔存在時會略過清理／drop 部分；報告表會顯示 ①–⑥ 全部 0、⑦=1、⑧=1。

### 3.2 檔名與位置

`supabase/migration-20261217-purge-id-last4.sql`（新增；由 backend 實作者**逐字**抄 §3.4 全文，然後由**站主**貼上執行）。

### 3.3 執行前檢查（唯讀；站主喺 SQL Editor 逐段跑，結果抄低）

```sql
-- ① 三個儲存位置各有幾多列（記錄三個數字）
select 'profiles.id_last4 有值' as item, count(*) as rows
  from public.profiles where id_last4 is not null
union all
select 'auth.users.raw_user_meta_data 有 id_last4', count(*)
  from auth.users where raw_user_meta_data ? 'id_last4'
union all
select 'auth.identities.identity_data 有 id_last4', count(*)
  from auth.identities where identity_data ? 'id_last4';
```

- 預期：三行。第 1 行 = 有身份證後四位嘅會員數（N）；第 2 行 = 有 metadata key 嘅 auth 帳號數（M）；第 3 行 通常 0（I）。
- 若第 1 行報 `column "id_last4" does not exist`：即係欄位之前已被人手拆咗，可以跳去 §3.6 驗證；本檔仍可安全執行（會略過 §3 內 profiles 部分，只清 metadata／重建函式）。

```sql
-- ② 有冇 view／物化視圖依賴 profiles.id_last4（應回 0 行）
select distinct c.relname as dependent_object
  from pg_depend d
  join pg_rewrite r on r.oid = d.objid
  join pg_class   c on c.oid = r.ev_class
  join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
 where d.classid = 'pg_rewrite'::regclass
   and d.refobjid = 'public.profiles'::regclass
   and d.refobjsubid > 0
   and a.attname = 'id_last4'
   and c.relkind in ('v', 'm');
```

- 預期 **0 行**。若唔係 0 行：**停手**（`drop column` 會失敗），回報開發先處理依賴。

```sql
-- ③ 前提欄位（應回 4 行：full_name / gender / instagram / phone）
select column_name
  from information_schema.columns
 where table_schema = 'public' and table_name = 'profiles'
   and column_name in ('full_name', 'gender', 'phone', 'instagram')
 order by column_name;
```

- 預期 4 行。若少于 4 行（例如冇 `instagram`）→ 先執行 `supabase/migration-20261217-member-instagram.sql`（如缺 gender／full_name／phone 則先執行 `migration-paid-events-1.sql`），再重跑本檢查。

```sql
-- ④ 現行 handle_new_user() 版本（預期 true | true）
select prosrc like '%instagram%' as has_instagram,
       prosrc like '%id_last4%'  as has_id_last4
  from pg_proc
 where proname = 'handle_new_user' and pronamespace = 'public'::regnamespace;
```

```sql
-- ⑤ 權限：SQL Editor 身分要改得 auth 表（預期 postgres | true | true）
select current_user,
       has_table_privilege(current_user, 'auth.users', 'UPDATE')      as can_update_users,
       has_table_privilege(current_user, 'auth.identities', 'UPDATE') as can_update_identities;
```

- 若任一 `can_update_*` 為 `false`：**停手**，唔好執行 §3.4（需要 auth metadata 清理權限；回報開發另議）。

### 3.4 完整 SQL（`supabase/migration-20261217-purge-id-last4.sql`，逐字抄）

```sql
-- =============================================================
-- migration-20261217-purge-id-last4.sql
--
-- 站主要求（2026-12-17）：
--   「註冊已經取消填寫身份證後四位；請將之前註冊會員所填寫的身份證後四位資料拆除，
--     並在網站內通知舊會員資料已拆除，讓他們可選擇補填 Instagram 帳號（選填）。」
--
-- 本檔做四件事（全部在一個交易內；可重複執行）：
--   §0 前置守衛：profiles 必須已有 full_name / gender / phone / instagram
--      （即已執行 migration-paid-events-1.sql 與 migration-20261217-member-instagram.sql）
--   §1 報告表（temp，只存在於本交易）＋ profiles 新增兩個 nullable 通知欄：
--        id_last4_purged_at            timestamptz  — 清理當刻仍有身份證資料嘅會員標記
--        id_last4_notice_dismissed_at  timestamptz  — 會員關閉通知（或補填 IG）嘅時間
--   §2 清理：先報數 → 標記受影響會員 → 清空 profiles.id_last4 → 清 auth metadata
--   §3 拆除：drop constraint profiles_id_last4_check、drop column profiles.id_last4
--   §4 重寫 handle_new_user()：以 migration-20261217-member-instagram.sql 版本為基準，
--      只刪走 id_last4 相關行（宣告／清洗／insert 欄位與值），其餘逐字保留
--   §5 notify pgrst reload schema，最後 select 報告表（結果格 8 行）
--
-- 前置：
--   · migration-paid-events-1.sql、migration-20261217-member-instagram.sql 已執行
--   · 前後端已部署「唔再 select profiles.id_last4」嘅版本（部署次序見規格書 §3.8）
-- 執行身份：Supabase SQL Editor（postgres），需要 UPDATE auth.users / auth.identities 權限。
-- 備份：本檔唔保留任何備份表。執行前請跑規格書 §3.3 記低受影響列數；
--       要留底請站主自行在執行前離線匯出（本檔唔會做）。
-- 回滾：結構可還原（規格書 §3.10），已刪除嘅 id_last4 資料無法由 DB 還原。
-- 驗證：執行後跑規格書 §3.6；重跑本檔：報告 1–6 行變 0、7–8 行維持 1、無錯誤。
-- =============================================================

begin;

-- ------------------------------------------------------------
-- §0 前置守衛（唔滿足即整段 rollback，唔會改到一半）
-- ------------------------------------------------------------
do $$
declare
  v_missing text;
begin
  select string_agg(req.col, ', ' order by req.col)
    into v_missing
    from (values ('full_name'), ('gender'), ('phone'), ('instagram')) as req(col)
   where not exists (
     select 1 from information_schema.columns c
      where c.table_schema = 'public'
        and c.table_name   = 'profiles'
        and c.column_name  = req.col
   );

  if v_missing is not null then
    raise exception '缺少 profiles 欄位：%。請先執行 supabase/migration-paid-events-1.sql 及 supabase/migration-20261217-member-instagram.sql，再重跑本檔。', v_missing;
  end if;
end $$;

-- ------------------------------------------------------------
-- §1 報告表（temp；commit 時自動消失）＋ 兩個通知用欄位
-- ------------------------------------------------------------
create temp table _purge_report (
  ord  smallint,
  step text,
  n    bigint
) on commit drop;

alter table public.profiles
  add column if not exists id_last4_purged_at           timestamptz,
  add column if not exists id_last4_notice_dismissed_at timestamptz;

comment on column public.profiles.id_last4_purged_at is
  '2026-12-17 身份證後四位清理：非 null＝此會員清理當刻仍有 id_last4 資料（profiles 或 auth metadata），該資料已拆除。只用於判斷是否顯示站內通知，唔含任何證件資料。';
comment on column public.profiles.id_last4_notice_dismissed_at is
  '2026-12-17 清理通知：會員關閉 /dashboard 提示（或補填 Instagram）嘅時間；非 null＝唔再顯示。唔含任何證件資料。';

-- ------------------------------------------------------------
-- §2 清理資料（先報數、標記，後清空；若 id_last4 欄已唔存在就略過該部分）
-- ------------------------------------------------------------
do $$
declare
  v_has_id_last4       boolean;
  v_profiles_before    bigint := 0;
  v_meta_before        bigint := 0;
  v_marked             bigint := 0;
  v_profiles_cleared   bigint := 0;
  v_meta_cleared       bigint := 0;
  v_identities_cleared bigint := 0;
begin
  select exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'profiles' and column_name = 'id_last4'
  ) into v_has_id_last4;

  select count(*) into v_meta_before
    from auth.users
   where raw_user_meta_data ? 'id_last4';

  if v_has_id_last4 then
    select count(*) into v_profiles_before
      from public.profiles
     where id_last4 is not null;

    -- 標記「清理當刻仍有身份證資料」嘅會員（＝站內通知對象）
    update public.profiles p
       set id_last4_purged_at = now()
      from auth.users u
     where u.id = p.id
       and p.id_last4_purged_at is null
       and (p.id_last4 is not null or (u.raw_user_meta_data ? 'id_last4'));
    get diagnostics v_marked = row_count;

    -- 清空舊值（欄位在 §3 才 drop）
    update public.profiles
       set id_last4 = null
     where id_last4 is not null;
    get diagnostics v_profiles_cleared = row_count;
  end if;

  -- auth.users metadata 內嘅 id_last4（任何時候都跑；重跑應為 0 列）
  update auth.users
     set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) - 'id_last4'
   where raw_user_meta_data ? 'id_last4';
  get diagnostics v_meta_cleared = row_count;

  -- auth.identities（GoTrue 一般唔會寫 id_last4 落呢度；有就一併清，通常 0 列）
  update auth.identities
     set identity_data = identity_data - 'id_last4'
   where identity_data ? 'id_last4';
  get diagnostics v_identities_cleared = row_count;

  insert into pg_temp._purge_report (ord, step, n) values
    (1, '清理前：profiles.id_last4 有值（欄已唔存在時為 0）', v_profiles_before),
    (2, '清理前：auth.users metadata 有 id_last4', v_meta_before),
    (3, '已標記受影響會員（profiles.id_last4_purged_at）', v_marked),
    (4, '已清空 profiles.id_last4 嘅列數', v_profiles_cleared),
    (5, '已由 auth.users metadata 移除 id_last4 嘅列數', v_meta_cleared),
    (6, '已由 auth.identities 移除 id_last4 嘅列數', v_identities_cleared);

  raise notice 'id_last4 清理：profiles 前 %/後 %、metadata 前 %/後 %、標記 %、identities %',
    v_profiles_before, v_profiles_cleared, v_meta_before, v_meta_cleared,
    v_marked, v_identities_cleared;
end $$;

-- ------------------------------------------------------------
-- §3 拆除欄位與約束（先約束、後欄位；if exists 可重跑）
-- ------------------------------------------------------------
alter table public.profiles drop constraint if exists profiles_id_last4_check;
alter table public.profiles drop column if exists id_last4;

insert into pg_temp._purge_report (ord, step, n)
select 7, 'profiles.id_last4 欄位已唔存在（1＝已拆除）',
       case when not exists (
         select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'profiles'
            and column_name = 'id_last4'
       ) then 1 else 0 end;

-- ------------------------------------------------------------
-- §4 handle_new_user()：唔再讀／寫 id_last4，保留 instagram（選填）等其餘行為
--    基準：supabase/migration-20261217-member-instagram.sql:59-130
--    只刪走 id_last4 相關行（宣告 v_id_last4、清洗 block、insert 欄位與值）
-- ------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_display   text;
  v_full_name text;
  v_gender    text;
  v_phone     text;
  v_instagram text;
begin
  -- 顯示名稱：display_name → full_name → 電郵 @ 前綴
  v_display := nullif(btrim(coalesce(new.raw_user_meta_data ->> 'display_name', '')), '');

  v_full_name := nullif(btrim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), '');
  if v_full_name is not null
     and (char_length(v_full_name) < 2 or char_length(v_full_name) > 40) then
    v_full_name := null;
  end if;

  v_gender := lower(btrim(coalesce(new.raw_user_meta_data ->> 'gender', '')));
  if v_gender is null or v_gender not in ('male', 'female', 'undisclosed') then
    v_gender := null;
  end if;

  -- Instagram（選填）：去頭尾空白、去開頭 @；只收 1–30 字 A–Z a–z 0–9 . _，否則 null
  v_instagram := btrim(coalesce(new.raw_user_meta_data ->> 'instagram', ''));
  v_instagram := ltrim(v_instagram, '@');
  if v_instagram !~ '^[A-Za-z0-9._]{1,30}$' then
    v_instagram := null;
  end if;

  v_phone := regexp_replace(
               coalesce(new.raw_user_meta_data ->> 'phone', ''), '[\s\-()]', '', 'g');
  -- 國碼只在後面剛好還有 8 位數字時才剝掉（lookahead），
  -- 避免把剛好以 853 開頭的 8 位本地號碼誤切成 5 位。
  v_phone := regexp_replace(v_phone, '^\+?853(?=[0-9]{8}$)', '');
  if v_phone !~ '^[0-9]{8}$' then
    v_phone := null;
  end if;

  insert into public.profiles (
    id, display_name, avatar_url, role, full_name, gender, phone, instagram, is_test
  )
  values (
    new.id,
    coalesce(v_display, v_full_name, split_part(coalesce(new.email, ''), '@', 1)),
    new.raw_user_meta_data ->> 'avatar_url',
    'member',
    v_full_name,
    v_gender,
    v_phone,
    v_instagram,
    -- 本專案的測試帳號一律用 @nokiatest.com；用網域後綴比對，
    -- 不用 ilike '%nokiatest%'（避免有人用 nokiatest@evil.com 冒充）。
    lower(split_part(coalesce(new.email, ''), '@', 2)) = 'nokiatest.com'
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

comment on function public.handle_new_user() is
  '註冊時建立 profiles 列（實名／性別／電話／Instagram 選填正規化）。2026-11-22 起：@nokiatest.com 帳號自動標記 is_test=true；2026-12-17 起停收並拆除證件後四位欄位，只寫 instagram（選填）。';

insert into pg_temp._purge_report (ord, step, n)
select 8, 'handle_new_user() 已更新（唔含 id_last4、含 instagram）',
       case when exists (
         select 1 from pg_proc
          where proname = 'handle_new_user'
            and pronamespace = 'public'::regnamespace
            and prosrc like '%instagram%'
            and prosrc not like '%id_last4%'
       ) then 1 else 0 end;

-- ------------------------------------------------------------
-- §5 通知 PostgREST 重新載入 schema cache，並輸出報告（結果格 8 行）
-- ------------------------------------------------------------
notify pgrst, 'reload schema';

select ord, step, n from pg_temp._purge_report order by ord;

commit;
```

> 實作注意：函式本體內**唔可以**出現 `id_last4` 字串（連註解都唔好），因為 §4 嘅自我檢查用 `prosrc not like '%id_last4%'` 判斷；上面已用中文「證件後四位」代替。

### 3.5 預期輸出（第一次執行）

**結果格 8 行**（`ord | step | n`）：

| ord | step | n 預期 |
|---|---|---|
| 1 | 清理前：profiles.id_last4 有值（欄已唔存在時為 0） | N ＝ §3.3 ① 第 1 行 |
| 2 | 清理前：auth.users metadata 有 id_last4 | M ＝ §3.3 ① 第 2 行 |
| 3 | 已標記受影響會員（profiles.id_last4_purged_at） | K ＝ 有 `profiles.id_last4` 或 metadata 有 `id_last4` 嘅**去重會員數**（≤ N＋M；若所有 auth 帳號都有 profile，通常 K ≥ max(N, M)） |
| 4 | 已清空 profiles.id_last4 嘅列數 | ＝ ① 嘅 N |
| 5 | 已由 auth.users metadata 移除 id_last4 嘅列數 | ＝ ① 嘅 M |
| 6 | 已由 auth.identities 移除 id_last4 嘅列數 | ＝ ① 第 3 行（通常 0） |
| 7 | profiles.id_last4 欄位已唔存在（1＝已拆除） | 1 |
| 8 | handle_new_user() 已更新（唔含 id_last4、含 instagram） | 1 |

**NOTICE（如有顯示）**：`id_last4 清理：profiles N/N、metadata M/M、標記 K、identities I`。

**重跑（第二次執行同一段）**：無錯誤；第 1–6 行全 0、第 7 行 = 1、第 8 行 = 1。

### 3.6 執行後驗證（跑完即做）

```sql
-- (a) 欄位現況：應回 2 行（id_last4_notice_dismissed_at、id_last4_purged_at）；冇 id_last4
select column_name
  from information_schema.columns
 where table_schema = 'public' and table_name = 'profiles'
   and column_name in ('id_last4', 'id_last4_purged_at', 'id_last4_notice_dismissed_at')
 order by column_name;

-- (b) 約束：應 0 行
select conname from pg_constraint where conname = 'profiles_id_last4_check';

-- (c) metadata 殘留：兩個都應為 0
select (select count(*) from auth.users      where raw_user_meta_data ? 'id_last4') as users_with_id_last4,
       (select count(*) from auth.identities where identity_data     ? 'id_last4') as identities_with_id_last4;

-- (d) handle_new_user：應 false | true
select prosrc like '%id_last4%' as still_mentions_id_last4,
       prosrc like '%instagram%'  as writes_instagram
  from pg_proc
 where proname = 'handle_new_user' and pronamespace = 'public'::regnamespace;

-- (e) 通知 / 對數：affected_marked 應 = 結果格第 3 行 K；notice_pending ≤ affected_marked
select count(*) filter (where id_last4_purged_at is not null) as affected_marked,
       count(*) filter (where id_last4_purged_at is not null
                          and id_last4_notice_dismissed_at is null
                          and coalesce(btrim(instagram), '') = '') as notice_pending
  from public.profiles;
```

亦可（可選）用 `select prosrc from pg_proc where proname='handle_new_user' and pronamespace='public'::regnamespace;` 肉眼睇一次函式本體。

### 3.7 站主操作步驟（Supabase SQL Editor）

1. 確認部署次序（§3.8）：**先**部署本批前後端 code（或已部署），**後**貼 SQL；兩步喺同一維護窗口做。
2. Supabase Dashboard → 專案 `yaacbsdltqfdzwmawzes` → **SQL Editor** → New query。
3. 先跑 §3.3 嘅 ①–⑤（唯讀）：
   - 抄低 ① 三個數字（N / M / I）；
   - ② 必須 0 行；③ 必須 4 行；⑤ `can_update_users` 同 `can_update_identities` 必須 `true`；
   - ③ 少于 4 行 → 先跑 `migration-20261217-member-instagram.sql`（或 `migration-paid-events-1.sql`）再返嚟；
   - 任何一項唔合 → **停手**回報，唔好跑下一步。
4. 開另一個 New query：由 `begin;` 到 `commit;` 整段貼上 §3.4 全文（唔好只揀部分行）→ **Run**。
   - 預期唔會出紅字；結果格見 §3.5 嘅 8 行；對照 N / M / I。
   - 如果出錯：整個交易已 rollback，DB 原封不動；抄低錯誤訊息回報（唔好重覆亂試）。
5. 開 New query，跑 §3.6 (a)–(e)，對照預期：
   - (a) 2 行、(b) 0 行、(c) 0 與 0、(d) `false | true`、(e) `affected_marked = K`。
6. （可選但建議）再貼一次 §3.4 全文 → 確認重跑冪等：1–6 行全 0、7=1、8=1、無錯誤。
7. 網頁快速確認（唔寫任何資料）：
   - 後台 HYROX 報名名單（`/admin/review?tab=hyrox`）載入正常（唔再 500）；
   - CSV 匯出正常，header 冇「證件後四碼」；
   - 用一個受影響舊會員帳號登入 `/dashboard` 應見到通知條（如佢未填 IG 且未關閉）；
   - 新開一個測試帳號註冊（可唔填 IG）→ 成功、`profiles` 有列、`instagram` null。
8. 至此前後端 + DB 完成。`README-執行順序.md` 可補一行紀錄（可選、非必要）。

### 3.8 部署次序（**code 先，SQL 後**）與每一步嘅保證

| 步驟 | 動作 | 之後系統狀態（必須全部成立） |
|---|---|---|
| 0 | （如未上線）先部署 `b2074ca` 或聯同本批一齊部署 | 註冊 API 唔再送 `id_last4`（`signup/route.ts:74-84`）。 |
| 1 | **部署 code**：§6 全部程式改動（API／types／UI／privacy／admin routes） | **SQL 未貼**（`profiles.id_last4` 仍在、舊 `handle_new_user()` 仍在）之下：<br>・Admin 名單 API／CSV 已唔 select `id_last4` → 正常 200，只係少咗嗰欄；<br>・`instagram` 欄若已存在 → 正常；若未存在 → 既有探測降級（名單照出，Instagram 回 null／CSV 空）；<br>・`PATCH /api/profile/instagram`：`instagram` 欄未存在 → 503 `SCHEMA_OUTDATED`（前端顯示錯誤，唔 crash）；已存在 → 正常，但 `id_last4_notice_dismissed_at` 未存在 → 自動降級只寫 `instagram`（`notice_dismissed:false`）；<br>・`POST /api/profile/id-last4-notice` → 503 `SCHEMA_OUTDATED`；<br>・`/dashboard` 通知：`id_last4_notice_dismissed_at` 欄未存在 → `hasOwnProperty` false → **唔顯示**（唔會講錯事實）；<br>・註冊／報名／profile/complete／名稱電話更新：全部照舊正常（舊 trigger 仍寫 `id_last4` 欄，但註冊 API 唔再送值 → 只寫 null）。 |
| 2 | **站主貼 §3.4 SQL** | ・drop 欄／換 trigger 後：所有 code 已唔引用 `id_last4` → 零 42703；<br>・`/dashboard` 通知：欄存在，受影響＋未填 IG＋未關閉嘅會員見到；<br>・`PATCH /api/profile/instagram` 正常連 `id_last4_notice_dismissed_at` 一齊寫；<br>・新註冊用新 `handle_new_user()`（唔再寫 `id_last4`、寫 `instagram`）。 |
| 3 | Smoke（§3.7 第 7 步 ＋ §7 驗收） | — |

**錯序（SQL 先、code 後）會點**：舊 code 仍然 `select profiles(...,id_last4)`（`registrations/route.ts:105`、`export/route.ts:135`）→ PostgREST 42703；兩支 route 嘅降級鏈（`registrations/route.ts:261-274`、`export/route.ts:450-471`）剝到最後仍帶 `id_last4` → 管理員名單同 CSV 匯出會 **500**，直至 code 部署為止。註冊／會員端其餘功能唔受影響（新 trigger 已唔提 id_last4）。所以次序必須 **code → SQL**；如不幸反咗，立即部署 code 即恢復。

### 3.9 重跑（冪等）行為

- 第二次執行：§0 守衛通過；§1 `add column if not exists` no-op；§2 `v_has_id_last4=false` → 略過 profiles 部分，metadata／identities UPDATE 0 列；`drop constraint/drop column if exists` no-op；`create or replace function` 覆寫同一版本；報告 1–6 = 0、7 = 1、8 = 1。
- 唔會重設已標記嘅 `id_last4_purged_at`、唔會清 `id_last4_notice_dismissed_at`（`update … where p.id_last4_purged_at is null` 只限未標記；且欄已唔存在時連 update 都唔跑）。

### 3.10 回滾（若 drop column 之後要還原結構）

```sql
-- 只還原「結構」；已刪除嘅 id_last4 舊值無法由 DB 還原
begin;
alter table public.profiles add column if not exists id_last4 text;
do $$ begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'profiles_id_last4_check' and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_id_last4_check
      check (id_last4 is null or id_last4 ~ '^[0-9]{4}$');
  end if;
end $$;
commit;
```

還原後再重跑 `supabase/migration-20261217-member-instagram.sql` 可把 `handle_new_user()` 還原為「會讀寫 id_last4」嘅舊版（該檔冪等，會 recreate 函式；屆時欄位已加返所以 insert 可行）。**已清除嘅資料唔會返嚟**；`id_last4_purged_at`／`id_last4_notice_dismissed_at` 兩欄可保留（無害）。

---

## 4. API／型別契約

### 4.1 `PATCH /api/profile/instagram`（新增）

- **檔案**：`src/app/api/profile/instagram/route.ts`
- **用途**：登入會員更新自己嘅 Instagram 帳號（選填；可清空）。
- **權限**：只改自己。`user.id` 一律由 `supabase.auth.getUser()` 取得；body 內任何 `id` / `user_id` / `member_id` **忽略唔讀**；UPDATE 同時 `.eq("id", user.id)` ＋ 既有 RLS `profiles_update_own`（`schema.sql:825-827`）雙重限制；`guard_profile_sensitive_fields()` 唔保護 `instagram` 同兩個通知欄（§2.1 D）。
- **方法**：只實作 `PATCH`；`GET`／`POST`／`PUT`／`DELETE` 一律 405 `jsonMethodNotAllowed()`（`{"ok":false,"error":"不支援此方法。","code":"VALIDATION"}`）。
- **請求**：
  - Headers：Supabase session cookie；`Content-Type: application/json`
  - Body：`{ "instagram": string | null }`（必須有 own property `instagram`）
  - `null` → 清空；`""` 或全空白 → 清空（存 `null`）；字串 → trim → 去掉開頭所有 `@` → 非空就必須符合 `INSTAGRAM_RE = /^[A-Za-z0-9._]{1,30}$/`（`src/lib/profile-fields.ts`）。
- **處理順序（固定，QA 對照）**：

| 步 | 條件 | 回應 |
|---|---|---|
| 1 | `!isSupabaseConfigured` | 400 `{"ok":false,"error":"尚未連接 Supabase。","code":"SUPABASE_NOT_CONFIGURED"}`（`jsonNotConfigured()`） |
| 2 | `createClient()` 回 null | 500 `jsonInternal("PATCH /api/profile/instagram client")` |
| 3 | `getUser()` 無 user | 401 `{"ok":false,"error":"登入逾期，請重新登入。","code":"UNAUTHENTICATED"}`（`jsonUnauthenticated()`） |
| 4 | `readJson(request)` 回 null（空 body／非 JSON／JSON 非 object） | 400 `{"ok":false,"error":"資料格式錯誤。","code":"VALIDATION"}`（`jsonBadJson()`） |
| 5 | `!Object.prototype.hasOwnProperty.call(body, "instagram")` | 400 `{"ok":false,"error":"請檢查表單內容。","code":"VALIDATION","fields":{"instagram":"缺少 instagram 欄位。"}}`（`jsonValidation({ instagram: "缺少 instagram 欄位。" })`） |
| 6 | `value !== null && typeof value !== "string"` | 400 `jsonValidation({ instagram: IG_MSG })` |
| 7 | 正規化：`const cleaned = (value ?? "").trim().replace(/^@+/, "")`；`cleaned !== "" && !INSTAGRAM_RE.test(cleaned)` | 400 `jsonValidation({ instagram: IG_MSG })` |
| 8 | `const instagram = cleaned === "" ? null : cleaned; const nowIso = new Date().toISOString();` | — |
| 9 | 第一次 update | 見下方 code |
| 10 | 第一次 error 為 `42703` 或 `PGRST204`（欄未存在） | 降級：`update({ instagram }).eq("id", user.id).select("id")` 再試 |
| 11 | 降級後仍 `42703`/`PGRST204` | 503 `jsonErr("Instagram 欄位尚未啟用，請先執行 supabase/migration-20261217-member-instagram.sql。", "SCHEMA_OUTDATED", 503)` |
| 12 | 其他 `error.code` 為 `23514` 或 `22001`（CHECK／長度） | 400 `jsonValidation({ instagram: IG_MSG })` |
| 13 | 其他 `error` | 500 `jsonInternal("PATCH /api/profile/instagram update", error)` |
| 14 | `data` 為空 array（更新 0 列） | 404 `jsonNotFound("找不到你的會員資料，請重新登入後再試。")` |
| 15 | 成功 | 200（見下） |
| 16 | 任何未預期 throw | 500 `jsonInternal("PATCH /api/profile/instagram", err)` |

`IG_MSG = "Instagram 帳號只能包含英文字母、數字、底線與點，最多 30 字。"`（與 `SignupForm.tsx`／`CompleteProfileForm.tsx` 逐字相同）。

- **第一次 update payload**（`nowIso` 用 ISO 8601 UTC，即 `new Date().toISOString()`）：

```ts
const patch =
  instagram !== null
    ? { instagram, id_last4_notice_dismissed_at: nowIso }
    : { instagram };
let res = await supabase.from("profiles").update(patch).eq("id", user.id).select("id");
```

  說明：補填了 Instagram（非 null）就順手把 `id_last4_notice_dismissed_at` 一齊蓋上時間——日後會員再清空 Instagram，通知唔會無啦啦再彈；清空（null）就只寫 `instagram`（唔蓋 dismissed）。
- **降級（未貼 purge SQL 但已貼 instagram migration）**：`id_last4_notice_dismissed_at` 未存在 → 42703／PGRST204 → 退回 `update({ instagram })`，成功回 `notice_dismissed: false`。
- **200 回應**：
  - 補填／更新：`{"ok":true,"instagram":"msw_runner","notice_dismissed":true}`
  - 清空：`{"ok":true,"instagram":null,"notice_dismissed":false}`
  - `instagram`：正規化後真正寫入 DB 嘅值（`string | null`）
  - `notice_dismissed`：今次請求有冇成功寫入 `id_last4_notice_dismissed_at`（`instagram !== null` 且未觸發降級 → `true`；否則 `false`）
- **安全**：錯誤訊息不含 SQL／表名／他人資料；只更新 `instagram` 同 `id_last4_notice_dismissed_at` 兩欄（不碰 role／points／total_km／status／is_test／full_name／gender／phone）。

### 4.2 `POST /api/profile/id-last4-notice`（新增）

- **檔案**：`src/app/api/profile/id-last4-notice/route.ts`
- **用途**：會員在 `/dashboard` 關閉「身份證後四位已拆除」提示條（記入自己 profile）。
- **方法**：只實作 `POST`；`GET`／`PUT`／`PATCH`／`DELETE` → 405 `jsonMethodNotAllowed()`。
- **請求**：Headers：session cookie、`Content-Type: application/json`；Body：`{}`（必須係合法 JSON object；唔讀任何欄位）。
- **處理順序**：

| 步 | 條件 | 回應 |
|---|---|---|
| 1 | `!isSupabaseConfigured` | 400 `jsonNotConfigured()` |
| 2 | `createClient()` 回 null | 500 `jsonInternal("POST /api/profile/id-last4-notice client")` |
| 3 | `getUser()` 無 user | 401 `jsonUnauthenticated()` |
| 4 | `readJson(request)` 回 null | 400 `jsonBadJson()` |
| 5 | 寫入 | `.from("profiles").update({ id_last4_notice_dismissed_at: nowIso }).eq("id", user.id).select("id")` |
| 6 | error `42703`／`PGRST204`（purge SQL 未貼） | 503 `jsonErr("身份證資料清理通知尚未啟用，請先執行 supabase/migration-20261217-purge-id-last4.sql。", "SCHEMA_OUTDATED", 503)` |
| 7 | 其他 error | 500 `jsonInternal("POST /api/profile/id-last4-notice update", error)` |
| 8 | `data` 空 array | 404 `jsonNotFound("找不到你的會員資料，請重新登入後再試。")` |
| 9 | 成功 | 200 `{"ok":true,"dismissed_at":"<ISO 8601 UTC>"}`（同寫入值一致） |
| 10 | 未預期 throw | 500 `jsonInternal("POST /api/profile/id-last4-notice", err)` |

- **冪等**：重覆呼叫每次都 200，`dismissed_at` 更新為最新時間；唔會出錯。
- **權限**：只改自己列（同 4.1 同一套 session ＋ RLS）。

### 4.3 既有 admin API 變更（移除 `id_last4`）

#### A. `GET /api/admin/hyrox/registrations?event_id=<uuid>`（`src/app/api/admin/hyrox/registrations/route.ts`）

| 行 | 現在 | 改後 |
|---|---|---|
| L7 註解 | `registration_id, display_name, full_name, gender, phone, id_last4, instagram,` | `registration_id, display_name, full_name, gender, phone, instagram,` |
| L24 註解 | `個資（姓名／電話／證件後四位）只在這裡回給已授權管理員` | `個資（姓名／電話／Instagram）只在這裡回給已授權管理員` |
| L72 | `id_last4: string \| null;` | **刪除此行** |
| L105 | `const PROFILE_COLUMNS = "display_name,full_name,gender,phone,id_last4";` | `const PROFILE_COLUMNS = "display_name,full_name,gender,phone";` |
| L310 | `id_last4: r.profile?.id_last4 ?? null,` | **刪除此行** |

- 回應 `registrations[]` 新 exact key 清單（順序照現時映射）：`registration_id, display_name, full_name, gender, phone, instagram, group_pref, weekly_freq, longest_run, selected_tier_id, selected_tier_label, custom_answers, payment_status, payment_amount_cents, admin_note, created_at, proof_url, attended_at`。**冇 `id_last4` key**（唔係 null，係唔存在）。
- 其他一律不變：`event{id,title,registration_config}`、`tier_summary[]`、`truncated`；`instagram` 探測／降級邏輯（L210-274）原封不動（改完 `PROFILE_COLUMNS` 後第一次查詢唔再含 id_last4，前後 SQL 版本都 200）。

#### B. `GET /api/admin/hyrox/registrations/export?event_id=<uuid>&type=roster`（`src/app/api/admin/hyrox/registrations/export/route.ts`）

| 行 | 現在 | 改後 |
|---|---|---|
| L9 註解 | `固定前段：會員名稱、姓名、性別、電話、證件後四碼、所選方案、應付金額 (MOP)` | `固定前段：會員名稱、姓名、性別、電話、Instagram、所選方案、應付金額 (MOP)` |
| L128 | `id_last4: string \| null;` | **刪除此行** |
| L135 | `const PROFILE_COLUMNS = "display_name,full_name,gender,phone,id_last4";` | `const PROFILE_COLUMNS = "display_name,full_name,gender,phone";` |
| L490 註解 | `// 2026-12-17：新收 Instagram 帳號（選填；取代身份證後四位）。舊欄位保留，唔丟舊資料。` | `// 2026-12-17：新收 Instagram 帳號（選填）；原「證件後四碼」欄已於同日拆除（migration-20261217-purge-id-last4.sql）。` |
| L496 | `{ header: "證件後四碼", cell: (r) => textCell(r.profile?.id_last4 ?? "") },` | **刪除此行** |

- **CSV header 改前 → 改後**（固定前段）：
  - 改前：`會員名稱, 姓名, 性別, 電話, Instagram, 證件後四碼, 所選方案, 應付金額 (MOP)`
  - 改後：`會員名稱, 姓名, 性別, 電話, Instagram, 所選方案, 應付金額 (MOP)`
  - 中段動態題目／`[歷史欄位]`、固定後段（`付款狀態, 免責聲明同意時間, 報名時間, 出席, 管理員備註`）**完全不變**；欄名順序其餘不變。
- 資料列：每列少一格（原證件後四碼格）；`Instagram` 格照舊 `textCell(r.profile?.instagram ? "@" + … : "")`；`csvCell`／`phoneCell` 防注入不變。
- 降級邏輯（L403-471）不變：instagram 欄未存在照吐空 Instagram 欄、唔會 500。

#### C. `src/lib/types.ts`

| 行 | 現在 | 改後 |
|---|---|---|
| L212-213 | `/** 舊欄位（2026-12-17 起唔再收集；舊報名紀錄仍可能有值） */` ＋ `id_last4: string | null;` | **整段刪除**（`HyroxAdminRegistrationRow`） |
| L214-215 | `/** Instagram 帳號（選填；2026-12-17 取代 id_last4；migration 未貼時為 undefined） */` ＋ `instagram?: string | null;` | 保留（可把註解改為「2026-12-17 起取代已拆除的 id_last4」） |
| L252-253 | `/** 身分證件號後四位（2026-12-17 起停收；舊資料保留） */` ＋ `id_last4?: string | null;` | **整段刪除**（`Profile`） |
| L254-255 之後 | — | 新增兩欄（見下） |

`Profile` 新增：

```ts
  /** 身份證後四位清理標記：非 null＝清理當刻仍有 id_last4 資料（已拆除）。migration-20261217-purge-id-last4.sql 未貼時 undefined */
  id_last4_purged_at?: string | null;
  /** 清理通知已關閉（或已補填 Instagram）時間；未貼 migration 時 undefined */
  id_last4_notice_dismissed_at?: string | null;
```

> 實作者注意：`HyroxAdminRegistrationRow` 由 `PaymentReview.tsx`（經 `components/hyrox/shared.ts`）使用；已 grep 全 `src` 冇任何地方讀 `row.id_last4`，刪欄唔會爆 type。`Profile.id_last4` 同樣 0 使用。

### 4.4 不變更嘅契約（明確列出，避免誤改）

- `POST /api/auth/signup`：現版只送 `display_name, full_name, gender, phone, instagram`（L74-84）；唔改。
- `POST /api/profile/complete`：已有 instagram（L68-84）同 42703 降級；唔改。
- `POST /api/hyrox/register`：已有 instagram 同降級；唔改。
- `/api/admin/members/**`、`admin_list_members` 等 RPC：冇 id_last4；唔改。
- `/api/mp/**`：唔改。
- `GET /api/admin/hyrox/registrations` 嘅 `event`、`tier_summary`、`truncated`、付款／方案／問卷欄位：不變。

---

## 5. 前端 UI 規格

### 5.1 `/dashboard` 通知條：`IdLast4RemovedNotice`

#### 5.1.1 新檔 `src/lib/member-notices.ts`（純函式，前後端都用得）

```ts
/**
 * 2026-12-17 「身份證後四位」清理通知：對象判斷（純函式）。
 * 條件全部成立先顯示：
 *  ① profile 物件真係有 `id_last4_notice_dismissed_at` 呢個 key（＝清理 SQL 已貼；未貼時 select("*") 唔會回呢個 key）
 *  ② 未關閉（dismissed_at 為 null／空）
 *  ③ 係受影響會員（id_last4_purged_at 有值）
 *  ④ 未填 Instagram（instagram 空白）
 */
export type IdLast4NoticeProfile = {
  id_last4_purged_at?: string | null;
  id_last4_notice_dismissed_at?: string | null;
  instagram?: string | null;
};

export function shouldShowIdLast4Notice(
  profile: IdLast4NoticeProfile | null | undefined
): boolean {
  if (!profile) return false;
  if (!Object.prototype.hasOwnProperty.call(profile, "id_last4_notice_dismissed_at")) return false;
  if (profile.id_last4_notice_dismissed_at) return false;
  if (!profile.id_last4_purged_at) return false;
  if ((profile.instagram ?? "").trim() !== "") return false;
  return true;
}
```

#### 5.1.2 新檔 `src/components/IdLast4RemovedNotice.tsx`（`"use client"`）

- **Props**：`{ href?: string }`，預設 `"/dashboard/profile#instagram"`。
- **文案（逐字，唔可以改標點）**：
  - 正文：`你之前填寫的身份證後四位資料，已從你的帳戶中刪除。你可以選擇補填 Instagram 帳號（選填，不填也可如常使用）。`
  - 連結：`去填寫`
  - 按鈕：`知道了`（`aria-label="關閉通知"`）
- **行為**：
  - 初始 `hidden=false`；`hidden === true` 時 `return null`（整條由 DOM 移除）。
  - 撳「知道了」：`if (dismissing) return; setDismissing(true); setHidden(true);`（**即時隱藏**，唔等 network、唔擋操作）→ `fetch("/api/profile/id-last4-notice", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })`，包 try/catch 靜默（失敗都唔顯示錯誤；本頁已隱藏，下次 reload 會再見到，可接受）→ finally `setDismissing(false)`。
  - 唔呼叫 `router.refresh()`（唔需要；DB 已寫與否都唔影響當前畫面）。
- **結構／class（照抄；Tailwind 4）**：

```tsx
"use client";
import { useState } from "react";
import Link from "next/link";
import { AtSign } from "lucide-react";

export function IdLast4RemovedNotice({
  href = "/dashboard/profile#instagram",
}: {
  href?: string;
}) {
  const [hidden, setHidden] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  if (hidden) return null;

  async function dismiss() {
    if (dismissing) return;
    setDismissing(true);
    setHidden(true);
    try {
      await fetch("/api/profile/id-last4-notice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
    } catch {
      // 靜默：本頁已隱藏；網絡恢復後 reload 可能會再見一次，可接受
    } finally {
      setDismissing(false);
    }
  }

  return (
    <div
      role="region"
      aria-label="會員通知"
      className="slab mt-6 flex flex-col gap-3 border border-cobalt/40 bg-cobalt/10 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
    >
      <p className="flex min-w-0 flex-1 items-start gap-2 text-sm leading-relaxed text-blue-100">
        <AtSign size={17} aria-hidden className="mt-0.5 shrink-0 text-accent-blue" />
        <span className="min-w-0 break-words">
          你之前填寫的身份證後四位資料，已從你的帳戶中刪除。你可以選擇補填 Instagram 帳號（選填，不填也可如常使用）。
        </span>
      </p>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Link
          href={href}
          className="inline-flex min-h-11 items-center px-1 text-sm font-semibold text-accent-blue underline-offset-4 transition hover:text-white hover:underline"
        >
          去填寫
        </Link>
        <button
          type="button"
          onClick={dismiss}
          disabled={dismissing}
          aria-label="關閉通知"
          className="btn-base btn-ghost min-h-11 px-4 text-sm"
        >
          知道了
        </button>
      </div>
    </div>
  );
}
```

- **視覺**：外殼同 `ProfileCompletionNotice` 同一個 cobalt 提示條語言（`slab`／`border-cobalt/40`／`bg-cobalt/10`）； icon 用 `AtSign`（`lucide-react` 有；`Instagram` 品牌 icon 呢個版本冇 export，唔好用）。兩條同時出現時上下排列、各有自己 icon 同文案，唔會混淆。
- **可及性**：外層 `role="region" aria-label="會員通知"`；icon `aria-hidden`；連結／按鈕都係原生可聚焦元素、`min-h-11`（44px）觸控高度；按鈕有 `aria-label="關閉通知"`（視覺文字「知道了」）；錯誤／狀態唔需要 live region（初始就有內容）。
- **佈局**：
  - `390px`（手機）：`flex-col` → 文案在上、兩個動作（`去填寫`、`知道了`）在下排一行，`flex-wrap` 防爆版；提示條左右 `px-4` 同頁面容器對齊，無橫向滾動。
  - `1440px`（桌面）：`sm:flex-row sm:items-center sm:justify-between` → 文案一行（夠位）／必要時換行，動作出現在右側。
- **關閉狀態持久化**：由 DB 欄 `id_last4_notice_dismissed_at` 決定（D4）；同一帳號喺其他裝置／無痕視窗都唔會再見到。

#### 5.1.3 `src/app/dashboard/page.tsx` 改動

- L28 附近新增 imports：
  - `import { IdLast4RemovedNotice } from "@/components/IdLast4RemovedNotice";`
  - `import { shouldShowIdLast4Notice } from "@/lib/member-notices";`
- L133-142 之後（`needsProfileCompletion` 計算完）新增：
  ```ts
  // 2026-12-17：身份證後四位清理通知（只限清理當刻受影響、未填 IG、未關閉、已貼清理 SQL 嘅會員）
  const showIdLast4Notice = shouldShowIdLast4Notice(profile);
  ```
- L190 之後新增一行（**排喺 `ProfileCompletionNotice` 之後**：補齊實名較 actionable，先顯示）：
  ```tsx
  {showIdLast4Notice && <IdLast4RemovedNotice />}
  ```
- 其餘 `/dashboard` 內容零改動。

### 5.2 `/dashboard/profile` Instagram 欄位

#### 5.2.1 `src/app/dashboard/profile/page.tsx`

L206-210 `<ProfileForm … />` 加一個 prop：

```tsx
<ProfileForm
  email={user?.email ?? ""}
  displayName={profile?.display_name ?? profile?.full_name ?? ""}
  phone={profile?.phone ?? ""}
  instagram={profile?.instagram ?? ""}
/>
```

（`instagram` 欄未存在時 `profile.instagram` 係 `undefined` → `""`，唔會報錯。頁面已有 `dynamic = "force-dynamic"`。）

#### 5.2.2 `ProfileForm.tsx`

- **Props**：`{ email: string; displayName: string; phone: string; instagram: string }`（新增 `instagram: string` 必填 prop；全站只有 profile page 一個呼叫點）。
- **imports 新增**：`INSTAGRAM_RE` from `@/lib/profile-fields`。
- **本地常數**：`const IG_MSG = "Instagram 帳號只能包含英文字母、數字、底線與點，最多 30 字。";`
- **state 新增**：`ig`（初始化 `useState(instagram)`）、`igMsg`、`igErr`、`igFields`（`Record<string,string>`）、`savingIg`。
- **`saveInstagram(e)` 流程**：
  1. `e.preventDefault(); if (savingIg) return;`
  2. `const cleaned = ig.trim().replace(/^@+/, "");`
  3. 若 `cleaned !== "" && !INSTAGRAM_RE.test(cleaned)` → `setIgFields({ instagram: IG_MSG });`、`setIgErr("請先修正以下欄位。");`、`setIgMsg(null); return;`（唔發請求）。
  4. 清空 fields／err；`setSavingIg(true)`。
  5. `fetch("/api/profile/instagram", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ instagram: cleaned === "" ? null : cleaned }) })`；讀 JSON（`await res.json().catch(() => null)`）。
  6. 成功（`res.ok && data?.ok`）：
     - `setIg(data.instagram ?? "")`（用伺服器正規化後嘅值校正輸入框，例如去咗 `@`／空白）；
     - `setIgMsg(data.instagram ? "Instagram 帳號已儲存。" : "已清除 Instagram 帳號。");`
     - `setIgFields({}); router.refresh();`
  7. 失敗：
     - 若 `data?.fields?.instagram` → `setIgFields({ instagram: data.fields.instagram }); setIgErr("請先修正以下欄位。");`
     - 否則 `setIgErr(typeof data?.error === "string" && data.error ? data.error : "儲存失敗，請稍後再試。")`（503 `SCHEMA_OUTDATED` 會直接顯示伺服器訊息）。
  8. `catch` → `setIgErr("網路中斷，請檢查連線後再試。")`；`finally setSavingIg(false)`。
- **新表單（插喺「個人資料」`</form>` 之後、「更改密碼」`<form>` 之前）**：

```tsx
<form
  id="instagram"
  onSubmit={saveInstagram}
  className="card-dark scroll-mt-28 space-y-4 p-6"
  noValidate
>
  <div>
    <h2 className="text-lg font-black tracking-tight">Instagram 帳號</h2>
    <p className="mt-1 text-xs leading-relaxed text-white/55">
      選填。填了的話，我們可用 Instagram 與你聯絡活動安排；不填也可如常使用網站所有功能。
      之後想清除，把欄位留空再儲存即可。
    </p>
  </div>

  {igErr && (
    <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
      <AlertCircle size={16} className="mt-0.5 shrink-0" />
      <span className="min-w-0 flex-1 break-words">{igErr}</span>
    </div>
  )}
  {igMsg && (
    <div role="status" className="flex items-start gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">
      <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
      <span className="min-w-0 flex-1 break-words">{igMsg}</span>
    </div>
  )}

  <div>
    <label className="label" htmlFor="pf-instagram">Instagram 帳號（選填）</label>
    <input
      id="pf-instagram"
      className="field min-h-11"
      value={ig}
      onChange={(e) => setIg(e.target.value)}
      type="text"
      inputMode="text"
      autoComplete="off"
      autoCapitalize="none"
      spellCheck={false}
      maxLength={40}
      placeholder="例如 msw_runner（可留空）"
      aria-invalid={igFields.instagram ? true : undefined}
      aria-describedby={igFields.instagram ? "pf-instagram-hint pf-instagram-err" : "pf-instagram-hint"}
    />
    <p id="pf-instagram-hint" className="mt-1.5 text-xs text-white/55">
      只需填帳號名稱（不用加 @，也不用貼連結）；英文字母、數字、底線與點，最多 30 字。
    </p>
    {igFields.instagram && (
      <p id="pf-instagram-err" role="alert" className="mt-1 text-xs text-red-300">
        {igFields.instagram}
      </p>
    )}
  </div>

  <button
    type="submit"
    disabled={savingIg}
    className="btn-base btn-vital min-h-11 w-full sm:w-auto sm:px-5"
  >
    {savingIg ? <Loader2 size={16} className="animate-spin" /> : null} 儲存
  </button>
</form>
```

- **要點**：
  - 選填：**留空提交 = 清空**（送 `null`），唔會報「必填」錯誤；成功訊息「已清除 Instagram 帳號。」
  - 可清空：已有值 → 刪走內容 → 儲存 → 200 `instagram:null`、DB 變 null、`notice_dismissed:false`（唔蓋 dismissed）。
  - 帶 `@` 可接受（`@@msw_runner` → `msw_runner`），成功後輸入框顯示伺服器回傳值。
  - 錯誤顯示：欄位錯誤用 `#pf-instagram-err`（`role="alert"`）＋ `aria-invalid`；頂部 `role="alert"` 係「請先修正以下欄位。」或 API 錯誤訊息；成功 `role="status"`。
  - 錨點：`/dashboard/profile#instagram` → `form#instagram`（`scroll-mt-28` 避開頂部固定欄）；`id="instagram"` 喺全頁唯一。
  - `/dashboard` 通知嘅「去填寫」連結就係去呢度。
  - 既有「個人資料」form（display_name／phone）同「更改密碼」form **一行都唔改**；`saveProfile` 仍然只 patch `display_name`（＋可選 `phone`），唔會因為 Instagram migration 未貼而受影響。
  - `router.refresh()` 之後 server 重算 `shouldShowIdLast4Notice` → Instagram 非空 → 通知消失。

### 5.3 站內通知 ↔ 頁面狀態圖（實作／QA 對照）

| 會員狀態 | `purged_at` | `dismissed_at` | `instagram` | `/dashboard` 通知 |
|---|---|---|---|---|
| SQL 未貼（欄唔存在） | （唔存在） | （唔存在） | — | **唔顯示** |
| 受影響、未填 IG、未關閉 | 有值 | null | 空 | **顯示**；撳「知道了」→ 消失＋寫 dismissed |
| 受影響、未填 IG、已關閉 | 有值 | 有值 | 空 | 唔顯示 |
| 受影響、已填 IG | 有值 | 任意 | 非空 | 唔顯示 |
| 受影響、已填 IG、之後清空 IG（經 PATCH API） | 有值 | **有值**（API 補填時已蓋） | 空 | 唔顯示（唔會再彈） |
| 受影響、之前已用其他途徑填 IG、之後清空（dismissed 仍 null） | 有值 | null | 空 | 會顯示一次（可關閉）※可接受副作用 |
| 未受影響（新會員／從來冇交 id_last4） | null | 任意 | 任意 | 唔顯示 |
| 管理員／測試帳號（有受影響） | 有值 | null | 空 | 照顯示（方便站主自測，唔特別排除） |

### 5.4 私隱政策頁 `src/app/privacy/page.tsx` 逐句 diff

| 行 | 原文 | 改後 | 原因 |
|---|---|---|---|
| L7-10（檔頭註解） | `*  2. 網站即將收集「身份證後四位」（活動保險用），依澳門《個人資料保護法》第 8/2005 號法律告知` | `*  2. 網站收集會員選填的 Instagram 帳號（原「身份證後四位」已於 2026-12-17 停收並從系統刪除），` ＋ 新一行 `*     依澳門《個人資料保護法》第 8/2005 號法律告知` | 同步事實（只係註解） |
| L21-22 `metadata.description` | `"MSW 街健館如何收集、使用及保存你的個人資料，包括活動保險登記所需的身份證後四位。"` | `"MSW 街健館如何收集、使用及保存你的個人資料，包括帳戶資料、活動報名、付款紀錄與你的權利。"` | 唔可以再講「收集身份證後四位」 |
| L28-29 `DATA_GROUPS[0]` | `items: "電郵地址、姓名、性別、電話、身份證後四位。",` | `items: "電郵地址、姓名、性別、電話、Instagram 帳號（選填）。",` | 現時註冊欄位事實 |
| L47 `PURPOSES[0]` | `{ data: "身份證後四位", purpose: "僅用於活動報名及保險登記，不作其他用途。" },` | `{ data: "Instagram 帳號（選填）", purpose: "會員聯絡用途（例如活動安排及報名事宜）；不填也不影響使用網站功能。" },` | 用途對應（用字待站主確認，見 §8） |
| L65-68 `RETENTION` 第 2 項 | `{ label: "活動保險相關資料（包括身份證後四位）", period: "活動結束後 2 年刪除。", },` | `{ label: "身份證後四位（已停收）", period: "已於 2026-12-17 停止收集，並從會員帳戶資料中刪除，不再保存。", },` | 講清楚現況：已停收＋已刪除 |
| L205-206（第 03 章「誰可以看到」） | `"管理員：因營運需要（審核跑步紀錄、對帳、安排活動、處理保險登記）可以查看相關資料。",` | `"管理員：因營運需要（審核跑步紀錄、對帳、安排活動、回覆會員查詢）可以查看相關資料。",` | 「處理保險登記」已唔係站內收集用途 |
| L253 | `<p className="text-[11px] text-white/40">最後更新：2026-11-12</p>` | `<p className="text-[11px] text-white/40">最後更新：2026-12-17</p>` | 更新日期 |

其餘（收集方式、Google 登入說明、存放位置、你的權利、未滿 18 歲等）**一字不改**。

---

## 6. 檔案改動清單

| # | 檔案 | 動作 | 內容摘要 | 角色 | 依賴 |
|---|---|---|---|---|---|
| 1 | `supabase/migration-20261217-purge-id-last4.sql` | **新增** | 逐字抄 §3.4 全文（唔改一字） | backend（DB） | 由站主貼；前置見 §3.3 |
| 2 | `src/lib/types.ts` | 修改 | `HyroxAdminRegistrationRow` 刪 `id_last4`（L212-213）；`Profile` 刪 `id_last4?`（L252-253）、加 `id_last4_purged_at?`／`id_last4_notice_dismissed_at?`（§4.3 C） | backend | — |
| 3 | `src/app/api/admin/hyrox/registrations/route.ts` | 修改 | §4.3 A：L7／L24 註解、刪 L72／L310、改 L105 | backend | #2 |
| 4 | `src/app/api/admin/hyrox/registrations/export/route.ts` | 修改 | §4.3 B：L9／L490 註解、刪 L128／L496、改 L135 | backend | #2 |
| 5 | `src/app/api/profile/instagram/route.ts` | **新增** | §4.1 `PATCH` ＋ 其他方法 405 | backend | #2（型別非必需） |
| 6 | `src/app/api/profile/id-last4-notice/route.ts` | **新增** | §4.2 `POST` ＋ 其他方法 405 | backend | #2 |
| 7 | `src/lib/member-notices.ts` | **新增** | §5.1.1 `shouldShowIdLast4Notice` ＋ 型別 | backend（shared） | #2 |
| 8 | `src/components/IdLast4RemovedNotice.tsx` | **新增** | §5.1.2「use client」提示條（文案／class 逐字） | frontend | #6（API） |
| 9 | `src/app/dashboard/page.tsx` | 修改 | §5.1.3 imports、`showIdLast4Notice`、L190 後渲染 | frontend | #7、#8 |
| 10 | `src/app/dashboard/profile/page.tsx` | 修改 | §5.2.1 傳 `instagram={profile?.instagram ?? ""}` | frontend | #2 |
| 11 | `src/app/dashboard/profile/_components/ProfileForm.tsx` | 修改 | §5.2.2 props、state、`saveInstagram`、`form#instagram` 卡片 | frontend | #5、#2 |
| 12 | `src/app/privacy/page.tsx` | 修改 | §5.4 逐句 diff（7 處） | frontend | — |
| 13 | `src/app/admin/members/page.tsx` | 修改（只註解） | L37「（姓名／電話／身份證後四位）」→「（姓名／電話）」 | backend | — |
| 14 | `supabase/README-執行順序.md`（可選） | 修改（文件） | 喺最新 migration 清單補一行：`migration-20261217-purge-id-last4.sql`（拆除 id_last4 ＋ 通知欄；前置：paid-events-1、member-instagram；須先部署 code） | backend | 非必要 |

**唔使改（已確認）**：`src/app/signup/SignupForm.tsx`、`src/app/api/auth/signup/route.ts`、`src/app/complete-profile/**`、`src/app/api/profile/complete/route.ts`、`src/app/api/hyrox/register/route.ts`、`src/components/hyrox/**`、`src/app/admin/members/**`（除 page.tsx 註解）、`src/app/admin/hyrox/PaymentReview.tsx`、`src/app/api/admin/members/**`、`src/app/dashboard/profile/_components/ProfileForm.tsx` 內兩個既有 form、`schema.sql`、舊 migrations。

**建議實作次序**：backend #2 → #3/#4/#5/#6 → #7 → frontend #8/#9/#10/#11/#12 → #13 → 跑 `npx tsc --noEmit`／lint／build → 部署 → 站主貼 SQL。

---

## 7. 驗收清單（QA 照做；每項「功能點 → 操作步驟 → 預期結果」）

> 記號：`[站主]`＝需 Supabase SQL Editor；`[會員A]`＝一個 `id_last4_purged_at IS NOT NULL AND instagram IS NULL AND id_last4_notice_dismissed_at IS NULL` 嘅舊會員測試帳號（站主指定）；`[會員B]`＝另一個未受影響會員／新註冊帳號；`[管理員]`＝有 `events` 權限嘅後台帳號。

### A. DB 拆除（站主）

| 編號 | 功能點 | 操作步驟 | 預期結果 |
|---|---|---|---|
| A-01 | 執行前檢查可讀 | [站主] 跑 §3.3 ① 查詢 | 回 3 行數字；記低 N、M、I（第 3 行通常 0） |
| A-02 | 依賴檢查 | [站主] 跑 §3.3 ② | 0 行 |
| A-03 | 前提欄位 | [站主] 跑 §3.3 ③ | 4 行：`full_name`、`gender`、`instagram`、`phone` |
| A-04 | 版本與權限 | [站主] 跑 §3.3 ④、⑤ | ④ `true \| true`；⑤ `postgres \| true \| true` |
| A-05 | 主檔首次執行 | [站主] 整段貼 §3.4 全文執行 | 無錯誤；結果格 8 行：1=N、2=M、4=N、5=M、6=I、7=1、8=1；3=K（去重受影響會員數，≥max(N,M) 且 ≥1 如 N+M>0） |
| A-06 | 欄位已拆 | [站主] 跑 §3.6 (a)(b) | (a) 只回 2 行：`id_last4_notice_dismissed_at`、`id_last4_purged_at`（**冇 `id_last4`**）；(b) 0 行 |
| A-07 | metadata 已清 | [站主] 跑 §3.6 (c) | `users_with_id_last4 = 0`、`identities_with_id_last4 = 0` |
| A-08 | 函式已更新 | [站主] 跑 §3.6 (d) | `still_mentions_id_last4 = false`、`writes_instagram = true` |
| A-09 | 通知對象標記 | [站主] 跑 §3.6 (e) | `affected_marked = K`；`notice_pending ≥ 1`（如會員A存在） |
| A-10 | 可重跑（冪等） | [站主] 再貼一次 §3.4 全文 | 無錯誤；結果格 1–6 行全 0、7=1、8=1；A-06–A-09 結果不變 |
| A-11 | 新註冊正常（唔填 IG） | 前台註冊新帳號，姓名／性別／電話填齊、Instagram 留空，完成電郵驗證後登入 | 註冊成功；`profiles` 新列存在：`instagram` 為 null、`id_last4_purged_at` 為 null、`id_last4_notice_dismissed_at` 為 null；無 500／無 DB 錯誤 |
| A-12 | 新註冊帶 IG | 註冊時 Instagram 填 `@new_member_ig` | 新 `profiles.instagram = 'new_member_ig'`（去咗 `@`） |
| A-13 | 註冊 trigger 冇 42703 | 完成 A-11 後睇 server log | 無 `column ... does not exist`／`Database error saving new user` |

### B. 站內通知（`/dashboard`）

| 編號 | 功能點 | 操作步驟 | 預期結果 |
|---|---|---|---|
| B-01 | 舊會員見到提示 | [會員A] 登入 → `/dashboard` | `main` 上方見到提示條；正文逐字：「你之前填寫的身份證後四位資料，已從你的帳戶中刪除。你可以選擇補填 Instagram 帳號（選填，不填也可如常使用）。」；有「去填寫」連結＋「知道了」按鈕；頁面其他功能不變 |
| B-02 | 未受影響者唔見 | [會員B]（或新註冊帳號）登入 → `/dashboard` | 冇提示條 |
| B-03 | 已填 IG 者唔見 | 一個 `id_last4_purged_at` 非 null 且 `instagram` 非空嘅帳號登入 → `/dashboard` | 冇提示條 |
| B-04 | 可關閉並即時消失 | [會員A] 撳「知道了」 | 提示條即時消失（無需 reload）；Network 見 `POST /api/profile/id-last4-notice` 回 200 `{ok:true,dismissed_at:"…"}`；`profiles.id_last4_notice_dismissed_at` 非 null |
| B-05 | 關閉後跨裝置唔再見 | [會員A] 重新整理；再開無痕視窗登入同一帳號 | 兩者都唔再見提示條 |
| B-06 | 連結去補填 | [會員A]（重置 dismissed 為 null 後）撳「去填寫」 | 跳去 `/dashboard/profile#instagram`，畫面捲到 `form#instagram`（Instagram 欄可見、不被頂欄遮住） |
| B-07 | 未貼 SQL 唔顯示 | （staging／SQL 未貼時）登入任何帳號 → `/dashboard` | 唔顯示提示條、頁面 200 唔 500 |
| B-08 | 與原提示條並存 | 用一個同時缺 `full_name`/`gender` 且受影響嘅舊帳號登入 | 兩條提示條上下排列；文字／按鈕唔重疊；兩條都各自可操作 |
| B-09 | 手機 390 佈局 | DevTools 390px 寬睇 B-01 提示條 | 文案在上、兩個動作在下排一行；無橫向滾動；元素無被遮 |
| B-10 | 桌面 1440 佈局 | 1440px 寬睇 | 文案左、動作右同一行（或正常換行），無爆版 |
| B-11 | 可及性 | 鍵盤 Tab 行一次提示條；讀屏／DevTools Accessibility 檢查 | 焦點可到「去填寫」連結同「知道了」按鈕；Enter 可觸發；按鈕 accessible name =「關閉通知」；icon `aria-hidden` |

### C. Instagram 補填／修改／清空（`/dashboard/profile`）

| 編號 | 功能點 | 操作步驟 | 預期結果 |
|---|---|---|---|
| C-01 | 欄位存在 | 登入任一會員 → `/dashboard/profile` | 見到「Instagram 帳號」卡片：標題、說明、label「Instagram 帳號（選填）」、input `#pf-instagram`、placeholder、hint、儲存按鈕；值＝DB 現有 `instagram`（無就空白） |
| C-02 | 補填成功 | [會員A] 在 `#pf-instagram` 填 `@msw_test_01` → 撳儲存 | 回 200 `{ok:true,instagram:"msw_test_01",notice_dismissed:true}`；輸入框顯示 `msw_test_01`；綠色「Instagram 帳號已儲存。」；DB `instagram='msw_test_01'`、`id_last4_notice_dismissed_at` 非 null；返回 `/dashboard` 提示條已消失 |
| C-03 | 帶多個 @ | 填 `@@abc.def_1` → 儲存 | 200；DB `instagram='abc.def_1'`；輸入框顯示 `abc.def_1` |
| C-04 | 清空 | 已有 IG → 清空輸入框 → 儲存 | 200 `{ok:true,instagram:null,notice_dismissed:false}`；訊息「已清除 Instagram 帳號。」；DB `instagram` 為 null；`/dashboard` 提示條唔會再彈（若之前補填時已蓋 dismissed） |
| C-05 | 空白都可直接儲存 | 空白 input → 儲存 | 200 `instagram:null`；唔會報「必填」；訊息「已清除 Instagram 帳號。」 |
| C-06 | 前端擋非法格式 | 填 `bad ig!` → 儲存 | 唔發 request；欄位下方紅字「Instagram 帳號只能包含英文字母、數字、底線與點，最多 30 字。」；`aria-invalid=true`；頂部「請先修正以下欄位。」 |
| C-07 | 前端擋超長 | 填 31 個 `a` → 儲存（或貼 31 字） | 同 C-06 錯誤文案（`maxLength=40` 容許輸入至 31 字被格式檢查擋） |
| C-08 | API 亦擋非法 | （curl，帶會員 session cookie）`PATCH /api/profile/instagram` body `{"instagram":"bad ig!"}`；另測 31 個 `a`；另測數字 `123`；另測冇 `instagram` key `{}` | 全部 400 `{ok:false,code:"VALIDATION",fields:{instagram:"…"}}`；`{}` 係「缺少 instagram 欄位。」；DB 不變 |
| C-09 | 缺 key／畸形 JSON | curl body `{`（非 JSON）；再測空 body | 400 `{"ok":false,"error":"資料格式錯誤。","code":"VALIDATION"}` |
| C-10 | 未登入 | 無 cookie curl `PATCH /api/profile/instagram` body `{"instagram":"x"}` | 401 `{"ok":false,"error":"登入逾期，請重新登入。","code":"UNAUTHENTICATED"}`；DB 無改動 |
| C-11 | 越權改別人不可能 | [會員A] session curl `PATCH /api/profile/instagram` body `{"instagram":"hijack","id":"<會員B uuid>","user_id":"<會員B uuid>"}` | 200；**只有會員A** 嘅 `instagram` 變 `hijack`；會員B 嘅 `instagram`／`dismissed` 完全不變 |
| C-12 | 方法限制 | curl `GET`／`POST`／`PUT`／`DELETE /api/profile/instagram` | 全部 405 `{"ok":false,"error":"不支援此方法。","code":"VALIDATION"}` |
| C-13 | 既有名稱／電話更新無影響 | `/dashboard/profile` 改顯示名稱／電話 → 撳第一個「儲存」 | 同改動前一樣成功「已儲存。」；冇觸發 Instagram API；DB `display_name`／`phone` 更新；`instagram` 不變 |
| C-14 | 改密碼無影響 | 行一次「更改密碼」（舊密碼＋新密碼 8 位＋確認） | 同改動前一樣「密碼已更新。」 |
| C-15 | 欄未存在降級（staging，可選） | 未貼 instagram migration 時 `PATCH /api/profile/instagram` | 503 `{"ok":false,"code":"SCHEMA_OUTDATED","error":"Instagram 欄位尚未啟用，請先執行 supabase/migration-20261217-member-instagram.sql。"}`；頁面顯示錯誤、不 crash |
| C-16 | 錨點可用 | 直接開 `/dashboard/profile#instagram` | 載入後捲到 Instagram 卡片 |

### D. Admin 名單 API／CSV

| 編號 | 功能點 | 操作步驟 | 預期結果 |
|---|---|---|---|
| D-01 | 名單 API 冇 id_last4 | [管理員] curl `GET /api/admin/hyrox/registrations?event_id=<有報名場次>`（或睇 DevTools Network） | 200；`registrations[0]` **冇 `id_last4` key**（`Object.keys` 唔見）；有 `instagram`、`display_name`、`full_name`、`gender`、`phone`、`group_pref`、`weekly_freq`、`longest_run`、`selected_tier_id`、`selected_tier_label`、`custom_answers`、`payment_status`、`payment_amount_cents`、`admin_note`、`created_at`、`proof_url`、`attended_at`、`registration_id`；`event`／`tier_summary`／`truncated` 同以前一樣 |
| D-02 | CSV 冇證件後四碼 | [管理員] 撳「匯出 CSV」下載 | header 第一段＝`會員名稱,姓名,性別,電話,Instagram,所選方案,應付金額 (MOP)`（**冇「證件後四碼」**）；中段動態題目／`[歷史欄位]` 同後段（`付款狀態,免責聲明同意時間,報名時間,出席,管理員備註`）不變 |
| D-03 | CSV 資料無亂碼／無公式注入 | 開 CSV（Excel／文字編輯器） | UTF-8 BOM 仍在、中文正常；列數＝名單列數；`Instagram` 欄有值者顯示 `@handle`、無值空白；以 `= + - @` 開頭嘅文字題仍被 `textCell` 前綴保護（同改動前） |
| D-04 | 後台 UI 無 regression | [管理員] 開 `/admin/review?tab=hyrox`、`/admin/hyrox` | 名單卡片正常顯示（電話／Instagram 欄正常）；批量審核（全選／批量確認／批量拒絕）同以前一樣 |
| D-05 | 權限無放寬 | 未登入 curl D-01；普通會員 session curl D-01 | 401／403（同改動前） |
| D-06 | 後台會員管理無影響 | [管理員] 開 `/admin/members`，開一個會員詳情 | 正常載入；同以前一樣唔顯示任何證件後四位 |

### E. 私隱政策頁

| 編號 | 功能點 | 操作步驟 | 預期結果 |
|---|---|---|---|
| E-01 | 唔再聲稱收集身份證 | 開 `/privacy` 全文 Ctrl+F「身份證」 | 只剩「身份證後四位（已停收）」一行，句子係「已於 2026-12-17 停止收集，並從會員帳戶資料中刪除，不再保存。」；冇任何「收集…身份證後四位」嘅現況陳述 |
| E-02 | 新文案逐句在頁 | 對照 §5.4 六處文字 | 第 01 章註冊項目顯示「電郵地址、姓名、性別、電話、Instagram 帳號（選填）。」；第 02 章有「Instagram 帳號（選填）」用途列；第 03 章管理員括號內係「回覆會員查詢」；頁尾「最後更新：2026-12-17」 |
| E-03 | metadata 更新 | `curl -s https://www.mswmacau.com/privacy \| grep -o '<meta name="description"[^>]*>'` | description 為「MSW 街健館如何收集、使用及保存你的個人資料，包括帳戶資料、活動報名、付款紀錄與你的權利。」 |

### F. 權限、降級與回歸

| 編號 | 功能點 | 操作步驟 | 預期結果 |
|---|---|---|---|
| F-01 | 關閉通知：未登入 | 無 cookie curl `POST /api/profile/id-last4-notice` body `{}` | 401 `UNAUTHENTICATED` |
| F-02 | 關閉通知：成功＋冪等 | [會員A]（dismissed 清 null）curl 帶 session 連續 POST 兩次 | 兩次都 200 `{ok:true,dismissed_at:"…"}`；`dismissed_at` 為合法 ISO；DB 該欄非 null |
| F-03 | 關閉通知：畸形 body | 帶 session curl body `[]`（JSON array）或 `{` | 400 `{"ok":false,"error":"資料格式錯誤。","code":"VALIDATION"}` |
| F-04 | 關閉通知：只改自己 | [會員A] curl body `{"id":"<會員B uuid>"}` | 200；只有會員A 嘅 `id_last4_notice_dismissed_at` 變；會員B 不變 |
| F-05 | 關閉通知：方法限制 | curl `GET /api/profile/id-last4-notice` | 405 `不支援此方法。` |
| F-06 | 關閉通知：未貼 SQL 降級（staging，可選） | SQL 未貼時 curl 帶 session POST | 503 `{"ok":false,"code":"SCHEMA_OUTDATED","error":"身份證資料清理通知尚未啟用，請先執行 supabase/migration-20261217-purge-id-last4.sql。"}` |
| F-07 | 註冊流程回歸 | 前台 `/signup`：填姓名／性別／電話／IG 留空 → 註冊 → 驗證 → 登入 | 成功；可正常入 `/dashboard`（提示條唔出現）；`/hyrox/register` Step 1 預填正常 |
| F-08 | 報名流程回歸 | 用一個缺資料嘅會員去 `/hyrox/register`，只填姓名／性別／電話（IG 留空）→ 下一步 | 可以繼續（IG 非必填）；提交成功；`profiles` 更新而 `instagram` 仍 null*（*若屬會員A，佢存過一次 Step 1 → IG 仍空 → 通知仍在；符合預期） |
| F-09 | 完成資料頁流程不變 | 用缺 `gender` 嘅新帳號登入 → 應被導去 `/complete-profile` | 同改動前一樣；`isComplete` 唔計 Instagram；補完即 redirect |
| F-10 | 主要頁面無 500 | 巡 `/`、`/signup`、`/login`、`/privacy`、`/dashboard`、`/dashboard/profile`、`/dashboard/records`、`/hyrox`、`/hyrox/register`、`/admin/review?tab=hyrox` | 全部正常 200；server log 無新增 `[api] … failed`／`42703` |
| F-11 | 原始碼已清 | `git grep -n id_last4 -- src` | 只餘註解／說明字串（若有）；冇任何 SQL select／payload／type 欄位／CSV header 用 `id_last4` |
| F-12 | 其他資料未被動 | [站主] SQL Editor：抽一名會員 `select id, display_name, phone, full_name, gender, instagram, role, points, total_km, is_test, status from profiles limit 3` | 除新欄外，所有舊欄值同清理前一致（`role/points/total_km/is_test/status` 無變） |

---

## 8. 未解問題／需站主確認（只列真正需要拍板嘅）

1. **私隱政策「Instagram 帳號（選填）」嘅收集目的用字**：我暫定「會員聯絡用途（例如活動安排及報名事宜）；不填也不影響使用網站功能。」（§5.4 L47）。若站主實際用途係其他（例如只作活動通知／不用於聯絡），講一聲改嗰一句即可；其餘 diff 不受影響。
2. **通知對象口徑**：我採用「清理 SQL 執行當刻仍有 `id_last4` 資料嘅會員」（由 SQL 自動標記 `id_last4_purged_at`），唔係「所有 2026-12-17 前註冊嘅會員」。即係話：舊會員若從來冇交過身份證後四位（例如 Google 登入未補資料），**唔會**收到通知。如站主想所有舊會員都收到，請講，改法只係 SQL 標記條件加 `or p.created_at < timestamptz '2026-12-17 20:37:00+08'`。

---

## 9. 2026-12-18 站主追加：擴大提示對象

- **站主原話**：「擴大提示對象至所有 12-17 前註冊嘅會員。」（解除了 §8 第 2 點原先「只通知真正填過 `id_last4` 嘅 57 位」嘅口徑）
- **切點**：`created_at < 2026-12-17 20:37:00+08`（即停收身份證後四位版本 commit `b2074ca` 上線時間）。
- **補標記範圍**：`id_last4_purged_at` 原有 57 位已標記；切點前註冊共 62 位，補標記 5 位未標記（62 − 57，其中 2 位係 `@nokiatest.com` 測試帳號）。執行後 62 位全部已標記。切點後註冊嘅會員（未見過 `id_last4` 欄位）不在範圍。
- **新 SQL 檔**：`supabase/migration-20261218-broaden-id-last4-notice.sql`。前置：`migration-20261217-purge-id-last4.sql` 已執行；單一交易、可重跑（第二次 0 列更新）；只寫 `profiles.id_last4_purged_at`，唔改其他資料；同步更新欄位 comment 同輸出前後統計（before／marked／unmarked／after 標記數）。
- **提示文案（改為對所有對象準確）**：`src/components/IdLast4RemovedNotice.tsx` 改為「身份證後四位資料已停收並從帳戶中拆除。你可以選擇填寫 Instagram 帳號（選填，不填也可如常使用）。」（原本「你之前填寫的身份證後四位資料，已從你的帳戶中刪除…補填」只適用於曾填寫者）。
- **顯示邏輯不變**：`src/lib/member-notices.ts` 的 `shouldShowIdLast4Notice(profile)` 照舊——`id_last4_purged_at` 有值、`id_last4_notice_dismissed_at` 為 null、`instagram` 空白才顯示；已填 Instagram 或已按「知道了」者仍不顯示。

