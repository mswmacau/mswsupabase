# 證明圖片自動保留期（Storage 保留策略）方案與規格書

- **日期**：2026-12-19
- **專案**：MSW 街健館網站（`C:/Users/nokia/OneDrive/Desktop/mswsupabase`，Next.js 16 App Router + React 19 + Tailwind 4 + Supabase，project ref `yaacbsdltqfdzwmawzes`）
- **基準 commit**：main `7bdff8a`（本文所有行號以此為準）
- **文件狀態**：唯讀調研完成；**方案待站主拍板、未實作**。本輪未改任何 `src/`、`supabase/`、未執行任何 SQL、未呼叫任何寫入 API、未 commit。
- **讀者**：站主（決策）、其後接手的 backend／frontend 實作者（照 §5–§7 施工）。

---

## §0 結論摘要（一頁讀完）

### 0.1 一句話

**會員上傳的所有「證明圖片」全部只在私有 bucket `run-screenshots`；永久素材（輪播、Logo／Hero、教練、活動封面／QR／回顧相片、禮品）全部在公開 bucket `site-assets`。** 所以只要清理程式「寫死只准 `run-screenshots`」，永久素材在結構上就不可能被清到。

### 0.2 會清什麼（4 類、5 個欄位）

| # | 表.欄位 | 是什麼 | 邊個審核 |
| :-- | :-- | :-- | :-- |
| 1 | `run_submissions.image_path` | 跑步里程截圖 | `/admin/review?tab=runs`（舊入口 `/admin/runs`） |
| 2 | `hyrox_results.image_path` | HYROX 完賽證明（完賽時間） | `/admin/review?tab=hyrox-results` |
| 3 | `hyrox_results.split_image_path` | HYROX 完賽證明（第二張：項目時間） | 同上（同一列一齊清） |
| 4 | `event_registrations.payment_proof_path` | HYROX 場次報名付款截圖 | `/admin/review?tab=hyrox` |
| 5 | `race_registrations.payment_proof_path` | 賽事（race 系列）報名付款截圖 | 後台賽事名單（`RaceRoster`） |

### 0.3 拍板的保留規則

- **由「管理員審核決定那一刻」起算 7 天**（不是由上傳起算）。通過、退回**一視同仁 7 天**。
- **未審核（`pending` / `pending_review`）永不清**，不論幾舊。
- 實際清除時間：每日 cron 跑一次（約澳門時間 04:00–04:59）→ 真正刪除落在「決定後 7 天 ～ 8 天」之間。
- 為什麼不是「上傳起算」：管理員可能忙幾日未審；上傳起算會把「未看過的證明」刪走，等於審核流程失效。由決定起算，7 天內管理員仍可改判（例如把誤按通過改回），會員亦夠時間查看／申訴。

### 0.4 拍板的機制

**A) Vercel Cron（每日 1 次）→ `GET /api/cron/purge-proofs`**，`CRON_SECRET`（`Authorization: Bearer …`）認證，用 `SUPABASE_SERVICE_ROLE_KEY` 呼叫 **Storage API `remove()`**（唔可以直接 `delete from storage.objects`，否則只刪 DB 列、檔案變孤兒），成功後才寫 DB 標記 `proof_purged_at`。

- 不用 pg_cron、不用 GitHub Actions、不在審核當刻即時刪（理由見 §4）。

### 0.5 站主需要做的事（總表）

| # | 做什麼 | 邊度做 |
| :-- | :-- | :-- |
| 1 | 加環境變數 `SUPABASE_SERVICE_ROLE_KEY`（Supabase → Project Settings → API 的 service_role／新格式 `sb_secret_…`） | Vercel → 專案 → Settings → Environment Variables（Production） |
| 2 | 加環境變數 `CRON_SECRET`（隨機長字串，例：`openssl rand -hex 32`） | 同上 |
| 3 | Supabase SQL Editor 貼上執行 **一支新 migration**（§5.2 全文草稿：4 個 `proof_purged_at` + `race_registrations.payment_reviewed_at` + 修正 `race_registrations_guard` 放行 `service_role` + 回填） | Supabase Dashboard → SQL Editor |
| 4 | 貼 §5.4 驗證 SQL、貼 §10.1 用量查詢（把結果交回，用來估幾時爆容量） | 同上（唯讀） |
| 5 | 批准程式改動（1 支新 route、`vercel.json` 加 `crons`、少量 UI 文案，見 §6／§7） | — |

### 0.6 要唔要新 migration？

**要**（一支）。原因：

1. `hyrox_results.image_path` 是 `NOT NULL` 且有格式 CHECK（migration-hyrox-results.sql:114, 150-157）→ 不能把路徑設 NULL；`run_submissions` 還有 `(user_id, image_path)` 部分唯一索引（migration-20261202-run-dedupe.sql:21-23）→ 清空路徑會撞索引。
2. 要有 `proof_purged_at` 才分得清「已清除」同「未清除但暫時簽唔到 URL」，UI 才講得準；亦令清理可重試、可審計。
3. `race_registrations` **沒有審核時間欄**（只有 `updated_at`），要用新欄 `payment_reviewed_at` 做可靠起算點。
4. **最重要陷阱**：現有 `race_registrations_guard` 觸發器（migration-races.sql:582-615）會對「非 admin」的 UPDATE raise（`new.status` 不是 `submitted`/`cancelled` 即 raise）。service_role 的 `auth.uid()` 是 null → `is_admin()` = false → **cron 用 service_role 寫 `race_registrations` 會被擋**。所以 migration 必須同時把 guard 改成放行 `service_role`（§5.2 §2）。

### 0.7 三個最大風險（詳見 §8）

1. **一刪無得還原**：Storage 檔案刪除後無法由 DB 或 migration 還原（免費層亦無 Storage 版本備份）；UI 要誠實寫「已自動清除」，唔好扮「暫時載入失敗」。
2. **race_registrations_guard 擋 service_role**（見上）：如果只加欄位、唔改 guard，清理 job 對賽事報名會全部失敗並留低 7 日以上嘅錯誤 log，表面上「有跑」但實際冇清到。
3. **未審核證明 + 孤兒檔會令容量繼續漲**：pending 永不清，所以冇人審就冇得清；另外現有流程有幾個「換圖但唔刪舊圖」位（HYROX 成績改圖、付款被退回後重交、賽事報名重新上載），會留下冇任何資料列引用、但仍在桶內的孤兒檔——本規格 v1 唔掃（列作 Phase 2，§8.3）。

---

## §1 現況盤點（每項附證據）

### 1.1 Storage bucket（repo SQL 有定義的只有 2 個）

| bucket | public | file_size_limit | allowed_mime_types | RLS 政策（storage.objects） | 用途 | 證據 |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| `site-assets` | `true` | 10,485,760（10MB） | png / jpeg / webp | SELECT：`siteassets_select_public`（to anon, authenticated；using `bucket_id = 'site-assets'`）<br>ALL：`siteassets_admin_all`（to authenticated；using + with check `bucket_id = 'site-assets' and public.is_admin()`） | 永久公開素材 | schema-r6.sql:152-170、205-213 |
| `run-screenshots` | `false` | 10,485,760（10MB） | png / jpeg / webp / heic | INSERT：`runshots_insert_own`（to authenticated；with check 第一層資料夾 = `auth.uid()`）<br>SELECT：`runshots_select`（to authenticated；第一層 = `auth.uid()` or `is_admin()`）<br>DELETE：`runshots_delete_own`（to authenticated；同上）<br>（無 UPDATE 政策；anon 無任何政策） | 會員臨時證明（私有，只靠 1 小時 signed URL 睇） | schema.sql:941-967；schema-r6.sql:205-208 |

**證據原文**：`insert into storage.buckets (id, name, public) values ('site-assets','site-assets', true)`（schema-r6.sql:152-154）；`values ('run-screenshots','run-screenshots', false)`（schema.sql:941-943）。

**未確定（需站主用 §10.1 查詢確認）**：

- 線上實際 `storage.buckets` 是否只有上述兩個（有冇人在 Dashboard 手動建過第三個）。
- `file_size_limit`／`allowed_mime_types` 是否已套用（schema-r6.sql:205-213 屬 `update` 語句；若該段未跑過，實際值會是預設）。
- 線上 `storage.objects` 政策清單是否與 repo 一字不差（政策名稱／roles／qual 用 §10.1-⑤ 查）。

### 1.2 上傳點（會員可上傳的全部是「臨時證明」）

#### 1.2.1 跑步里程截圖 → `run_submissions.image_path`

- **Client**：`src/app/run/RunUploadForm.tsx:121-129` → `uploadImageFile(selectedFile, "run")`。
- **路徑**：`src/lib/upload.ts:87-88` `{uid}/{ts}-{rand}.{ext}`；bucket 對照 `upload.ts:39-48`（`run` → `run-screenshots`）；壓縮後直傳（`upload.ts:133-139`）。
- **API**：`POST /api/runs`（`src/app/api/runs/route.ts:85-198`）：驗 `image_path` 以 `{uid}/` 開頭（124-131）、讀 Storage metadata 驗 ≤2MB + MIME（38-68, 133-142）、防重（151-164）、insert `run_submissions`（173-180，`status` 明寫 `pending`）。會員可刪自己 pending 列並順手刪檔（`DELETE`：200-249，storage remove 在 240-241）。
- **DB**：`run_submissions.image_path text not null`、`status in ('pending','approved','rejected')`、`reviewed_by`、`reviewed_at`、`created_at`（schema.sql:253-265）；部分唯一索引 `uq_run_submissions_user_image_active (user_id, image_path) where status in ('pending','approved')`（migration-20261202-run-dedupe.sql:21-23）。

#### 1.2.2 HYROX 完賽成績截圖 → `hyrox_results.image_path`（＋`split_image_path`）

- **Client**：`src/components/hyrox/ResultSubmitForm.tsx`（`uploadImageFile(selectedFile!, "payment")`、`uploadImageFile(splitFile, "payment")`，見 656-690 一帶）；會員編輯成績由 `src/app/dashboard/records/_components/HyroxResultEditDialog.tsx:106` 送新 `image_path`。
- **路徑**：`uploadImageFile(..., "payment")` 與 `run` 同一規則 `{uid}/{ts}-{rand}.{ext}`（upload.ts:93-96）。
- **API**：`POST /api/hyrox/results`（`src/app/api/hyrox/results/route.ts`：bucket 62；Storage list 驗存在 89；路徑檢查 213-245；insert 449-460）；會員編輯走 RPC `request_hyrox_result_edit`（migration-20261214-member-requests.sql:524-688；換圖在 676-678、761-763）。
- **DB**：`hyrox_results.image_path text not null`（migration-hyrox-results.sql:114）、`split_image_path text`（migration-20261201-split-image.sql:39，CHECK 見 49-57）、`status pending|approved|rejected`（116-117）、`reviewed_by` / `reviewed_at`（119-120）。
- **換圖留孤兒**：`request_hyrox_result_edit` 直接覆寫 `image_path`（676-678）、`review_hyrox_result_edit` 批准時覆寫（761-763），全程冇 `storage.remove` 舊圖。

#### 1.2.3 HYROX 場次報名付款截圖 → `event_registrations.payment_proof_path`

- **Client**：`src/components/hyrox/RegisterWizard.tsx:276`（首次報名）、`src/components/hyrox/ProofUploader.tsx:80`（`uploadImageFile(f, "payment")`）、`src/components/hyrox/ResubmitProof.tsx`（被退回後重交）。
- **API**：`POST /api/hyrox/register`（`src/app/api/hyrox/register/route.ts:251-268, 317-332`，`proofObjectExists` 驗存在）；重交 `POST /api/hyrox/resubmit-proof`（`route.ts:85-183`）→ RPC `submit_event_payment_proof`（migration-paid-events-1.sql:589-660：寫新 `payment_proof_path`、`payment_status='pending_review'`、清空 `reviewed_by/reviewed_at`，646-651）。
- **DB**（migration-paid-events-1.sql:198-208）：`payment_status default 'not_required'`、`payment_proof_path text`、`payment_status in ('not_required','pending_review','confirmed','rejected')`（232-235）、`reviewed_by`、`reviewed_at`。

#### 1.2.4 賽事（race 系列）報名付款截圖 → `race_registrations.payment_proof_path`

- **Client**：`src/app/races/_components/RaceRegisterForm.tsx:410-420` POST `multipart/form-data`（欄位 `file`）到 `/api/races/[id]/registrations/proof`；**冇瀏覽器壓縮**（直接送原檔）。
- **API**：`src/app/api/races/[id]/registrations/proof/route.ts:85-218`：伺服器驗圖檔頭、≤5MB（`PROOF_MAX_BYTES = 5 * 1024 * 1024`，races/_shared.ts:69-70）、由伺服器組路徑 `${userId}/races/${eventId}/${Date.now()}.${ext}`（races/_shared.ts:594-596）→ 用會員自己 session 上載到 `run-screenshots`（163-169）→ update 自己那列 `payment_proof_path`（185-197）；DB 更新失敗會刪返新檔（201）。
  - 注意：`race_registrations_guard` 會把非 admin 寫的 `payment_status` 還原成原值（migration-races.sql:599-601），所以檔案上載後 `payment_status` 只會維持原值（多數是 `pending`）。
  - 每次重新上載都直接覆寫 `payment_proof_path`，**冇刪舊圖** → 孤兒來源之一。
- **DB**（migration-races.sql:193-212）：`payment_proof_path text`（205）、`payment_status default 'not_required'`（206，CHECK：`not_required|pending|approved|rejected`，243-245）、`status default 'submitted'`（207，CHECK：`submitted|confirmed|needs_info|cancelled`，247-249）、`created_at`、`updated_at`（210-211）＋ `updated_at` 自動維護觸發器 `race_registrations_touch_updated_at`（284-288）。
  - **沒有 `reviewed_at` / `reviewed_by` / `decided_at`**。

### 1.3 審核入口、決定時間欄位、之後邊度仍會見到張圖

| 類別 | 管理員審核頁／API | 決定時寫入咩時間 | 審核後仲有邊度會簽 URL／顯示 |
| :-- | :-- | :-- | :-- |
| 跑步 | `/admin/review?tab=runs`（review/page.tsx:39-46, 103-108；review/tabs/runs.tsx:34 只列 pending；歷史 `/admin/runs`，admin/runs/page.tsx:49）→ `POST /api/admin/review-run` → RPC `review_run_submission` | RPC 寫 `status` + `reviewed_by = auth.uid()` + `reviewed_at = now()`（schema.sql:600-659；最新版 migration-points-r1-2-earn.sql:732-790，761-764／786-789） | 後台：`getSubmissionsByStatus` → `attachImageUrls` 簽 1 小時（queries.ts:2052-2068, 1813-1832）；審核卡 `RunReviewCard.tsx:64-93`。會員自己：`/run`（run/page.tsx:44, 277）、`/dashboard`（dashboard/page.tsx:78, 684）、`/dashboard/records`（records/page.tsx:432-438）→ `RunSubmissionList.tsx:28-48` |
| HYROX 完賽成績 | `/admin/review?tab=hyrox-results` → `POST /api/admin/hyrox/results/review`（review/route.ts:57-120）→ `src/lib/hyrox/review-result.ts:115-130`；另有管理員 PATCH `/api/admin/hyrox/results`（route.ts:808-831 寫 `reviewed_at`）；DELETE（221-339，會檢查有冇其他列引用同一路徑才刪檔） | `reviewed_at`（+ `reviewed_by`）＝審核／改狀態當刻 | 後台名單 GET `/api/admin/hyrox/results?status=…`（route.ts:233-235, 439-445, 486-499）簽 `createSignedUrls`（1 小時）→ `ResultsReview.tsx:1279-1296`。**公開榜唔會**：公開頁讀 `hyrox_results_public` 檢視（migration-hyrox-results.sql:262-280），該檢視冇 `image_path`；anon 對底表冇授權（335） |
| HYROX 報名付款 | `/admin/review?tab=hyrox` → `PaymentReview.tsx` → `POST /api/admin/hyrox/review` → `src/lib/hyrox/review-payment.ts:133` → RPC `review_event_payment` | confirmed / rejected 都寫 `reviewed_by` + `reviewed_at = now()`（migration-paid-events-1.sql:432-434, 452-454）；rejected 保留 reviewed_*（449）；會員重交時清空（648-651） | 後台名單 GET `/api/admin/hyrox/registrations`（route.ts:109-111, 285-299, 321）簽 1 小時 → `PaymentReview.tsx:1446-1505`。會員：`/hyrox/register` 頁（hyrox/register/page.tsx:383-387）只顯示「已收到轉帳證明（管理員可查看原圖）」 |
| 賽事報名付款 | 後台賽事名單（`RaceRoster.tsx`）→ `PATCH /api/admin/races/registrations/[id]`（route.ts:75-173）改 `status` / `payment_status` / `admin_note`；另有 `race_registrations_admin_all` RLS 政策（migration-races.sql:562-566） | **冇專用時間欄**；任何 update 都經 `touch_updated_at` 改 `updated_at`（migration-races.sql:285-288） | 後台名單 GET `/api/admin/races/[id]/registrations`（route.ts:205-220, 267）簽 1 小時 → `RaceRoster.tsx:644-657`。會員：`/races/[slug]/register` 頁以 `hasProof = Boolean(payment_proof_path)`（races/[slug]/register/page.tsx:253） |

**隱私核查結論**：`run-screenshots` 是私有桶；SELECT 政策只准「第一層資料夾 = 自己 uid」或管理員（schema.sql:953-959）。全 repo 簽 URL 的地方只有 5 處：`src/lib/queries.ts:1822-1824`（會員本人或管理員頁）、`admin/hyrox/registrations/route.ts:290-292`、`admin/hyrox/results/route.ts:490-492`、`admin/races/[id]/registrations/route.ts:212-214`、`admin/review/tabs/member-requests.tsx:154-156`——**全部在登入後嘅前後台頁面，冇任何公開頁面（首頁／排行榜／賽事詳情）顯示或簽署證明圖片**。

### 1.4 永久資產清單（全部在 `site-assets`，清理範圍必須排除）

| 資產 | 表／欄位 | bucket 內前綴 | 上傳入口 | 證據 |
| :-- | :-- | :-- | :-- | :-- |
| 首頁／HYROX 頁輪播圖 | `home_slides.path`、`path_mobile_path` | `home/` 或 `hyrox/` | 後台 `/admin/slides` → `SlidesManager` → `uploadSlideImage` | migration-home-slides.sql:51-61, 85-93；migration-20261129-slides-placement.sql:85-102, 116-122；upload.ts:163-193 |
| 站點 Logo（＋手機版） | `app_settings` key `site_theme` → JSON `logo_path`、`logo_mobile_path` | `logo/` | 後台 `/admin/site-settings` → `SettingsForm.tsx:341-360` | schema-r6.sql:88-89；migration-20261128-mobile-variants.sql:15, 42-50 |
| Hero 背景（＋手機版） | `app_settings.site_theme` → `hero_bg_path`、`hero_bg_mobile_path` | `hero/` | `SettingsForm.tsx:364-386` | 同上 |
| 教練相片（卡 3:4）＋頭像（1:1） | `coaches.photo_path`、`photo_mobile_path`、`avatar_path` | `coaches/` | `CoachManager.tsx:241-249`（`AssetUploader kind="coach" cropMode="coach"`） | migration-coaches.sql:26, 39；migration-20261128-mobile-variants.sql:86-97；migration-20261218-coach-avatar.sql:25-28 |
| 活動封面（＋手機版） | `events.cover_path`、`cover_mobile_path` | `events/YYYYMM/` | `EventManager.tsx:857` 一帶（`AssetUploader kind="event"`） | schema-r6.sql:29-30；mobile-variants.sql:120-131；upload.ts:81-82 |
| 活動收款 QR 碼 | `events.payment_qr_path` | `events/YYYYMM/` | `EventManager.tsx:830-836`、`HyroxEventForm.tsx:421-429` | migration-paid-events-1.sql:125 |
| HYROX 往期回顧相片（多張） | `event_photos.path` | `events/YYYYMM/` | `EventPhotoManager.tsx` → `uploadImageFile(file,"event")` → `POST /api/admin/hyrox/photos`（add） | migration-hyrox-photos.sql:45-57；upload.ts:81-82 |
| 禮品圖片（＋手機版） | `rewards.image_path`、`image_mobile_path` | `rewards/YYYYMM/` | `RewardDialog.tsx:301-307`（`kind="reward"`） | migration-points-r1-1-schema.sql:110；mobile-variants.sql:103-114；upload.ts:91-92 |

**唔屬於 Storage（唔好誤當）**：`profiles.avatar_url` 來自 `auth.users.raw_user_meta_data`（Google 頭像等外部 URL），不是上傳到 bucket（migration-20261217-member-instagram.sql:110-115）。

**永久資產既有的刪除紀律**（只作參考，本方案唔改）：管理員刪輪播／封面／相片／教練圖時，API 都會先查有冇其他列仍引用同一路徑才 `storage.remove`（例：admin/slides/route.ts:714-815；admin/hyrox/results/route.ts:275-307；admin/hyrox/events/route.ts:756-758；admin/site-settings/route.ts:153-155；admin/events/route.ts:549-551）。

### 1.5 現有壓縮與典型檔案大小（有依據的數字）

- 瀏覽器端壓縮（`src/lib/image-compress.ts:163-233`）：長邊 ≤1600、JPEG 初始品質 0.82；超過 1,200,000 bytes 就每次降品質 0.12（最低 0.4）最多 3 次；仍超就長邊改 1280；PNG 保留 PNG，過大轉 JPEG。上限常數：`MAX_UPLOAD_SOURCE_MB = 12`、`MAX_UPLOAD_BYTES = 1_200_000`（src/lib/config.ts:64-66）。
- 所以跑歩／HYROX 成績／HYROX 付款截圖：**每張壓縮後 ≤ 1.2MB**（實際平均要量，見 §10.1-④）；`/api/runs` 伺服器端再驗 ≤2MB（runs/route.ts:38）。
- **賽事報名付款截圖冇壓縮**：原檔直上傳，API 上限 5MB（races/_shared.ts:69）；bucket 層 10MB。
- repo 內既有估計：`DEPLOYMENT.md:249`「免費方案 Storage 容量約 1GB。一張截圖約 0.3–2MB，約可放 500–3000 張。建議每季清理已審核且超過半年的舊截圖」。（免費層實際額度**以 Supabase 官網方案頁為準**；此處只引 repo 記載。）
- 估算式：`穩定庫存 ≈ 每日新增證明數 × 平均大小 × (7 天 + 平均審核等待天數)`。例：每日 3 張 × 0.6MB × (7+2) ≈ 16MB；真正未爆係因為 pending 可能長期堆積（未審就唔清）。

---

## §2 永久 vs 臨時 分類表

| 表.欄位 | bucket | 上傳入口 | 審核頁 | 決定字段 | 分類 | 建議保留 |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| `run_submissions.image_path` | run-screenshots | `/run` `RunUploadForm.tsx:121-129` → `POST /api/runs` | `/admin/review?tab=runs`、`/admin/runs` | `reviewed_at`（RPC `review_run_submission`） | **臨時** | 決定後 7 天 |
| `hyrox_results.image_path` | run-screenshots | `ResultSubmitForm.tsx`（`uploadImageFile "payment"`）→ `POST /api/hyrox/results`；改圖：`HyroxResultEditDialog.tsx:106` → RPC `request_hyrox_result_edit` | `/admin/review?tab=hyrox-results` | `reviewed_at`（`review-result.ts:117-125`；PATCH route.ts:822-825） | **臨時** | 決定後 7 天 |
| `hyrox_results.split_image_path` | run-screenshots | 同上（第二張截圖） | 同上 | 同上（同一列） | **臨時** | 與上一列一齊清 |
| `event_registrations.payment_proof_path` | run-screenshots | `ProofUploader.tsx:80`／`RegisterWizard` → `POST /api/hyrox/register`；重交 `ResubmitProof` → `POST /api/hyrox/resubmit-proof` → RPC | `/admin/review?tab=hyrox`（`PaymentReview.tsx`） | `reviewed_at`（RPC `review_event_payment`；重交時清 null） | **臨時** | 決定後 7 天 |
| `race_registrations.payment_proof_path` | run-screenshots | `RaceRegisterForm.tsx:410-420` → `POST /api/races/[id]/registrations/proof`（伺服器直傳） | 後台賽事名單（`RaceRoster.tsx`）PATCH `/api/admin/races/registrations/[id]` | *現況無* → **新增** `payment_reviewed_at`（§5） | **臨時** | 決定後 7 天 |
| `home_slides.path` / `path_mobile_path` | site-assets | `SlidesManager` → `uploadSlideImage` | —（前台內容） | — | **永久** | 永不清 |
| `app_settings.site_theme`：`logo_path` / `logo_mobile_path` / `hero_bg_path` / `hero_bg_mobile_path` | site-assets | `SettingsForm.tsx:341-386` | — | — | **永久** | 永不清 |
| `coaches.photo_path` / `photo_mobile_path` / `avatar_path` | site-assets | `CoachManager.tsx:241-249` | — | — | **永久** | 永不清 |
| `events.cover_path` / `cover_mobile_path` / `payment_qr_path` | site-assets | `EventManager.tsx:830-865`、`HyroxEventForm.tsx:421-429` | — | — | **永久** | 永不清 |
| `event_photos.path` | site-assets | `EventPhotoManager.tsx` → `uploadImageFile("event")` → `/api/admin/hyrox/photos` | — | — | **永久** | 永不清 |
| `rewards.image_path` / `image_mobile_path` | site-assets | `RewardDialog.tsx:301-307` | — | — | **永久** | 永不清 |

---

## §3 保留規則（拍板）

| 編號 | 規則 | 理由 |
| :-- | :-- | :-- |
| R1 | **清理範圍寫死 = bucket `run-screenshots` 一個**；程式內用常數 allowlist（只此一個 bucket 名），任何 `site-assets` 路徑一律拒絕（即使誤傳入都回錯誤、唔會呼叫 remove） | 永久素材全部在 `site-assets`；結構上隔離，最強保證 |
| R2 | **起算點 = 審核決定時間**：`run_submissions.reviewed_at`、`hyrox_results.reviewed_at`、`event_registrations.reviewed_at`、`race_registrations.payment_reviewed_at`；**保留期 7 天**（精確 7 × 24 小時） | 站主原話「頭七天或頭十天」→ 拍板 7 天（見下） |
| R3 | **未決定永不清**：`status = 'pending'`（跑步／HYROX 成績）或 `payment_status = 'pending_review'`（HYROX 報名）／`'pending'`（賽事報名）→ 即使 100 日都唔清 | 管理員未看過的證明唔可以自動消失，否則審核流程失效 |
| R4 | **通過／退回一視同仁 7 天**（`approved`/`confirmed` 與 `rejected` 同樣處理） | 退回嘅圖仲要用嚟對照「會員點解被退」同重交時管理員對比；分開天數只加規則唔加價值 |
| R5 | 若一列「已決定」之後被改返待審（例如管理員 PATCH `hyrox_results.status = 'pending'`），因為 R3 條件唔再成立 → 唔會清；再被決定時 `reviewed_at` 更新，重新計 7 天 | 條件同時要求「已決定 status + 時間 ≤ cutoff」，自然成立 |
| R6 | 執行節奏：**每日一次**，`0 20 * * *`（UTC）= 澳門時間 04:00 開始；實際執行落在 04:00–04:59（Vercel Hobby 一小時窗口） | 低流量時段；每日一次已足夠令實際保留期 = 7 天 + 0～24 小時（永不短過 7 天） |
| R7 | **v1 唔提供後台「手動清除」按鈕**。管理員如要即時清，只有維運者用 `curl` 帶 `CRON_SECRET` 手動觸發同一支 API（可帶 `?dryRun=1` 預覽） | 少一個誤刪入口、少一套權限與稽核；7 天已足夠覆蓋改判需要 |
| R8 | **清除後 DB 欄位**：路徑欄（`image_path` / `split_image_path` / `payment_proof_path`）**保持不變**（審計用），只寫 `proof_purged_at = now()`；所有同類欄位統一叫 `proof_purged_at` | 唔使放寬 NOT NULL／CHECK、唔撞唯一索引、保留「呢張圖本來屬於邊一筆」的紀錄 |
| R9 | **待審過久提醒（唯讀）**：cron 每次回應附 `pendingOverdue`（已建立超過 7 天仍未決定嘅筆數，逐表），寫入 Vercel log；v1 唔改後台 UI、唔自動刪 | 提醒站主去清 pending，但唔代站主決定 |

**為何拍板 7 天而唔係 10 天**：站主原話「頭七天或頭十天」；7 天已足夠（a）管理員改判、（b）會員查看自己提交、（c）爭議對帳；同時比 10 天多釋放約 30% 空間。如站主最後揀 10 天：**只需改 API 內一個常數 `RETENTION_DAYS = 10`，唔需要再改 DB／migration**。

**為何「決定後」而唔係「上傳後」**：

| 起算點 | 好處 | 致命問題 |
| :-- | :-- | :-- |
| 上傳起算 7 天 | 好易解釋、同「快取過期」一樣 | 管理員 8 天未審 → 證明被刪 → 會員已交但無圖可核 → 要會員重交；等於用容量換走審核正確性 |
| **決定起算 7 天（拍板）** | 未審永不清；7 天緩衝期可改判／對帳 | 庫存 = 7 天 + 審核等待時間；如果管理員長期唔審，容量會繼續漲 → 用 R9 提醒補救 |

---

## §4 清理機制比較與拍板

### 4.1 四個選項

| 維度 | **A) Vercel Cron + Route Handler（拍板）** | B) Supabase `pg_cron` + `pg_net` 打自家 route | C) GitHub Actions scheduled workflow | D) 審核當刻即時刪 |
| :-- | :-- | :-- | :-- | :-- |
| 運作方式 | `vercel.json` 加 `crons: [{path:"/api/cron/purge-proofs", schedule:"0 20 * * *"}]`；Vercel 每日呼叫一次（GET，帶 `Authorization: Bearer <CRON_SECRET>`）；Route Handler 用 service_role client 揀過期列 → Storage API `remove()` → 寫 `proof_purged_at` | 在 Supabase 開 `pg_cron` / `pg_net` 擴充，於 SQL 建 schedule，每日 `net.http_get()` 打 `https://www.mswmacau.com/api/cron/purge-proofs`（要存 URL + secret） | repo 加 `.github/workflows/purge.yml` `schedule: cron` + `curl` 打同一支 API（secret 放 GitHub repo secrets） | 改 4 個審核 API（`review_run_submission`、`review-hyrox result`、`review_event_payment`、賽事 PATCH）：決定成功後即刻刪 Storage 檔 |
| 站主額外設定 | Vercel 加 `SUPABASE_SERVICE_ROLE_KEY`、`CRON_SECRET`（2 個 env）；批准改 `vercel.json` | 要開 2 個 DB 擴充、在 SQL 存 URL + secret（可能用 Vault）、另管一個排程 | 要開 GitHub repo secret、另設 workflow；排程唔在 Vercel 管 | 零新 env、零排程 |
| 免費層限制 | 全部方案都有 Cron；**Hobby：每個 cron 每日最多一次、實際觸發在指定小時內任意一刻（±59 分鐘）**；cron 只在 Production deployment 生效；一次無到會漏（best-effort）→ 靠「每次揀所有已過期列」自動補追（Vercel 官方文件：cron-jobs/usage-and-pricing、cron-jobs/manage-cron-jobs，2026-12-19 查閱） | `pg_cron` / `pg_net` 在 Supabase 免費層可用性與限制**需站主在 Supabase 後台確認**；免費專案連續 7 日無活動會暫停（DEPLOYMENT.md:161）→ 暫停期間兩個系統都唔跑 | GitHub Actions 免費額度、排程可能延遲或被停用——**需站主確認**；多一個外部平台 | 無免費層限制 |
| 失敗模式 | 漏跑／重跑（官方明講 best-effort、可能重複）→ 靠幂等＋「按過期時間撈、唔按當日」補追；route 掛咗就當日唔清，明日再追 | DB 暫停／pg_net 擴充被停／網域憑證 → 靜默失敗，log 散落兩處 | workflow 停用／token 過期，只有 email 通知 | 刪錯、誤按通過即刻無圖可翻查；**冇 7 天緩衝**，同站主「保留頭七天」要求相反 |
| 可觀測性 | Vercel → Cron Jobs → View Logs（有冇跑、回應 JSON）；管理員「操作紀錄」頁見 cron 摘要；HTTP 200/401/503 即時知 | 要查 `cron.job_run_details` + Vercel log 兩邊 | 要查 GitHub Actions 頁 + Vercel log | 散落 4 個 API 回應 |
| 要唔要改現有審核 API／RPC | **唔使**（零回歸風險） | 唔使 | 唔使 | 要改 4 條路徑＋ RPC（高回歸風險） |
| 少唔少基建 | 最少（Vercel 已有） | 中（Supabase 多兩個擴充＋SQL 排程） | 多（GitHub） | 最少 |

> ⚠️ **一定要經 Storage API**：`delete from storage.objects` 只會刪 DB 後設資料列，真正檔案（S3 底層物件）唔會消失，會變成「睇唔到但照計容量」嘅孤兒；本專案所有既有刪檔都係 `supabase.storage.from(BUCKET).remove([...])`（例：admin/hyrox/results/route.ts:293-295、runs/route.ts:241、proof/route.ts:201）→ 清理程式沿用同一方法。

### 4.2 拍板：方案 A

理由（按優先次序）：**少新基建**（Vercel 已有、repo 已有 `vercel.json` 只寫 `regions`（vercel.json:1）＋已有 service_role client 工廠 `src/lib/supabase/admin.ts:85-98`）→ **免費**（Hobby cron 已包）→ **可審計**（回應 JSON + `admin_audit_log` 摘要 + Vercel Cron 頁 log）→ **可重試**（每日撈「所有已過期」，漏一日自動追）→ **零改動現有審核流程**。

### 4.3 涉及改動（實作時）

1. `vercel.json`（現況 `{"$schema":"https://openapi.vercel.sh/vercel.json","regions":["hkg1"]}`）：

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "regions": ["hkg1"],
  "crons": [{ "path": "/api/cron/purge-proofs", "schedule": "0 20 * * *" }]
}
```

2. 新檔 `src/app/api/cron/purge-proofs/route.ts`（規格見 §6）。
3. 環境變數（Vercel → Production）：`SUPABASE_SERVICE_ROLE_KEY`、`CRON_SECRET`。**兩個都唔可以有 `NEXT_PUBLIC_` 前綴**（`.env.example:47-52` 已明示 service_role 用法）。`.env.local` 現時只有 3 個 `NEXT_PUBLIC_*` key → 本機無法跑清理，屬預期。
4. 注意：設定 `SUPABASE_SERVICE_ROLE_KEY` 後，repo 內其他以 `isServiceRoleConfigured` 判斷的功能會同時解鎖（例：`/api/admin/members` 建立／刪除會員、重發驗證信——admin/members/route.ts:448-450, 1125, 1159；admin/members/page.tsx:68-70）。屬原本設計，唔係新風險，但站主要知。
5. Vercel 文件注意事項：Instant Rollback 後，舊 deployment 的 cron 設定唔會更新，會照跑舊設定（要手動停）——回滾時記得檢查。

### 4.4 其他機制的定位

- **B / C**：唔採用為主力。如站主日後唔想加 `SUPABASE_SERVICE_ROLE_KEY`，可退而求其次用 B 或 C（仍然要同一支 route，只係由邊個打嘅分別）。若 Vercel Cron 因任何原因不可用，改 `vercel.json` 以外嘅觸發源唔使改 route 邏輯。
- **D（即時刪）**：明確唔採用；唯一可考慮嘅變體係「管理員對某一列手動按『立即清除證明』」——屬 Phase 2 選項（§9 第 6 項）。

---

## §5 資料模型改動（只寫在方案，**未建立檔案**）

### 5.1 零 DDL vs 加欄（比較與拍板）

| 方案 | 做法 | 問題 | 結論 |
| :-- | :-- | :-- | :-- |
| 零 DDL | 用既有 `status` + `reviewed_at`（賽事用 `updated_at`）推導「過期即已清」；唔寫任何 DB | ① 每日都會重新撈到同一批舊列、重覆 `remove()` 已唔存在嘅物件，數字永遠失真；② UI 分唔到「已清除」vs「未上傳／簽名失敗」，會講錯；③ 賽事 `updated_at` 靠 `touch_updated_at` 觸發器，若該觸發器缺失會以 `created_at` 起算 → **提早刪**；④ 冇清理紀錄可對帳 | 不採用 |
| **加 5 個欄位（拍板）** | §5.2 | 要一支 migration；要先改 `race_registrations_guard` 放行 service_role；部署次序要 migration 先行 | **拍板** |

### 5.2 Migration 草稿：`supabase/migration-20261219-storage-retention.sql`

> 以下為全文草稿；由 backend 實作者**逐字**抄成新檔，再由站主在 Supabase SQL Editor 整段貼上執行（本輪唔建立）。

```sql
-- =============================================================
-- migration-20261219-storage-retention.sql
-- 證明截圖保留期（7 天）自動清理：標記欄位 + race 審核時間 + 放行守衛
--
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上（一次跑完）
-- 幂等：add column if not exists / create or replace / drop … if exists
-- 依賴（缺一即停）：
--   schema.sql（run_submissions）
--   migration-hyrox-results.sql（hyrox_results）
--   migration-event-registrations.sql + migration-paid-events-1.sql（event_registrations）
--   migration-races.sql（race_registrations + race_registrations_guard）
--
-- 本檔唔刪任何資料列、唔改任何既有欄位值（除回填 race_registrations.payment_reviewed_at）。
-- 回滾段見檔尾。
-- =============================================================

-- §0 前置檢查（fail-fast）
do $$
begin
  if to_regclass('public.run_submissions') is null then
    raise exception '找不到 public.run_submissions（請先執行 schema.sql）';
  end if;
  if to_regclass('public.hyrox_results') is null then
    raise exception '找不到 public.hyrox_results（請先執行 migration-hyrox-results.sql）';
  end if;
  if to_regclass('public.event_registrations') is null then
    raise exception '找不到 public.event_registrations（請先執行 migration-event-registrations.sql）';
  end if;
  if to_regclass('public.race_registrations') is null then
    raise exception '找不到 public.race_registrations（請先執行 migration-races.sql）';
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'event_registrations'
       and column_name = 'payment_proof_path'
  ) then
    raise exception '缺少 event_registrations.payment_proof_path（請先執行 migration-paid-events-1.sql）';
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'hyrox_results'
       and column_name = 'reviewed_at'
  ) then
    raise exception '缺少 hyrox_results.reviewed_at（請先執行 migration-hyrox-results.sql）';
  end if;
end $$;


-- -------------------------------------------------------------
-- §1 欄位：清理標記（4 張表統一名稱 proof_purged_at）+ race 審核決定時間
--    · 路徑欄（image_path / split_image_path / payment_proof_path）保持不變：
--      作審計、避免撞 run_submissions(user_id, image_path) 唯一索引、
--      避免放寬 hyrox_results.image_path 的 NOT NULL 與格式 CHECK。
-- -------------------------------------------------------------
alter table public.run_submissions     add column if not exists proof_purged_at timestamptz;
alter table public.hyrox_results       add column if not exists proof_purged_at timestamptz;
alter table public.event_registrations add column if not exists proof_purged_at timestamptz;
alter table public.race_registrations  add column if not exists proof_purged_at timestamptz;
alter table public.race_registrations  add column if not exists payment_reviewed_at timestamptz;

comment on column public.run_submissions.proof_purged_at is
  '保留期清理：跑步截圖已由 Storage API 移除的時間。NULL＝未清除。image_path 保留作審計，不代表檔案仍在。';
comment on column public.hyrox_results.proof_purged_at is
  '保留期清理：完賽證明（image_path 與 split_image_path）已由 Storage API 移除的時間。NULL＝未清除。';
comment on column public.event_registrations.proof_purged_at is
  '保留期清理：HYROX 報名付款截圖已由 Storage API 移除的時間。NULL＝未清除。';
comment on column public.race_registrations.proof_purged_at is
  '保留期清理：賽事報名付款截圖已由 Storage API 移除的時間。NULL＝未清除。';
comment on column public.race_registrations.payment_reviewed_at is
  '管理員審核付款決定的時間（approved／rejected 時寫入；改回 pending／not_required 時清 NULL）。保留期由呢個時間起算。';


-- -------------------------------------------------------------
-- §2 race_registrations_guard：放行 service_role（Vercel Cron 寫 proof_purged_at）
--
--    原函式見 migration-races.sql:582-610，下面逐字沿用，只加開頭三行。
--    為什麼一定要加：原版對「非 admin」一律檢查 new.status in (submitted, cancelled)
--    否則 raise；service_role 冇 auth.uid() → is_admin() = false →
--    對 status 已是 confirmed / needs_info 嘅列做任何 UPDATE 都會被 raise。
--    會員（authenticated）行為完全不變。
-- -------------------------------------------------------------
create or replace function public.race_registrations_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- 2026-12-19：系統（service_role，Vercel Cron／維運）放行
  if coalesce(auth.role(), '') = 'service_role' then
    return new;
  end if;

  -- 報名歸屬不可變更：避免「把自己的報名改掛到別場賽事／別人名下」
  if new.event_id is distinct from old.event_id then
    raise exception '報名所屬賽事不可更改。' using errcode = 'P0001';
  end if;
  if new.user_id is distinct from old.user_id then
    raise exception '報名人不可以更改。' using errcode = 'P0001';
  end if;

  -- 以下兩條只約束「非管理員」；管理員走 race_registrations_admin_all 政策，
  -- 但觸發器對管理員同樣會執行，所以要先判斷身分。
  if not public.is_admin() then
    -- 付款狀態是對帳欄位：會員寫什麼都還原成原值
    new.payment_status := old.payment_status;

    -- 縱深防禦：即使 RLS 被誤關，會員也不能把自己改成已確認
    if new.status not in ('submitted', 'cancelled') then
      raise exception '報名狀態只能由管理員變更。' using errcode = 'P0001';
    end if;
  end if;

  return new;
end $$;


-- -------------------------------------------------------------
-- §3 回填 race_registrations.payment_reviewed_at（舊列用 updated_at 近似）
--
--    SQL Editor 係 postgres 身分（auth.uid() = null → is_admin() = false），
--    而舊列 status 多數已係 confirmed／needs_info → 會撞 §2 守衛的 raise。
--    所以先拆觸發器、回填、再掛返（同一段 SQL，一次交易，中途錯會全部回滾）。
--    亦先確認 touch_updated_at 觸發器在：冇它就唔知 updated_at 係唔係審核時間 →
--    唔回填（留 NULL＝永遠唔會自動清，寧願唔清都唔好提早清）。
-- -------------------------------------------------------------
drop trigger if exists race_registrations_guard on public.race_registrations;

do $$
declare
  v_has_touch boolean;
  v_n integer;
begin
  select exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.race_registrations'::regclass
       and t.tgname = 'race_registrations_touch_updated_at'
       and not t.tgisinternal
  ) into v_has_touch;

  if not v_has_touch then
    raise notice '找唔到 race_registrations_touch_updated_at：唔回填 payment_reviewed_at（舊列留 NULL＝唔會自動清），新決定照常寫。';
  else
    update public.race_registrations
       set payment_reviewed_at = updated_at
     where payment_status in ('approved', 'rejected')
       and payment_reviewed_at is null;
    get diagnostics v_n = row_count;
    raise notice '已回填 race_registrations.payment_reviewed_at % 列（以 updated_at 近似審核時間）', v_n;
  end if;
end $$;

drop trigger if exists race_registrations_guard on public.race_registrations;
create trigger race_registrations_guard
  before update on public.race_registrations
  for each row execute function public.race_registrations_guard();


-- §4 讓 PostgREST 立刻認得新欄位
notify pgrst, 'reload schema';
```

**實作注記（照做）**

- §2 的函式本體要與 `supabase/migration-races.sql:582-610` 完全一致，只多開頭三行；若線上版本曾被其他 migration 改過，實作者先 `select pg_get_functiondef('public.race_registrations_guard'::regproc);` 對一次。
- §3 `update … set payment_reviewed_at = updated_at` 的 `updated_at` 取的是 UPDATE 前舊值；`touch_updated_at` 係 BEFORE UPDATE，之後會把 `updated_at` 改成 `now()`（副作用：舊列 updated_at 被刷新，唔影響任何業務邏輯，已確認冇其他功能用 updated_at 做排序／判斷）。
- 另兩張 `hyrox_results`、`event_registrations` 的既有 BEFORE UPDATE 觸發器已逐個檢查，**唔會阻擋** service_role 只改 `proof_purged_at`：
  - `hyrox_results_guard`（migration-hyrox-results.sql:244）只檢隊伍欄位，其他欄位不變 → 通過；
  - `hyrox_results_station_splits_guard`（migration-20261129-station-splits.sql:154）station_splits 為 null 即放行，非 null 亦不變 → 通過；
  - `trg_event_reg_force_payment`（migration-20261211-registration-guards.sql:262-266）對已 confirmed/rejected 的列只還原金額與狀態兩個欄位就 return new → `proof_purged_at` 保留 → 通過；
  - `event_registrations_guard_attendance`（migration-event-attendance.sql:122）已寫明 service_role 放行；
  - `run_submissions` 冇自訂 UPDATE 觸發器。
- `hyrox_results_public` 檢視是明列欄位（migration-hyrox-results.sql:262-280）→ 唔會因加欄而露 `proof_purged_at`。

### 5.3 零 DDL 的替代（只供理解，唔採用）

如果唔想加欄：賽事以外三張表可以純用 `reviewed_at` 推導；但賽事冇審核時間，且 UI 無法準確顯示「已清除」。所以唔建議。

### 5.4 執行後驗證 SQL（站主在 SQL Editor 逐段跑）

```sql
-- ① 五個新欄位都在（期望 5 列）
select table_name, column_name, data_type, is_nullable
  from information_schema.columns
 where table_schema = 'public'
   and ( (table_name = 'race_registrations' and column_name in ('proof_purged_at','payment_reviewed_at'))
      or (table_name in ('run_submissions','hyrox_results','event_registrations') and column_name = 'proof_purged_at') )
 order by table_name, column_name;

-- ② race guard 已含 service_role 放行，而且觸發器仍掛住（期望 has_service_role = true；兩個觸發器 tgenabled = 'O'）
select p.proname,
       pg_get_functiondef(p.oid) like '%service_role%' as has_service_role
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'race_registrations_guard';

select tgname, tgenabled
  from pg_trigger
 where tgrelid = 'public.race_registrations'::regclass and not tgisinternal
 order by tgname;
-- 期望見到 race_registrations_guard 同 race_registrations_touch_updated_at

-- ③ 回填結果（approved / rejected 應全部 with_reviewed_at = total）
select payment_status, count(*) as total, count(payment_reviewed_at) as with_reviewed_at
  from public.race_registrations
 group by payment_status
 order by payment_status;

-- ④ 公開榜檢視冇露新欄位（不應出現 proof_purged_at）
select column_name
  from information_schema.columns
 where table_schema = 'public' and table_name = 'hyrox_results_public'
 order by ordinal_position;

-- ⑤ 會員不可自行改 proof_purged_at？（RLS 已限制；以下為抽查：用會員 JWT 經 PostgREST PATCH 自己一列設 proof_purged_at → 由於 run_submissions 冇 UPDATE 政策、event_registrations update 只准 admin，應 0 列／42501）
```

### 5.5 回滾段（需要時才跑；本檔平時唔執行）

```sql
-- 先從 vercel.json 移除 crons 並部署（停用自動觸發），再跑以下 SQL：
alter table public.race_registrations  drop column if exists payment_reviewed_at;
alter table public.race_registrations  drop column if exists proof_purged_at;
alter table public.event_registrations drop column if exists proof_purged_at;
alter table public.hyrox_results       drop column if exists proof_purged_at;
alter table public.run_submissions     drop column if exists proof_purged_at;
-- race_registrations_guard 保留 service_role 放行版本（對會員零影響）。
-- 若要完全還原成 migration-races.sql:582-610 原文，記住還原後 service_role（cron）改 race_registrations 會再次被擋。
```

> ⚠️ 回滾只還原「欄位／程式」，**已經被刪除的 Storage 檔案無法還原**。

---

## §6 清理 API 規格

### 6.1 基本資料

| 項目 | 規格 |
| :-- | :-- |
| 檔案（新增） | `src/app/api/cron/purge-proofs/route.ts` |
| 方法／路徑 | `GET /api/cron/purge-proofs`（Vercel Cron 用 GET 呼叫；其餘方法一律回 405 JSON，沿用 `jsonMethodNotAllowed()`） |
| 執行環境 | Node runtime（預設）；`export const dynamic = "force-dynamic"`；`export const maxDuration = 60`（實際上限以 Vercel 方案為準，Hobby 函式時限較短時請將 `limit` 調細，見 6.5） |
| 認證 | 標頭 `Authorization: Bearer <CRON_SECRET>`（Vercel 設定了 `CRON_SECRET` 環境變數後，Vercel Cron 呼叫時會自動帶上此標頭）。**Fail closed**：`process.env.CRON_SECRET` 未設定／空白 → 503 `CRON_NOT_CONFIGURED`（絕不當作「無需認證」）；不符 → 401 `UNAUTHENTICATED`。比對用 `crypto.timingSafeEqual`（長度不同即時拒絕）。唔靠 `x-vercel-cron` 標頭單獨認證 |
| 所需環境變數 | `CRON_SECRET`、`SUPABASE_SERVICE_ROLE_KEY`（或舊別名 `SUPABASE_ROLE_KEY`，沿用 `src/lib/supabase/admin.ts:28-31`）。用 `isServiceRoleConfigured`（admin.ts:65-68）判斷；未設定 → 503 `SUPABASE_NOT_CONFIGURED` |
| 用到嘅 client | `createAdminClient()`（`src/lib/supabase/admin.ts:85-98`，service_role 繞過 RLS；唔可以用 request cookie client，cron 冇登入用戶） |
| Bucket 常數 | `const BUCKET = "run-screenshots"`（**唯一允許值**：路徑若不在呢個 bucket、或以 `site-assets` 常用前綴（`home/`、`events/`、`logo/`、`hero/`、`coaches/`、`rewards/`、`hyrox/`）開頭一律跳過唔刪並記 failed，貫徹 R1） |
| 保留期常數 | `const RETENTION_DAYS = 7`；`cutoff = new Date(Date.now() - RETENTION_DAYS*86400*1000).toISOString()`；查詢用 `.lte("<時間欄>", cutoff)`（時間欄是 timestamptz，UTC 絕對時間，唔涉時區換算） |
| Query 參數 | `dryRun=1`（只計數／檢查，唔呼叫 remove、唔改 DB、唔寫審計）；`limit`（整數 1–500，預設 200；**每張表**每次上限） |
| 錯誤碼 | 503 `CRON_NOT_CONFIGURED`（新增到 `src/lib/api.ts:13-24` 的 `ApiErrorCode` union）；503 `SUPABASE_NOT_CONFIGURED`；401 `UNAUTHENTICATED`；405 `jsonMethodNotAllowed()`；500 `INTERNAL`（`jsonInternal`）。全部回 JSON（專案硬規 H6，api.ts:7-8） |

### 6.2 逐表「合格列」條件（全部條件同時成立）

| 表 | 條件（`proof_purged_at is null` 共通） | 要刪的路徑欄 | 排序 |
| :-- | :-- | :-- | :-- |
| `run_submissions` | `status in ('approved','rejected')` 且 `reviewed_at is not null` 且 `reviewed_at <= cutoff` 且 `image_path is not null` | `image_path` | `reviewed_at asc` |
| `hyrox_results` | `status in ('approved','rejected')` 且 `reviewed_at is not null` 且 `reviewed_at <= cutoff` 且（`image_path` 或 `split_image_path` 非空） | `image_path`、`split_image_path`（兩個一齊） | `reviewed_at asc` |
| `event_registrations` | `payment_status in ('confirmed','rejected')` 且 `reviewed_at is not null` 且 `reviewed_at <= cutoff` 且 `payment_proof_path is not null` | `payment_proof_path` | `reviewed_at asc` |
| `race_registrations` | `payment_status in ('approved','rejected')` 且 `payment_reviewed_at is not null` 且 `payment_reviewed_at <= cutoff` 且 `payment_proof_path is not null` | `payment_proof_path` | `payment_reviewed_at asc` |

- 對應 select 欄位：`run_submissions`: `id, user_id, image_path`；`hyrox_results`: `id, user_id, image_path, split_image_path`；`event_registrations`: `id, user_id, payment_proof_path`；`race_registrations`: `id, user_id, payment_proof_path`。
- 條件刻意**唔包含** `pending`／`pending_review`／`not_required`（R3）。

### 6.3 每張表處理流程（同一套）

1. 查合格列（上面條件 + `.order(時間欄, { ascending: true }).limit(limit)`）。
2. **路徑安全檢查**（逐條路徑，任何一條唔過就成列跳過、記 failed、唔好刪半套）：
   - 唔可以係空字串、唔可以以 `/` 開頭、唔可以有 `..`、唔可以有 `\`；
   - 必須以 `${row.user_id}/` 開頭（即物件一定喺呢位會員自己目錄；`run-screenshots` 的 RLS 本來就以第一層資料夾＝uid 劃界，schema.sql:950）；
   - 唔可以等於 `site-assets` 前綴名單（防禦性）。
3. **共享引用保護**：同一張表，如果某路徑仍被「其他未清除（`proof_purged_at is null`）且唔在今次 batch 內」嘅列引用（hyrox 要同時比對 `image_path` 同 `split_image_path`），該路徑**唔好刪**、該列記 failed（`reason: "still_referenced"`），留待下次。理由：管理員手動改過／複製過同一路徑（admin/hyrox/results/route.ts:207-210, 275-307 已假設呢種情況存在）。
4. **呼叫 Storage API 刪除**：`await admin.storage.from(BUCKET).remove(paths)`，**每批 ≤ 50 條路徑**（一次 call 打包多列；hyrox 一列的兩張圖放同一批）。Supabase `remove` 對已唔存在嘅 key 唔會報錯（回傳 data 只含真正刪到嘅）→ 上次「Storage 已刪、DB 未 update」嘅列今次重試會安全通過。
5. **只有 remove 成功（`error == null`）先寫 DB**：`update <表> set proof_purged_at = now() where id = <id> and proof_purged_at is null`。
   - remove 失敗 → 該批所有列唔寫 DB、記 failed，下一日再試；
   - remove 成功但 DB update 失敗／0 列 → 記 failed（下一日 remove 會 no-op 再 update，唔會漏）。
6. 記錄計數：`candidates`（合格列數）、`removedObjects`（remove 回傳數）、`purged`（DB 寫成功列數）、`failed`。
   - `dryRun=1` 時：只做 1–3 步（計 candidates、驗路徑、共享引用檢查），`purged = 0`、`removedObjects = 0`，**唔呼叫 remove、唔寫 DB**。
7. `pendingOverdue`（唯讀、每次計，唔受 limit 影響）：`run_submissions`：`status='pending' and created_at <= cutoff`；`hyrox_results`：`status='pending' and created_at <= cutoff`；`event_registrations`：`payment_status='pending_review' and created_at <= cutoff`；`race_registrations`：`payment_status='pending' and created_at <= cutoff`。只回 `{ count: "exact", head: true }` 數字。

### 6.4 稽核（審計）

- 當 `!dryRun && (purgedTotal > 0 || failedTotal > 0)`：用同一個 admin client 直接 insert `public.admin_audit_log`：
  - `actor_id: null`（該欄可為 null，migration-audit-log.sql:44；顯示為「已刪除的會員／系統」）；
  - `module: "cron"`、`action: "purge-proofs"`（長度限制 module ≤40、action ≤20、summary ≤500，migration-audit-log.sql:55-68 → 三者都合規）；
  - `summary` 例：`自動清除過期證明圖片 7 張（跑步 4／HYROX 成績 2／HYROX 報名 1／賽事報名 0），失敗 0`（唔含任何 UUID、人名、路徑）。
  - 寫入失敗只 `console.error`，唔影響 job 結果（同 `src/lib/audit.ts:8-14` 嘅取捨一致）。
- 管理員在 `/admin/audit-log` 睇得到（要加中文標籤，見 §7 第 14 項）。
- `dryRun` 唔寫稽核。

### 6.5 批次、時限、併發

- 預設 `limit = 200` 列／表／次；全部 4 表最多 800 列（約 ≤ 1000 個物件）。以每次 remove 50 條計，最壞約 16–20 次 remove call。若 Vercel Hobby 函式時限／耗時不足，維運可把 `limit` 調低（每日照樣追得完，只係多幾日）；亦可下一版改為「單次總物件上限（例如 300）」。
- 唔需要分散式鎖：Vercel Cron 只會有一個排程；手動 `curl` 同時打兩次都安全（條件都帶 `proof_purged_at is null`；remove 幂等；update 帶 `.is("proof_purged_at", null)` 防重覆寫時間）。若站主担心重叠，可日後再加 `pg_try_advisory_lock`（v1 唔做）。

### 6.6 回應 JSON 形狀

HTTP 200（正常執行；即使部分列 failed 都係 200，睇 `failedTotal`）：

```json
{
  "ok": true,
  "dryRun": false,
  "ranAt": "2026-12-19T20:12:31.000Z",
  "retentionDays": 7,
  "bucket": "run-screenshots",
  "limit": 200,
  "tables": {
    "run_submissions":     { "candidates": 4, "removedObjects": 4, "purged": 4, "failed": 0 },
    "hyrox_results":       { "candidates": 2, "removedObjects": 3, "purged": 2, "failed": 0 },
    "event_registrations": { "candidates": 1, "removedObjects": 1, "purged": 1, "failed": 0 },
    "race_registrations":  { "candidates": 0, "removedObjects": 0, "purged": 0, "failed": 0 }
  },
  "purgedTotal": 7,
  "failedTotal": 0,
  "failures": [],
  "pendingOverdue": {
    "run_submissions": 2,
    "hyrox_results": 0,
    "event_registrations": 1,
    "race_registrations": 0
  },
  "durationMs": 1420
}
```

- `failures`：最多列 20 條，每條 `{ "table": "race_registrations", "id": "<uuid 前 8 碼>", "reason": "storage_error" | "update_error" | "still_referenced" | "bad_path" }`（唔放完整 UUID 同路徑，保持精簡）。
- 401：`{ "ok": false, "error": "未授權。", "code": "UNAUTHENTICATED" }`（HTTP 401）
- 503（缺 `CRON_SECRET`）：`{ "ok": false, "error": "清理排程未設定（CRON_SECRET）。", "code": "CRON_NOT_CONFIGURED" }`
- 503（缺 service_role）：`{ "ok": false, "error": "清理排程未設定（SUPABASE_SERVICE_ROLE_KEY）。", "code": "SUPABASE_NOT_CONFIGURED" }`
- 405／500：沿用 `jsonMethodNotAllowed()`／`jsonInternal("GET /api/cron/purge-proofs", err)`。
- **`revalidatePath` 唔需要**：所有顯示證明狀態的頁面都係登入後動態渲染（讀 cookie／每次簽 URL）；清除只影響下一次請求嘅簽名結果。

### 6.7 站主／維運手動觸發（驗收用）

```bash
# 預覽（唔刪任何東西）
curl -s -H "Authorization: Bearer $CRON_SECRET" \
  "https://www.mswmacau.com/api/cron/purge-proofs?dryRun=1"

# 真正執行（等同 cron 做嘅事）
curl -s -H "Authorization: Bearer $CRON_SECRET" \
  "https://www.mswmacau.com/api/cron/purge-proofs"
```

### 6.8 `src/proxy.ts` 唔會攔截

`proxy.ts` 的 `config.matcher` 只有 `/dashboard/:path*`、`/admin/:path*`、`/training/:path*`、`/hyrox/:path*`、`/races/:path*`（proxy.ts:162-168），並明文叫「唔好加 `/api/*`」（proxy.ts:13-14）→ `/api/cron/purge-proofs` 唔會經 session 檢查，認證全靠 route 自己嘅 `CRON_SECRET`。

### 6.9 檔案結構建議（實作者自由，但責任要分開）

- `src/app/api/cron/purge-proofs/route.ts`：認證、參數、回應外殼。
- `src/lib/storage-retention.ts`（新增）：`RETENTION_DAYS`、合格條件、路徑檢查、共享引用檢查、分批 remove → update、`pendingOverdue` 計數、摘要字串（方便日後寫單元／腳本測試，唔好把邏輯塞死喺 route）。

---

## §7 前端／UI 改動（要顯示「已過保留期，圖片已自動清除」的位置）

> 大原則：**路徑欄仍在、`proof_url`／`image_url` 變 null** 係 Server 端簽唔到 URL 嘅自然結果（`createSignedUrls` 對唔存在物件回傳的 signedUrl 為 null，現有碼已經 `?? null` 處理）。所以 v1 只係「文案＋欄位透傳」，唔使重寫資料流。
> **部署次序：先跑 §5.2 migration，再部署程式**；若程式先行，所有新 select 欄位會撞 `42703`。如想容忍，可照 `src/lib/schema-probe.ts` / `isSchemaMissing` 現有做法在 42703 時退回唔選 `proof_purged_at`。

| # | 檔案:行號 | 現況 | 改動 |
| :-- | :-- | :-- | :-- |
| 1 | `src/lib/types.ts:178-196`（`HyroxRegistration`） | 無 `proof_purged_at` | 加 `proof_purged_at?: string \| null;` |
| 2 | `src/lib/types.ts:222-228`（`HyroxAdminRegistrationRow`）、`src/lib/types.ts:615-625`（賽事報名列） | 無 | 各加 `proof_purged_at?: string \| null;`（賽事另加 `payment_reviewed_at?: string \| null;`） |
| 3 | `src/lib/types.ts:451-459`（`RunSubmission`）、`:805-830`、`:850-858`（HYROX 成績列） | 無 | 加 `proof_purged_at?: string \| null;` |
| 4 | `src/app/admin/hyrox/PaymentReview.tsx:1446, 1500-1504` | `proof_url` 為 null → 顯示「未上傳截圖」 | 加分支：`row.proof_url` 為 null 且 `row.proof_purged_at` 有值 → 顯示「**已過保留期，圖片已自動清除**」；其餘照舊 |
| 5 | `src/app/admin/events/RaceRoster.tsx:644-657` | 冇 URL → 「付款截圖：未上載或連結失效」 | `row.proof_purged_at && !row.proof_url` → 「付款截圖：已過保留期，圖片已自動清除」 |
| 6 | `src/components/hyrox/ResultsReview.tsx:170-186`（`ProofThumb`，`!url` 回 null）、`:1279-1296`（主圖＋第二張） | 冇 URL 就唔顯示任何東西（管理員可能誤以為會員冇交） | 當 `row.proof_purged_at` 有值而該張 `proof_url`／`split_proof_url` 為 null → 顯示一個細灰框文字「證明圖片已過保留期清除」（`ProofThumb` 加 optional `purged` prop 最簡單） |
| 7 | `src/app/admin/_components/RunReviewCard.tsx:64-93` | 冇 `image_url` → 「圖片無法載入」 | 有 `proof_purged_at` → 「已過保留期，圖片已自動清除」 |
| 8 | `src/components/RunSubmissionList.tsx:28-48`（會員 `/run`、`/dashboard`、`/dashboard/records` 共用） | 冇 `image_url` → 顯示 Route 圖示 | 可選：`proof_purged_at` 有值時在日期旁加細字「圖片已過保留期清除」（純提示，唔影響版面） |
| 9 | `src/app/hyrox/register/page.tsx:383-387` | `payment_proof_path` 非 null 即顯示「已收到轉帳證明（管理員可查看原圖）」 | 若 `proof_purged_at` 有值 → 改顯示「付款證明圖片已過保留期自動清除（付款紀錄仍保留）」 |
| 10 | `src/app/races/[slug]/register/page.tsx:253`（`hasProof`）→ `RaceRegisterForm.tsx:290, 646`（`proofDone` → 「已上載，待管理員確認」） | 只看路徑非 null | 傳多一個 `proofPurged`（由 `registration.proof_purged_at`）→ `proofDone` 文案改「已上載（圖片已過保留期清除）」 |
| 11 | `src/app/api/admin/hyrox/registrations/route.ts:109-111`（select 欄位清單）、`:317-321`（回應映射） | 冇 `proof_purged_at` | 欄位清單加 `proof_purged_at`；回應每列加 `proof_purged_at: r.proof_purged_at ?? null`；`src/lib/types.ts` 第 2 項同步 |
| 12 | `src/app/api/admin/races/[id]/registrations/route.ts:102-103`、`:261-268`；`src/app/api/admin/races/registrations/[id]/route.ts:56-57`；`src/app/api/races/_shared.ts:480-481`；`src/lib/races.ts:480-482` | 各自有欄位清單，冇新欄 | 加 `proof_purged_at`（及 `payment_reviewed_at`）；相關 mapper／type 同步 |
| 13 | `src/app/api/admin/hyrox/results/route.ts:233-235`、`:439-445`（名單 GET 欄位）、`:529-537`（回應映射） | 冇 | 加 `proof_purged_at` 到 select 與回應每列 |
| 14 | `src/app/api/admin/races/registrations/[id]/route.ts:101-108`、`:146-152` | 改 `payment_status` 時冇寫審核時間 | 當 `values.payment_status` 係 `approved`／`rejected` → 同時 `values.payment_reviewed_at = new Date().toISOString()`；係 `pending`／`not_required` → `values.payment_reviewed_at = null`（需 migration 已跑；同樣建議 42703 fallback） |
| 15 | `src/app/admin/audit-log/page.tsx:61-91`（`MODULE_LABELS`）、`:94-140`（`ACTION_LABELS`） | 冇 `cron`／`purge-proofs` | 加 `cron: "自動清理"`、`"purge-proofs": "清除過期證明"`（否則操作紀錄頁顯示英文 key） |

---

## §8 風險、邊界、回滾

### 8.1 三個最大風險（摘要）

1. **不可還原**：Storage 檔案一刪，DB 只留路徑同 `proof_purged_at`；冇 Undo。所以：保留期由「審核決定」起算（唔會刪未審）、7 天緩衝、`dryRun` 可預演、每日上限 200 列、失敗唔寫標記。
2. **`race_registrations_guard` 會擋 service_role**（§0.6 第 4 點）：migration 必須同時改 guard；否則 cron 對賽事報名全部 failed（`failedTotal > 0` 會出現在回應與 log）。驗收時一定要用 `?dryRun=0` 真跑一次並確認 `race_registrations.failed = 0`。
3. **容量唔會即刻跌**：pending 永不清；加上現有「換圖唔刪舊圖」位造成孤兒檔（§8.3）；所以上線後仍要每月睇 §10.1 用量查詢 + `pendingOverdue`。

### 8.2 次序、失敗模式與可重試性

| 情境 | 處理次序／行為 | 結果 |
| :-- | :-- | :-- |
| 正常 | ① Storage `remove` 成功 → ② DB `update proof_purged_at = now()` 成功 | 完成；`purged +1` |
| DB 冇 path 但 Storage 有檔（例如舊 bug 留低嘅孤兒） | 唔會揀中（條件要求 `image_path`／`payment_proof_path` 非 null） | 留在桶內 → Phase 2 orphan sweep（§8.3） |
| DB 有 path 但 Storage 已冇檔（被手動刪過／上次半途失敗） | `remove` 對唔存在 key 唔報錯 → 照寫 `proof_purged_at` | 下一次執行收斂，`purged +1` |
| Storage `remove` 失敗（網絡／權限） | **唔寫** DB、記 failed | 下一日重試；唔會「扮清咗」 |
| Storage `remove` 成功但 DB update 失敗 | 記 failed；`proof_purged_at` 仍 null | 下一日再 `remove`（no-op）→ update 成功 |
| 同一路徑被多列引用 | 共享引用檢查（§6.3-3）→ 唔刪、該列 failed `still_referenced` | 其他列清完之後，下一次就會清到最後一列 |
| 函式中途 crash／Vercel 漏跑 | 下一日由頭撈「所有已過期」 | 自動補追，最多遲一日；**永遠唔會早過 7 天** |
| 重覆執行（Cron 重送／手動 curl） | 條件 `proof_purged_at is null` + remove 幂等 + update 帶 `.is(..., null)` | 安全，`purged` 唔會重覆計 |

### 8.3 其他邊界

1. **時間／時區**：7 天係精確 7×24 小時（`timestamptz` 絕對時間），同資料庫／Vercel 伺服器時鐘無關；排程 `0 20 * * *` UTC = 澳門 04:00；Hobby 實際觸發 04:00–04:59 → 生效保留 = 7 天 + 0～24 小時（只會更長、唔會更短）。
2. **孤兒檔（v1 唔掃，列 Phase 2）**——現有流程已會產生「冇任何資料列引用、但仍在桶內」嘅檔：
   - HYROX 成績改圖：`request_hyrox_result_edit` 換 `image_path`（migration-20261214-member-requests.sql:676-678）、`review_hyrox_result_edit` 批准時覆寫（761-763）→ 舊圖冇人刪；
   - HYROX 報名被退回後重交：`submit_event_payment_proof` 換 `payment_proof_path`（migration-paid-events-1.sql:646-648）→ 上一張冇人刪；
   - 賽事報名重新上載：`/proof` 每次都換新路徑（proof/route.ts:185-197）→ 舊圖冇人刪；
   - 上傳後入庫失敗／網絡斷：跑歩／HYROX 有前端 `discardUploadedShot` 盡量刪（ResultSubmitForm.tsx:153-169 一帶），但瀏覽器關掉就留低。
   - Phase 2 建議：同一支 cron 加「孤兒掃描」——`storage.list` 逐個 `{uid}/` 目錄列出物件，若 object 路徑唔存在於 4 張表任何路徑欄且 `created_at` 超過 7 天 → 刪。要有完整引用表（包括 `pending_edit` 內的 `image_path`）才做，v1 唔好急。
3. **未審核堆積**：R3；用 `pendingOverdue` 提醒。
4. **RLS／權限**：service_role 繞過 RLS 係預期；金鑰只放 Vercel server env（唔可以 `NEXT_PUBLIC_`）、只喺 route 內用；`CRON_SECRET` 缺失即 503（fail closed）。`proof_purged_at` 對會員只會經自己列嘅 `select *` 見到，唔屬敏感資料。
5. **Vercel Cron 免費層**：Hobby 每日一次、±59 分鐘、best-effort（可能漏或重覆）；只喺 Production 生效；Instant Rollback 唔會更新 active cron（要手動停／改）。
6. **Supabase 免費層暫停**：連續 7 日無活動會暫停（DEPLOYMENT.md:161）→ 站本身都開唔到，唔係呢個 cron 引入嘅新風險。
7. **圖片仍被 UI 引用 → URL 失效**：全部顯示路徑都經後端 `createSignedUrls` 或 `attachImageUrls`；物件冇咗 → `signedUrl` null → `proof_url`／`image_url` null → 各 UI 已用 null 分支（唔會出 broken image）。`/admin/review` 嘅「已簽 URL 但過咗 1 小時 TTL」會 404／載入失敗，屬現有行為；清除後係「由一開始就 null」，行 §7 文案分支。
8. **回歸風險**：清理 job 唔改任何審核 API／RPC／RLS 政策（除 race guard 加 service_role 放行，會員路徑零變）；最大回歸面係 §7 改動嘅 select 欄位清單（migration 未跑時 42703）→ 所以要求「migration 先行」或加 fallback；同埋 `race_registrations.payment_reviewed_at` 寫入要跟 admin PATCH 嘅新舊值邏輯（通過→寫、退回→寫、改返 pending→清 null）。
9. **稽核與還原**：DB 只留「路徑 + 清除時間」同 `admin_audit_log` 每日一行摘要；無逐檔明細、無得還原檔案。如需爭議時保留某一張，只能喺清除前自行備份（例如用 service_role 下載）。

### 8.4 回滾

| 想停用 | 做咩 |
| :-- | :-- |
| 停自動觸發 | `vercel.json` 移除 `crons` → 部署；或 Vercel 專案 Settings → Cron Jobs 停用（注意 Instant Rollback 唔會幫你更新 cron） |
| 停 route | 保留 route 但移除 `CRON_SECRET` env → 自動變 503 fail closed（比刪檔更易還原） |
| 還原 DB | 跑 §5.5；已刪檔案無法還原 |
| 已清錯（例如提早清） | 只能靠外部備份／Supabase 備份（**注意：Supabase 備份一般只涵蓋 Postgres，Storage 物件唔在內；實際涵蓋範圍以 Supabase 方案頁為準**） |

---

## §9 待站主確認事項

1. **保留期**：拍板 7 天（由審核決定起算）。如要 10 天：只需改 `RETENTION_DAYS` 常數，唔使再 migration。是否同意？
2. **Vercel 方案**：現時用 Hobby（DEPLOYMENT.md:350）→ Cron 每日一次、±59 分鐘、可能漏跑（靠隔日補追）。接受？如日後升 Pro 可改更準時或一日多次（非必要）。
3. **Supabase 限額與現時用量**：請貼 §10.1 查詢結果；免費層實際額度以 Supabase 官網方案頁為準（repo 只記載「約 1GB」，DEPLOYMENT.md:249）。有實測數字才估到「幾時會爆」。
4. **「已退回」係唔係同「已通過」一樣 7 天？**（拍板：一樣。另一選項係退回 3 天、通過 7 天；會令規則多一套，唔建議。）
5. **上傳但未送出／被替換嘅孤兒檔**：v1 唔掃；要唔要 Phase 2 加 orphan sweep（§8.3-2）？
6. **手動清除**：v1 唔提供後台按鈕（只有維運 curl）。要唔要日後加「管理員對單筆按立即清除」？
7. **`site-assets` 內歷史無人引用嘅舊圖**（例如以前換落嚟嘅舊封面／舊輪播）：v1 明確唔掂 `site-assets`；要唔要日後另開一次人工盤點？
8. **待審過久提示**：v1 只寫入 cron 回應／Vercel log（`pendingOverdue` 計數）；要唔要在 `/admin/review` 分頁標籤加「待審超過 7 天」提示？（屬 UI 加功能，未計入本規格。）
9. **服務金鑰影響**：加 `SUPABASE_SERVICE_ROLE_KEY` 會同時啟用既有「會員管理建立／刪除帳號、重發驗證信」等 admin 功能（admin/members/route.ts:448-450, 1125, 1159）——係原本設計，確認可接受。

---

## §10 附錄

### 10.1 站主可貼去 Supabase SQL Editor 的用量查詢（全部唯讀）

```sql
-- ① bucket 設定（實際 public / 大小上限 / MIME / 有冇多過兩個 bucket）
select id, name, public, file_size_limit, allowed_mime_types, created_at
  from storage.buckets
 order by id;

-- ② 每個 bucket：物件數、總大小（MB）
select bucket_id,
       count(*) as objects,
       pg_size_pretty(sum(coalesce((metadata->>'size')::bigint, 0))) as total_size,
       round(sum(coalesce((metadata->>'size')::bigint, 0)) / 1048576.0, 2) as total_mb
  from storage.objects
 group by bucket_id
 order by total_mb desc nulls last;

-- ③ run-screenshots 按月增長（睇速度）
select date_trunc('month', created_at) as month,
       count(*) as objects,
       round(sum(coalesce((metadata->>'size')::bigint, 0)) / 1048576.0, 2) as mb
  from storage.objects
 where bucket_id = 'run-screenshots'
 group by 1
 order by 1;

-- ④ 臨時證明實際平均大小（取代估算）
select bucket_id,
       count(*) as n,
       round(avg((metadata->>'size')::bigint) / 1024.0, 1) as avg_kb,
       round(max((metadata->>'size')::bigint) / 1024.0, 1) as max_kb
  from storage.objects
 where bucket_id = 'run-screenshots'
 group by bucket_id;

-- ⑤ storage.objects 政策清單（核對同 repo 一致）
select policyname, cmd, roles, qual, with_check
  from pg_policies
 where schemaname = 'storage' and tablename = 'objects'
 order by bucket_id, policyname;

-- ⑥ 目前積壓（未決定）同「已決定但未清」嘅筆數
select 'run_submissions' as src,
       count(*) filter (where status = 'pending') as pending,
       count(*) filter (where status in ('approved','rejected')) as decided
  from public.run_submissions
union all
select 'hyrox_results',
       count(*) filter (where status = 'pending'),
       count(*) filter (where status in ('approved','rejected'))
  from public.hyrox_results
union all
select 'event_registrations',
       count(*) filter (where payment_status = 'pending_review'),
       count(*) filter (where payment_status in ('confirmed','rejected'))
  from public.event_registrations
union all
select 'race_registrations',
       count(*) filter (where payment_status = 'pending'),
       count(*) filter (where payment_status in ('approved','rejected'))
  from public.race_registrations;

-- ⑦ 參考：已決定最舊嗰筆係幾時（睇管理員平均等幾耐先審）
select 'run_submissions' as src, min(reviewed_at) as oldest_decided from public.run_submissions where reviewed_at is not null
union all select 'hyrox_results', min(reviewed_at) from public.hyrox_results where reviewed_at is not null
union all select 'event_registrations', min(reviewed_at) from public.event_registrations where reviewed_at is not null;
-- （race_registrations 未有 payment_reviewed_at；migration 跑完後改為 min(payment_reviewed_at)）
```

> ⑥⑦ 喺 migration 未跑之前都跑得（唔依賴新欄位）。若想睇「預期清除量」，等 migration ＋ route 上線後用 `?dryRun=1`。

### 10.2 grep 證據摘要（本輪實際查過）

```text
$ grep -n "storage.buckets" supabase/schema.sql supabase/schema-r6.sql
schema.sql:941:   values ('run-screenshots', 'run-screenshots', false)
schema-r6.sql:152: insert into storage.buckets (id, name, public) values ('site-assets', 'site-assets', true)
schema-r6.sql:205/210: update storage.buckets … file_size_limit = 10485760, allowed_mime_types

$ grep -rn "storage.from(" src   → 23 處（全部在：api/runs、api/hyrox/results、api/hyrox/_shared/contract、
  api/races/[id]/registrations/proof、api/admin/{slides,site-settings,events,hyrox/events,hyrox/photos,
  hyrox/registrations,hyrox/results,races/[id]/registrations}、api/runs DELETE、lib/queries.ts attachImageUrls、
  admin/review/tabs/member-requests、components/AssetUploader(RunUploadForm/ResultSubmitForm/ProofUploader/
  EventPhotoManager/SlidesManager/ResubmitProof)）
  → 只有 run-screenshots（upload.ts:43,47,88,96；proof route；contract.ts:217；races/_shared.ts:78；queries.ts:1823）
    同 site-assets（upload.ts:40-45,177；admin routes）兩個 bucket 名。

$ grep -rn "createSignedUrls" src → 4 處 API + queries.ts:1822（全部登入後頁面）
$ grep -rn "hyrox_results_public" src → 公開榜只讀檢視（lib/queries.ts:3044），無 image_path
$ grep -rn "cron\|CRON_SECRET" src vercel.json → 0 處（現時 repo 無任何 cron 慣例）
$ cat .env.local（只列 key）→ NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY / NEXT_PUBLIC_SITE_URL
$ cat vercel.json → {"$schema":"…","regions":["hkg1"]}
```

其他關鍵行號（已逐一開檔核對）：見 §1–§7 各表「證據」欄。

### 10.3 估算（明標「待量測」）

| 項目 | 現時依據 | 狀態 |
| :-- | :-- | :-- |
| 壓縮後單張（跑步／HYROX 成績／HYROX 付款） | 長邊 ≤1600、JPEG q0.82、上限 1,200,000 bytes（image-compress.ts:167-232；config.ts:64-66） | 上限有依據；**平均大小待 §10.1-④ 實測** |
| 賽事報名付款截圖 | 原檔直傳，API 上限 5MB（races/_shared.ts:69），bucket 上限 10MB | 上限有依據；平均值待量測 |
| 免費層容量 | DEPLOYMENT.md:249 記載約 1GB | **以 Supabase 官網方案頁為準** |
| 清理後穩定庫存 | `每日新增 × 平均大小 × (7 + 平均審核等待)` | 公式；變數待 §10.1 實測 |
