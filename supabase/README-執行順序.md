# Supabase SQL 執行順序與「不要重跑」清單

> 最後更新：2026-11-14（P1-A / P1-B 安全修補同批）
> 專案：mswsupabase　Supabase ref：`yaacbsdltqfdzwmawzes`
> 適用對象：任何要在這個專案上跑 SQL 的人（含未來的你）

## 先看這三句

1. **`schema.sql` 不要重跑。** 它是 2026 年初的 bootstrap，之後被 20 支 migration 層層取代。重跑會把 4 個已修好的安全性洞打回原形（見下方「重跑就回歸的四個洞」）。
2. **不確定現在是什麼狀態？跑 `migration-schema-reconcile.sql`。** 它冪等、不改資料、不改表結構，跑完就把安全性拉回正確狀態。
3. **只想確認有沒有事？** 跳到文末「三條驗證 SQL」。

---

## 一、正確的執行順序（全新環境重建時）

分六組，**組內順序不可顛倒**，組間有依賴的已標註。

### 第 0 組：bootstrap

| # | 檔案 | 性質 |
|---|---|---|
| 1 | `schema.sql` | 建表、RLS 政策、核心 RPC。**僅供全新空環境** |
| 2 | `schema-r6.sql` | events / site_theme / storage bucket / `monthly_leaderboard` |

### 第 1 組：會員與管理員

| # | 檔案 | 性質 |
|---|---|---|
| 3 | `migration-admin-members.sql` | 3 支會員管理函式 |
| 4 | `migration-admin-members-v2.sql` | **新增 `profiles.status` / `status_reason` / `status_updated_at`** ← 第 5 組的前置條件 |
| 5 | `migration-member-purge.sql` | 會員資料清除 |

### 第 2 組：班表

| # | 檔案 | 性質 |
|---|---|---|
| 6 | `migration-training-schedule.sql` | 移除「一日一場」唯一約束、多課並行 |
| 7 | `migration-coaches.sql` | 教練資料 |
| 8 | `migration-schedule-legend.sql` | 班表圖例 |
| 9 | `migration-training-months.sql` | **按月發布 + `is_month_visible()`；並取代 `sessions_select_all`** |

> 第 9 支必須最後跑：它的 B-2 段會 `drop policy "sessions_select_all"`。
> 若之後有人重跑 `schema.sql`，那條 `using (true)` 會復活，與這裡的
> `sessions_select_visible` 形成 permissive OR → 草稿月份班表外洩。

### 第 3 組：活動、報名、付款

| # | 檔案 | 性質 |
|---|---|---|
| 10 | `migration-analytics.sql` | `page_views` |
| 11 | `migration-event-registrations.sql` | 活動報名（依賴第 10 支的分析表） |
| 12 | `migration-paid-events-1.sql` | 付費活動、`review_event_payment`、`award_paid_event_bonus` |
| 13 | `migration-security-fix-p0.sql` | **必須在第 12 支之後**：重寫付款預設值 trigger |
| 14 | `migration-hyrox-photos.sql` | HYROX 場次相片 |

### 第 4 組：網站內容

| # | 檔案 | 性質 |
|---|---|---|
| 15 | `migration-site-content.sql` | 內容與區塊設定（寫 `app_settings`） |
| 16 | `migration-site-draft.sql` | 草稿／發佈 |
| 17 | `migration-site-seo.sql` | SEO |
| 18 | `migration-home-slides.sql` | 首頁輪播 |
| 19 | `migration-audit-log.sql` | **`admin_audit_log`** ← 稽核日誌的唯一來源 |

### 第 5 組：點數

| # | 檔案 | 性質 | 前置 |
|---|---|---|---|
| 20 | `migration-points-r1-1-schema.sql` | 點數三表 + **6 欄版 `guard_profile_sensitive_fields`** | 需要第 4 支的 `profiles.status` |
| 21 | `migration-points-r1-2-earn.sql` | `award_*` 系列 | 第 20 支 |
| 22 | `migration-points-r1-3-redeem.sql` | 兌換 | 第 20 支 |
| 23 | `migration-points-r1-4-admin-grants.sql` | 管理員授權 | 第 20 支 |

### 第 6 組：排行榜與對帳（**2026-11-14 新增三支**）

| # | 檔案 | 性質 |
|---|---|---|
| 24 | `migration-admin-separation.sql` | 排行榜排除管理員 |
| 25 | `migration-leaderboard-no-id.sql` | **新**：排行榜移除 `id` / `user_id`，改 `public_code`（md5 前 8 碼） |
| 26 | `migration-schema-reconcile.sql` | **新**：冪等對帳，把上面所有安全性重新套一次（會順手補 `profiles.is_test` 欄位，但**不標記任何人**） |
| 27 | `migration-profile-test-flag.sql` | **新**：測試帳號旗標 `profiles.is_test`。標記 `nokia` / `test` / `nokiababy`，重建兩張排行榜 view 與 `site_stats` 加 `is_test = false`，新增後台 `admin_set_member_test` toggle，並把 `is_test` 納入 `guard_profile_sensitive_fields` 護欄。**站主在後台按「測試帳號」開關前必須先跑這支** |

### 資料類（不是 migration，**不要重跑**）

| # | 檔案 | 性質 | 為什麼不要重跑 |
|---|---|---|---|
| 27 | `seed-coach-fly.sql` | 教練種子 | 會重複插入 |
| 28 | `seed-events.sql` | 活動種子 | 會重複插入 |
| 29 | `cleanup-test-data.sql` | 清除測試資料 | **會刪資料**，且有 `where` 條件式刪除 |

---

## 二、重跑 `schema.sql` 會回歸的四個洞

這四個都實測過，也都已經在 `schema.sql` 內就地修正。列出來是為了讓你知道「為什麼不能重跑」不是迷信。

| # | 位置（修補前的 `schema.sql`） | 重跑後會發生什麼 | 現行正本在 |
|---|---|---|---|
| 1 | `schema.sql` 的 `sessions_select_all … using (true)` | 與 `sessions_select_visible` 形成 permissive OR → **草稿月份班表外洩** | `migration-training-months.sql` B-2 |
| 2 | `public_leaderboard` 定義缺 `where role = 'member'` | **管理員回到對外榜上** | `migration-admin-separation.sql` |
| 3 | `guard_profile_sensitive_fields` 只還原 3 欄 | 被停權會員可自行把 `status` 改回 `active` → **自我解封** | `migration-points-r1-1-schema.sql:362-432` |
| 4 | `drop view public_leaderboard **cascade**` | 把 `monthly_leaderboard` 一起砍掉卻不重建 → **月度榜消失** | `migration-leaderboard-no-id.sql` |

同一次修補另外處理了兩個同類問題（不在原清單，但同一類回歸）：

| # | 位置 | 問題 |
|---|---|---|
| 5 | `schema.sql` 的 `site_stats.members` | `count(*) from profiles` 含管理員（=8），與榜單 6 人、後台 6 人不一致 |
| 6 | `schema-r6.sql` §3 `monthly_leaderboard` | `join public_leaderboard p on p.id` —— 第 25 支移除 `id` 後這個 join 會斷，且它本身也外洩 `user_id` |

---

## 三、目前線上的實際狀態（2026-11-14 實測）

以 anon key 直打 PostgREST 探測，**所有 migration 建立的 21 張表都存在**，代表 27 支既有 SQL 全部已執行過。

| 項目 | 實測值 | 怎麼測的 |
|---|---|---|
| `site_stats.members` | 6 | `GET /rest/v1/site_stats?select=*` |
| `public_leaderboard` 列數 | 6 | `GET /rest/v1/public_leaderboard?select=*` |
| 後台會員數（含管理員） | 8 | service_role 查 `profiles`（客戶端提供之實測值） |
| `training_months` | 2026-11 published、2026-12 draft | `GET /rest/v1/training_months?select=*` |
| `public_leaderboard` 欄位 | `id, display_name, avatar_url, points, total_km` | **`id` 尚未移除 → 第 25 支還沒跑** |

> 三者（榜單 6 / 會員 6 / 統計 6）現在吻合，是因為 `site_stats` 已經排除管理員。
> 但 `id` 還在 view 裡，**P1-A 尚未修完，第 25 支一定要跑**。

---

## 四、三條驗證 SQL（貼進 SQL Editor）

```sql
-- 1) 排行榜欄位必須沒有 id / user_id（第 25 支跑完後）
select table_name, string_agg(column_name, ', ' order by ordinal_position) as cols
  from information_schema.columns
 where table_schema = 'public'
   and table_name in ('public_leaderboard', 'monthly_leaderboard')
 group by table_name;

-- 2) 舊的 permissive 政策必須不存在（只應看到 sessions_admin_all / sessions_select_visible）
select policyname, cmd
  from pg_policies
 where schemaname = 'public' and tablename = 'training_sessions'
 order by policyname;

-- 3) 護欄必須是 6 欄版（原始碼裡要看得到 status_updated_at）
select pg_get_functiondef('public.guard_profile_sensitive_fields()'::regprocedure);
```

再加一條「以匿名身分讀，看不到任何 UUID」：

```sql
begin;
  set local role anon;
  select * from public.public_leaderboard limit 1;
rollback;
```

---

## 五、常見誤操作

| 你可能想做的事 | 不要這樣做 | 應該這樣做 |
|---|---|---|
| 覺得資料怪，想「重新初始化」 | 跑 `schema.sql` | 跑 `migration-schema-reconcile.sql` |
| 想加一個新欄位 | 改 `schema.sql` 再跑一次 | 開一支新 migration |
| 想確認政策對不對 | 用 SQL Editor 直接 `select`（那是 postgres 身分，繞過 RLS） | 用 `begin; set local role anon; … rollback;` |
| 想讓排行榜恢復正常 | 只跑 migration（前端還是新的） | SQL 先跑，前端才部署（見下） |

### ⚠️ 部署順序

`migration-leaderboard-no-id.sql` 與前端（`src/lib/queries.ts` 改 select `public_code`）建議**一起上，SQL 先跑**。

- 順序正確：SQL → 部署前端 → 榜單 6 列正常、HTML 無任何 UUID
- 順序顛倒（前端先部署）：前端查 `public_code` 會拿到 42703「欄位不存在」，
  程式會自動降級改查舊欄位並印 `console.warn`，**榜單照常顯示 6 列不會消失**，
  但「較上月名次升降」會退化成用顯示名稱比對（改了暱稱的人會顯示 NEW）。
  這是刻意的保險，不是正常路徑；看到那行 warning 就代表 SQL 還沒跑。

---

## 六、2026-12-17 追加 migration

| 檔案 | 性質 | 前置／次序 |
|---|---|---|
| `migration-20261217-purge-id-last4.sql` | 拆除 `profiles.id_last4`（清資料 → 清 auth metadata → drop constraint → drop column → 重寫 `handle_new_user()`）＋新增 `id_last4_purged_at` / `id_last4_notice_dismissed_at` 通知欄 | 前置：`migration-paid-events-1.sql`、`migration-20261217-member-instagram.sql`；**須先部署不含 `id_last4` 嘅 code，後由站主在 SQL Editor 執行本檔**（見 `docs/plan-20261217-purge-id-last4-and-instagram-notice.md` §3.7–§3.8）；單一交易、可重跑 |

---

## 七、2026-12-18 追加 migration

| 檔案 | 性質 | 前置／次序 |
|---|---|---|
| `migration-20261218-broaden-id-last4-notice.sql` | 擴大「身份證後四位已停收並拆除」站內提示對象：把 `created_at < 2026-12-17 20:37:00+08` 註冊而尚未標記嘅會員補寫 `profiles.id_last4_purged_at = now()`（含測試帳號）；不改其他資料 | 前置：`migration-20261217-purge-id-last4.sql` 已執行（兩欄已存在）；單一交易、可重跑（第二次執行 0 列更新）；只寫提示標記，不影響顯示邏輯（已填 Instagram 或已按「知道了」者仍不顯示） |

---

## 八、2026-12-18 追加 migration（會員註冊欄位調整）

站主指示（會員註冊）：① 電話號碼改為只收後 4 位數字；② 姓名改為「姓名（中英均可）」；③ 取消「顯示名稱（排行榜上顯示）」輸入框。

| 檔案 | 性質 | 前置／次序 |
|---|---|---|
| `migration-20261218-registration-fields.sql` | 只重寫 `handle_new_user()`：註冊電話改存後 4 位數字（4 位照收；完整 8 位澳門號碼連 `+853／853` 自動取後 4 位；其他 → null），其餘（`full_name` 2–40 字中英均可、`gender`、`instagram` 選填、`is_test`、`display_name` 由姓名／電郵前綴補上）不變；不改任何現有資料 | 前置：`migration-20261217-purge-id-last4.sql`（函式已唔含 `id_last4`）；**先跑本 SQL，再部署前端／API**（API 新舊電話格式都接受）；單一交易、可重跑；檔尾附 4 個 true 的驗證查詢 |

> 註：已在註冊時填過完整 8 位電話的舊會員，其 `profiles.phone` 維持原值不變（本次只調整「註冊時收集」的口徑）。

---

## 九、2026-12-18 追加 migration（排行榜修復／排行榜文案／教練頭像欄位）

方案書：`docs/plan-20261218-leaderboard-hyrox-ui.md`（§1、§2.3(d)、§6.3(e)）。三支**互不相干、可獨立執行、可獨立回滾**，都是可重跑（idempotent）的。

| 次序 | 檔案 | 性質 | 前置／次序 | 驗證結果預期 |
|---|---|---|---|---|
| ①（緊急、先跑） | `migration-20261218-leaderboard-view-fix.sql` | **修月榜空白**：只 `drop view if exists public.monthly_leaderboard` ＋重建同一張 view（`with (security_invoker = false)`，直接由 `run_submissions` join `profiles` 聚合；欄位順序／型別不變：`public_code, period_month, total_km, runs, display_name, avatar_url, points`）；`owner to postgres`、comment、`grant select to anon, authenticated`、交易內自檢、`commit`、`notify pgrst, 'reload schema'`。**不動** `monthly_running_stats`、`public_leaderboard`、任何 RLS、任何資料列 | 前置：`migration-profile-test-flag.sql` 等（檔頭 §A 執行前檢查先跑，確認 `profiles.is_test` 存在、抄下現行 view 定義作回滾、確認無相依物件）。**不需等前端部署**——修復 100% 在 DB 層；前台最多等 60 秒 `unstable_cache`。**站主執行** | SQL Editor 出現 NOTICE「B3 OK — monthly_leaderboard 目前 N 列、總里程 X km（與來源聚合一致）」、無 exception；`select period_month, count(*) from public.monthly_leaderboard group by 1 order by 1 desc;` 至少一個月 `count > 0`（當月 2026-12 可能是 0，屬資料事實）；匿名 REST `GET /rest/v1/monthly_leaderboard?select=period_month,total_km&limit=1` → 200、`Content-Range` 不再是 `*/0`；匿名 `GET /rest/v1/monthly_running_stats?select=user_id` 仍 42501（沒被打穿）；`/leaderboard` 月度榜出現資料、首頁「本月排行榜」不再顯示「排行榜準備中。」 |
| ②（可與①並行） | `migration-20261218-leaderboard-copy.sql` | **文案**：守衛式更新 `app_settings.site_pages.leaderboard.page_title`，只在現值仍是 `'排行榜'` 時改成 `'每月累積跑步排行榜'`；站主改過就 `raise notice` 不覆寫；不改其他鍵；`notify pgrst, 'reload schema'` | 前置：`migration-site-content.sql`（`site_pages` 已 seed）。**建議先部署含 T5（hero 拆字 fallback）的前端，再跑本 SQL**；反過來（先 SQL 後前端）亦不會壞——舊前端只繼續顯示舊字。**站主執行** | 第二次執行只見 NOTICE「非原值，未覆寫」、無 ERROR；`select value #>> '{leaderboard,page_title}' from public.app_settings where key='site_pages';` → `每月累積跑步排行榜`；後台「內容管理 → 排行榜 → 頁面標題」欄位值同步；`/leaderboard` 分頁標題＝新字（部署前端後） |
| ③（可與①並行；建議先於首次頭像上傳） | `migration-20261218-coach-avatar.sql` | **純新增欄位**：`alter table public.coaches add column if not exists avatar_path text;` ＋ comment；不改任何舊欄（`photo_path`／`photo_mobile_path` 原封不動）、不回填、不改 RLS／GRANT（表層政策自動涵蓋新欄）；`notify pgrst, 'reload schema'` | 前置：`migration-coaches.sql`（`coaches` 表存在；表不存在時檔內 `raise notice` 略過、不報錯）。**可先跑 SQL 也可先部署前端**：前端三處（`getVisibleCoaches`、後台 `admin/coaches/page.tsx`、`POST /api/admin/coaches`）都自帶 `hasColumn` 降級，未跑 SQL 時前台首字圓、後台照樣儲存（只是頭像未存並在成功訊息提示）。**站主執行** | V1 欄位存在（`avatar_path | text | YES`）；V2 `select count(*) as total, count(avatar_path) as with_avatar from public.coaches;` → total = 1、with_avatar = 0（線上 12-18 實況：`FLY哥` 一列）；V3 舊欄不變（`photo_path`／`photo_mobile_path` 皆 null）；V4 重複執行只見 NOTICE「OK: public.coaches.avatar_path 已就緒」；V5 匿名 REST `GET /rest/v1/coaches?select=id,name,avatar_path&limit=1` → 200（未跑前同請求 400／42703）；貼完最多 120 秒（`hasColumn` 負面快取 60s ＋ 查詢快取 60s）前台／後台自動見到 `avatar_path`，唔使重啟／重新部署 |

> 部署次序建議（T19）：① 月榜 view（緊急）→ ③ `avatar_path` → 部署前端（排行榜文案、HYROX 控制台、彩帶、頭像群、後台裁剪）→ ② 文案 SQL → 硬刷新一次。三支都**只由站主在 Supabase SQL Editor 執行**，本 repo 不會自動跑任何 SQL。

### 九之一、執行記錄（2026-12-18，站主 Supabase SQL Editor 實跑）

| 檔案 | SQL Editor 結果（貼用當刻） | 貼後即場驗證 |
|---|---|---|
| 第八節 `migration-20261218-registration-fields.sql` | Success；尾段驗證 4 欄全 `true`（`phone_rule_last4`、`keeps_instagram`、`no_id_last4`、`keeps_display_fallback`） | 註冊電話只收後 4 位（前端／API `phoneRule:"last4"` ＋ trigger 同步）；已部署 commit `314dc27` |
| ① `migration-20261218-leaderboard-view-fix.sql` | Success. No rows returned（view 已重建） | 匿名 REST `monthly_leaderboard` → 200（2026-12 有 13 列，例：`7cfb2e31 · 126.41 km · 2 runs · Nikolai Chow`）；匿名 `monthly_running_stats` 仍 401／42501；`/leaderboard` 月榜資料恢復（`unstable_cache` 最多 60 秒後） |
| ③ `migration-20261218-coach-avatar.sql` | Success. No rows returned（欄位已加） | 匿名 REST `coaches?select=id,name,avatar_path,photo_path,is_visible` → 200；`FLY哥` `avatar_path = null`、`photo_path = null`（未回填，合乎預期） |
| ② `migration-20261218-leaderboard-copy.sql` | Success. No rows returned（已改文案） | 匿名 REST `app_settings?select=value->leaderboard&key=eq.site_pages` → `page_title` =「每月累積跑步排行榜」；`/leaderboard` 分頁標題同步 |

> 四支全部只由站主於 SQL Editor 手動執行，本 repo／CI 不自動跑任何 SQL。線上版本對應：`8b8a864`（功能上線）→ `b7bad33`（QA 後修復：頭像浮層裁切、768 站別 pill 截字、`PUT /api/admin/coaches` 先鑑權再 405）。驗收報告見 `docs/qa-20261218-leaderboard-hyrox-ui.md`，方案書見 `docs/plan-20261218-leaderboard-hyrox-ui.md`。

---

## 十、2026-12-19 追加 migration（證明截圖保留 7 天自動清除）

方案書：`docs/plan-20261219-storage-retention.md`。

| 檔案 | 性質 | 前置／次序 | 驗證結果預期 |
|---|---|---|---|
| `migration-20261219-storage-retention.sql` | **純新增欄位 ＋ 修正守衛**：① `alter table … add column if not exists proof_purged_at timestamptz` 加在 `run_submissions`、`hyrox_results`、`event_registrations`、`race_registrations` 四表，另加 `race_registrations.payment_reviewed_at timestamptz`；② `create or replace function public.race_registrations_guard()`，開頭加 `if coalesce(auth.role(), '') = 'service_role' then return new; end if;`（原本連 service_role 都被守衛攔住）；③ 暫 drop `race_registrations_guard` 觸發器 → 若存在 `race_registrations_touch_updated_at` 則回填 `payment_reviewed_at = updated_at where payment_status in ('approved','rejected') and payment_reviewed_at is null` → 重掛觸發器；④ `notify pgrst, 'reload schema'`。**不動任何既有欄位資料、不改 RLS／GRANT、不動 Storage 物件** | 前置：`migration-20261129-races.sql`（賽事表與守衛已存在）。**先跑 SQL，再部署前端／API**（未跑時後端有 `42703／PGRST204` 降級回舊欄位）；單一交易、可重跑。**站主在 Supabase SQL Editor 執行** | 5 個新欄位出現（`run_submissions.proof_purged_at`、`hyrox_results.proof_purged_at`、`event_registrations.proof_purged_at`、`race_registrations.proof_purged_at`、`race_registrations.payment_reviewed_at`）；`race_registrations_guard` 函式 body 含 `service_role`；兩個觸發器 `tgenabled = 'O'`；已審（approved／rejected）賽事報名全部有 `payment_reviewed_at` |
| `migration-20261219b-guard-retention-cols.sql` | **加固 `race_registrations_guard`（P3-2，純換函式）**：非管理員不得寫 `payment_reviewed_at`／`proof_purged_at` —— ① 未換圖（`payment_proof_path` 不變，含完全唔碰兩欄的其他更新）→ 兩欄靜默還原成 `old.*`；② 換圖（會員重傳）→ 兩欄必須皆為 NULL，否則 `raise exception`（`P0001`）「保留期欄位只可以由系統或管理員更新。」。函式其餘逐字沿用 `migration-20261219-storage-retention.sql` §2 版（`service_role` 早退放行、`event_id`／`user_id` 不可變、非管理員 `payment_status` 還原、`status` 白名單）；**特別註明 `payment_proof_path` 本身仍允許會員改**（重傳要能換圖）。**不動任何資料列、欄位、RLS／GRANT、觸發器掛載、Storage 物件** | 前置：`migration-20261219-storage-retention.sql` 已執行（兩欄已存在、守衛已有 `service_role` 放行；檔頭 §1 會 fail-fast 檢查，缺一即整段回滾）。**可即時執行**：不動應用程式碼，與已部署的 `c313a7c` 重傳路由相容（重傳時顯式送兩欄 `null`）；管理員（`is_admin()`）與 cron（`service_role`）不受影響；單一交易（`begin`…`commit`）、可重跑，檔尾 `notify pgrst, 'reload schema';`。**主理人／站主在 Supabase SQL Editor 執行** | SQL Editor 出現 NOTICE「OK：race_registrations_guard 已含保留期兩欄護欄（非管理員：未換圖還原、換圖只准清 NULL）＋ service_role 放行」、`Success. No rows returned`；檔尾 V1–V4 只讀查詢全 `true`（V4 觸發器仍 `tgenabled = O`）；V5 會員身分實測（未測，屬預期）：偷寫 `payment_reviewed_at = 2099-…` 值不變、只改 `payment_proof_path` 而唔清兩欄 → 400／`P0001`、改路徑兼兩欄送 `null` → 成功（原因見十之二）；後台審核與 `GET /api/cron/purge-proofs` 寫 `proof_purged_at` 照常成功 |
| `migration-20261219c-guard-proof-path.sql` | **加固 `race_registrations_guard`（P3-2 殘留，純換函式）**：換圖（`payment_proof_path` 有變）時新路徑必須以 `<user_id>/races/<event_id>/` 開頭且不含 `..`，否則 `raise exception`（`P0001`）「付款證明路徑不合法。」——擋住「會員直接 PATCH 把 `payment_proof_path` 設 NULL → 舊圖永久孤兒（cron 候選條件要求 path 非 null）」與「亂填別人目錄 → 該列日後入選 cron 時以 `service_role` 誤刪別人物件」。函式其餘逐字沿用 `migration-20261219b-guard-retention-cols.sql` 版（`service_role` 早退放行、`event_id`／`user_id` 不可變、`payment_status` 還原、`status` 白名單、保留期兩欄護欄）；未換圖更新、管理員、cron 全不受影響。**不動任何資料列、欄位、RLS／GRANT、觸發器掛載、Storage 物件** | 前置：`migration-20261219b-guard-retention-cols.sql` 已執行（§1 檢查觸發器存在，並以 `pg_get_functiondef` 檢查守衛已含「保留期欄位只可以由系統或管理員更新。」；缺一即整段回滾）。**可即時執行**：與已部署的 `c313a7c` 重傳路由一致（`_shared.ts` 的 `buildProofPath()` 產生 `${userId}/races/${eventId}/${ts}.${ext}`）；單一交易（`begin`…`commit`）、可重跑，檔尾 `notify pgrst, 'reload schema';`。**主理人／站主在 Supabase SQL Editor 執行** | SQL Editor 出現 NOTICE「OK：race_registrations_guard 已含保留期兩欄護欄＋換圖路徑白名單＋ service_role 放行」、`Success. No rows returned`；V1–V2 只讀查詢全 `true`（「付款證明路徑不合法。」、`strpos(new.payment_proof_path`、保留期兩欄護欄、`service_role`）；V3 兩個觸發器仍 `tgenabled = O`；V4 會員身分實測（未測，屬預期，生產 `race_registrations` 0 列）：路徑 `NULL`／別人 uid 前綴＋兩欄 `null` → `P0001`、正確前綴＋兩欄 `null` → 成功、管理員照可改 |

> 第二列（`migration-20261219b-guard-retention-cols.sql`，P3-2 加固）與第三列（`migration-20261219c-guard-proof-path.sql`，換圖路徑白名單）**已於 2026-12-19 由主理人代站主在 Supabase SQL Editor 實跑成功**，記錄分別見下方「十之二」與「十之三」。

### 十之一、執行記錄（2026-12-19，主理人代站主於 Chrome Supabase SQL Editor 實跑）

- 貼入 `supabase/migration-20261219-storage-retention.sql`（7237 字元、174 行）→ 按 Run → 出現「Potential issue detected … Run query」確認框 → 確認後結果區顯示 **`Success. No rows returned`**（migration 已套用至 project `yaacbsdltqfdzwmawzes`）。
- 即場只讀驗證（同一 SQL Editor，`information_schema.columns` ＋ `pg_proc` ＋ `pg_trigger` ＋ `storage.objects` 聚合）：

| 檢查項 | 結果 |
|---|---|
| 新欄位 | 5 個全部存在：`event_registrations.proof_purged_at`、`hyrox_results.proof_purged_at`、`race_registrations.payment_reviewed_at`、`race_registrations.proof_purged_at`、`run_submissions.proof_purged_at` |
| `race_registrations_guard` 已放行 service_role | `guard_has_service_role = true` |
| 觸發器 | `race_registrations_guard enabled=O`、`race_registrations_touch_updated_at enabled=O` |
| 賽事報名回填 | `race_registrations` 目前 0 列（無資料可回填，符合預期） |
| Storage 用量 | 私有 bucket `run-screenshots`：134 個物件、36.5 MB（＝會員證明截圖，保留期清理對象）；公開 bucket `site-assets`：17 個物件、6.9 MB（＝輪播／教練／活動封面等永久素材，**不清**） |
| 匿名 REST 探測 | `run_submissions?select=proof_purged_at` → 200；`event_registrations?select=proof_purged_at` → 200（空表）；`hyrox_results`／`race_registrations` 匿名無 SELECT 權限（42501，正常） |

> 尚需站主在 Vercel Production 環境變數設定 `SUPABASE_SERVICE_ROLE_KEY`（Supabase → Project Settings → API → `service_role`）與 `CRON_SECRET`（可用 `openssl rand -hex 32` 產生），否則 `GET /api/cron/purge-proofs` 會 fail-closed 回 503（`CRON_NOT_CONFIGURED`／`SUPABASE_NOT_CONFIGURED`），不會誤刪任何東西。Cron 由 `vercel.json` 定義：每日 `0 20 * * *` UTC（澳門時間翌日 04:00–04:59）執行一次。

### 十之二、執行記錄（2026-12-19，P3-2 加固 migration，主理人代站主於 Chrome Supabase SQL Editor 實跑）

- QA 線上驗收（秦戈）在 `race_registrations` 發現 P3-2：該表是四表中唯一給 `authenticated` 表級 UPDATE GRANT 的表，而 `race_registrations_guard` 未守新加的 `payment_reviewed_at`／`proof_purged_at` → 會員帶自己 JWT 直接 PATCH 可把 `payment_reviewed_at` 寫成 2099 年（保留期對自己永久失效）或把 `proof_purged_at` 寫任意值。只影響自己一列、無越權無外泄，定 P3，但直接削弱保留期，故即場以 `migration-20261219b-guard-retention-cols.sql` 加固。
- 貼入 `supabase/migration-20261219b-guard-retention-cols.sql`（241 行、9950 字元）→ 按 Run → 結果區顯示 **`Success. No rows returned`**（函式已替換、交易內自檢通過、`notify pgrst, 'reload schema'` 已送出）。
- 即場只讀驗證（同一 SQL Editor，`pg_get_functiondef` ＋ `pg_trigger`）：

| 檢查項 | 結果 |
|---|---|
| 護欄文案已入函式 | `guard_def = has_raise`（含「保留期欄位只可以由系統或管理員更新。」） |
| 未換圖靜默還原（兩欄） | `restore_reviewed = has_restore`、`restore_purged = has_restore`（`new.* := old.*`） |
| service_role 放行仍在 | `service_role = has_service_role` |
| 觸發器 | `race_registrations_guard enabled=O`、`race_registrations_touch_updated_at enabled=O` |

- 會員身分實測（V5：偷寫 `payment_reviewed_at = 2099…`／只換圖不清兩欄／換圖兼兩欄 `null`）**未在 SQL Editor 執行**：`race_registrations` 目前 0 列，且我們不在生產 DB 造測試報名；改由 QA 以函式定義＋路由代碼（`c313a7c` 重傳時顯式送兩欄 `null`）核對相容性，列入報告未測項。

### 十之三、執行記錄（2026-12-19，P3-2 殘留加固 `migration-20261219c`，主理人代站主於 Chrome Supabase SQL Editor 實跑）

- 背景（QA 收尾複核提出）：會員仍可帶自己 JWT 直接 PATCH `race_registrations` 把 `payment_proof_path` 設 NULL（或亂填別人目錄）並同時送兩欄 `null` → 走守衛 `else` 分支放行：設 NULL 令舊圖永久變孤兒；亂填別人 uid 前綴更嚴重——該列日後經管理員審核寫入 `payment_reviewed_at` 就入 cron 候選，7 天後 cron 以 `service_role` 刪掉別人的物件（cron 側不驗路徑歸屬）。以 `migration-20261219c-guard-proof-path.sql` 在守衛 `else`（換圖）開頭加白名單：新路徑必須以 `<user_id>/races/<event_id>/` 開頭、且不含 `..`，否則 `P0001`「付款證明路徑不合法。」；與 `c313a7c` 路由 `buildProofPath()` 生成格式（`${userId}/races/${eventId}/${ts}.${ext}`）一致；管理員（`is_admin()`）與 `service_role` 不受影響，未換圖更新走原 `if` 分支不受影響。
- 貼入 `supabase/migration-20261219c-guard-proof-path.sql`（271 行、10960 字元）→ 按 Run → 結果區顯示 **`Success. No rows returned`**（函式已替換、§3 交易內自檢 7 個標記全中、`notify pgrst, 'reload schema'` 已送出）。
- 即場只讀驗證（同一 SQL Editor，`pg_get_functiondef` ＋ `pg_trigger`）：

| 檢查項 | 結果 |
|---|---|
| 路徑白名單 raise 已入函式 | `guard_path_raise = has_raise`（含「付款證明路徑不合法。」） |
| 前綴檢查片段存在 | `guard_prefix_check = has_prefix`（`strpos(new.payment_proof_path`） |
| 保留期兩欄護欄未被蓋走 | `retention_raise = has_raise`（20261219b 行為保留） |
| service_role 放行仍在 | `service_role = has_service_role` |
| 觸發器 | `race_registrations_guard enabled=O`、`race_registrations_touch_updated_at enabled=O` |

- 會員身分實測（路徑設 NULL／亂填別人 uid 前綴／本人路徑兼兩欄 `null`／管理員仍可改）**未在 SQL Editor 執行**：`race_registrations` 目前 0 列，且不在生產 DB 造測試報名；以函式定義＋`c313a7c` 路由代碼核對相容性，列入報告未測項。
- 已知極邊界（QA 最終複核 P3-4，未實測、fail-closed、不影響資料）：手寫 API 用**大寫 UUID** 打 `POST /api/races/[id]/registrations/proof` 時，路由以原樣 `eventId` 組路徑（未 `toLowerCase()`），而守衛以 `new.event_id::text`（恆小寫）比對前綴 → `P0001` → 路由因 `!updated` 回 409 並回滾剛上載物件（不留孤兒、不洩露）。頁面本身用 DB 回傳的小寫 id，正常操作不會觸發；日後可在該路由加一行 `eventId.toLowerCase()` 收掉（或守衛側 `lower()` 比較），不建議為此另開一輪。
