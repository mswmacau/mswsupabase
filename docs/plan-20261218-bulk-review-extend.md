# 待審核中心「批量審核」擴充規格書：跑步／簽到／兌換

- **日期**：2026-12-18
- **專案目錄**：`C:\Users\nokia\OneDrive\Desktop\mswsupabase`（Next.js 16 App Router + React 19 + Tailwind 4 + Supabase）
- **基準 commit**：`db0d73b`（main；HYROX 付款／完賽成績批量已於 `16b100e`、`66f0e85` 上線）
- **前一份規格**：`docs/plan-20261217-bulk-review.md`（HYROX 付款／完賽成績；本文件沿用其 §3 API 慣例與 §4 UI 慣例）
- **文件狀態**：**定稿規格，尚未實作**。行號以 `db0d73b` 為準。
- **本輪紅線**：只寫此文件。不改 `src/`、`supabase/`，不跑 SQL，不 commit；不改單筆 API 的契約／狀態碼／文案；不改舊頁 `/admin/runs`、`/admin/checkins`、`/admin/redemptions` 的呈現與行為；不動 HYROX 兩個已上線的批量分頁；不做 `member-requests` 分頁。

---

## 1. 範圍與非目標

### 1.1 範圍（三個分頁）

| 分頁 | URL | 現有 Server tab | 現有 Client／卡片 | 單筆 API（不動） | 新批量 API |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 跑步 | `/admin/review?tab=runs` | `src/app/admin/review/tabs/runs.tsx` | `RunReviewCard` + `RunReviewActions` | `POST /api/admin/review-run` | `POST /api/admin/review-run/bulk` |
| 簽到 | `/admin/review?tab=checkins` | `src/app/admin/review/tabs/checkins.tsx` | `CheckinCard` + `CheckinReviewActions` | `POST /api/admin/review-checkin` | `POST /api/admin/review-checkin/bulk` |
| 兌換 | `/admin/review?tab=redemptions` | `src/app/admin/review/tabs/redemptions.tsx` | `RedemptionsView`（桌面 table＋手機卡片） | `POST /api/admin/redemptions`（`action:"review"`） | `POST /api/admin/redemptions/review/bulk` |

功能點：勾選框（只在待審列、只在有寫權限時渲染）、全選（上限 50、indeterminate）、sticky 操作列、批量二次確認（各分頁專屬摘要）、批量駁回／拒絕共用原因（跑步、簽到；兌換依現有 RPC 無原因欄，改用 `requireCheck`）、逐筆結果彈窗三分支、送出後即時隱藏已處理列＋`router.refresh()` 刷新名單與待辦數字。

### 1.2 非目標

- 不做 `member-requests`（會員申請）分頁、HYROX 兩個分頁（已完成）、其他頁面。
- 不改舊頁 `/admin/runs`、`/admin/checkins`、`/admin/redemptions`：它們不傳新 prop，**不得出現**勾選框、sticky 列、批量彈窗（卡片與 `RedemptionsView` 的既有渲染須逐位元組不變，見 §6 條件渲染要求）。
- 不改單筆 API 的請求／回應／狀態碼／文案／revalidate／audit（可改為呼叫共用 helper，對外零變化；見 §3.6 的 legacy 對映）。
- 不改兌換的 `fulfill`（標記已領取／取消）流程、不改 `admin_fulfill_redemption`。
- 不改 HYROX 的 `PaymentReview.tsx`、`ResultsReview.tsx`、`src/lib/hyrox/*`（見 §6.3 決定與理由）。
- 不做任何 DB migration／SQL 改動（全部重用現有 RPC）。
- 不改 `admin_audit_log` module 標籤表（`review-checkin` 未列入中文對照是既有現象，見 §8-6）。

---

## 2. 現況事實（已逐檔讀過）

### 2.1 待審核中心

- `src/app/admin/review/page.tsx`：`canView(access, "review")` 為 false → `AdminDeniedCard`；六個分頁以 `?tab=` 條件渲染；`hyrox`…等已含批量。**`page.tsx` 不傳 access 給 tab，三個 tab 需自行呼叫 `getAdminAccess()`**（`hyrox-results.tsx` 已係先例）。
- `tabs/runs.tsx`（104 行，Server Component，**目前無 "use client" 包裝**）
  - L24–28 `Promise.all([getSubmissionsByStatus("pending", 100), getSubmissionsByStatus("approved", 5), getPointsPerKm()])`。
  - L39–48 `items.map(s => <RunReviewCard key={s.id} submission={s} pointsPerKm={pointsPerKm} />)`。
  - L59–91「最近已核准（可更正里程）」；L93–101 導去 `/admin/runs`。
- `tabs/checkins.tsx`（63 行，Server Component）
  - L18 `Promise.all([getPendingCheckins(), getPointRules()])`。
  - L39–41 `items.map(c => <CheckinCard key={c.id} checkin={c} />)`；L24 文案用 `rules.checkinPoints + rules.eventBonus`。
- `tabs/redemptions.tsx`（65 行，Server Component）
  - L19–22 `loadRedemptions({ status: "pending_approval", q: "" })`。
  - L46–52 `<RedemptionsView rows counts status q hideFilters />`（**目前只傳這五個 prop**）。
- 查詢來源（`src/lib/queries.ts`）：
  - `getSubmissionsByStatus(status, limit=100)`（L2052–2068）：`run_submissions` `select *` + profile，`order created_at desc`，`limit`；`attachImageUrls` 附 signed `image_url`。
  - `getPendingCheckins()`（L2103–2116）：`training_checkins` `select *, session:training_sessions(*), profile`，`status='pending'`，`order created_at asc`，`limit 200`。
  - `getPointsPerKm()`（L2082–2101）：讀 `app_settings.points_per_km`，失敗回 1；單筆確認框用此值。
  - `getPointRules()`（L720–760，`unstable_cache` tag `point-rules`，60s）：`{ checkinPoints, pointsPerKm, monthlyGoalKm, monthlyBonus, eventBonus, paidEventBonus, dailyLoginPoints }`。**注意：`public_point_rules()` 沒有公開 `checkin_bonus`（運動打卡獎預設 20）與 `monthly_points_bonus`（月度獎預設 1000）；RPC 內部讀的是後者，`rules.monthlyBonus` 來自 `monthly_bonus`（預設 200）。**
  - `getAdminAccess()`（`src/app/admin/_components/adminAccess.ts`）：一次 `admin_my_access` 回 13 模組 `"full"|"read"|"none"`。
- 型別：`RunSubmission`（`src/lib/types.ts` L446–460：`id,user_id,km,period_month,image_path,note,status,admin_note,reviewed_by,reviewed_at,created_at,profile?,image_url?`）；`TrainingCheckin`（L426–444：`id,session_id,user_id,status,admin_note,confirmed_by,created_at,session?,profile?,…`）；`RedemptionRow`／`StatusCounts` 在 `src/app/admin/redemptions/types.ts`（`points_spent` 為 number、`user/reward/merchant` 單一物件，已由 `query.ts` L111–117 正規化）。

### 2.2 卡片與動作元件

- `src/app/admin/_components/RunReviewCard.tsx`（121 行，無 "use client"，純呈現；被 `/admin/runs` L93 與 `tabs/runs.tsx` L42 共用）
  - Props `{ submission: RunSubmission; pointsPerKm?: number }`（L25–31）。
  - L33 `div.card-dark.p-5` → L34 `div.flex.flex-wrap.gap-5` → L36–63 截圖 `<a target="_blank">`（`h-40 w-full sm:w-40`）→ L66 `div.min-w-[200px].flex-1`（里程、會員、備註）→ L96–102 只在 `status==="pending"` 渲染 `<RunReviewActions submissionId km pointsPerKm />`；L106–116 已核准「更正里程」。
- `src/app/admin/_components/CheckinCard.tsx`（40 行，無 "use client"；被 `/admin/checkins` L50 與 `tabs/checkins.tsx` L40 共用）
  - L17 `div.card-dark.flex.flex-wrap.items-center.gap-4.p-5` → L18–20 日期方塊（`h-12 w-12 shrink-0`）→ L22–35 資訊 → L37 `<CheckinReviewActions checkinId={c.id} />`。
- `src/components/ReviewActions.tsx`（256 行，"use client"）
  - `RunReviewActions`（L30–188）：本地 `post()`（L7–14，不看 HTTP，只讀 JSON）；「通過」先開二次確認（文案 L150–159：「確認核准這筆跑步紀錄？核准後會立即增加 {km} km 與 {points} 分（該月滿 300 公里會再加 200 分並發券）。按下去無法直接還原，需要到會員管理用「更正總里程」修正。」）；「駁回」直接送出（L108 `act(false)`，不確認）；成功後 `router.refresh()`。
  - `CheckinReviewActions`（L191–256）：確認／駁回都直接送出、無確認框；成功 `router.refresh()`。
  - **兩者都不含批量**；本輪不改其行為（可共用其做法：`router.refresh()`）。
- `src/app/admin/redemptions/RedemptionsView.tsx`（525 行，"use client"）
  - Props（L41–59）：`{ rows, counts, status, q, hideFilters = false }`；只有 `/admin/redemptions/page.tsx:95` 與 `tabs/redemptions.tsx:46` 兩個呼叫點，**`hideFilters` 只有 review tab 會傳 true**。
  - 既有狀態：`query, pending, notice, error, rowBusy, confirmTarget, confirmError`（L61–67）。
  - `act(row, body, fallback)`（L77–96）：`postJson("/api/admin/redemptions", { ...body, id: row.id })`，成功 `setNotice(data.message ?? fallback)` + `router.refresh()`。
  - 桌面表格 L212–295（`hidden lg:block`，`table-fixed`，9 欄 colgroup L217–227 寬 13/12/15/8/12/8/11/10/11%，表頭 L228–240，每列 L242–292）；手機卡片 L297–344（`ul.lg:hidden`，每張 `li.card-dark.p-4`，頂列 L301–304 `div.flex.items-start.justify-between.gap-2` 放 `CodeLink` 與 `StatusPill`）。
  - `RowActions`（L388–478）：`pending_approval` 列顯示批准（emerald border）／拒絕（red border，開 `confirmTarget({kind:"reject"})`）；`pending` 列顯示標記已領取／取消；其餘文字。
  - 單筆拒絕確認框 L353–383：`ConfirmDialog`，`title="拒絕這筆兌換申請"`、`confirmLabel="確認拒絕並退分"`、**`requireCheck="我了解這會退回積分並回補庫存，且無法復原。"`**、description 列券碼／禮品／退回分數／庫存 +1／券即失效。
  - `CodeLink` L480–494（`groupCode(code)`，開新視窗 `/v/{code}`）；`StatusPill` L515–525（`STATUS_LABEL`、`statusPillClass`，`src/app/admin/redemptions/format.ts`）。

### 2.3 單筆 API 實際契約（讀碼逐行核對）

#### A. `POST /api/admin/review-run`（`src/app/api/admin/review-run/route.ts`，160 行）

- 守衛（L78–97）：`isSupabaseConfigured` 否 → 400 `SUPABASE_NOT_CONFIGURED`；`createClient()` null → 500 `INTERNAL`「客戶端初始化失敗。」；未登入 → 401 `UNAUTHENTICATED`；`profile.role !== "admin"` → 403 `FORBIDDEN`；`assertModuleAccess(supabase, "review", { write: true })` 失敗 → 403。**等價於 `authorizeModule("review", { write: true })`。**
- 請求：`{ submission_id: string(uuid), approve: boolean | "true", admin_note?: string }`；`approve = body.approve === true || body.approve === "true"`（L108）；`admin_note` 用 `text()` trim 後可直接為空（**不驗長度**，L109；writeAuditLog 只截摘要，DB `admin_note` 無長度檢查；本輪單筆 route 維持原樣）。空 body/no UUID → 400 `VALIDATION`（`fields.submission_id`「編號格式錯誤。」）；缺 id → 400 `VALIDATION`「缺少提交編號。」（無 fields）。
- 流程：`readSubmissionBefore`（L43–74，best-effort，回 `{memberName, kmText, status}`，失敗「未取得」）→ RPC `review_run_submission(p_submission_id, p_approve, p_admin_note)`（L114–118）→ `error` 一律 `jsonDbError`（L121：P0001 且訊息含「找不到」→ 404 `NOT_FOUND`「找不到這筆資料。」；其餘 → 500 `INTERNAL`）→ audit（L128–138，module `review-run`，action `approve`/`reject`，摘要 `跑步提交審核通過／駁回：會員 {name}，{km} km，狀態 {before}→{approved|rejected}[，備註「前 60 字」][，已觸發月度達標獎勵]`）→ revalidate L140–149：`/admin/runs`、`/admin`、`/admin/monthly`、`/leaderboard`、`/run`、`/dashboard` → `jsonOk({ monthly_awarded: Boolean(row?.monthly_awarded) })`。
- RPC 回傳：`{ ok:true, monthly_awarded: boolean, checkin_award: jsonb }`（見 2.5）。
- **已審核過的單筆回應**：RPC raise P0001 `'該提交已審核過'` → `jsonDbError` 非 404 分支 → **500 `INTERNAL`**（既有行為；本輪不改，見 §8-5）。
- 其他方法：`GET`（L158–160）→ 405；**無 PUT/PATCH/DELETE 匯出**（Next 會回 405 HTML，不在本輪範圍）。

#### B. `POST /api/admin/review-checkin`（`src/app/api/admin/review-checkin/route.ts`，176 行）

- 守衛同 A（L85–103）。請求：`{ checkin_id: uuid, approve: boolean | "true", admin_note?: string }`；缺 id 400「缺少簽到編號。」、非 uuid 400 `fields.checkin_id`「編號格式錯誤。」；`admin_note` 無長度檢查。
- 流程：`readCheckinBefore`（L41–81，best-effort：讀 `training_checkins(user_id, session_id, status)`＋`profiles.display_name`＋`training_sessions.session_date`，回 `{memberName, sessionDate, status}`，任何失敗回佔位字串不拋出）→ **ISSUE-70（L119–133）**：`approve === true` 且 `beforeSummary.sessionDate` 符合 `/^\d{4}-\d{2}-\d{2}$/` 且 `> todayISO()`（`src/lib/utils.ts` L31–33，Asia/Macau UTC+8）→ 400 `jsonValidation({ checkin_id: "場次尚未舉行，無法核可簽到。" }, "場次尚未舉行，無法核可簽到。")`（**不呼叫 RPC、不寫 audit**）；日期取不到（佔位字串）不擋。
- RPC `review_checkin(p_checkin_id, p_approve, p_admin_note)`（L135–139）→ `error` 一律 `jsonDbError`（`找不到該簽到紀錄` → 404「找不到這筆資料。」；`該簽到已確認過` → **500**）→ audit（L145–155，module `review-checkin`，action `approve`/`reject`，摘要 `簽到審核通過／駁回：會員 {name}，場次 {sessionDate}，狀態 {before}→{approved|rejected}[，備註「前 60 字」]`）→ revalidate L157–165：`/admin/checkins`、`/admin`、`/admin/schedule/roster`、`/admin/schedule` → `jsonOk()`（無 payload）。
- `GET`（L174–176）→ 405。

#### C. `POST /api/admin/redemptions`（`src/app/api/admin/redemptions/route.ts`，242 行）

- `GET`（L76–151）：守衛 `authorizeModule("commerce", { write: false })`。
- `POST`（L153–238）：守衛 **`authorizeModule("commerce", { write: true })`**（L155）；`readJson` null → `jsonBadJson()`；`id` 非 uuid → 400 `fields.id`「券編號格式錯誤。」。
  - `action === "review"`（L166–198）：`decision` 只收 `approved`/`rejected`（400 `fields.decision`「只接受批准或拒絕。」）→ RPC `admin_review_redemption(p_id, p_decision)`；`error`：`PGRST202` → **503 `SCHEMA_OUTDATED`「兌換審批功能暫未部署。」**，其餘 `jsonDbError`（transport → 500「伺服器錯誤，請稍後再試。」）；`result.ok !== true` → `rpcFailure`（L48–59：`NOT_ADMIN`→403「權限不足。」；`NOT_FOUND`→404「找不到這張券，可能已被刪除。」；`INVALID_STATUS`→409 `CONFLICT`「這張券的狀態已改變（目前：{statusLabel}），請重新整理後再試。」；`INVALID_ARGUMENT`→400 `VALIDATION`「審批失敗，請重新整理後再試。」；其他→500 `INTERNAL` 同句）→ 成功 revalidate `/admin/redemptions`、`/admin`、`/dashboard` → `jsonOk({ status: result.status ?? (decision==="approved" ? "pending" : "cancelled"), message: decision==="approved" ? "已批准，券已轉為「待領取」。" : "已拒絕，積分已退回並回補庫存。" })`。
  - **audit 由 RPC 自己寫**（見 2.5）；route 不寫 audit。`admin_note` 不存在。
  - `action === "fulfill"`（L200–232）：不動。
- `DELETE`（L240–242）→ 405。**無 GET… 以外的其他方法別名**（不改）。

### 2.4 權限事實（延續上輪查證）

- `supabase/migration-admin-levels.sql` L119–163：第一級全 `full`；**第二級：`review = 'full'`、`commerce = 'full'`**（`members/rewards = read`，`analytics/content/theme/audit = none`）；`admin_level IS NULL` 的 admin → 全部 `none`。
- 結論：三個批量 API 的守衛 `authorizeModule("review"|"commerce", { write: true })` 與 `access.review === "full"`／`access.commerce === "full"` 的 UI gate **會對第二級管理員同樣放行**（與單筆一致）。「僅第一級可用批量」需另加 `is_super_admin()` 判斷，屬範圍變更，本規格不做（列入 §8-1）。
- 兌換分頁頁面 gate 是 `canView(access, "review")`（`page.tsx:56`），但寫入 gate 是 `commerce`。若未來矩陣把 `commerce` 改成 `read`：頁面仍看得到名單、單筆與批量按鈕都不渲染（`canWrite=false`），但單筆按鈕現況本來就仍然渲染（既有問題，見 §8-2）；本輪不改單筆按鈕顯示策略。

### 2.5 三個 RPC 的資料庫層事實（已讀 migration 原文）

#### `public.review_run_submission(uuid, boolean, text)`（`supabase/migration-points-r1-2-earn.sql` L732–818，`returns jsonb`）

- L748 `if not public.is_admin() then raise exception '只有管理員可以審核提交';`
- L751 `select * … for update;`（鎖列）→ L753 `raise '找不到該提交';` → L756 `if v_sub.status <> 'pending' then raise '該提交已審核過';`。
- `p_approve = true`：update `status='approved', admin_note, reviewed_by, reviewed_at`；`profiles.total_km += km`；`add_points(round(km * setting_num('points_per_km', 1)), ref_type='run', ref_id=submission)`；`award_checkin_bonus(user, submission)`（金額 `checkin_bonus` 預設 20，週上限 `checkin_weekly_cap` 預設 5，超限／已發回 `{ok:true, skipped:true, reason:…}`，不 raise）；`award_monthly_if_qualified(user, period_month)`（門檻 `monthly_goal_km` 預設 300、獎金 `monthly_points_bonus` 預設 1000、同月以 `coupons.month_awarded` 冪等、發券；回 boolean）。
- `p_approve = false`：只 update `status='rejected', admin_note, reviewed_by, reviewed_at`；不改里程／不加分／不發券。
- 回傳（L793–797）：`{ ok:true, monthly_awarded: boolean, checkin_award: jsonb }`。**不寫 audit、不做 revalidate**（audit 在 route）。
- 併發／重複審核：`for update` 鎖；第二個呼叫讀到非 pending → raise `該提交已審核過`（P0001）。

#### `public.review_checkin(uuid, boolean, text)`（同上檔 L666–722，`returns void`）

- L680 `is_admin()` 否 → raise `'只有管理員可以確認簽到'`；L683 `for update`；L685 無列 → raise `'找不到該簽到紀錄'`；L688 非 pending → raise `'該簽到已確認過'`。
- `p_approve = true`：update `status='approved', admin_note, confirmed_by`；`add_points(setting_num('points_per_checkin', 10), ref_type='checkin', ref_id=checkin)`；`award_event_participation(user, checkin)`（金額 `event_bonus` 預設 50，ref_type `event_participation`、ref_id=checkin，已發過則 skipped 不 raise）。
- `p_approve = false`：update `status='rejected', admin_note, confirmed_by`；不發分。
- **沒有任何場次日期檢查**：ISSUE-70 只在 route 層（`review-checkin/route.ts:126–133`）；DB 本身不會擋未來場次。`returns void`，不回傳分數或獎勵。
- 不寫 audit（route 寫）；併發以 `for update` + status 檢查。

#### `public.admin_review_redemption(uuid, text)`（`supabase/migration-points-r1-3-redeem.sql` L519–631，`returns jsonb`）

- `NOT_ADMIN` → `{ok:false,code:'NOT_ADMIN'}`；`decision` 非 approved/rejected → `INVALID_ARGUMENT`；先無鎖讀 `reward_id,user_id`，無列 → `NOT_FOUND`；鎖序 reward → profile → redemption（`for update`，L556–574，防死鎖）；鎖內重讀無列 → `NOT_FOUND`；`status <> 'pending_approval'` → `{ok:false, code:'INVALID_STATUS', status: 現值}`。
- `approved`：update `status='pending', decided_by, decided_at`。
- `rejected`：update `status='cancelled', decided_by, decided_at`；`credit_points(user, points_spent, '退款：'||reward.name, 'refund', redemption.id)`（unique index 防重複退款）；`rewards.stock_remaining + 1`（為 null 不限量則不改）。
- **RPC 自己寫 audit**（L621–627）：`insert into admin_audit_log (actor_id, module, action, summary) values (auth.uid(), 'redemptions', 'review', '審批兌換 ' || decision || '：券 …' || right(pickup_code,4) || '（' || reward.name || '）')`。**沒有「批次」欄位／前綴可改（零 migration 下不可改）。**
- 回傳 `{ ok:true, status:'pending'|'cancelled' }`。無 `admin_note` 參數。不做 revalidate（route 做）。

### 2.6 既有 HYROX 批量實作（沿用其慣例，但不改其碼）

- 型別／常數：`src/lib/hyrox/bulk-types.ts`（78 行：`BULK_MAX_IDS=50`、`BULK_RAW_IDS_MAX=500`、`BULK_NOTE_MIN=2`、`BULK_NOTE_MAX=500`、`BulkItemResult`、summary 型別）。
- 路由：`src/app/api/admin/hyrox/review/bulk/route.ts`（175 行）、`src/app/api/admin/hyrox/results/review/bulk/route.ts`（183 行）：守衛 → 請求層驗證（順序固定）→ 去重保序逐筆 `for … of await` helper → 200 `{ ok:true, results, summary }` → `succeeded>0` 才一次性 revalidate。
- Helper：`src/lib/hyrox/review-payment.ts`、`src/lib/hyrox/review-result.ts`（單筆＋批量共用；`{ batch?: boolean }` 控制 audit 前綴；單筆 route 對外零變化）。
- UI：`src/app/admin/hyrox/PaymentReview.tsx`（1,777 行）與 `src/components/hyrox/ResultsReview.tsx`（2,457 行）各自內聯了：`selected: Set<string>`、50 上限＋`bulkHint`、`selectAllRef` + `indeterminate`、sticky 操作列（L1152–1203：`role="region" aria-label="批量審核操作列"`、`sticky bottom-0 z-20 border border-[var(--line-fine)] bg-ink-soft/95 px-3 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] backdrop-blur sm:rounded-xl`；`全選（{M}）`、`已選 N 筆`、`btn-base btn-vital min-h-11 w-full px-4 text-sm sm:w-auto` 主按鈕、`btn-base btn-ghost … text-red-300` 拒絕按鈕）、`ConfirmDialog` 確認彈窗、`AdminModal` 拒絕原因彈窗（`maxLength={500}`、`Array.from(note.trim()).length / 500` 計數、`AdminError`×2）、結果彈窗三分支（`PaymentBulkOutcomeModal` L1673–1766：`AdminModal` + `AdminNotice`／`AdminError` + 失敗清單 `{label}：{「已處理，略過」amber／「失敗」red} — {message}（目前狀態：…）` + footer「完成」`btn-base btn-cobalt`）。
- 共用元件：`src/components/admin/ImageLightbox.tsx`、`src/components/admin/ui.tsx`（`AdminModal` L23–99、`AdminError` L101、`AdminNotice` L130、`Field` L160、`ConfirmDialog` L221–303）。**沒有任何 BulkBar／BulkResultDialog 共用元件。**
- 前端錯誤慣例兩套並存：HYROX 用 `postHyrox`（不拋錯判別式）；`RedemptionsView`／`ErrorsClient` 用 `postJson`／`patchJson`（拋 `FetchError`，message 可直接顯示）。本規格新頁面統一用 **`postJson`**（`src/lib/fetch-json.ts`，非 HYROX 域，與 `RedemptionsView` 同頁一致）。

---

## 3. API 契約（定稿）

### 3.1 通用規則（三支批量端點相同，沿用 HYROX 慣例）

- 檔案：`src/app/api/admin/review-run/bulk/route.ts`、`src/app/api/admin/review-checkin/bulk/route.ts`、`src/app/api/admin/redemptions/review/bulk/route.ts`。唯一實作 `POST`；`GET` 回 `jsonMethodNotAllowed()`，`export const PUT = GET; PATCH = GET; DELETE = GET;`。
- 守衛：`review-run/bulk` 與 `review-checkin/bulk` 用 `authorizeModule("review", { write: true })`（與單筆的 `role==='admin'` + `assertModuleAccess(...,"review",{write:true})` 等價）；`redemptions/review/bulk` 用 **`authorizeModule("commerce", { write: true })`**（與單筆 POST 一致）。未設定 Supabase → 400 `SUPABASE_NOT_CONFIGURED`；未登入 → 401 `UNAUTHENTICATED`；非 admin／`none`／`read` 寫入 → 403 `FORBIDDEN`。
- 請求 JSON 最多 500 個 ids（原始陣列）；ids 必須全部為字串且 trim 後為合法 uuid；**去重保序**後 1–50 個。任何請求層驗證失敗 → 4xx 且**一筆都不執行**。
- 通過驗證後逐筆序列處理（`for…of await`），每筆獨立 commit、不 rollback 已成功筆；單筆失敗繼續下一筆。
- **回應一律 HTTP 200**（即使全部失敗），body `{ ok:true, results: ReviewBulkItem[], summary }`。只有請求層／守衛／未預期例外回 4xx/5xx。
- 逐筆結果形狀（`ReviewBulkItem`）：成功 `{ id, ok:true, status, …額外欄位 }`；失敗 `{ id, ok:false, code, message, status? }`（`status` 只在 `ALREADY_REVIEWED` 附現值）。
- `summary` 基本四欄：`total = results.length`、`succeeded = results.filter(ok).length`、`already_reviewed = results.filter(r => !r.ok && r.code === "ALREADY_REVIEWED").length`、`failed = total - succeeded - already_reviewed`。`failed` 包含 `SESSION_NOT_HELD`、`NOT_FOUND`、`INTERNAL` 等。
- revalidate：**僅當 `succeeded > 0`** 時於迴圈後呼叫一次，路徑／tag 與對應單筆完全相同（各節列明）。
- audit：「批次」前綴由 helper 的 `{ batch: true }` 加入；逐筆成功各寫一筆；失敗／略過不寫。
- 外層 `try/catch` → `jsonInternal("POST <path>", err)`（500 `INTERNAL`）。
- 新共用常數／型別檔：`src/lib/review/bulk-types.ts`（見 §3.2；獨立自足、**不 import、不改** `src/lib/hyrox/bulk-types.ts`，兩檔常數口徑必須一致，各自檔頭互相註明）。

### 3.2 `src/lib/review/bulk-types.ts`（新增）

```ts
export const REVIEW_BULK_MAX_IDS = 50;
export const REVIEW_BULK_RAW_IDS_MAX = 500;
export const REVIEW_BULK_NOTE_MIN = 2;
export const REVIEW_BULK_NOTE_MAX = 500;

export type ReviewBulkErrorCode =
  | "ALREADY_REVIEWED"
  | "NOT_FOUND"
  | "SESSION_NOT_HELD"
  | "VALIDATION"
  | "FORBIDDEN"
  | "INTERNAL"
  | "SCHEMA_OUTDATED";

export type ReviewBulkItem = {
  id: string;
  ok: boolean;
  code?: ReviewBulkErrorCode;
  message?: string;
  status?: string;
  /** 跑步成功：km（僅 approve）；monthly_awarded；checkin_award（RPC 原值） */
  km?: number | null;
  monthly_awarded?: boolean;
  checkin_award?: Record<string, unknown> | null;
};

export type ReviewBulkSummary = {
  total: number; succeeded: number; already_reviewed: number; failed: number;
};
export type RunsBulkSummary = ReviewBulkSummary & {
  km_approved: number; monthly_awarded_count: number;
};
export type CheckinsBulkSummary = ReviewBulkSummary;
export type RedemptionsBulkSummary = ReviewBulkSummary & {
  approved: number; rejected: number; points_refunded: number;
};

/** POST /api/admin/review-run/bulk 與 /api/admin/review-checkin/bulk 請求 */
export type ApproveBulkRequest = { ids: string[]; approve: boolean; admin_note?: string };
/** POST /api/admin/redemptions/review/bulk 請求 */
export type RedemptionsBulkRequest = { ids: string[]; decision: "approved" | "rejected" };

export type RunsBulkResponse = { ok: true; results: ReviewBulkItem[]; summary: RunsBulkSummary };
export type CheckinsBulkResponse = { ok: true; results: ReviewBulkItem[]; summary: CheckinsBulkSummary };
export type RedemptionsBulkResponse = { ok: true; results: ReviewBulkItem[]; summary: RedemptionsBulkSummary };
```

### 3.3 `POST /api/admin/review-run/bulk`（跑步批量）

**請求** `{ "ids": ["<uuid>"], "approve": true | false, "admin_note": "選填／駁回必填" }`

**請求層驗證（順序固定；`fields` 文案逐字照抄）**

| # | 條件 | HTTP | body |
| :-: | :--- | :---: | :--- |
| 1 | 守衛失敗（`authorizeModule("review", { write:true })`） | 400/401/403 | 標準信封 |
| 2 | `readJson` null | 400 | `jsonBadJson()`（`VALIDATION`「資料格式錯誤。」） |
| 3 | `!Array.isArray(body.ids)` | 400 | `jsonValidation({ ids: "請提供要審核的項目。" })` |
| 4 | `body.ids.length > 500` | 400 | `jsonValidation({ ids: "一次最多審核 50 筆。" })` |
| 5 | 任一元素非字串或 trim 後非 uuid（`isUuid`） | 400 | `jsonValidation({ ids: "編號格式錯誤。" })` |
| 6 | 去重後長度 0 | 400 | `jsonValidation({ ids: "請選擇要審核的項目。" })` |
| 7 | 去重後長度 > 50 | 400 | `jsonValidation({ ids: "一次最多審核 50 筆。" })` |
| 8 | `typeof body.approve !== "boolean"` | 400 | `jsonValidation({ approve: "請指定核准或駁回。" })` |
| 9 | `admin_note` 存在且非 null 且非字串 | 400 | `jsonValidation({ admin_note: "備註格式錯誤。" })` |
| 10 | `admin_note` trim 後 `Array.from(...).length > 500` | 400 | `jsonValidation({ admin_note: "備註最多 500 個字。" })` |
| 11 | `approve === false` 且 trim 後 `Array.from(...).length < 2` | 400 | `jsonValidation({ admin_note: "請填寫駁回原因（至少 2 個字）。" })` |

- `approve === true` 時 `admin_note` 可省略／空（正規化 `null`）；**不靜默截斷**（單筆 route 的無長度檢查維持原樣）。
- 驗證走 `const ordered = ids`（去重後、保留首次出現順序）；`adminNote = trimmed === "" ? null : trimmed`。

**逐筆**：`reviewRunSubmissionOne(supabase, actorId, { submissionId: id, approve, adminNote }, { batch: true })`（§3.6）。

**回應 200**

```json
{
  "ok": true,
  "results": [
    { "id": "<uuid>", "ok": true, "status": "approved", "km": 5.2, "monthly_awarded": false, "checkin_award": { "ok": true, "points": 20 } },
    { "id": "<uuid>", "ok": true, "status": "rejected", "km": null, "monthly_awarded": false, "checkin_award": null },
    { "id": "<uuid>", "ok": false, "code": "ALREADY_REVIEWED", "message": "這筆跑步提交已經審核過，請重新整理後再試。", "status": "approved" },
    { "id": "<uuid>", "ok": false, "code": "NOT_FOUND", "message": "找不到這筆跑步提交。" }
  ],
  "summary": { "total": 4, "succeeded": 2, "already_reviewed": 1, "failed": 1, "km_approved": 5.2, "monthly_awarded_count": 0 }
}
```

- 成功項目欄位：`status: "approved" | "rejected"`；`km`：approve 時為該筆 `Number(km)`（非有限數回 `null`），reject 時 `null`；`monthly_awarded: boolean`（RPC 值 `=== true`）；`checkin_award: Record<string,unknown> | null`（RPC 原值）。
- 逐筆錯誤碼對映：

| 來源 | `code` | `message` | `status` |
| :--- | :--- | :--- | :--- |
| 預讀：查無此提交 | `NOT_FOUND` | 找不到這筆跑步提交。 | — |
| 預讀／RPC：非 pending（含競態 P0001「該提交已審核過」） | `ALREADY_REVIEWED` | 這筆跑步提交已經審核過，請重新整理後再試。 | 現值（RPC 競態分支無現值則省略） |
| 預讀 DB 錯誤、RPC transport error、RPC 其他 P0001／未知錯誤 | `INTERNAL` | 伺服器錯誤，請稍後再試。 | — |

- `summary.km_approved` = Σ `Number(r.km)`（僅 `r.ok && r.status === "approved"`，四捨五入至小數 3 位誤差可忽略）；`monthly_awarded_count` = count(`r.ok && r.monthly_awarded === true`)。
- **audit**（helper，每成功筆）：module `review-run`，action `approve`／`reject`，摘要：`批次 跑步提交審核通過／駁回：會員 {memberName}，{km} km，狀態 {before}→{approved|rejected}[，備註「前 60 字」][，已觸發月度達標獎勵]`（與單筆逐字相同，只加前綴 `批次 `）。失敗／略過不寫。
- **revalidate**（`succeeded > 0`）：`revalidatePath("/admin/runs")`、`"/admin"`、`"/admin/monthly"`、`"/leaderboard"`、`"/run"`、`"/dashboard"`。

### 3.4 `POST /api/admin/review-checkin/bulk`（簽到批量）

**請求** `{ "ids": ["<uuid>"], "approve": true | false, "admin_note": "選填／駁回必填" }`

- 請求層驗證：與 §3.3 完全相同（第 1–11 項，逐字相同，包括駁回原因文案「請填寫駁回原因（至少 2 個字）。」）。
- 逐筆：`reviewCheckinOne(supabase, actorId, { checkinId: id, approve, adminNote }, { batch: true })`（§3.6）。

**回應 200**

```json
{
  "ok": true,
  "results": [
    { "id": "<uuid>", "ok": true, "status": "approved" },
    { "id": "<uuid>", "ok": false, "code": "SESSION_NOT_HELD", "message": "場次尚未舉行，無法核可簽到。" },
    { "id": "<uuid>", "ok": false, "code": "ALREADY_REVIEWED", "message": "這筆簽到已經審核過，請重新整理後再試。", "status": "approved" }
  ],
  "summary": { "total": 3, "succeeded": 1, "already_reviewed": 1, "failed": 1 }
}
```

- 成功項目只有 `{ id, ok:true, status }`（RPC 回傳 void，無分數／獎勵可回；積分以帳本為準）。
- 逐筆錯誤碼對映：

| 來源 | `code` | `message` | `status` |
| :--- | :--- | :--- | :--- |
| **ISSUE-70（route 層沿用）**：`approve === true`、預讀 `session_date` 符合 `YYYY-MM-DD`、且 `> todayISO()`（**與單筆同一條規則、同一個 `todayISO()`**） | `SESSION_NOT_HELD` | 場次尚未舉行，無法核可簽到。 | —（不附；可選附 `"pending"`，前端不顯示） |
| 預讀：查無此簽到 | `NOT_FOUND` | 找不到這筆簽到紀錄。 | — |
| 預讀／RPC：非 pending（含競態 P0001「該簽到已確認過」） | `ALREADY_REVIEWED` | 這筆簽到已經審核過，請重新整理後再試。 | 現值（RPC 競態無現值則省略） |
| 預讀／RPC 其他錯誤 | `INTERNAL` | 伺服器錯誤，請稍後再試。 | — |

- **ISSUE-70 在批量的行為（定稿）**：一批之中有未來場次 → **不是**整批 400；該筆逐筆失敗（`SESSION_NOT_HELD`，不呼叫 RPC、不寫 audit、不佔 `succeeded`），其餘筆照常處理。`approve === false`（駁回）不受日期限制（沿用單筆：單筆只擋 approve）。場次日期取不到（`training_sessions` 已刪／查詢失敗／非日期格式）→ 不擋（與單筆 L126 的 regex 守門一致），交由 RPC 狀態機處理。**DB 層 `review_checkin` 沒有日期檢查，唯一執法點是 route／helper**；亦因為日期是伺服器端以 `todayISO()`（Asia/Macau）判定，客戶端預判只作提示（見 §4.3）。
- **audit**（helper，每成功筆）：module `review-checkin`，action `approve`／`reject`，摘要 `批次 簽到審核通過／駁回：會員 {memberName}，場次 {sessionDate}，狀態 {before}→{approved|rejected}[，備註「前 60 字」]`（單筆逐字相同＋前綴 `批次 `）。
- **revalidate**（`succeeded > 0`）：`/admin/checkins`、`/admin`、`/admin/schedule/roster`、`/admin/schedule`。

### 3.5 `POST /api/admin/redemptions/review/bulk`（兌換批量審批）

**請求** `{ "ids": ["<uuid>"], "decision": "approved" | "rejected" }`（無 `admin_note`，RPC 不支援；沿用單筆 `decision` 欄位名與值）

**請求層驗證**

| # | 條件 | HTTP | body |
| :-: | :--- | :---: | :--- |
| 1 | 守衛 `authorizeModule("commerce", { write: true })` | 400/401/403 | 標準信封 |
| 2 | `readJson` null | 400 | `jsonBadJson()` |
| 3–7 | `ids` 規則同 §3.3 第 3–7 項（逐字相同） | 400 | 同 §3.3 |
| 8 | `decision`（trim）非 `approved`/`rejected` | 400 | `jsonValidation({ decision: "只接受批准或拒絕。" })`（與單筆一致） |

**逐筆**：`reviewRedemptionOne(supabase, actorId, { id, decision }, { batch: true })`（§3.6）。若 helper 回 `SCHEMA_OUTDATED`（RPC `PGRST202`，功能未部署）→ **立即中止迴圈**，整支回 **503 `SCHEMA_OUTDATED`「兌換審批功能暫未部署。」**（與單筆 status／文案相同；不 revalidate、不寫批次 audit；之前已成功的筆不 rollback）。

**回應 200**

```json
{
  "ok": true,
  "results": [
    { "id": "<uuid>", "ok": true, "status": "pending" },
    { "id": "<uuid>", "ok": true, "status": "cancelled" },
    { "id": "<uuid>", "ok": false, "code": "ALREADY_REVIEWED", "message": "這張券的狀態已改變，請重新整理後再試。", "status": "pending" },
    { "id": "<uuid>", "ok": false, "code": "NOT_FOUND", "message": "找不到這張券，可能已被刪除。" }
  ],
  "summary": { "total": 4, "succeeded": 2, "already_reviewed": 1, "failed": 1, "approved": 1, "rejected": 1, "points_refunded": 800 }
}
```

- 逐筆錯誤碼對映：

| 來源 | `code` | `message` | `status` |
| :--- | :--- | :--- | :--- |
| 預讀／RPC：查無此券 | `NOT_FOUND` | 找不到這張券，可能已被刪除。 | — |
| 預讀：`status !== "pending_approval"`；RPC `INVALID_STATUS`（競態被搶先審） | `ALREADY_REVIEWED` | 這張券的狀態已改變，請重新整理後再試。 | 現值（`pending_approval`/`pending`/`completed`/`cancelled`／其他原字串） |
| RPC `NOT_ADMIN` | `FORBIDDEN` | 權限不足。 | — |
| RPC `INVALID_ARGUMENT` | `VALIDATION` | 審批失敗，請重新整理後再試。 | — |
| RPC `PGRST202` | `SCHEMA_OUTDATED` | 兌換審批功能暫未部署。 | —（觸發整支 503 中止） |
| 預讀／RPC transport error、其他 RPC error／未知 code | `INTERNAL` | 伺服器錯誤，請稍後再試。（未知 code 用「審批失敗，請重新整理後再試。」） | — |

- `summary`：`approved` = count(`r.ok && r.status === "pending"`)；`rejected` = count(`r.ok && r.status === "cancelled"`)；`points_refunded` = Σ `points_spent`（helper 預讀該列所得）for `r.ok && r.status === "cancelled"`（`decision === "approved"` 時恆 0）。
- **audit**：RPC 自己每筆成功寫一筆（module `redemptions`、action `review`，格式見 §2.5，**無法加「批次」前綴，維持原樣**）；批量 route 額外在 `succeeded > 0` 時寫 **一筆批次摘要**：
  `writeAuditLog(supabase, actorId, "redemptions", "review", \`批量審批兌換 ${total} 筆：批准 ${approved} 筆、拒絕 ${rejected} 筆、已處理略過 ${already_reviewed} 筆、失敗 ${failed} 筆\`)`。
  helper 內**不寫** audit（避免每筆重複兩條）。失敗／略過不寫批次摘要（`succeeded === 0` 則不寫）。
- **revalidate**（`succeeded > 0`）：`/admin/redemptions`、`/admin`、`/dashboard`（與單筆 review 分支相同）。
- 不同於單筆：批量**沒有** `status` 以外 payload；單筆回應 `{status,message}` 不變。

### 3.6 抽出三個 helper（單筆＋批量共用；單筆對外零變化）

目錄：**`src/lib/review/`**（新目錄；不放 `src/lib/hyrox/`，因為三個 domain 不屬 HYROX）。

#### `src/lib/review/review-run.ts`

```ts
import type { SupabaseClient } from "@supabase/supabase-js";

export type ReviewRunOneResult =
  | { ok: true; id: string; status: "approved" | "rejected"; km: number | null; monthly_awarded: boolean; checkin_award: Record<string, unknown> | null }
  | { ok: false; id: string; code: "ALREADY_REVIEWED" | "NOT_FOUND" | "INTERNAL"; message: string; status?: string; cause?: unknown };

export async function reviewRunSubmissionOne(
  supabase: SupabaseClient,
  actorId: string,
  input: { submissionId: string; approve: boolean; adminNote: string | null },
  opts: { batch?: boolean } = {}
): Promise<ReviewRunOneResult>;
```

步驟：① 預讀 `run_submissions(user_id, km, status)` + `profiles.display_name`（best-effort，任何失敗回佔位：`memberName:"未取得"`, `kmText:"里程未取得"`, `status:"未取得"`；預讀錯誤本身不中止）→ 拿到實際 status 時：若 `status !== "pending"` → `ALREADY_REVIEWED`（`message:"這筆跑步提交已經審核過，請重新整理後再試。"`, `status`）。（此預檢令「已審核」在批量不再依賴 RPC raise 文案。）② `supabase.rpc("review_run_submission", { p_submission_id, p_approve: approve, p_admin_note: adminNote || null })`。`error`：`isNotFoundPgError(error)`（`src/lib/api.ts` L159–162）→ `NOT_FOUND`（"找不到這筆跑步提交。"）；P0001 且 `/已審核過/` → `ALREADY_REVIEWED`；其餘 → `console.error("[review-run] rpc", error)` + `INTERNAL`（`cause`）。③ `writeAuditLog(supabase, actorId, "review-run", approve ? "approve" : "reject", \`${opts.batch ? "批次 " : ""}跑步提交審核${approve ? "通過" : "駁回"}：會員 ${before.memberName}，${before.kmText}，狀態 ${before.status}→${approve ? "approved" : "rejected"}${adminNote ? \`，備註「${adminNote.slice(0, 60)}」\` : ""}${row?.monthly_awarded ? "，已觸發月度達標獎勵" : ""}\`)`（`batch=false` 時與 §2.3-A L133–137 逐字相同）。④ 回 `{ ok:true, id, status, km, monthly_awarded, checkin_award }`；`row = Array.isArray(data) ? data[0] : data`。

**單筆 route 改接**（`src/app/api/admin/review-run/route.ts`）：守衛／body 解析／缺 id／uuid 驗證原樣保留；`readSubmissionBefore` 與 RPC、audit 區塊換成 helper 呼叫（`opts` 省略）；成功後保留原 revalidate 與 `jsonOk({ monthly_awarded: res.monthly_awarded })`。失敗對映（**保留現狀**）：`NOT_FOUND` → `jsonNotFound()`（預設文案「找不到這筆資料。」）；`ALREADY_REVIEWED` → `jsonInternal("POST /api/admin/review-run rpc", res.cause)`（既有 500，見 §8-5）；`INTERNAL` → `jsonInternal("POST /api/admin/review-run rpc", res.cause || res.message)`。`GET` 不變。

#### `src/lib/review/review-checkin.ts`

```ts
export type ReviewCheckinOneResult =
  | { ok: true; id: string; status: "approved" | "rejected" }
  | { ok: false; id: string; code: "ALREADY_REVIEWED" | "NOT_FOUND" | "SESSION_NOT_HELD" | "INTERNAL"; message: string; status?: string; cause?: unknown };

export async function reviewCheckinOne(
  supabase: SupabaseClient,
  actorId: string,
  input: { checkinId: string; approve: boolean; adminNote: string | null },
  opts: { batch?: boolean } = {}
): Promise<ReviewCheckinOneResult>;
```

步驟（順序固定，與單筆一致）：① `readCheckinBefore` 同單筆 L41–81（best-effort，回 `{memberName, sessionDate, status}`；注意 `sessionDate` 可能是佔位字串「場次未取得」）。② **先做 ISSUE-70**（與單筆 L126–131 同一條件）：`approve && /^\d{4}-\d{2}-\d{2}$/.test(sessionDate) && sessionDate > todayISO()` → `{ ok:false, code:"SESSION_NOT_HELD", message:"場次尚未舉行，無法核可簽到。" }`（不呼叫 RPC、不寫 audit）。③ 若預讀到 `status` 且 `status !== "pending"` → `ALREADY_REVIEWED`（"這筆簽到已經審核過，請重新整理後再試。", `status`）。④ `supabase.rpc("review_checkin", { p_checkin_id, p_approve: approve, p_admin_note: adminNote || null })`；`error`：`isNotFoundPgError(error)` → `NOT_FOUND`（"找不到這筆簽到紀錄。"）；P0001 且 `/已確認過/` → `ALREADY_REVIEWED`；其餘 → `INTERNAL`（`cause`，log）。⑤ `writeAuditLog(supabase, actorId, "review-checkin", approve ? "approve" : "reject", \`${opts.batch ? "批次 " : ""}簽到審核${approve ? "通過" : "駁回"}：會員 ${memberName}，場次 ${sessionDate}，狀態 ${before.status}→${approve ? "approved" : "rejected"}${adminNote ? \`，備註「${adminNote.slice(0, 60)}」\` : ""}\`)`（`batch=false` 與單筆 L150–154 逐字相同）。⑥ 回 `{ ok:true, id, status: approve ? "approved" : "rejected" }`。

**單筆 route 改接**（`src/app/api/admin/review-checkin/route.ts`）：守衛／body 驗證原樣；`readCheckinBefore`＋ISSUE-70＋RPC＋audit 換 helper；成功保留 revalidate 與 `jsonOk()`。失敗對映（保留現狀）：`SESSION_NOT_HELD` → `jsonValidation({ checkin_id: "場次尚未舉行，無法核可簽到。" }, "場次尚未舉行，無法核可簽到。")`（與單筆 L128–131 逐字相同）；`NOT_FOUND` → `jsonNotFound()`；`ALREADY_REVIEWED` → `jsonInternal("POST /api/admin/review-checkin rpc", res.cause)`（既有 500）；`INTERNAL` → `jsonInternal("POST /api/admin/review-checkin rpc", res.cause || res.message)`。`GET` 不變。

> 為什麼單筆把「已審核過」繼續對映成 500：單筆舊碼的 `jsonDbError` 只認 P0001 +「找不到」為 404，「該提交已審核過／該簽到已確認過」落 500；規格要求單筆狀態碼零變化，故照舊。批量則按 §3.3／§3.4 誠實回逐筆 `ALREADY_REVIEWED`（200）。

#### `src/lib/review/review-redemption.ts`

```ts
export type RedemptionDecision = "approved" | "rejected";
export type ReviewRedemptionOneResult =
  | { ok: true; id: string; status: "pending" | "cancelled"; pointsSpent: number; auditLabel: string }
  | { ok: false; id: string; code: "ALREADY_REVIEWED" | "NOT_FOUND" | "FORBIDDEN" | "VALIDATION" | "SCHEMA_OUTDATED" | "INTERNAL"; message: string; status?: string; cause?: unknown };

export async function reviewRedemptionOne(
  supabase: SupabaseClient,
  actorId: string,
  input: { id: string; decision: RedemptionDecision },
  opts: { batch?: boolean } = {}
): Promise<ReviewRedemptionOneResult>;
```

步驟：① 預讀 `reward_redemptions`：`id, status, points_spent, pickup_code, reward:rewards(name), user:profiles!user_id(display_name)` `.eq("id", id).maybeSingle()`。讀取 error → `INTERNAL`（"伺服器錯誤，請稍後再試。"，`cause`、log）；`!row` → `NOT_FOUND`（"找不到這張券，可能已被刪除。"）；`row.status !== "pending_approval"` → `ALREADY_REVIEWED`（"這張券的狀態已改變，請重新整理後再試。"、`status: row.status`）。② RPC `admin_review_redemption({ p_id: id, p_decision: decision })`。`error`：`code === "PGRST202"` → `SCHEMA_OUTDATED`（"兌換審批功能暫未部署。"，`cause`）；其餘 → `INTERNAL`（"伺服器錯誤，請稍後再試。"，`cause`、log）。`result = Array.isArray(data) ? data[0] : data`；`!result?.ok`：`NOT_FOUND`→`NOT_FOUND`；`INVALID_STATUS`→`ALREADY_REVIEWED`（`status: result.status`）；`NOT_ADMIN`→`FORBIDDEN`（"權限不足。"）；`INVALID_ARGUMENT`→`VALIDATION`（"審批失敗，請重新整理後再試。"）；其他 → `INTERNAL`（"審批失敗，請重新整理後再試。"）。③ 成功：`status = result.status ?? (decision === "approved" ? "pending" : "cancelled")`；回 `{ ok:true, id, status, pointsSpent: Number(row.points_spent) || 0, auditLabel: \`${memberName} · ${rewardName}\` }`（`memberName = row.user?.display_name?.trim() || "（未具名會員）"`，`rewardName = row.reward?.name ?? "（禮品已下架）"`）。**不寫 audit（RPC 已寫）、不 revalidate。** `opts` 保留備用（目前不影響行為）。

**單筆 route 改接**（`src/app/api/admin/redemptions/route.ts` 的 `action === "review"` 分支，`fulfill` 不動）：原 `rpcFailure`／`statusLabel` 保留給 fulfill 或搬入 helper；review 分支的 RPC＋結果處理改呼叫 helper，對映：
- ok → 原 revalidate 3 路徑 → `jsonOk({ status: res.status, message: decision === "approved" ? "已批准，券已轉為「待領取」。" : "已拒絕，積分已退回並回補庫存。" })`（逐字不變）。
- `NOT_FOUND` → `jsonNotFound("找不到這張券，可能已被刪除。")`。
- `ALREADY_REVIEWED` → `jsonConflict(\`這張券的狀態已改變（目前：${statusLabel(res.status ?? "")}），請重新整理後再試。\`)`（與舊逐字相同；`statusLabel("")` → "未知"）。
- `FORBIDDEN` → `jsonErr("權限不足。", "FORBIDDEN", 403)`。
- `VALIDATION` → `jsonErr("審批失敗，請重新整理後再試。", "VALIDATION", 400)`。
- `SCHEMA_OUTDATED` → `jsonErr("兌換審批功能暫未部署。", "SCHEMA_OUTDATED", 503)`。
- `INTERNAL` → `jsonErr(res.message, "INTERNAL", 500)`（transport 時 message＝「伺服器錯誤，請稍後再試。」與舊 `jsonDbError` 相同；未知 code 時＝「審批失敗，請重新整理後再試。」與舊 `rpcFailure` fallback 相同）。

**單筆零變化檢查**：三支單筆 route 的正常路徑（成功、找不到、驗證、守衛、revalidate、回應 body）逐字相同；只有「已審核過」在跑步／簽到單筆維持既有 500，兌換單筆維持既有 409 文案。**不需改 `src/lib/admin-guard.ts`、`src/lib/api.ts`、`src/lib/audit.ts`、`src/lib/queries.ts`、`supabase/**`。**

---

## 4. 前端 UI 規格

### 4.0 新增共用元件（只供本次三個分頁使用，不改 HYROX）

1. **`src/components/admin/useBulkSelection.ts`**（"use client" hook；三頁共用，封裝 50 上限與提示）

```ts
export function useBulkSelection(
  selectableIds: string[],   // 畫面順序、可選的待審列 id（呼叫端已篩掉非 pending）
  pending: boolean           // 批量請求送出中：所有勾選／全選操作 no-op、checkbox disabled
): {
  selected: Set<string>;
  allSelected: boolean;      // selectableIds.length > 0 且全部已選
  someSelected: boolean;     // 至少一個已選（用於 indeterminate = someSelected && !allSelected）
  hint: string | null;       // 上限提示（role="status"，amber）
  toggle: (id: string) => void;
  toggleAll: () => void;
  clear: () => void;
  retainOnly: (ids: string[]) => void;  // 批量完成後只保留失敗列 id
  pruneTo: (validIds: string[]) => void; // 名單刷新後剔除已不存在／非 pending 的 id
};
```

行為（與 HYROX 兩頁一致）：
- `toggle(id)`：`pending` 時 no-op；取消已選 → 清 `hint`；新增時若 `selected.size >= 50` → `setHint("一次最多審核 50 筆，請分批處理。")` 且**不加入**；否則加入並清 `hint`。
- `toggleAll()`：`pending` 時 no-op；若 `allSelected` → 從 `selected` 移除全部 `selectableIds`、清 `hint`；否則 `setSelected(new Set(selectableIds.slice(0, 50)))`，若 `selectableIds.length > 50` → `setHint("全選已達單次上限 50 筆，其餘請分批處理。")`，否則清 `hint`。
- 若 `selectableIds` 縮短（名單刷新）：呼叫端用 `pruneTo(selectableIds)`；`retainOnly(ids)` 後 `selected` 只留指定 id。
- 上限常數用 `REVIEW_BULK_MAX_IDS`（`@/lib/review/bulk-types`），不寫死 50。

2. **`src/components/admin/BulkReviewBar.tsx`**（"use client"；sticky 操作列）

```tsx
export type BulkReviewBarProps = {
  selectableCount: number; selectedCount: number;
  allSelected: boolean; someSelected: boolean;
  onToggleAll: () => void;
  summaryText?: string | null;   // 例：合計 12.5 km · 每公里 1 分 · 里程積分估算 +13 分
  primaryLabel: string;          // 已含數字，例「批量核准（3）」
  dangerLabel: string;           // 例「批量駁回（3）」
  onPrimary: () => void; onDanger: () => void;
  pending?: boolean; hint?: string | null;
};
```

- 只在呼叫端條件成立時渲染（有寫權限且 `visibleSelectable.length > 0`）。外觀照抄 HYROX L1154–1202：
  `div role="region" aria-label="批量審核操作列" className="sticky bottom-0 z-20 border border-[var(--line-fine)] bg-ink-soft/95 px-3 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] backdrop-blur sm:rounded-xl"`。
- 第一行 `div.flex.flex-wrap.items-center.gap-x-3.gap-y-1`：`label.flex.min-h-11.items-center.gap-2.text-xs.text-white/75`（內含全選 checkbox：`ref` 設 `indeterminate = someSelected && !allSelected`、`aria-label={\`全選本頁待審（共 ${selectableCount} 筆）\`}`、`className="h-4 w-4 accent-[var(--color-vital)]"`、`disabled={pending}`）文字 `全選（{selectableCount}）`；`<span className="text-xs text-white/70">已選 <strong className="text-white">{selectedCount}</strong> 筆</span>`；`{summaryText && <span className="text-xs text-white/60">{summaryText}</span>}`。
- 第二行按鈕：**390 手機並排兩欄**（比 HYROX 的直排矮，避免遮住卡片）：容器 `grid grid-cols-2 gap-2 sm:flex sm:flex-row`；主按鈕 `<button type="button" onClick={onPrimary} disabled={selectedCount === 0 || pending} className="btn-base btn-vital min-h-11 w-full px-4 text-sm sm:w-auto"><Check size={15} /> {primaryLabel}</button>`；副按鈕 `btn-base btn-ghost min-h-11 w-full px-4 text-sm text-red-300 sm:w-auto` + `<X size={15} /> {dangerLabel}`。
- `hint` 非空：`<p role="status" className="mt-1.5 text-[11px] text-amber-300">{hint}</p>`。
- 無其他 sticky 元素與它相撞：頁面只有這條 sticky（tab 導覽在上方）；所有 modal `z-[80]` 蓋過它（`z-20`）。

3. **`src/components/admin/BulkResultDialog.tsx`**（"use client"；結果彈窗三分支，對齊 HYROX `PaymentBulkOutcomeModal` L1673–1766）

```tsx
export type BulkResultOutcome = {
  kind: "approve" | "reject";
  results: ReviewBulkItem[];
  summary: { total: number; succeeded: number; already_reviewed: number; failed: number };
  labels: Record<string, string>;          // id → 顯示名（會員名／券碼等）
  statusLabels?: Record<string, string>;   // 狀態原字串 → 中文（ALREADY_REVIEWED 用）
  doneTitle: string;                       // 全部成功標題（例「批量核准完成」）
  doneMessage: string;                     // 全部成功整句（例「已核准共 3 筆，合計加總 12.5 km。」）
};
export function BulkResultDialog({ outcome, onClose }: { outcome: BulkResultOutcome; onClose: () => void }): ReactElement;   // import type { ReactElement } from "react"
```

- `allOk = succeeded === total`；`partial = succeeded > 0 && succeeded < total`；`title = allOk ? doneTitle : partial ? "批量審核結果：部分完成" : "批量審核結果：沒有項目被更新"`。
- `AdminModal`（可關、footer 單一按鈕「完成」`btn-base btn-cobalt`）。內容：
  - `allOk` → `<AdminNotice message={doneMessage} />`；
  - `partial` → `<AdminNotice message={\`共 ${total} 筆：成功 ${succeeded} 筆、已處理略過 ${already_reviewed} 筆、失敗 ${failed} 筆。\`} />`；
  - 其餘 → `<AdminError message={同上句式} />`。
  - `!allOk` 時列 `results.filter(r => !r.ok)`，逐筆：
    `<li className="break-words text-xs leading-relaxed text-white/75"><span className="font-semibold text-white/90">{labels[r.id] ?? \`${r.id.slice(0, 8)}…\`}</span>：<span className={r.code === "ALREADY_REVIEWED" ? "text-amber-300" : "text-red-300"}>{r.code === "ALREADY_REVIEWED" ? "已處理，略過" : "失敗"}</span> — {r.message}{r.code === "ALREADY_REVIEWED" && r.status ? \`（目前狀態：${statusLabels?.[r.status] ?? r.status}）\` : ""}</li>`。
  - 沒有「全失敗」以外的特殊狀態；`SESSION_NOT_HELD` 顯示為「失敗 — 場次尚未舉行，無法核可簽到。」（紅色）。

4. **`src/components/admin/BulkReasonDialog.tsx`**（"use client"；共用原因駁回彈窗，給跑步／簽到）

```tsx
export type BulkReasonDialogProps = {
  title: string; description: string; label?: string; placeholder: string;
  textareaId: string; note: string; onNoteChange: (v: string) => void;
  noteError: string | null; requestError: string | null; pending: boolean;
  confirmLabel: string; onCancel: () => void; onConfirm: () => void;
};
```

- 外殼 `AdminModal`：`dismissible={!pending}`、`onClose` 由呼叫端在 `!pending` 時執行取消、footer：取消（`btn-base btn-ghost`，`disabled={pending}`）＋確認（`btn-base btn-vital`，`disabled={pending}`，`pending` 時 `<Loader2 size={16} className="animate-spin" /> 處理中…` 否則 `confirmLabel`）。
- body：`{requestError && <AdminError message={requestError} />}`、`{noteError && <AdminError message={noteError} />}`、`<label className="label" htmlFor={textareaId}>`（預設文字「駁回原因（會員可見，必填 2–500 字）」）、`<textarea id={textareaId} className="field min-h-24" maxLength={500} value={note} onChange={…} placeholder={placeholder} />`、`<p className="text-xs text-white/50">{Array.from(note.trim()).length} / 500</p>`。
- 呼叫端 `onNoteChange` 保留清錯邏輯（輸入後 trim 長度 ≥2 時清 `noteError`）；送出前前端驗證 `Array.from(note.trim()).length` 必須 2–500，否則 `noteError = "請填寫駁回原因（2–500 字），會員會看到這段文字。"`。

**彈窗選型**：核准／批准、兌換拒絕 → 既有 `ConfirmDialog`（`@/components/admin/ui`，自訂 `description` ReactNode）；跑步／簽到駁回（需 textarea）→ `BulkReasonDialog`。`ConfirmDialog` 已內建取消鍵預設焦點、pending 不可關、`error` 顯示 `AdminError`。

### 4.1 跑步分頁（`tabs/runs.tsx` → 新 client `tabs/runs-client.tsx`）

**Server（`tabs/runs.tsx` 修改）**
- 加 `import { getAdminAccess } from "@/app/admin/_components/adminAccess";`、`getPointRules` 自 `@/lib/queries`。
- `const [items, recentlyApproved, pointsPerKm, rules, access] = await Promise.all([...]);`
- `const canWrite = access.review === "full";`
- 頂部說明、`最近已核准`、底部連結**原樣保留**；把 L39–48 的卡片區換成：
  `<RunsBulkReview items={items} pointsPerKm={pointsPerKm} monthlyGoalKm={rules.monthlyGoalKm} monthlyBonus={rules.monthlyBonus} canWrite={canWrite} />`（放喺原 `items.length ? … : 空狀態` 同一位置；空狀態留在 Server 或 client 皆可，建議留在 client 以跟 hidden 互動——定：**整段 `items.length ? 卡片區 : 空狀態` 移入 client**，Server 其餘不變）。

**Client（新 `src/app/admin/review/tabs/runs-client.tsx`，"use client"）**

```tsx
export function RunsBulkReview({ items, pointsPerKm, monthlyGoalKm, monthlyBonus, canWrite }: {
  items: RunSubmission[]; pointsPerKm: number; monthlyGoalKm: number; monthlyBonus: number; canWrite: boolean;
})
```

- 可用列：`const selectableIds = items.map(s => s.id);`（`getSubmissionsByStatus("pending")` 已只回 pending；防禦再加 `s.status === "pending"` 過濾：`const pendingItems = items.filter(s => s.status === "pending")`）。
- `hiddenIds`：`useState<Set<string>>(new Set())`；`visibleItems = pendingItems.filter(s => !hiddenIds.has(s.id))`。`useEffect`（依賴 `items`）：`setHiddenIds(prev => { const next = new Set([...prev].filter(id => items.some(s => s.id === id))); return next.size === prev.size ? prev : next; }); selection.pruneTo(items.filter(pending).map(...))`（只修剪、不重設，避免重複渲染）。
- `const selection = useBulkSelection(selectorIds, bulkPending)`（`selectorIds = visibleItems.map(s => s.id)`）。
- 列渲染：`visibleItems.map(s => <RunReviewCard key={s.id} submission={s} pointsPerKm={pointsPerKm} selectable={canWrite} checked={selection.selected.has(s.id)} onToggleSelect={() => selection.toggle(s.id)} selectDisabled={bulkPending} />)`；空清單時沿用原空狀態文案（「目前沒有待確認的跑步紀錄」……）。
- **`RunReviewCard` 改動（向後相容）**：新增可選 props `selectable?: boolean; checked?: boolean; onToggleSelect?: () => void; selectDisabled?: boolean`（預設 false/undefined）。在卡片 `div.flex.flex-wrap.gap-5` 內、截圖 `<a>` 之前渲染：
  ```tsx
  {selectable && (
    <label className="flex shrink-0 items-start gap-2 sm:items-center">
      <input type="checkbox" checked={checked} onChange={onToggleSelect} disabled={selectDisabled}
        aria-label={`選取 ${name} 的跑步紀錄`} className="mt-1 h-4 w-4 accent-[var(--color-vital)] sm:mt-0" />
      <span className="sr-only">選取 {name}</span>
    </label>
  )}
  ```
  `name = s.profile?.display_name ?? "（未具名會員）"`。390：checkbox 在 flex-wrap 第一行最左（獨立一列，截圖 `w-full` 排第二行）；sm 以上在縮圖左側垂直居中。**不傳 props 時輸出與現況逐字相同**（`/admin/runs:93` 不受影響）。
- sticky 操作列（`canWrite && !bulkPending` 也可見，disabled 由 props 控制；只在 `visibleItems.length > 0` 時渲染）：
  - `primaryLabel={\`批量核准（${selection.selected.size}）\`}`、`dangerLabel={\`批量駁回（${selection.selected.size}）\`}`、`selectableCount={visibleItems.length}`、`selectedCount={selection.selected.size}`、`onToggleAll={selection.toggleAll}`、`hint={selection.hint}`、`pending={bulkPending}`。
  - `summaryText`（已選列）：`selectedKm = Σ km`；`estPoints = Σ Math.round(Number(km) * pointsPerKm)`；`selection.selected.size === 0 ? null : \`合計 ${formatKm(selectedKm)} km · 每公里 ${pointsPerKm} 分 · 里程積分估算 +${estPoints} 分\``。
  - `onPrimary` → `setBulkMode({ kind: "approve" })`（清 `bulkError`）；`onDanger` → `setBulkMode({ kind: "reject" })`（清 `bulkNote/bulkNoteError/bulkError`）。
- 狀態：`bulkMode: null | { kind:"approve" } | { kind:"reject" }`、`bulkNote`、`bulkNoteError`、`bulkError`、`bulkPending`、`bulkOutcome: (BulkResultOutcome & {}) | null`。
- **核准確認彈窗（`ConfirmDialog`）**：
  - `title={\`核准這 ${n} 筆跑步紀錄？\`}`、`confirmLabel={\`核准 ${n} 筆\`}`、`pending={bulkPending}`、`error={bulkError}`、`onCancel` 只在 `!bulkPending` 關閉（清 `bulkError`；**保留已勾選**——與 HYROX 66f0e85 同慣例）、`onConfirm={() => void submit(true)}`。
  - `description`（`n = selection.selected.size`；以已選、畫面順序列計算）：
    1. `<p>將核准 <strong>{n}</strong> 筆跑步紀錄；里程會立即計入各會員的總里程並發放積分。</p>`
    2. `<p>合計里程：<strong>{formatKm(selectedKm)} km</strong>；每公里 <strong>{pointsPerKm}</strong> 分 → 里程積分合計約 <strong className="text-blue-300">+{estPoints} 分</strong>。</p>`
    3. `<p>每筆成功核准另可能獲得「運動打卡獎」（依積分規則，每週有上限）與月度達標獎（該月累計滿 <strong>{monthlyGoalKm}</strong> 公里再加 <strong>{monthlyBonus}</strong> 分並發券），由系統逐筆判定；<strong>實際分數與是否達標以送出後的結果與積分紀錄為準</strong>。</p>`
    4. `<p className="text-xs text-white/55">核准無法在頁面一鍵復原（需到會員管理更正總里程）；若別的管理員已先審過，該筆會標示「已處理，略過」。</p>`
- **駁回彈窗（`BulkReasonDialog`）**：`title={\`駁回這 ${n} 筆跑步紀錄\`}`、`description={\`同一個原因會寫入這 ${n} 筆的管理員備註，會員都會看到；駁回不改里程、不加分。\`}`、`label` 預設、`placeholder="例如：截圖看不到距離或時間，請重新上傳完整截圖。"`、`textareaId="bulk-run-reject-note"`、`confirmLabel={\`確定駁回 ${n} 筆\`}`、`onNoteChange={(v) => { setBulkNote(v); if (Array.from(v.trim()).length >= 2) setBulkNoteError(null); }}`、`requestError={bulkError}`、`pending={bulkPending}`。
- **送出 `submit(approve: boolean)`**：
  1. `if (bulkPending || selection.selected.size === 0) return;`
  2. `const trimmed = bulkNote.trim(); if (!approve) { const chars = Array.from(trimmed).length; if (chars < 2 || chars > 500) { setBulkNoteError("請填寫駁回原因（2–500 字），會員會看到這段文字。"); return; } }`
  3. `const orderedIds = visibleItems.filter(s => selection.selected.has(s.id)).map(s => s.id);`（畫面順序）
  4. `setBulkPending(true); setBulkError(null); setBulkNoteError(null);`
  5. `try { const data = await postJson<RunsBulkResponse>("/api/admin/review-run/bulk", approve ? { ids: orderedIds, approve: true } : { ids: orderedIds, approve: false, admin_note: trimmed }); … } catch (e) { setBulkPending(false); setBulkError(e instanceof FetchError ? e.message : "網路錯誤，請稍後再試。"); return; }` —— **請求層失敗：留在原彈窗、`bulkError` 顯示、`selected` 與名單不變**（可直接重送；重送時已處理的會回 `ALREADY_REVIEWED`）。
  6. 成功（`data.ok === true`）：
     - `labels = Object.fromEntries(visibleItems.map(s => [s.id, s.profile?.display_name ?? "（未具名會員）"]))`（送出前快照）。
     - `resolved = data.results.filter(r => r.ok || r.code === "ALREADY_REVIEWED").map(r => r.id)`；`failed = data.results.filter(r => !r.ok && r.code !== "ALREADY_REVIEWED").map(r => r.id)`。
     - `setHiddenIds(prev => new Set([...prev, ...resolved]))`（已處理即時消失，不必等 refresh）；`selection.retainOnly(failed)`（**失敗列保留勾選**，方便修正後重試；已處理一律剔除）。
     - `setBulkMode(null); setBulkNote(""); setBulkPending(false);`
     - `setBulkOutcome({ kind: approve ? "approve" : "reject", results: data.results, summary: data.summary, labels, statusLabels: RUN_STATUS_LABELS, doneTitle: approve ? "批量核准完成" : "批量駁回完成", doneMessage: approve ? \`已核准共 ${data.summary.total} 筆，合計加總 ${formatKm(data.summary.km_approved)} km${data.summary.monthly_awarded_count > 0 ? \`，其中 ${data.summary.monthly_awarded_count} 筆觸發月度達標獎勵\` : ""}。\` : \`已駁回共 ${data.summary.total} 筆。\` })`。
     - `router.refresh()`（Server Component 重取 pending 名單、待辦數字、最近已核准清單）。
  - `RUN_STATUS_LABELS = { pending: "待審核", approved: "已核准", rejected: "已駁回" }`。
- 無權限（`canWrite === false`）：不渲染 checkbox（`selectable=false`）、不渲染 `BulkReviewBar`、不渲染任何批量彈窗；卡片、空狀態、最近已核准與現況完全相同。
- 與單筆並存：`RunReviewActions` 不受影響；批量 pending 期間 checkbox disabled，「通過」二次確認仍可用（若同時操作，伺服器端狀態機會回 `ALREADY_REVIEWED`）。

### 4.2 簽到分頁（`tabs/checkins.tsx` → 新 client `tabs/checkins-client.tsx`）

**Server（`tabs/checkins.tsx` 修改）**
- `const [items, rules, access] = await Promise.all([getPendingCheckins(), getPointRules(), getAdminAccess()]);`
- `const canWrite = access.review === "full";`
- 保留頂部說明（含「報名名單」連結與待確認數字）；L37–60 的 `items.length ? 卡片區 : 空狀態` 移入 `<CheckinsBulkReview items={items} checkinPoints={rules.checkinPoints} eventBonus={rules.eventBonus} canWrite={canWrite} />`。

**Client（新 `src/app/admin/review/tabs/checkins-client.tsx`，"use client"）**
- `CheckinCard` 改動（向後相容）：新增可選 props `selectable?: boolean; checked?: boolean; onToggleSelect?: () => void; selectDisabled?: boolean; badge?: React.ReactNode`。在根 `div.card-dark.flex.flex-wrap.items-center.gap-4.p-5` 最前渲染：
  ```tsx
  {selectable && (
    <label className="flex h-11 w-6 shrink-0 items-center justify-center">
      <input type="checkbox" checked={checked} onChange={onToggleSelect} disabled={selectDisabled}
        aria-label={`選取 ${name} 的簽到`} className="h-4 w-4 accent-[var(--color-vital)]" />
      <span className="sr-only">選取 {name}</span>
    </label>
  )}
  ```
  在 `<CheckinReviewActions />` 之前插入 `{badge}`；`name = c.profile?.display_name ?? "（未具名會員）"`。不傳 props 時輸出與現況逐字相同（`/admin/checkins:50` 不受影響）。
- 未來場次預判（**與後端同一條規則，只作提示；後端才是執法者**）：
  ```ts
  import { todayISO } from "@/lib/utils"; // 與 server 同一支（Asia/Macau UTC+8、與執行環境時區無關；ResultsReview 已在 client import 本檔）
  const isFuture = (c: TrainingCheckin) => {
    const ds = c.session?.session_date;
    return typeof ds === "string" && /^\d{4}-\d{2}-\d{2}$/.test(ds) && ds > todayISO();
  };
  ```
  - 列 badge：`canWrite && c.status === "pending" && isFuture(c)` → `badge={<span className="inline-flex shrink-0 items-center rounded-full border border-amber-500/45 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-200" title="場次尚未舉行：批量確認時此筆會失敗（可改為駁回）。">場次未舉行</span>}`。
  - **不從全選排除**：`selectableIds` 仍包含全部 pending 列（包括未來場次）；「批量確認」彈窗明確警示（見下），送出後該筆逐筆回 `SESSION_NOT_HELD`。「批量駁回」不受限制。
  - 邊界：若頁面跨澳門午夜未刷新，`todayISO()` 於 render 時計算；以伺服器回傳為準（錯誤只會在視覺提示層，不會造成誤判成功）。
- `selection = useBulkSelection(selectorIds, bulkPending)`（`selectorIds = visibleItems.map(c => c.id)`）；`hiddenIds` 與 `pruneTo` 同跑步。
- sticky 操作列：`primaryLabel={\`批量確認（${N}）\`}`、`dangerLabel={\`批量駁回（${N}）\`}`；`summaryText`（已選）：`perItem = checkinPoints + eventBonus`；`futureCount = 已選列中 isFuture 的筆數`；`N === 0 ? null : \`每筆確認 +${perItem} 分（簽到 ${checkinPoints}＋出席 ${eventBonus}）· 合計估算 +${N * perItem} 分${futureCount > 0 ? \` · 其中 ${futureCount} 筆場次未舉行\` : ""}\``。
- **批量確認彈窗（`ConfirmDialog`）**：`title={\`確認簽到 ${n} 筆？\`}`、`confirmLabel={\`確認 ${n} 筆簽到\`}`；description：
  1. `<p>將確認 <strong>{n}</strong> 筆訓練簽到；每筆會員可獲簽到 <strong>{checkinPoints}</strong> 分＋活動出席 <strong>{eventBonus}</strong> 分（合共 <strong>{perItem}</strong> 分），合計約 <strong className="text-blue-300">+{n * perItem} 分</strong>（實際以積分紀錄為準，已發過者不重複發放）。</p>`
  2. `futureCount > 0` 時：`<p className="text-amber-300">當中有 <strong>{futureCount}</strong> 筆的場次尚未舉行（場次日期晚於今日，澳門時間 {todayISO()}），核可時會逐筆失敗並標示「失敗 — 場次尚未舉行，無法核可簽到。」；其餘筆照常處理。如要處理未舉行的場次，請關閉後改用「批量駁回」。</p>`（`todayISO()` 於 render 計算）
  3. `<p className="text-xs text-white/55">確認後學員即獲積分；操作送出後不可在頁面一鍵復原；若別的管理員已先審過，該筆會標示「已處理，略過」。</p>`
  - 不設 `requireCheck`。
- **批量駁回彈窗（`BulkReasonDialog`）**：`title={\`駁回這 ${n} 筆簽到\`}`、`description={\`同一個原因會寫入這 ${n} 筆的管理員備註，會員都會看到；駁回不發分、不受場次日期限制。\`}`、`placeholder="例如：當日沒有出席紀錄，請聯絡教練確認。"`、`textareaId="bulk-checkin-reject-note"`、`confirmLabel={\`確定駁回 ${n} 筆\`}`。
- 送出 `submit(approve)`：同跑步流程；路徑 `postJson<CheckinsBulkResponse>("/api/admin/review-checkin/bulk", approve ? { ids, approve: true } : { ids, approve: false, admin_note: trimmed })`。成功 `doneTitle` = `批量確認完成`／`批量駁回完成`；`doneMessage` approve = `已確認簽到共 ${total} 筆（簽到分與活動出席分由系統即時入帳）。`；reject = `已駁回簽到共 ${total} 筆。`；`statusLabels: CHECKIN_STATUS_LABELS = { pending: "待審核", approved: "已確認", rejected: "已駁回", cancel_requested: "申請取消中", cancelled: "已取消" }`；labels = `profile?.display_name ?? "（未具名會員）"`。
- `SESSION_NOT_HELD` 在結果彈窗顯示為「失敗 — 場次尚未舉行，無法核可簽到。」（紅色）；該列屬 failed → 保留在名單（後端沒有改狀態）並保留勾選（方便管理員改按批量駁回；惟駁回前需關閉結果彈窗再按）。

### 4.3 兌換分頁（`tabs/redemptions.tsx` ＋ `RedemptionsView.tsx`）

**Server（`tabs/redemptions.tsx` 修改）**
- 加 `import { getAdminAccess } from "@/app/admin/_components/adminAccess";`
- `const [{ rows, counts, loadError, notConfigured }, access] = await Promise.all([loadRedemptions({ status: "pending_approval", q: "" }), getAdminAccess()]);`
- `const canBulkWrite = access.commerce === "full";` → `<RedemptionsView rows={rows} counts={counts} status="pending_approval" q="" hideFilters canBulkWrite={canBulkWrite} />`。其餘文案／連結不變。

**Client（`RedemptionsView.tsx` 修改；**新 prop 預設 false → 舊頁 `/admin/redemptions` 完全不變**）**
- Props 加 `canBulkWrite = false`（L46–58 新增一行註解：只有 `review?tab=redemptions` 會傳；`/admin/redemptions` 不傳 → 無批量 UI、表格欄位與卡片完全不變）。
- 可選列：`const selectableRows = canBulkWrite ? rows.filter(r => r.status === "pending_approval") : []`（tab 內正好全部；防禦其他狀態）。`selectorIds = visibleSelectable.map(r => r.id)`（`visibleRows = rows.filter(r => !hiddenIds.has(r.id))`；列表、表格、卡片一律改用 `visibleRows` 渲染）。
- `selection = useBulkSelection(selectorIds, bulkPending)`；`hiddenIds` `useState<Set<string>>`；`useEffect` on `rows`：修剪 `hiddenIds` 至仍存在的 id、`selection.pruneTo(...)`（`setState` 只在有差異時）。
- 新狀態：`bulkMode: null | { kind: "approve" } | { kind: "reject" }`、`bulkError`、`bulkPending`、`bulkOutcome: BulkResultOutcome | null`。
- **桌面 table（只有 `canBulkWrite` 才加欄，預設完全不出現）**：
  - `colgroup`：`canBulkWrite` 時在最前加 `<col className="w-[4%]" />`，其餘 9 欄寬改為 12/11/14/7/11/7/10/10/14%（合共 100%）；`!canBulkWrite` 保留現有 13/12/15/8/12/8/11/10/11%。
  - `thead`：`canBulkWrite` 時最前加 `<th scope="col" className="px-3 py-3"><input ref={headerSelectAllRef} type="checkbox" checked={selection.allSelected} onChange={selection.toggleAll} disabled={bulkPending} aria-label={\`全選本頁待批（共 ${visibleSelectable.length} 筆）\`} className="h-4 w-4 accent-[var(--color-vital)]" /></th>`（`indeterminate` 同 bar）；`caption` 不變。
  - `tbody` 每列：`canBulkWrite` 時最前加 `<td className="px-3 py-3"><input type="checkbox" checked={selection.selected.has(row.id)} onChange={() => selection.toggle(row.id)} disabled={bulkPending} aria-label={\`選取 ${memberName} 的兌換申請（${groupCode(row.pickup_code ?? "")}）\`} className="h-4 w-4 accent-[var(--color-vital)]" /></td>`；其餘 9 個 `<td>` 不變。
- **手機卡片（`canBulkWrite` 才加）**：在 `li.card-dark.p-4` 的頂列 `div.flex.items-start.justify-between.gap-2` 最前加
  `<label className="flex h-5 w-5 shrink-0 items-center justify-center"><input type="checkbox" checked={selection.selected.has(row.id)} onChange={() => selection.toggle(row.id)} disabled={bulkPending} aria-label={\`選取 ${memberName} 的兌換申請\`} className="h-4 w-4 accent-[var(--color-vital)]" /><span className="sr-only">選取 {memberName}</span></label>`（`memberName = row.user?.display_name?.trim() || "（未具名會員）"`）。390：checkbox 在券碼左邊、`CodeLink` 與狀態 pill 右側對齊不換行（現有 `flex items-start justify-between gap-2` 內再包 checkbox 即可）。
- **sticky 操作列**：放在列表／空狀態之後、既有說明 `<p>`（L348–351）之前，`canBulkWrite && rows.length > 0` 時渲染 `BulkReviewBar`：`selectableCount={visibleSelectable.length}`、`selectedCount={selection.selected.size}`、`summaryText = N===0 ? null : \`合計花費 ${selectedPoints.toLocaleString()} 分\``（`selectedPoints = Σ points_spent`）、`primaryLabel={\`批量批准（${N}）\`}`（`btn-vital`）、`dangerLabel={\`批量拒絕（${N}）\`}`、`onPrimary/onDanger` 開對應 dialog（清 `bulkError`）、`hint={selection.hint}`。
- **批准確認彈窗（`ConfirmDialog`）**：`title={\`批准這 ${n} 筆兌換申請？\`}`、`confirmLabel={\`批准 ${n} 筆\`}`、`pending={bulkPending}`、`error={bulkError}`、無 `requireCheck`；description：
  1. `<p>將批准 <strong>{n}</strong> 筆兌換申請，會員的電子券會立即轉為「待領取」，可到商戶核銷。</p>`
  2. `<p>合計花費積分：<strong>{selectedPoints.toLocaleString()} 分</strong>（批准不退分、不動庫存；庫存已於會員兌換時扣除）。</p>`
  3. 明細（最多 10 筆，`<ul className="list-disc space-y-1 pl-5 text-white/70">`）：`<li>{memberName} · {rewardName} · {points_spent.toLocaleString()} 分（券碼 <span className="font-mono">{groupCode(row.pickup_code ?? "")}</span>）</li>`；超過 10 筆加 `<li>…還有 {n - 10} 筆</li>`。
  4. `<p className="text-xs text-white/55">若別的管理員已先處理過，該筆會標示「已處理，略過」。</p>`
- **拒絕確認彈窗（`ConfirmDialog`）**：`title={\`拒絕這 ${n} 筆兌換申請？\`}`、`confirmLabel="確認拒絕並退分"`、**`requireCheck="我了解這會退回積分並回補庫存，且無法復原。"`**（與單筆 L359 逐字相同）、`pending`、`error`；description：
  1. `<p>共 <strong>{n}</strong> 筆，合計會退回 <strong>{selectedPoints.toLocaleString()} 分</strong> 到各會員的積分結餘，並回補禮品庫存。</p>`
  2. `<ul className="list-disc space-y-1 pl-5 text-white/70"><li>每筆會把該券花費的積分全數退回該會員。</li><li>每筆禮品庫存 +1（不限量的禮品不變）。</li><li>這些券會立即失效，會員無法再用它領取禮品。</li></ul>`
  3. 明細（最多 10 筆，格式同上）；超過 10 筆 `…還有 {n - 10} 筆`。
  4. `<p className="text-xs text-white/55">若別的管理員已先處理過，該筆會標示「已處理，略過」。</p>`
- **送出**：
  - `orderedIds = visibleSelectable.filter(r => selection.selected.has(r.id)).map(r => r.id)`；`postJson<RedemptionsBulkResponse>("/api/admin/redemptions/review/bulk", { ids: orderedIds, decision: kind === "approve" ? "approved" : "rejected" })`。
  - 請求層失敗（403/400/503 `SCHEMA_OUTDATED`/網路）：`setBulkPending(false); setBulkError(e.message)`；留在彈窗、不改 rows/selection（若係 503 亦留在彈窗顯示「兌換審批功能暫未部署。」）。
  - 成功：`labels` 快照（`\`${memberName} · ${rewardName}\``，或 `groupCode(pickup_code)` 作備援）；`resolved = ok || ALREADY_REVIEWED` → 加入 `hiddenIds`（即時從表格／卡片消失），`selection.retainOnly(failed)`；`setBulkMode(null)`；`setBulkPending(false)`；`setBulkOutcome({ kind: kind === "approve" ? "approve" : "reject", results, summary, labels, statusLabels: REDEMPTION_STATUS_LABELS, doneTitle: kind === "approve" ? "批量批准完成" : "批量拒絕完成", doneMessage: kind === "approve" ? \`已批准共 ${summary.total} 筆，已轉為待領取。\` : \`已拒絕共 ${summary.total} 筆，共退回 ${summary.points_refunded.toLocaleString()} 分並回補庫存。\` })`；`router.refresh()`（revalidate 後重取名單與 counts／待辦數字）。
  - `REDEMPTION_STATUS_LABELS = { pending_approval: "待審批", pending: "待領取", completed: "已完成", cancelled: "已取消" }`（與 `STATUS_LABEL` 同字；可直接 import `STATUS_LABEL` 自 `./format`）。
  - **唔使用** `setNotice`／`setError` 顯示批量結果（避免與結果彈窗重複；`notice`/`error` 仍供單筆 `act()` 用）。
- 無權限：`canBulkWrite=false` → 無 checkbox 欄、無卡片 checkbox、無 bar、無批量彈窗；表格 colgroup／th／td 數量與現況完全相同。

### 4.4 三個分頁共通互動摘要

| 情境 | 全部成功 | 部分成功 | 全部失敗／全略過 |
| :--- | :--- | :--- | :--- |
| 結果彈窗標題 | `doneTitle`（例「批量核准完成」） | 「批量審核結果：部分完成」 | 「批量審核結果：沒有項目被更新」 |
| 摘要 | `AdminNotice` `doneMessage` | `AdminNotice` 四項計數 | `AdminError` 四項計數 |
| 清單 | 不列 | 列非 ok 項目（已處理略過 amber／失敗 red） | 列全部非 ok 項目 |
| 名單 | 成功列即時隱藏；refresh 後由伺服器真相取代 | 成功／略過隱藏；失敗留列且**保持勾選** | 全部留列；失敗保持勾選、略過列隱藏 |
| 選取 | 清空 | 只留失敗列 id | 只留失敗列 id |
| 網路／4xx | 留原彈窗顯示 `bulkError`，選取不變；重送安全（已處理回 `ALREADY_REVIEWED` 略過） | 同左 | 同左 |

- 每次成功回應後一律 `router.refresh()`（三個分頁沿用現有刷新機制：`RunReviewActions` L75、`CheckinReviewActions` L211、`RedemptionsView` L87 都是 `router.refresh()`）；refresh 後 `useEffect` 修剪 `hiddenIds`／`selected`（不重設為空，避免閃回失敗選取）。
- 批量 pending 時：`BulkReviewBar` 兩鍵 disabled、checkbox disabled、`ConfirmDialog` `dismissible=false`（`pending` prop）、`BulkReasonDialog` 不可關；三個 dialog 的取消鍵在 `!pending` 時可按（`ConfirmDialog` 取消為 `data-autofocus` 預設焦點，與 HYROX 一致）。
- 關閉結果彈窗：`setBulkOutcome(null)`。
- 三頁任何時候都只有一個 sticky 條（`BulkReviewBar`）；`AdminModal`／`ConfirmDialog` z-index `z-[80]` 蓋過它；`BulkReviewBar` 位於文件流末端，捲到底時不會遮住頁尾說明文字（紅線：三個元件內不得另加 `fixed bottom-*` 元素）。

---

## 5. 邊界與失敗案例清單

| # | 情境 | 後端行為 | 前端行為 |
| :-: | :--- | :--- | :--- |
| 1 | 0 筆（`ids: []`） | 400 `VALIDATION` `fields.ids`「請選擇要審核的項目。」 | 按鈕 disabled（`selectedCount===0`）；直接打 API 才見錯誤 |
| 2 | 去重後 > 50 | 400 `fields.ids`「一次最多審核 50 筆。」 | 第 51 筆勾不到；全選只選畫面順序前 50 |
| 3 | 原始 `ids` > 500 | 400 `fields.ids`「一次最多審核 50 筆。」 | 不可能產生（Set ≤ 50） |
| 4 | 重複 id／前後空白（`" uuid "`） | trim 後去重保序；只處理一次，回應一筆 | Set 天然去重 |
| 5 | 非 uuid／非字串／null | 400 `fields.ids`「編號格式錯誤。」；整批不執行 | 正常不發生 |
| 6 | `approve` 非 boolean（跑步／簽到） | 400 `fields.approve`「請指定核准或駁回。」 | 只送 boolean |
| 7 | 駁回原因缺／1 字／>500 字（跑步／簽到） | 400 `fields.admin_note`（短：「請填寫駁回原因（至少 2 個字）。」；長：「備註最多 500 個字。」；不截斷） | 前端 `BulkReasonDialog` 驗證 2–500 字、`maxLength={500}`；「2 個中文字」剛好通過、1 個字被擋 |
| 8 | 核准帶 501 字 `admin_note` | 400 `fields.admin_note`「備註最多 500 個字。」 | UI 不送 |
| 9 | 兌換 `decision` 非法 | 400 `fields.decision`「只接受批准或拒絕。」 | 不發生 |
| 10 | 已是終態（跑步／簽到 `status !== pending`） | 逐筆 `ALREADY_REVIEWED` + `status` 現值；HTTP 200；不寫 audit | 「已處理，略過（目前狀態：…）」；列即時隱藏 |
| 11 | 另一位管理員搶先審（名單載入後、送出前） | 預讀仍 pending → RPC `for update` 後 raise `該提交已審核過`／`該簽到已確認過` → 逐筆 `ALREADY_REVIEWED`（無 status）；不重複發分 | 同上（無「目前狀態」後綴）；不 rollback 其他筆 |
| 12 | 簽到批次含未來場次（`approve:true`） | **該筆** `SESSION_NOT_HELD`「場次尚未舉行，無法核可簽到。」（不呼叫 RPC、不寫 audit、無分數）；其餘照做；HTTP 200 | 事前：卡片 amber「場次未舉行」、操作列摘要含「其中 K 筆場次未舉行」、確認彈窗 amber 警示；事後：結果彈窗紅色「失敗 — 場次尚未舉行，無法核可簽到。」，該列留名單且保持勾選；改用批量駁回可處理 |
| 13 | 簽到未來場次但 `approve:false` | 正常駁回成功（不受日期限制） | 正常 |
| 14 | 簽到場次已刪／`session_date` 非日期 | 預讀 `sessionDate` 為佔位／非格式 → 不觸發 ISSUE-70，照走 RPC | badge 不出現（`isFuture=false`） |
| 15 | 簽到批駁含未來場次 | 正常駁回 | 正常 |
| 16 | 跑步核准成功觸發月度達標 | 逐筆 `monthly_awarded:true`；`summary.monthly_awarded_count` +1；audit 含「，已觸發月度達標獎勵」 | 全部成功文案加「其中 X 筆觸發月度達標獎勵」；部分完成只在列表顯示失敗項 |
| 17 | 跑步打卡獎被週上限跳過 | RPC `checkin_award` 為 skipped（該筆仍 `ok:true`） | 不視為失敗；文案不承諾打卡獎必發 |
| 18 | 跑步駁回 | `ok:true, status:"rejected", km:null, monthly_awarded:false, checkin_award:null`；不改里程不加分 | 全部成功「已駁回共 N 筆。」 |
| 19 | 兌換已非 `pending_approval`（含被搶先審） | 預讀或 RPC `INVALID_STATUS` → 逐筆 `ALREADY_REVIEWED` + `status`；RPC 未執行故不重複退分／回庫存（退款 unique index 為第二道防線） | 「已處理，略過（目前狀態：待領取／已完成／已取消…）」 |
| 20 | 兌換券不存在 | 逐筆 `NOT_FOUND`「找不到這張券，可能已被刪除。」 | 紅色失敗；refresh 後消失 |
| 21 | 兌換拒絕部分成功 | `summary.rejected`、`points_refunded` 只計成功筆；`approved`=0 | 全部成功文案「已拒絕共 N 筆，共退回 X 分並回補庫存。」；部分完成列失敗原因 |
| 22 | 兌換 RPC 未部署（`PGRST202`） | 首個即 `SCHEMA_OUTDATED` → 整支 503「兌換審批功能暫未部署。」 | 彈窗顯示該句，選取不變 |
| 23 | 網路中斷送出後重送 | 第一次樂觀成功、第二次重送回 `ALREADY_REVIEWED`（冪等：狀態機／退款索引／發分防重） | 留彈窗顯示「網路中斷，請檢查連線後再試。」；重送後如實顯示「已處理，略過」 |
| 24 | 請求層 4xx（403/400） | `{ok:false,error,code,fields?}`；一筆不執行 | `FetchError.message` → 彈窗 `error`；名單不變 |
| 25 | 全部失敗／全部已處理 | HTTP 200、`succeeded:0`；不 revalidate、不寫批次 audit（跑步／簽到逐筆也無 audit） | 結果彈窗「沒有項目被更新」（紅色）＋逐筆原因；選取只留 failed（全部已處理則清空） |
| 26 | 權限不足：`review=read`（跑步／簽到）或 `commerce=read`（兌換） | 403 `FORBIDDEN` | 該分頁不渲染任何 checkbox／操作列／批量彈窗（元件 fail-closed 預設 false／`canWrite=false`） |
| 27 | 未登入／非 admin／無級別 admin | 401 `UNAUTHENTICATED`／403 `FORBIDDEN` | 頁面本身由 `page.tsx` `canView(review)`／`AdminDeniedCard` 擋 |
| 28 | 第二級管理員（`admin_level=2`） | 現行 DB `review=full`、`commerce=full` → 放行（同單筆） | checkbox／操作列／批量彈窗照常出現 |
| 29 | 舊頁 `/admin/runs`、`/admin/checkins`、`/admin/redemptions` | — | 無 checkbox、無 sticky 列、無批量彈窗、表格欄數與版面完全相同 |
| 30 | 其他方法（GET 等）打三支 bulk | 405 `VALIDATION`「不支援此方法。」 | — |
| 31 | 名單超過 50 筆待審 | — | 全選只選前 50；操作列顯示上限提示；其餘需分批 |
| 32 | 批量進行中又單筆操作同一列（另一分頁／按鈕） | 先到者成功，後到者 `ALREADY_REVIEWED`（RPC 鎖） | 後到者依單筆或批量結果如實顯示 |
| 33 | `admin_note` 僅空白（`"   "`）於駁回 | trim 後長度 0 < 2 → 400 `fields.admin_note` | 前端同樣 trim 後驗證 |

---

## 6. 檔案改動清單

### 6.1 新增

| 檔案 | 內容 | 角色 |
| :--- | :--- | :--- |
| `src/lib/review/bulk-types.ts` | §3.2 常數／型別（自足，唔 import hyrox；檔頭註明與 `src/lib/hyrox/bulk-types.ts` 口徑一致） | backend（frontend 共用 type） |
| `src/lib/review/review-run.ts` | `reviewRunSubmissionOne()`（§3.6） | backend |
| `src/lib/review/review-checkin.ts` | `reviewCheckinOne()`（含 ISSUE-70 逐筆判定、§3.6） | backend |
| `src/lib/review/review-redemption.ts` | `reviewRedemptionOne()`、`statusLabel()`（自 `redemptions/route.ts` 搬入並 export）（§3.6） | backend |
| `src/app/api/admin/review-run/bulk/route.ts` | 跑步批量 POST（§3.3）＋GET/PUT/PATCH/DELETE 405 | backend |
| `src/app/api/admin/review-checkin/bulk/route.ts` | 簽到批量 POST（§3.4）＋405 | backend |
| `src/app/api/admin/redemptions/review/bulk/route.ts` | 兌換批量 POST（§3.5）＋405 | backend |
| `src/components/admin/useBulkSelection.ts` | 共用選取 hook（§4.0-1） | frontend |
| `src/components/admin/BulkReviewBar.tsx` | sticky 操作列共用元件（§4.0-2） | frontend |
| `src/components/admin/BulkResultDialog.tsx` | 逐筆結果彈窗共同元件（§4.0-3） | frontend |
| `src/components/admin/BulkReasonDialog.tsx` | 共用原因駁回彈窗（§4.0-4） | frontend |
| `src/app/admin/review/tabs/runs-client.tsx` | 跑步待審 Client 殼（選取、bar、彈窗、結果、refresh） | frontend |
| `src/app/admin/review/tabs/checkins-client.tsx` | 簽到待審 Client 殼（含未來場次預判 badge／警示） | frontend |

### 6.2 修改

| 檔案 | 改什麼 | 角色 |
| :--- | :--- | :--- |
| `src/app/api/admin/review-run/route.ts` | 單筆核心改呼叫 `reviewRunSubmissionOne`；守衛／body／revalidate／回應／錯誤對映原樣（§3.6） | backend |
| `src/app/api/admin/review-checkin/route.ts` | 同上（含 ISSUE-70 由 helper 判定、route 對映 400 原樣） | backend |
| `src/app/api/admin/redemptions/route.ts` | review 分支改呼叫 `reviewRedemptionOne`；`fulfill`、GET、DELETE 原樣 | backend |
| `src/app/admin/review/tabs/runs.tsx` | 加 `getAdminAccess`／`getPointRules`；卡片區＋空狀態交 `RunsBulkReview`；其他段落不變 | frontend |
| `src/app/admin/review/tabs/checkins.tsx` | 加 `getAdminAccess`；卡片區＋空狀態交 `CheckinsBulkReview` | frontend |
| `src/app/admin/review/tabs/redemptions.tsx` | 加 `getAdminAccess`；傳 `canBulkWrite={access.commerce === "full"}` | frontend |
| `src/app/admin/_components/RunReviewCard.tsx` | 加可選 props `selectable/checked/onToggleSelect/selectDisabled` 及最左 checkbox（不傳＝不變） | frontend |
| `src/app/admin/_components/CheckinCard.tsx` | 加可選 props `selectable/checked/onToggleSelect/selectDisabled/badge`（不傳＝不變） | frontend |
| `src/app/admin/redemptions/RedemptionsView.tsx` | 加 `canBulkWrite`（預設 false）；`hiddenIds`、selection、條件式表格欄／卡片 checkbox、`BulkReviewBar`、批准／拒絕 `ConfirmDialog`、結果彈窗、送出、refresh（§4.3） | frontend |

**明確不動**：`src/app/admin/review/page.tsx`、`src/app/admin/hyrox/PaymentReview.tsx`、`src/components/hyrox/ResultsReview.tsx`、`src/lib/hyrox/**`、`src/lib/admin-guard.ts`、`src/lib/api.ts`、`src/lib/audit.ts`、`src/lib/queries.ts`、`src/lib/utils.ts`、`src/lib/fetch-json.ts`、`src/components/ReviewActions.tsx`、`src/components/admin/ui.tsx`、`src/app/admin/runs/page.tsx`、`src/app/admin/checkins/page.tsx`、`src/app/admin/redemptions/page.tsx`、`src/app/admin/redemptions/query.ts`、`src/app/admin/audit-log/page.tsx`、`supabase/**`、其他分頁。

### 6.3 共用／重用決定（為什麼唔改 HYROX）

1. **新三頁共用**：`useBulkSelection`、`BulkReviewBar`、`BulkResultDialog`、`BulkReasonDialog` 一份，三頁不互抄；外觀 class 逐字照抄 HYROX 已驗收樣式（除 bar 按鈕在 390 改並排兩欄，已述）。
2. **本輪不改 HYROX 兩個元件去接新共用元件**：`PaymentReview.tsx`（1,777 行）與 `ResultsReview.tsx`（2,457 行）已上線、已有獨立驗收（`16b100e`、`66f0e85`）；把其內聯 bar／結果彈窗／選取邏輯抽出改接，需要完整 HYROX 付款＋成績批量回歸（勾選、全選上限、手機 sticky 列、三分支結果彈窗、退款／核准文案），與本次擴充無關的風險不成比例。代價：兩套近似實作短暫並存（HYROX 內聯 vs 共用元件）。後續如要收斂，可另開「HYROX 遷移到共用元件＋HYROX 批量完整回歸」任務。
3. **常數／型別**：新檔 `src/lib/review/bulk-types.ts` 自足（不 import `lib/hyrox`），避免其他 domain 依賴 HYROX 目錄，同時零改動 HYROX 檔；兩檔口徑 50/500/2/500 必須一致（PR 說明列明）。
4. **前端 HTTP helper**：新三頁統一 `postJson`（`src/lib/fetch-json.ts`），不引入 `postHyrox`；錯誤經 `FetchError.message` 顯示。
5. **helper 位置**：`src/lib/review/` 新目錄，而非塞入 `src/lib/hyrox/`。

---

## 7. 驗收清單（QA 照做）

前置：測試帳號 A＝第一級管理員；B＝`role=admin, admin_level IS NULL`；C＝一般會員。準備：跑步 pending ≥3 筆（至少兩筆同月、一筆可令某會員當月達標）；簽到 pending ≥3 筆，其中 1 筆場次日期為**未來**、另 2 筆為今日或過去；兌換 `pending_approval` ≥3 筆（新註冊會員兌換，points_spent 各異）。用 admin 後台 UI 或唯讀 SQL 觀察 `admin_audit_log`、`point_transactions`、`run_submissions`、`training_checkins`、`reward_redemptions`、`rewards.stock_remaining`。

### A. 權限、部署與範圍

| # | 功能點 | 操作步驟 | 預期結果 |
| :-: | :--- | :--- | :--- |
| A1 | 一級管理員可見三個分頁批量 UI | 帳號 A 開 `/admin/review?tab=runs`、`?tab=checkins`、`?tab=redemptions` | 每頁待審列左側有 checkbox；底部有 sticky 操作列（全選（M）、已選 0 筆、兩顆 disabled 的批量鈕） |
| A2 | 未登入打三支 bulk API | 無 cookie `curl -X POST https://www.mswmacau.com/api/admin/review-run/bulk -H "Content-Type: application/json" -d '{"ids":["00000000-0000-0000-0000-000000000000"],"approve":true}'`（`review-checkin/bulk`、`redemptions/review/bulk` 同做） | 401 `{"ok":false,"error":"登入逾期，請重新登入。","code":"UNAUTHENTICATED"}` |
| A3 | 一般會員 C | 用 C 的 cookie 打三支 bulk（兌換帶 `decision:"approved"`） | 403 `{"ok":false,"error":"權限不足。","code":"FORBIDDEN"}` |
| A4 | 無級別 admin B | B 打三支 bulk | 403 `FORBIDDEN`；B 開 `/admin/review?tab=runs` 見拒訪卡 |
| A5 | （記錄）第二級管理員 | `admin_level=2` 帳號打三支 bulk／開三頁 | 現行 DB 全部放行（`review=full`、`commerce=full`）；若站主要求僅一級見 §8-1 |
| A6 | 其他方法 | 對三支 bulk 發 `GET`（兌換再試 `PUT`） | 405 `{"ok":false,"error":"不支援此方法。","code":"VALIDATION"}` |
| A7 | 舊頁無批量 UI | 帳號 A 開 `/admin/runs`、`/admin/checkins`、`/admin/redemptions`（含全部狀態分頁） | 無 checkbox、無 sticky 列、無批量彈窗；兌換桌面表格仍 9 欄（無多出勾選欄）、手機卡片無 checkbox |
| A8 | `member-requests` 無批量 | 開 `/admin/review?tab=member-requests` | 與改動前一模一樣 |

### B. 跑步分頁

| # | 功能點 | 操作步驟 | 預期結果 |
| :-: | :--- | :--- | :--- |
| B1 | 勾選與操作列 | 勾 2 筆 pending | 操作列顯示「已選 2 筆」、`合計 X km · 每公里 N 分 · 里程積分估算 +Y 分`（Y=Σ round(km×N)）、「批量核准（2）」「批量駁回（2）」可點；操作列貼底（捲動仍在） |
| B2 | 全選與 indeterminate | 按全選 → 全選再按一次；另只手動勾 1 筆 | 全選框 indeterminate 只在部分已選時出現；第二次全選清空；`全選（M）` 數字＝pending 列數 |
| B3 | 50 上限 | 待審 >50 筆時按全選；手動勾到第 51 筆 | 全選只選前 50 並提示「全選已達單次上限 50 筆，其餘請分批處理。」；第 51 筆勾不到並提示「一次最多審核 50 筆，請分批處理。」 |
| B4 | 核准二次確認摘要 | 勾 2 筆按「批量核准（2）」 | 彈窗標題「核准這 2 筆跑步紀錄？」；顯示合計 km、每公里分數、里程積分估算、打卡獎與月度達標（滿 monthlyGoalKm 加 monthlyBonus）「以送出後結果為準」、不可復原提醒；預設焦點在「取消」；按取消不改任何資料且**保留已勾選** |
| B5 | 批量核准成功 | 按「核准 2 筆」 | 按鈕「處理中…」不可關；完成彈「批量核准完成」＋「已核准共 2 筆，合計加總 X km[，其中 K 筆觸發月度達標獎勵]。」；兩列即時消失；`run_submissions.status=approved`、`profiles.total_km` +km、`point_transactions` 有 `ref_type='run'` 里程分（及 `checkin_bonus` 打卡獎，超週上限則無）；達標者見 `ref_type='monthly_award'`／coupon 新增；待確認數字減 2；「最近已核准」出現該兩筆 |
| B6 | 批量駁回（驗證） | 勾 1 筆按「批量駁回（1）」，留空、打 1 字、再打「截圖模糊」 | 留空／1 字按確定：無請求、顯示「請填寫駁回原因（2–500 字），會員會看到這段文字。」；2 字以上可送出；計數器 `x / 500`、不可輸入第 501 字 |
| B7 | 批量駁回成功 | 勾 2 筆填原因送出 | 彈「批量駁回完成」＋「已駁回共 2 筆。」；兩列消失；`status=rejected`、`admin_note` 兩筆皆為同一原因、里程與積分不變；audit 各一筆「批次 跑步提交審核駁回：會員 …，…，狀態 pending→rejected，備註「前 60 字」」 |
| B8 | 批量核准 audit 摘要有無達標 | 查 `/admin/audit-log` 剛產生的紀錄 | module「跑步審核」（`review-run`）、action approve、摘要以「批次 跑步提交審核通過：」開頭；觸發月度達標那筆結尾有「，已觸發月度達標獎勵」；成功筆各一筆、失敗不寫 |
| B9 | 部分失敗（被搶先審） | 分頁 X 載入名單後，另一分頁 Y 單筆通過其中 1 筆；回 X 不刷新，勾該筆＋另 1 筆批量核准 | HTTP 200；結果彈窗「批量審核結果：部分完成」＋「共 2 筆：成功 1 筆、已處理略過 1 筆、失敗 0 筆。」；列「{會員}：已處理，略過 — 這筆跑步提交已經審核過，請重新整理後再試。（目前狀態：已核准）」（無現值時無括號）；成功筆入帳、略過筆不重複計分／里程；`selected` 清空 |
| B10 | 全失敗（全部已審） | 同 B9 令 2 筆都先被單筆審過再批量駁回 | HTTP 200 `succeeded:0`；結果彈窗「批量審核結果：沒有項目被更新」（紅色）＋逐筆「已處理，略過…」；無新 audit |
| B11 | 請求層驗證（直打 API） | A 帳號 POST `/api/admin/review-run/bulk`：① `approve:"true"`（字串）② `approve` 缺 ③ `admin_note:"a"` + `approve:false` ④ `admin_note` 501 字 + `approve:false` ⑤ `ids:["x"]` ⑥ `ids:[]` ⑦ `ids` 51 個不同 uuid ⑧ 非 JSON body | ① 400 `fields.approve`「請指定核准或駁回。」② 同 ① ③ 400 `fields.admin_note`「請填寫駁回原因（至少 2 個字）。」④ 400 `fields.admin_note`「備註最多 500 個字。」⑤ 400 `fields.ids`「編號格式錯誤。」⑥ 400 `fields.ids`「請選擇要審核的項目。」⑦ 400 `fields.ids`「一次最多審核 50 筆。」⑧ 400 `VALIDATION`「資料格式錯誤。」；全部一筆都不改 |
| B12 | 重複 id | `ids:[合法A, 合法A]`（其餘欄位合法） | 200，`results.length:1`、`summary.total:1`；只加一次里程 |
| B13 | 網路失敗與重送 | 確認彈窗開啟時 DevTools 切 offline 按確認 → 恢復 → 再按確認 | 首次留彈窗顯示「網路中斷，請檢查連線後再試。」、選取不變；重送後已成功的回「已處理，略過」、未處理的成功；最終名單與帳本一致 |

### C. 簽到分頁

| # | 功能點 | 操作步驟 | 預期結果 |
| :-: | :--- | :--- | :--- |
| C1 | 未來場次事前提示 | 開 `?tab=checkins`（含 1 筆未來場次） | 該卡片有黃色「場次未舉行」badge（只有可寫權限才顯示）；勾它＋1 筆正常：操作列摘要含「其中 1 筆場次未舉行」 |
| C2 | 批量確認彈窗摘要與警示 | 勾 1 正常＋1 未來，按「批量確認（2）」 | 標題「確認簽到 2 筆？」；顯示每筆簽到 X 分＋出席 Y 分＝合共 Z 分、合計約 +2Z；黃色警示「當中有 1 筆的場次尚未舉行（場次日期晚於今日，澳門時間 YYYY-MM-DD），核可時會逐筆失敗…如要處理未舉行的場次，請關閉後改用「批量駁回」。」；取消保留已勾選 |
| C3 | 混合批次（ISSUE-70 逐筆失敗） | 按「確認 2 筆簽到」 | HTTP 200；**不是**整批 400；結果彈窗「批量審核結果：部分完成」＋「共 2 筆：成功 1 筆、已處理略過 0 筆、失敗 1 筆。」；失敗列紅色「{會員}：失敗 — 場次尚未舉行，無法核可簽到。」；正常那筆 `status=approved`、獲 `checkin` 簽到分＋`event_participation` 出席分並即時消失；未來那筆仍在名單、狀態 pending、保持勾選、無任何積分／audit |
| C4 | 全未來場次批次 | 全選只含未來場次按確認 | HTTP 200 `succeeded:0`；結果彈窗「沒有項目被更新」（紅色）＋每筆失敗原因；DB 不變、無 audit、未 revalidate（不影響） |
| C5 | 批量駁回不受日期限制 | 勾 1 未來＋1 正常按「批量駁回（2）」 | 彈窗標題「駁回這 2 筆簽到」、說明「同一個原因會寫入這 2 筆的管理員備註，會員都會看到；駁回不發分、不受場次日期限制。」；填原因成功 → 兩筆 `rejected`、同一 `admin_note`、audit「批次 簽到審核駁回：會員 …，場次 …，狀態 pending→rejected，備註「…」」 |
| C6 | 批量確認成功（全部正常） | 勾 2 筆已過場次按確認 | 「批量確認完成」＋「已確認簽到共 2 筆（簽到分與活動出席分由系統即時入帳）。」；兩列消失；`training_checkins.status=approved`、`point_transactions` 有 `checkin`＋`event_participation`；audit 各一筆「批次 簽到審核通過：…」；待確認數字減 2、`/admin/schedule/roster` 反映 |
| C7 | 已審核過／競態 | 同 B9 手法（另一分頁單筆確認 1 筆後，原分頁批量確認該筆＋另 1 筆） | 部分完成；該筆「已處理，略過 — 這筆簽到已經審核過，請重新整理後再試。（目前狀態：已確認）」；不重複發分 |
| C8 | 請求層驗證 | 同 B11 對 `/api/admin/review-checkin/bulk` | 與 B11 相同文案（`fields.approve`／`fields.admin_note`／`fields.ids`） |
| C9 | 50 上限／重複 id | 同 B3／B12 | 同 |
| C10 | 全部成功後名單 | 關閉彈窗看名單 | 已確認列即時消失（無需手動刷新）；待確認數字已更新；若仍有失敗列保持勾選 |

### D. 兌換分頁

| # | 功能點 | 操作步驟 | 預期結果 |
| :-: | :--- | :--- | :--- |
| D1 | 勾選位置（桌面＋手機） | 帳號 A 開 `?tab=redemptions`；≥1024px 看表格、390px 看卡片 | 桌面：表頭最左有全選 checkbox、每列最左有 checkbox；手機：每張卡片最左（券碼前）有 checkbox；操作列顯示 `合計花費 X 分`、「批量批准（N）」「批量拒絕（N）」 |
| D2 | 批量批准確認 | 勾 2 筆按「批量批准（2）」 | 彈窗標題「批准這 2 筆兌換申請？」、顯示合計花費積分、明細（會員·禮品·分數·券碼，最多 10 筆）、「不休分不動庫存」說明、無 requireCheck；取消不改資料 |
| D3 | 批量批准成功 | 按「批准 2 筆」 | 「批量批准完成」＋「已批准共 2 筆，已轉為待領取。」；兩列即時消失；`reward_redemptions.status=pending`、`decided_by/decided_at` 有值；`point_transactions` 無新增；RPC audit 2 筆（`redemptions`/`review`）＋route 批次摘要 1 筆「批量審批兌換 2 筆：批准 2 筆、拒絕 0 筆、已處理略過 0 筆、失敗 0 筆」 |
| D4 | 批量拒絕 requireCheck | 勾 2 筆按「批量拒絕（2）」 | 彈窗標題「拒絕這 2 筆兌換申請？」、`requireCheck` 文字逐字「我了解這會退回積分並回補庫存，且無法復原。」；未勾前「確認拒絕並退分」disabled；顯示合計退回分數、退分／庫存 +1／券失效三點、明細 |
| D5 | 批量拒絕成功 | 勾選 requireCheck 後確認 | 「批量拒絕完成」＋「已拒絕共 2 筆，共退回 X 分並回補庫存。」（X=兩筆 points_spent 之和）；兩列消失；`status=cancelled`；`point_transactions` 各 1 筆 `ref_type='refund'`（金額＝原 points_spent）；`rewards.stock_remaining` 各 +1（不限量禮品不變）；audit 含 RPC 2 筆＋批次摘要「批量審批兌換 2 筆：批准 0 筆、拒絕 2 筆、…」 |
| D6 | 部分失敗（搶先審） | 分頁 X 載入後，另分頁把其中 1 筆單筆批准（轉待領取）；回 X 不刷新，勾該筆＋另 1 筆批量批准 | 部分完成；該筆「已處理，略過 — 這張券的狀態已改變，請重新整理後再試。（目前狀態：待領取）」（amber）；成功那筆轉 pending；不重複審批；`selected` 清空 |
| D7 | 已審核＋已拒絕混合 | 1 筆先被拒（cancelled）、1 筆正常，批量拒絕 | 部分完成：成功 1、略過 1；`summary.points_refunded` 只計成功那筆（`points_refunded` 不含略過筆）；「共退回 X 分」＝X 正確 |
| D8 | 全失敗 | 2 筆都先被單筆處理，再批量批准 | 「批量審核結果：沒有項目被更新」；不寫批次摘要 audit、不 revalidate；`selected` 留 failed（此例無 failed，清空） |
| D9 | 請求層驗證 | A POST `/api/admin/redemptions/review/bulk`：① `decision:"approve"` ② 缺 decision ③ `ids:["x"]` ④ `ids:[]` ⑤ 51 個 uuid ⑥ 帶 `admin_note` 欄（多餘欄） | ① 400 `fields.decision`「只接受批准或拒絕。」② 同 ① ③ 400 `fields.ids`「編號格式錯誤。」④ 400 `fields.ids`「請選擇要審核的項目。」⑤ 400 `fields.ids`「一次最多審核 50 筆。」⑥ 200（多餘欄忽略） |
| D10 | 重複 id | `ids:[合法A, 合法A]` | 200；`results.length:1`、`summary.total:1`；只審一次（不重複退分／回庫存） |
| D11 | 舊頁不受影響 | A 開 `/admin/redemptions`（全部／待審批／待領取…）；390 與桌面 | 與改動前完全相同：表格 9 欄、無 checkbox、無操作列；單筆批准／拒絕／標記已領取／取消行為不變 |
| D12 | 單筆回歸（兌換） | 在 `/admin/review?tab=redemptions` 或 `/admin/redemptions` 用單筆批准 1 筆、拒絕 1 筆 | 單筆批准 200「已批准，券已轉為「待領取」。」、單筆拒絕 409/成功行為與改動前相同（拒絕確認框同文案） |
| D13 | 兌換 50 上限／全選 | 同 B3 | 同 |

### E. 回歸（單筆 API 零變化、建置）

| # | 操作 | 預期 |
| :-: | :--- | :--- |
| E1 | 跑步單筆核准（待確認卡片「通過」→ 確認框） | 行為與改動前相同：`POST /api/admin/review-run` 200 `{ok:true, monthly_awarded}`；卡片消失、`router.refresh()`；確認框文案不變（仍寫「該月滿 300 公里會再加 200 分並發券」） |
| E2 | 跑步單筆駁回 | 與改動前相同（200、不加分） |
| E3 | 跑步單筆對已審核提交（API 重打） | 仍 500 `{"ok":false,"error":"伺服器錯誤，請稍後再試。","code":"INTERNAL"}`（legacy，見 §8-5） |
| E4 | 跑步單筆不存在 uuid | 404 `{"ok":false,"error":"找不到這筆資料。","code":"NOT_FOUND"}` |
| E5 | 簽到單筆確認（已舉行場次） | 200 `{ok:true}`；發簽到分＋活動出席分；revalidate 4 路徑；audit（無「批次」前綴）格式不變 |
| E6 | 簽到單筆確認未來場次 | 400 `{"ok":false,"error":"場次尚未舉行，無法核可簽到。","code":"VALIDATION","fields":{"checkin_id":"場次尚未舉行，無法核可簽到。"}}`（與改動前逐字相同） |
| E7 | 簽到單筆對已確認 checkin（API 重打） | 仍 500 `INTERNAL`（legacy） |
| E8 | 簽到單筆不存在 | 404「找不到這筆資料。」 |
| E9 | 兌換單筆批准／拒絕（`action:"review"`） | 200 `{ok:true,status,message}`、文案與 status 同上；409 狀態已改變訊息含目前狀態標籤；404／403／503（`SCHEMA_OUTDATED`）與改動前一致；RPC 每筆 audit 1 筆（無批次摘要） |
| E10 | 兌換 `fulfill`（標記已領取／取消） | 完全不受影響（200／409／503 相同） |
| E11 | 待審核中心六個分頁載入 | 全部正常；HYROX 付款／完賽成績批量 UI 與上線版完全相同（未改檔） |
| E12 | 建置檢查 | `.\node_modules\.bin\tsc.cmd --noEmit` 通過；`.\node_modules\.bin\eslint.cmd <所有改動檔>` 無新增 error；`npm run build` 通過 |

---

## 8. 未決策／風險（請 team-lead 與站主拍板）

1. **第二級管理員也會看到並可用批量**：現行矩陣 `review=full`、`commerce=full`（`migration-admin-levels.sql` L157/L162），批量守衛與單筆一致。若站主要求「只有第一級可批量」→ 需批量 route 加 `is_super_admin()` 檢查且 UI 無法只憑 `access` 分辨級別（要另傳 `isSuperAdmin` 或新 access 欄位），屬範圍變更；本規格未納入。
2. **兌換頁面 gate（review）與寫入 gate（commerce）不同**：現時兩者對一／二級皆 full，無實際症狀；若未來把 commerce 降為 read，會出現「頁面看得到、單筆按鈕仍在但 403」（既有）＋「批量 UI 不出現（本規格 fail-closed）」。是否順手修單筆按鈕 gate，屬另一項決定。
3. **ISSUE-70 只喺 route 層**：DB `review_checkin` 無日期檢查（admin 直接 call RPC 可繞過）；本規格批量沿用同一 route 規則（逐筆 `SESSION_NOT_HELD`），未改 DB。若要在 DB 強制，需新 migration 覆寫 `review_checkin`（會影響單筆；不在本輪）。
4. **跑步批量確認彈窗的分數只精確到「里程分」**：運動打卡獎（`checkin_bonus`，預設 20）與月度獎實際金額（`monthly_points_bonus`，預設 1000）沒有出現在 `public_point_rules()`；`getPointRules().monthlyBonus` 係 `monthly_bonus`（預設 200），與 RPC 讀的 `monthly_points_bonus` 可能不同值。故彈窗只列里程分估算，其餘寫「依積分規則、實際以送出後為準」；月度提示用 `rules` 值並加免責句。若要精確顯示，需擴充 `public_point_rules`（DB 改動，不在本輪）。
5. **跑步／簽到單筆「已審核過」legacy 500**：為守「單筆狀態碼零變化」，重構後單筆仍 500（批量逐筆則 200＋`ALREADY_REVIEWED`）。若站主想順手把單筆改成 409，屬另一項決定（會改單筆契約）。
6. **兌換 audit 批次語意**：RPC 內建每筆 audit 無批次前綴（不可改），本規格額外寫 1 筆批次摘要（同 module/action）。若站主不接受同規則 2 種 audit，可刪批次摘要一句（一行 code）；另 `review-checkin` 模組未列入 `audit-log/page.tsx` MODULE_LABELS（既有，頁面顯示英文 `review-checkin`），要加只係一行（本輪未列為必改）。
7. **HYROX 兩頁保留內聯實作**：短期兩套近似 UI 並存（外觀一致、程式不共用）；如要收斂，另案遷移到 `BulkReviewBar`/`BulkResultDialog`/`useBulkSelection` 並做完整 HYROX 批量回歸（高風險、不建議同輪）。
8. **名單載入上限**：跑步 `getSubmissionsByStatus("pending", 100)`、簽到 `getPendingCheckins()` 200、兌換 `loadRedemptions` 100；超量只有前 N 筆且無「仲有更多」提示（既有）。批量上限 50／次不變；如需 truncated 提示屬新需求。
9. **唔做 `member-requests`**（站主本次明確只擴三個分頁）；其取消申請／成績修改仍有單筆操作。
