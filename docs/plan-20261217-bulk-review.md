# 待審核中心「批量審核」規格書（HYROX 付款／完賽成績）

- **日期**：2026-12-17
- **專案目錄**：`C:\Users\nokia\OneDrive\Desktop\mswsupabase`（Next.js 16 App Router + React 19 + Tailwind 4 + Supabase）
- **基準 commit**：`b2074ca`（main）
- **文件狀態**：**定稿規格，尚未實作**。前後端可只看本文件照抄；本文所有現況行號以 `b2074ca` 為準。
- **本輪紅線**：不改資料庫結構、不寫 migration、不改既有單筆 API 對外行為、不動其他分頁（跑步／簽到／兌換／會員申請）。

---

## 1. 範圍與非目標

### 1.1 範圍（只做這兩個分頁）

| 分頁 | URL | Client 元件 | 單筆 API（現有） | 批量 API（新增） |
| :--- | :--- | :--- | :--- | :--- |
| HYROX 付款 | `/admin/review?tab=hyrox` | `src/app/admin/hyrox/PaymentReview.tsx` | `POST /api/admin/hyrox/review` | `POST /api/admin/hyrox/review/bulk` |
| 完賽成績 | `/admin/review?tab=hyrox-results` | `src/components/hyrox/ResultsReview.tsx` | `POST /api/admin/hyrox/results/review` | `POST /api/admin/hyrox/results/review/bulk` |

功能點：勾選（僅 `review` 模組 `full` 才渲染）、全選、sticky 操作列、批量二次確認彈窗（付款／成績各一套摘要）、批量拒絕（共用原因）、逐筆結果回報、看圖 lightbox 左右鍵切換、完成後刷新名單。

### 1.2 非目標

- 不做跑步 `/admin/review?tab=runs`、簽到、兌換、會員申請分頁的批量。
- 不做任何 DB migration／欄位／RPC 改動（預期零 DB 結構變動）。
- 不改 `/admin/hyrox`（`HyroxAdmin.tsx:437`）與 `/admin/hyrox-divisions`（`hyrox-divisions/page.tsx:73`）兩個舊入口的行為：它們不傳新 prop，批量 UI 不會出現。
- 不改單筆審核的狀態機、發分邏輯、錯誤碼、文案（只做「抽 helper」重構，對外零變化；唯一刻意收緊見 §3.4）。
- 不改單筆按鈕在 `read` 權限下的顯示策略（現況本來就沒 gate，屬既有問題，不擴大範圍）。

---

## 2. 現況事實（已逐檔讀過）

### 2.1 待審核中心伺服器殼

- `src/app/admin/review/page.tsx`（152 行）
  - L49–58 `AdminReviewPage`：`getAdminAccess()` → `canView(access, "review")` 為 false 直接回 `<AdminDeniedCard />`（連待辦數都不查）。
  - L99–135 `SectionTabNav`：六個分頁，`hyrox` 與 `hyrox-results` 的 `count` 來自 `getAdminTodoCounts()`。
  - L137–149：條件渲染 6 個 tab。**page.tsx 目前沒有把 `access` 往下傳**。
- `src/app/admin/review/tabs/hyrox.tsx`（57 行，Server Component）
  - L22–33 未設 Supabase → 降級卡。
  - L35 `const events = await getHyroxEvents({ includeArchived: true });`
  - L44 `<PaymentReview events={events} />` —— **只傳 events，沒有權限、沒有積分設定**。
- `src/app/admin/review/tabs/hyrox-results.tsx`（48 行，Server Component）
  - L23–24 `const access = await getAdminAccess(); const canExport = access.review === "full";`
  - L26–37 未設 Supabase → 降級卡。
  - L45 `<ResultsReview canExport={canExport} />`。
- 其他呼叫點（不傳新 prop → 批量 UI 不出現）：`src/app/admin/hyrox/HyroxAdmin.tsx:437 <PaymentReview events={events} />`；`src/app/admin/hyrox-divisions/page.tsx:73 <ResultsReview initialStatus="approved" canExport={canExport} />`。

### 2.2 PaymentReview.tsx（1,221 行，"use client"）

- 端點：L423–425 `getHyrox<RegistrationListPayload>("/api/admin/hyrox/registrations?event_id=…")`；L486 `postHyrox("/api/admin/hyrox/review", { registration_id, decision, ...(note ? { note } : {}) })`（**用 POST**，不是 PATCH）。
- Props：`export function PaymentReview({ events }: { events: HyroxEvent[] })`（L357）。
- 關鍵狀態：
  - L363 `eventId`（預設第一場已上架）；L365 `rows`（`RowWithAttendance[]` = `HyroxAdminRegistrationRow & { attended_at: string | null }`，型別 L55–58）。
  - L366–368 `loading / slow / error`；L383–385 `notice / actionError / busyId`。
  - L387–389 `lightbox: { url: string; label: string } | null`（**只有單張，無上一張／下一張**）。
  - L390–394 `rejectTarget / rejectNote / rejectError / rejectPending`（單筆拒絕）。
- 關鍵函式：
  - L408–458 `fetchRows(id)`（`useCallback`，`seqRef` 守衛；成功 `setRows(res.registrations ?? [])`）。
  - L475–527 `review(row, decision, note?)`：`postHyrox` → 失敗 `setActionError(res.error)` 回 false；成功就地改該列 `payment_status`（rejected 時另寫 `admin_note: note`）、組 `notice`（`award.points` 有值 → 「並發放 N 積分」）、`router.refresh()`（L525）。回傳 boolean。
  - L529–544 `confirmReject()`：trim 後少於 2 字 → `rejectError`；呼叫 `review(rejectTarget, "rejected", note)`。
- 名單欄位（由 `GET /api/admin/hyrox/registrations` 回傳，`src/app/api/admin/hyrox/registrations/route.ts` L304–325、L369–375）：`registration_id, display_name, full_name, gender, phone, id_last4, instagram, group_pref, weekly_freq, longest_run, selected_tier_id, selected_tier_label, custom_answers, payment_status, payment_amount_cents, admin_note, created_at, proof_url, attended_at`。另回 `event{id,title,registration_config}`、`tier_summary[]`（`{tier_id,label,price_cents,enabled,registrations_count,confirmed_count}`）、`truncated`。
  - `proof_url`：後端對 `payment_proof_path` 簽 1 小時 signed URL（私有桶 `run-screenshots`）；無截圖為 `null`；簽名失敗也回 `null`。
  - 應付金額：`resolveRowTier(row, tierStats)`（L275–296）回 `{ label, amountCents } | null`；`amountCents` 單位為**分（cents）**，顯示用 `mopText()`（L238）。無方案時退回卡片上的「自填金額」`payment_amount_cents`（L1090–1095）。
- 分區（derived，L579–590）：`pendingRows`（`payment_status === "pending_review"`）、`rejectedRows`、`confirmedRows`（依 `created_at` 新→舊）。
- 卡片：`ReviewCard`（L951–1210）。佈局 L1007–1008 `article.card-dark > div.flex.flex-col.gap-4.sm:flex-row`；L1009–1047 左側縮圖（`button` L1011–1039 `onClick={() => onZoom({ url: row.proof_url!, label: `${name} 的轉帳證明` })}`，載入骨架 `imgLoaded`、失敗退回 `imgFailed`）；L1049 起右側資料。
- 行動按鈕：L1130–1154「確認收款」（`btn-vital`）與「拒絕」（`btn-ghost text-red-300`），`showPaymentActions=false` 時不渲染（已確認分區用）。
- 既有 modal：L857–889 lightbox（`AdminModal`，無左右鍵）；L892–945 單筆拒絕（textarea `maxLength={500}`、少於 2 字錯誤文案 L533）。
- 其他：L621–684 場次下拉＋重新整理＋匯出 CSV；L762–789 待審分區；L792–825 已確認（`<details>` 收起）；L827–854 已拒絕分區。L616–619 `AdminError` / `AdminNotice`。

### 2.3 ResultsReview.tsx（1,938 行，"use client"）

- Props：`export function ResultsReview({ canExport = false, initialStatus = "pending" })`（L248–254）。
- 端點：L211–214 `fetch("/api/admin/hyrox/results?status=${status}")`；L757–760 `postHyrox("/api/admin/hyrox/results/review", { id, action: "approve" })`；L781–784 reject；L415 PATCH 編輯；L617/L692 PATCH 分段；L813 DELETE 刪除。
- 列型別：`AdminResultRow`（L93–125）：`id, display_name, is_test?, division_code, division_label, race_name, race_date, finish_seconds, finish_label, team_name, teammates[], note, status("pending"|"approved"|"rejected"), admin_note, created_at, proof_url, split_proof_url?, station_splits?, run_splits?, avg_run_seconds?, age_group?, athlete_name?, extra_metrics?`。
- 狀態：L257 `status: StatusFilter`（分頁 `pending/approved/rejected`）；L258–265 `rows/loading/slow/error/notice/actionError/busyId`；L267 `lightbox: { url, label } | null`（**同樣只有單張**）；L268–271 `rejectTarget/rejectNote/rejectError/rejectPending`；另 L276–299 刪除／編輯 modal 狀態。
- 關鍵函式：
  - L207–240 `fetchList(status)`（非 JSON → `BAD_RESPONSE`；網路 → `NETWORK`）。
  - L724–738 `fetchRows(s)`（seq 守衛，成功 `setRows(res.results ?? [])`）。
  - L754–770 `approve(row)`：`postHyrox` → 失敗 `setActionError(res.error)`；成功 `setNotice("已確認。")`、`setRows(prev => prev.filter(r => r.id !== row.id))`、`router.refresh()`。
  - L772–797 `confirmReject()`：trim 少於 2 字 → `rejectError`（L776）；成功 `setNotice("已拒絕。")`、移除該列、`router.refresh()`。
- 截圖：`ProofThumb`（L153–204）`onOpen({ url, label })`；主圖 `row.proof_url`（L986–992）、第二圖 `row.split_proof_url`（L995–1004，有才渲染）。
- 版面：L866–916 狀態 chips＋重新整理＋匯出 CSV（L906–914，`canExport` 才渲染）；L924–965 載入／錯誤／空狀態；L968–1543 名單 `<ul>`；每列 `<li className="card-dark min-h-[72px] p-4">`，內層 L984 `div.flex.flex-col.gap-4.md:flex-row`；L1488–1537 動作欄（`pending` 才顯示「核可」L1491–1503 `btn-cobalt`／「拒絕」L1504–1515，另有編輯、刪除）。
- 既有 modal：L1817–1845 lightbox（無左右鍵）；L1882–1935 單筆拒絕（textarea `maxLength={200}` L1929；後端上限 500）；L1546–1814 編輯；L1849–1880 刪除確認。
- 已內建「相近」標記：`isNear`（L139–145），`近` 只在 `i > 0`（L971）。

### 2.4 單筆 API 實際契約（逐行核對）

#### A. `src/app/api/admin/hyrox/review/route.ts`（212 行）

- **守衛**：L80 `authorizeModule("review", { write: true })`（未設 Supabase 400 `SUPABASE_NOT_CONFIGURED`／未登入 401 `UNAUTHENTICATED`／非 admin 403 `FORBIDDEN`／`review`=`none` 或 `read` 時寫入 → 403 `FORBIDDEN`）。
- **方法**：唯一實作 **`POST`**（L78）。L207–212：`GET` 回 `jsonMethodNotAllowed()`（405 `VALIDATION`「不支援此方法。」），`PUT`/`PATCH`/`DELETE` 全部別名到 `GET`。⚠️ 檔案頂註解與本次任務書寫「PATCH」是錯的；實際與前端 `postHyrox` 都是 `POST`。
- **請求**：`{ registration_id: string(uuid), decision: "confirmed"|"rejected", note?: string }`
- **請求層錯誤**：
  - `readJson` 失敗 → `jsonBadJson()`：400 `VALIDATION`「資料格式錯誤。」
  - `registration_id` 空 → 400 `VALIDATION` `fields.registration_id`「缺少報名編號。」；非 uuid → `fields.registration_id`「編號格式錯誤。」
  - `decision` 非兩值 → 400 `VALIDATION` `fields.decision`「審核結果只能是 confirmed 或 rejected。」
  - `note` 非字串 → `fields.note`「備註格式錯誤。」；trim 後 `Array.from(trimmed).length > 500` → `fields.note`「備註最多 500 個字。」；空字串 → `null`。（**單筆不強制 reject 必填 note**，必填只在 UI。）
  - 查 `event_registrations … event:events(id, series)`：讀取錯誤 → 500 `INTERNAL`；查無 → 404 `NOT_FOUND`「找不到這筆報名。」；`event` 為空或 `series !== "hyrox"` → 404 `NOT_FOUND`「找不到這筆報名。」。
- **RPC**：`supabase.rpc("review_event_payment", { p_registration_id, p_decision, p_note })`（migration `supabase/migration-paid-events-1.sql` L377–464）。RPC 回 `{ok:false, code}` 的對映表 `RPC_OUTCOME`（L56–73）：
  - `NOT_FOUND` → 404 `NOT_FOUND`「找不到這筆報名。」
  - `ALREADY_REVIEWED` → 409 `ALREADY_REVIEWED`「這筆報名已經審核過，請重新整理後再試。」，payload 附 `payment_status`（RPC 回傳現值，非 `pending_review` 一律走此分支，含 `confirmed`/`not_required`/`rejected`）。
  - `INVALID_DECISION` → 400 `INVALID_DECISION`「審核結果只能是通過或退回。」
  - `INVALID_ARGUMENT` → 400 `VALIDATION`「資料格式錯誤。」
  - `NOT_ADMIN` → 403 `FORBIDDEN`「權限不足。」
  - 未知 code → 500 `INTERNAL`（server log `unexpected`）；RPC transport error → 500 `INTERNAL`。
- **成功 200**：`{ ok:true, registration:{ id, payment_status: row.payment_status ?? decision }, award: row.award ?? null }`。RPC 成功形狀：confirmed → `award = { ok:true, points:N }` 或 `{ ok:true, skipped:true, reason:"ZERO_POINTS"|"ALREADY_AWARDED" }`；rejected → `award = { ok:true, skipped:true, reason:"REJECTED" }`。
- **稽核**：成功後查 `profiles(display_name, full_name)`＋`events(title, event_date)` 組 `auditLabel`（`會員名（場次名）`，查不到退回 UUID），`writeAuditLog(supabase, actorId, "hyrox", decision, decision==="confirmed" ? `HYROX 報名付款審核通過：${auditLabel}` : `HYROX 報名付款審核退回：${auditLabel}`)`（L180–188）。best-effort，不拋出（`src/lib/audit.ts` L28–63 會把 module 截 40／action 截 20／summary 截 500 字元）。
- **revalidate**：L191–194 `revalidatePath("/hyrox")`、`revalidatePath("/dashboard")`、`revalidatePath("/admin/hyrox")`、`revalidateTag(HYROX_EVENTS_TAG, { expire: 60 })`。
- 外層 catch → 500 `INTERNAL`。

#### B. `src/app/api/admin/hyrox/results/review/route.ts`（186 行）

- **守衛**：L56 `authorizeModule("review", { write: true })`。方法：唯一 `POST`（L52）；L45–50 GET/PUT/PATCH/DELETE → 405。
- **請求**：`{ id: string(uuid), action: "approve"|"reject", admin_note?: string }`
- **請求層錯誤**：
  - `readJson` null → L61 `jsonValidation({}, "資料格式錯誤。")` → 400 `VALIDATION`「資料格式錯誤。」（無 fields）。
  - `id` 空 → 400 `VALIDATION`「缺少提交編號。」；非 uuid → `fields.id`「編號格式錯誤。」
  - `action` 非兩值 → `fields.action`「action 只接受 approve／reject。」
  - `admin_note`：非字串視為 `""`；**先 `.slice(0, 500)` 再驗**（L76）；`action==="reject"` 且長度 `< 2` → 400 `VALIDATION` `fields.admin_note`「請填寫拒絕原因（至少 2 個字）。」。⚠️ 超過 500 字是**靜默截斷**而非報錯；長度用 UTF-16 `.length`。
- **讀取**：`hyrox_results` select 含 `profile(display_name)`、`division(label)`。`isSchemaMissing`（L175–182，code `42P01`/`PGRST205` 或 message 含 does not exist/schema cache + hyrox_(results|divisions)）→ 400 `SCHEMA_OUTDATED`「完賽排行榜尚未開放，請稍後再試。」；其他錯誤 → 500 `INTERNAL`；查無 → 404 `NOT_FOUND`「找不到這筆提交。」；`status !== "pending"` → 409 `CONFLICT`「這筆提交已經審核過了。」
- **更新**：L116–125 `update({ status: nextStatus, admin_note: adminNote || null, reviewed_by: actorId, reviewed_at: ISO }).eq("id", id).eq("status", "pending")`。⚠️ 沒加 `.select()` 也沒有檢查受影響列數，「樂觀鎖」註解與實作不符（見 §3.4 處理）。錯誤：schema → 400 `SCHEMA_OUTDATED`；其他 → 500 `INTERNAL`。
- **稽核**：L137–146，module `hyrox_results`，action = `approve`|`reject`：
  - approve：`核可 ${displayName} ${divisionLabel} ${finishLabel}（${race_name}）`
  - reject：`拒絕 ${displayName} ${divisionLabel} ${finishLabel}（${race_name}）` + （`adminNote` 非空時）`，原因「${adminNote.slice(0,60)}」`。
  - `formatFinish` L166–173 → `HH:MM:SS`。
- **成功 200**：`{ ok:true, message: action==="approve" ? "已確認。" : "已拒絕。" }`。
- **revalidate**：L149–153 `revalidateTag(HYROX_RESULTS_TAG, { expire: 0 })`、`revalidatePath("/hyrox/results")`、`revalidatePath("/admin/hyrox-divisions")`、`revalidatePath("/dashboard")`、`revalidatePath("/admin/review")`。

#### C. 權限事實（重要，與任務書假設不同）

- `supabase/migration-admin-levels.sql` L119–163 `admin_module_access`：**第一級全 `full`；第二級 `review = 'full'`**（第二級的 `members/rewards = read`、`analytics/content/theme/audit = none`，其餘白名單全 `full`）。`admin_level IS NULL` 的 admin → `none`。
- `src/lib/admin-guard.ts` L171–183 `authorizeModule("review", { write: true })` 只在 `access === "none"` 或（`read` 且 `write:true`）時回 403。**因此第二級管理員在現行 DB 下會通過 `review` 守衛**，單筆兩支 route 亦然。
- 結論：UI gate 用 `access.review === "full"`（與 `hyrox-results.tsx` 現有 `canExport` 同口徑），API gate 用 `authorizeModule("review", { write: true })`，兩者與現有單筆一致。**「二級管理員打批量 API 必須 403」在現行 schema 下不成立**；403 驗收改用「`role=admin` 且 `admin_level IS NULL`」或非 admin 帳號（見 §7）。若站主真要「僅第一級可批量」，需另加 `is_super_admin()` 判斷，屬範圍變更，本規格不納入。

### 2.5 專案慣例（可直接沿用）

- `src/app/api/admin/errors/route.ts` PATCH（L146–211）：`readJson` → `Array.isArray(body.ids)` → 逐個驗 → `Array.from(new Set(ids))` 去重 → 空或超上限 `jsonValidation({ ids }, "…")` → 批次更新 → `writeAuditLog` 摘要含筆數 → `jsonOk({ updated })`；`MAX_PATCH_IDS = 200`。
- `src/app/admin/errors/ErrorsClient.tsx`：`canWrite` prop（L74）；`selected: Set<number>`（L82）；`allVisibleSelected`（L149–151）；`toggleOne` / `toggleAllVisible`（L153–172）；checkbox `className="h-4 w-4 accent-[var(--color-vital)]"`、`aria-label="全選未處理"` / `` `選取錯誤 #${row.id}` ``（L301–326、L371–376、L393–400）；無權限時不渲染 checkbox 並顯示文字（L251）。
- `src/lib/api.ts`：`jsonOk`（L44）、`jsonErr`（L49）、`jsonValidation(fields?, error="請檢查表單內容。")`（L80）、`jsonBadJson`（L77）、`jsonMethodNotAllowed`（L86）、`jsonConflict`（L93）、`jsonInternal`（L106）、`isUuid`（L137，`UUID_RE` L133–134 大小寫皆收）、`readJson`（L177，非物件／陣列回 null）、`ApiErrorCode` L13–24。
- `src/components/admin/ui.tsx`：`AdminModal`（L23–99，`role="dialog"`、`aria-modal`、`useOverlay`、`z-[80]`、`dismissible=false` 只能按 footer、footer sticky）；`AdminError`（L101）；`AdminNotice`（L130）；`Field`（L160）；**`ConfirmDialog`（L221–303）**：props `{ title, description: ReactNode, confirmLabel, tone?: "danger"|"warn", requireCheck?, pending?, error?, onCancel, onConfirm }`，取消鍵有 `data-autofocus`，pending 時顯示「處理中…」、確認鍵 disabled，`error` 用 `AdminError` 顯示。
- `src/app/admin/members/useOverlay.ts`（93 行）：Esc 關閉（`stopPropagation`）、Tab 焦點鎖、鎖背景滾動、還原焦點。**不攔截方向鍵** → lightbox 可安全加 `ArrowLeft/ArrowRight`。
- `src/components/hyrox/api.ts`：`postHyrox<T>(url, body)`（L86–91）永不 reject，回 `{ ok:true, ...T } | { ok:false, code, error, fields? }`；網路失敗 `code:"NETWORK"`、非 JSON 404 → `code:"BAD_RESPONSE"`。
- `src/components/hyrox/PaymentBadge.tsx` + `shared.ts` 的 `PAYMENT_META`：狀態顯示文案來源（`not_required/pending_review/confirmed/rejected`）。
- `src/lib/queries.ts`：`HYROX_EVENTS_TAG = "hyrox-events"`（L1125）、`HYROX_RESULTS_TAG = "hyrox-results"`（L2918）、`getPointRules()`（L720–760，回 `{ …, paidEventBonus: number }`，預設 30，快取 60 秒）。
- 專案 lint 勿跑全 repo `eslint .`；只 lint 指定檔：`.\node_modules\.bin\eslint.cmd <files>`；型別 `.\node_modules\.bin\tsc.cmd --noEmit`。

---

## 3. API 契約（定稿）

### 3.1 權限與通用規則（兩支批量端點相同）

- 守衛：`const auth = await authorizeModule("review", { write: true }); if (!auth.ok) return auth.res;`
  - 400 `SUPABASE_NOT_CONFIGURED`「尚未連接 Supabase。」／401 `UNAUTHENTICATED`「登入逾期，請重新登入。」／403 `FORBIDDEN`「權限不足。」（見 §2.4C：第二級管理員 `review=full` 會放行，與單筆一致）。
- 只實作 `POST`；`GET/PUT/PATCH/DELETE` 全部 `jsonMethodNotAllowed()`（405，`{ ok:false, error:"不支援此方法。", code:"VALIDATION" }`）。
- 一律 JSON、永不 HTML（`withJson` 非必需，用 `try/catch` 包整體）。
- **逐筆處理為序列（`for … of await`）**，每筆獨立、獨立 commit、**不 rollback 已成功的筆**；單筆失敗繼續下一筆。
- **重複 id**：先去重（保留首次出現順序）；回應 `results` 只對去重後 id、同順序。

### 3.2 `POST /api/admin/hyrox/review/bulk`（HYROX 付款批量）

**檔案**：`src/app/api/admin/hyrox/review/bulk/route.ts`（新增）

**請求 JSON**

```json
{ "ids": ["<uuid>", "..."], "decision": "confirmed" | "rejected", "note": "選填／rejected 必填" }
```

**請求層驗證（順序固定；任何一項失敗 → 4xx，不執行任何一筆）**

| 順序 | 條件 | HTTP | code | body |
| :--- | :--- | :---: | :--- | :--- |
| 1 | 守衛失敗 | 400/401/403 | 見 §3.1 | `jsonErr` 信封 |
| 2 | `readJson` 回 null（非 JSON／陣列／parse 錯） | 400 | `VALIDATION` | `jsonBadJson()`：`error:"資料格式錯誤。"` |
| 3 | `body.ids` 非陣列 | 400 | `VALIDATION` | `jsonValidation({ ids: "請提供要審核的項目。" })` |
| 4 | `ids` 原始長度 > 500 | 400 | `VALIDATION` | `jsonValidation({ ids: "一次最多審核 50 筆。" })` |
| 5 | 任一元素不是字串、或 trim 後非 uuid（`isUuid`） | 400 | `VALIDATION` | `jsonValidation({ ids: "編號格式錯誤。" })` |
| 6 | 去重後長度 = 0 | 400 | `VALIDATION` | `jsonValidation({ ids: "請選擇要審核的項目。" })` |
| 7 | 去重後長度 > 50 | 400 | `VALIDATION` | `jsonValidation({ ids: "一次最多審核 50 筆。" })` |
| 8 | `decision`（trim）非 `confirmed`/`rejected` | 400 | `VALIDATION` | `jsonValidation({ decision: "審核結果只能是 confirmed 或 rejected。" })` |
| 9 | `note` 存在且非 null 且非字串 | 400 | `VALIDATION` | `jsonValidation({ note: "備註格式錯誤。" })` |
| 10 | `note` trim 後 `Array.from(note).length > 500` | 400 | `VALIDATION` | `jsonValidation({ note: "備註最多 500 個字。" })` |
| 11 | `decision === "rejected"` 且（trim 後為空 或 `Array.from(note).length < 2`） | 400 | `VALIDATION` | `jsonValidation({ note: "請填寫拒絕原因（至少 2 個字）。" })` |

- `decision === "confirmed"` 時 `note` 可省略或 null → 傳給 helper `note: null`；若給空字串同樣正規化為 `null`。不靜默截斷超長 note。
- 驗證通過後 `ids = 去重後陣列`、`note = trimmed === "" ? null : trimmed`。

**逐筆處理**：對每個 `id` 呼叫 `reviewHyroxPaymentOne(supabase, actorId, { registrationId: id, decision, note }, { batch: true })`（§3.4）。

**回應 200（即使全部失敗也是 200，逐筆見 `results`）**

```json
{
  "ok": true,
  "results": [
    { "id": "<uuid>", "ok": true, "status": "confirmed", "award": { "ok": true, "points": 30 } },
    { "id": "<uuid>", "ok": true, "status": "rejected", "award": { "ok": true, "skipped": true, "reason": "REJECTED" } },
    { "id": "<uuid>", "ok": false, "code": "ALREADY_REVIEWED", "message": "這筆報名已經審核過，請重新整理後再試。", "status": "confirmed" },
    { "id": "<uuid>", "ok": false, "code": "NOT_FOUND", "message": "找不到這筆報名。" },
    { "id": "<uuid>", "ok": false, "code": "INTERNAL", "message": "伺服器錯誤，請稍後再試。" }
  ],
  "summary": {
    "total": 5,
    "succeeded": 2,
    "already_reviewed": 1,
    "failed": 2,
    "points_awarded": 30
  }
}
```

- `results[i]` 欄位：
  - `id: string`（必填）
  - `ok: boolean`（必填）
  - 成功：`status: "confirmed"|"rejected"`；`award: Record<string, unknown> | null`（RPC `row.award ?? null`）；無 `code`/`message`。
  - 失敗：`code`（下表）＋`message`（可直接顯示繁中句）；`ALREADY_REVIEWED` 若 RPC 回 `payment_status` 則附 `status`（現值）。
- 逐筆錯誤碼對映（**完全沿用單筆 `RPC_OUTCOME`，文案逐字相同**）：

| 來源 | 逐筆 `code` | 逐筆 `message` | 備註 |
| :--- | :--- | :--- | :--- |
| 該 id 非 HYROX 報名或查無此列 | `NOT_FOUND` | 找不到這筆報名。 | 讀 `event_registrations` 時 `event.series !== "hyrox"` 亦同 |
| RPC `ALREADY_REVIEWED` | `ALREADY_REVIEWED` | 這筆報名已經審核過，請重新整理再試。 | 附 `status`=RPC `payment_status`（現行 `pending_review` 以外全部走此，含 `rejected`） |
| RPC `INVALID_DECISION` | `INVALID_DECISION` | 審核結果只能是通過或退回。 | 正常不會發生 |
| RPC `INVALID_ARGUMENT` | `VALIDATION` | 資料格式錯誤。 | 正常不會發生 |
| RPC `NOT_ADMIN` | `FORBIDDEN` | 權限不足。 | 正常不會發生 |
| RPC 回未知 code／RPC transport error／讀取 DB error | `INTERNAL` | 伺服器錯誤，請稍後再試。 | 同時 `console.error("[review-payment] …", cause)`；不中斷批次 |

- `summary` 計算：`total = results.length`；`succeeded = results.filter(r => r.ok).length`；`already_reviewed = results.filter(r => !r.ok && r.code === "ALREADY_REVIEWED").length`；`failed = total - succeeded - already_reviewed`；`points_awarded = Σ (r.ok && typeof r.award?.points === "number" && r.award.points > 0 ? r.award.points : 0)`。
- **revalidate**：僅當 `summary.succeeded > 0`，在迴圈結束後呼叫一次（與單筆完全相同）：
  `revalidatePath("/hyrox")`、`revalidatePath("/dashboard")`、`revalidatePath("/admin/hyrox")`、`revalidateTag(HYROX_EVENTS_TAG, { expire: 60 })`。
- **audit**：每個 `ok:true` 項目各寫一筆（helper 內），失敗與 `ALREADY_REVIEWED` 不寫：
  - module `hyrox`，action = `confirmed` / `rejected`
  - confirmed：`批次 HYROX 報名付款審核通過：${auditLabel}`
  - rejected：`批次 HYROX 報名付款審核退回：${auditLabel}`
  - `auditLabel` 與單筆同一套（`會員姓名（場次名稱）`，查詢失敗退回 UUID）。
- 外層未預期例外 → 500 `INTERNAL`「伺服器錯誤，請稍後再試。」。

### 3.3 `POST /api/admin/hyrox/results/review/bulk`（完賽成績批量）

**檔案**：`src/app/api/admin/hyrox/results/review/bulk/route.ts`（新增）

**請求 JSON**（欄位名沿用成績單筆契約 `action`／`admin_note`）

```json
{ "ids": ["<uuid>"], "action": "approve" | "reject", "admin_note": "選填／reject 必填" }
```

**請求層驗證（順序固定）**

| 順序 | 條件 | HTTP | code | body |
| :--- | :--- | :---: | :--- | :--- |
| 1 | 守衛失敗 | 400/401/403 | 見 §3.1 | — |
| 2 | `readJson` null | 400 | `VALIDATION` | `jsonValidation({}, "資料格式錯誤。")`（與成績單筆一致） |
| 3–7 | `ids` 規則同 §3.2 第 3–7 項 | 400 | `VALIDATION` | 同 §3.2 |
| 8 | `action`（trim）非 `approve`/`reject` | 400 | `VALIDATION` | `jsonValidation({ action: "action 只接受 approve／reject。" })` |
| 9 | `admin_note` 存在且非 null 且非字串 | 400 | `VALIDATION` | `jsonValidation({ admin_note: "拒絕原因格式錯誤。" })` |
| 10 | `admin_note` trim 後 `Array.from(...).length > 500` | 400 | `VALIDATION` | `jsonValidation({ admin_note: "拒絕原因最多 500 個字。" })` |
| 11 | `action === "reject"` 且 trim 後 `Array.from(...).length < 2` | 400 | `VALIDATION` | `jsonValidation({ admin_note: "請填寫拒絕原因（至少 2 個字）。" })` |

- 長度一律用 `Array.from(str).length`（字元數，非 UTF-16 code unit）；**不靜默截斷**（與單筆 `.slice(0,500)` 不同，單筆維持原樣）。`admin_note` 空字串正規化為 `null`。`approve` 允許帶 `admin_note`（≤500，與單筆允許選填一致；UI 不送）。

**逐筆處理**：對每個 `id` 呼叫 `reviewHyroxResultOne(supabase, actorId, { id, action, adminNote }, { batch: true })`（§3.4）。

- 若 helper 回 `SCHEMA_OUTDATED`（表／欄未建）→ **立即中止迴圈**，整支端點回 400 `SCHEMA_OUTDATED`「完賽排行榜尚未開放，請稍後再試。」（`jsonErr(..., "SCHEMA_OUTDATED", 400)`，與單筆一致）；此前已成功的筆不 rollback，但不做 revalidate。
- 其他逐筆失敗一律回 200 逐筆結果，繼續下一筆。

**逐筆錯誤碼對映**

| 來源 | 逐筆 `code` | 逐筆 `message` | 備註 |
| :--- | :--- | :--- | :--- |
| 查無此列 | `NOT_FOUND` | 找不到這筆提交。 | 與單筆同文案 |
| 讀取時 `status !== "pending"` | `ALREADY_REVIEWED` | 這筆提交已經審核過了。 | 附 `status` = 現值 |
| update 影響 0 列（併發被搶先） | `ALREADY_REVIEWED` | 這筆提交已經審核過了。 | 附 `status` 不明時省略 |
| 讀／寫 DB 非 schema 錯誤 | `INTERNAL` | 伺服器錯誤，請稍後再試。 | `console.error`；不中斷批次 |
| schema 缺失（`isSchemaMissing`） | `SCHEMA_OUTDATED` | 完賽排行榜尚未開放，請稍後再試。 | **請求層中止**（見上） |

**回應 200**

```json
{
  "ok": true,
  "results": [
    { "id": "<uuid>", "ok": true, "status": "approved" },
    { "id": "<uuid>", "ok": false, "code": "ALREADY_REVIEWED", "message": "這筆提交已經審核過了。", "status": "rejected" }
  ],
  "summary": { "total": 2, "succeeded": 1, "already_reviewed": 1, "failed": 0 }
}
```

- 成功項目：`{ id, ok:true, status:"approved"|"rejected" }`（**無積分**，v1 完賽成績不加分；無 `award`）。
- `summary`：`total`、`succeeded`、`already_reviewed`、`failed = total - succeeded - already_reviewed`（無 `points_awarded`）。
- **revalidate**：`summary.succeeded > 0` 時於迴圈後呼叫一次（與單筆完全相同）：
  `revalidateTag(HYROX_RESULTS_TAG, { expire: 0 })`、`revalidatePath("/hyrox/results")`、`revalidatePath("/admin/hyrox-divisions")`、`revalidatePath("/dashboard")`、`revalidatePath("/admin/review")`。
- **audit**：每個 `ok:true` 項目寫一筆（helper 內），module `hyrox_results`，action = `approve` / `reject`：
  - approve：`批次核可 ${displayName} ${divisionLabel} ${finishLabel}（${race_name}）`
  - reject：`批次拒絕 ${displayName} ${divisionLabel} ${finishLabel}（${race_name}）` + （`adminNote` 非空時）`，原因「${adminNote.slice(0,60)}」`
  - `displayName` 缺 → `未取得`；`divisionLabel` 缺 → `division_code`；`finishLabel = formatFinish(finish_seconds)`（`HH:MM:SS`）。
- 外層未預期例外 → 500 `INTERNAL`。

### 3.4 抽出共用 helper（單筆＋批量共用，狀態機不重寫）

**新增 `src/lib/hyrox/bulk-types.ts`**（型別與常數，前後端共用、無 runtime 依賴）

```ts
export const BULK_MAX_IDS = 50;
export const BULK_RAW_IDS_MAX = 500;
export const BULK_NOTE_MIN = 2;
export const BULK_NOTE_MAX = 500;

export type BulkItemErrorCode =
  | "ALREADY_REVIEWED" | "NOT_FOUND" | "INVALID_DECISION" | "VALIDATION"
  | "FORBIDDEN" | "INTERNAL" | "SCHEMA_OUTDATED";

export type BulkItemResult = {
  id: string;
  ok: boolean;
  code?: BulkItemErrorCode;
  message?: string;
  status?: string;
  award?: Record<string, unknown> | null;
};
export type PaymentBulkSummary = {
  total: number; succeeded: number; already_reviewed: number; failed: number; points_awarded: number;
};
export type ResultsBulkSummary = {
  total: number; succeeded: number; already_reviewed: number; failed: number;
};
export type PaymentBulkResponse = { ok: true; results: BulkItemResult[]; summary: PaymentBulkSummary };
export type ResultsBulkResponse = { ok: true; results: BulkItemResult[]; summary: ResultsBulkSummary };
```

**新增 `src/lib/hyrox/review-payment.ts`**（付款單筆核心）

```ts
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PaymentStatus } from "@/lib/types";

export type PaymentDecision = "confirmed" | "rejected";

export type ReviewPaymentOneResult =
  | { ok: true; id: string; status: PaymentStatus; award: Record<string, unknown> | null; auditLabel: string }
  | {
      ok: false;
      id: string;
      code: "ALREADY_REVIEWED" | "NOT_FOUND" | "INVALID_DECISION" | "VALIDATION" | "FORBIDDEN" | "INTERNAL";
      message: string;
      status?: PaymentStatus;
      cause?: unknown; // 內部用，不回給瀏覽器
    };

/** 與單筆 route 原本的 RPC_OUTCOME 逐字相同（code/status/message），單筆 route import 後照舊 mapping */
export const PAYMENT_RPC_OUTCOME: Record<string, { code: string; status: number; message: string }>;

export async function reviewHyroxPaymentOne(
  supabase: SupabaseClient,
  actorId: string,
  input: { registrationId: string; decision: PaymentDecision; note: string | null },
  opts: { batch?: boolean } = {}
): Promise<ReviewPaymentOneResult>;
```

行為（依序）：① 讀 `event_registrations`（`id, payment_status, event:events(id, series)`）→ 錯誤回 `INTERNAL`（`cause` = error，並 `console.error("[review-payment] read", error)`）；查無或 `event?.series !== HYROX_SERIES` → `NOT_FOUND`。② 呼叫 RPC `review_event_payment`（`p_registration_id/p_decision/p_note`）→ transport error 回 `INTERNAL`（`cause`）；`row.ok !== true` 依 `PAYMENT_RPC_OUTCOME` 對映，未知 code → `console.error("[review-payment] unexpected", …)` 回 `INTERNAL`；`ALREADY_REVIEWED` 附 `status: row.payment_status`。③ 成功：取 `auditLabel`（同單筆 L153–178 的查詢與 fallback）；`writeAuditLog(supabase, actorId, "hyrox", decision, `${opts.batch ? "批次 " : ""}${decision === "confirmed" ? "HYROX 報名付款審核通過" : "HYROX 報名付款審核退回"}：${auditLabel}`)`；回 `{ ok:true, id, status: row.payment_status ?? decision, award: row.award ?? null, auditLabel }`。**不**做 revalidate、**不**做請求層驗證（留在 route）。

**新增 `src/lib/hyrox/review-result.ts`**（成績單筆核心）

```ts
export type ResultAction = "approve" | "reject";
export type ResultStatus = "pending" | "approved" | "rejected";

export type ReviewResultOneResult =
  | { ok: true; id: string; status: "approved" | "rejected"; auditLabel: string }
  | {
      ok: false;
      id: string;
      code: "ALREADY_REVIEWED" | "NOT_FOUND" | "SCHEMA_OUTDATED" | "INTERNAL";
      message: string;
      status?: ResultStatus;
      cause?: unknown;
    };

export async function reviewHyroxResultOne(
  supabase: SupabaseClient,
  actorId: string,
  input: { id: string; action: ResultAction; adminNote: string | null },
  opts: { batch?: boolean } = {}
): Promise<ReviewResultOneResult>;
```

行為：① select 同單筆 L84–89 的欄位；`isSchemaMissing` → `SCHEMA_OUTDATED`；其他 error → `INTERNAL`（`cause`，log）。② 無列 → `NOT_FOUND`。③ `status !== "pending"` → `ALREADY_REVIEWED`（附 `status`）。④ update（同單筆 L116–123，**加 `.select("id")`**）；error → schema 判斷同上；`data.length === 0` → `ALREADY_REVIEWED`。⑤ `writeAuditLog`（module `hyrox_results`；摘要 = `${opts.batch ? "批次" : ""}` + 單筆原格式，見 §3.3）；回 `{ ok:true, id, status: nextStatus, auditLabel }`。`formatFinish`、`isSchemaMissing` 從單筆 route 移入本檔並 export（單筆 route 不再重複定義）。不做 revalidate／請求層驗證。

**兩支單筆 route 改為呼叫 helper，但對外行為零變化**

- `src/app/api/admin/hyrox/review/route.ts`：守衛、`readJson`、全部請求層驗證、`try/catch` **原樣保留**；讀 `event_registrations` 的 series 檢查與 RPC 呼叫改由 helper 做；成功分支保留原 revalidate 與 `jsonOk({ registration:{ id, payment_status: res.status }, award: res.award })`；失敗分支用 `PAYMENT_RPC_OUTCOME` 以 `hyroxErr(outcome.code, outcome.status, outcome.message, { payload: res.status ? { payment_status: res.status } : undefined })` 回傳（與原 L139–148 完全等價）；`INTERNAL` → `jsonInternal("POST /api/admin/hyrox/review", res.cause)`。`RPC_OUTCOME` 常數自本檔移除（改 import）。
- `src/app/api/admin/hyrox/results/review/route.ts`：守衛、`readJson`、請求層驗證（**含 `.slice(0, ADMIN_NOTE_MAX)` 與 `< 2` 檢查，保持原樣**）保留；讀取、狀態檢查、update、audit 改由 helper 做；成功保留原 revalidate 與 `jsonOk({ message })`；失敗對映：`NOT_FOUND`→`jsonNotFound("找不到這筆提交。")`、`ALREADY_REVIEWED`→`jsonConflict("這筆提交已經審核過了。")`、`SCHEMA_OUTDATED`→`schemaOutdated()`、`INTERNAL`→`jsonInternal("POST /api/admin/hyrox/results/review", res.cause)`。`formatFinish`/`isSchemaMissing`/`schemaOutdated` 改 import 或保留呼叫 helper。
- **唯一可観測差異（刻意、需在 PR 說明）**：成績更新加 `.select("id")` 後，若在「讀取仍是 pending」與「update」之間被另一位管理員搶先審完，單筆舊碼會回 200（實際 0 列更新），新碼回 409 `CONFLICT`「這筆提交已經審核過了。」——與同檔 L110–112 既有的非 pending 分支回應完全相同，只是把原本漏掉的競態補上；正常流程（無競態）行為、狀態碼、文案、revalidate、audit 全部不變。

---

## 4. 前端 UI 規格

### 4.0 共用：`ImageLightbox`（看圖輔助）

**新增 `src/components/admin/ImageLightbox.tsx`**（"use client"）

```tsx
export type LightboxItem = { url: string; label: string; alt?: string };

export function ImageLightbox({
  items, index, onIndexChange, onClose,
}: {
  items: LightboxItem[];
  index: number;
  onIndexChange: (next: number) => void;
  onClose: () => void;
}) { /* 回傳 null 若 !items[index] */ }
```

- 外殼重用 `AdminModal`（`title={current.label}`、`onClose`、`width="max-w-3xl"`、footer）。
- 內容：`<img key={current.url} src={current.url} alt={current.alt ?? current.label} className="max-h-[70vh] w-full bg-white object-contain" />`（保留 `eslint-disable-next-line @next/next/no-img-element`）。
- Footer（由上而下／由左至右）：計數 `<span aria-live="polite" className="mr-auto self-center text-xs text-white/60">第 {index + 1} / {items.length} 張</span>` → 「上一張」按鈕（`aria-label="上一張"`，`items.length > 1` 才渲染，`onClick={() => onIndexChange((index - 1 + items.length) % items.length)}`）→ 「下一張」（`aria-label="下一張"`，同理 `(index + 1) % items.length`）→ `<a href={current.url} target="_blank" rel="noopener noreferrer">另開原圖</a>` → 「關閉」（`btn-cobalt`）。按鈕 `min-h-11`、`btn-base btn-ghost`。
- 鍵盤：`useEffect`（依賴 `[items.length, index, onIndexChange]`）在 `window` 加 `keydown`：`if (e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return;` `ArrowLeft` → `e.preventDefault(); onIndexChange((index - 1 + n) % n)`；`ArrowRight` → 同理；`items.length <= 1` 不掛 listener。Esc 仍由 `AdminModal` 內 `useOverlay` 處理（它會 `stopPropagation`，兩者不衝突）。迴圈式切換（第一張按左 → 最後一張）。
- 可及性：`AdminModal` 已提供 `role="dialog"`／`aria-modal`／焦點鎖；圖片 alt 帶會員名；計數 `aria-live="polite"`。
- 現況與要補：兩頁目前各自在元件內直接 render 一個 `AdminModal`（PaymentReview L857–889；ResultsReview L1817–1845），只能看單張、無前後切換。改為共用本元件並把 lightbox state 改成形狀 `{ items: LightboxItem[]; index: number } | null`。

**各頁 items 建構**

- 付款（PaymentReview）：`lightbox` state 改 `{ items: LightboxItem[]; index: number } | null`。新增 `openLightbox(sectionRows, registrationId, fallback)`：
  `const withProof = sectionRows.filter(r => r.proof_url);` `items = withProof.map(r => ({ url: r.proof_url!, label: `${r.full_name || r.display_name || "未填姓名"} 的轉帳證明`, alt: `${r.full_name || r.display_name || "未填姓名"} 的轉帳證明` }))`；`index = Math.max(0, withProof.findIndex(r => r.registration_id === registrationId))`。`ReviewCard` 的 `onZoom` 型別不變（`(v: {url, label}) => void`）；各分區傳入時綁定該分區陣列：待審 `onZoom={() => openLightbox(pendingRows, row.registration_id)}`、已確認、已拒絕各自。這樣「逐張掃完待審再全選」是同一序列。
- 成績（ResultsReview）：`buildItems(rows)`：對每列 push `{ url: row.proof_url, label: `${name} 的完賽證明`, alt: `${name}的完賽證明截圖` }`，若 `row.split_proof_url` 再 push `{ url: row.split_proof_url, label: `${name} 的項目時間截圖`, alt: `${name}的項目時間截圖` }`（`name = row.display_name ?? "會員"`）。`ProofThumb.onOpen` 改為 `(v) => { const items = buildItems(rows); const i = items.findIndex(it => it.url === v.url && it.label === v.label); setLightbox({ items, index: i >= 0 ? i : 0 }); }`（同一列兩張圖因 label 不同可區分；`ProofThumb` 本身不改）。

### 4.1 HYROX 付款分頁（`PaymentReview.tsx`）

**A. 權限 prop 與伺服器接線**

- `PaymentReview` 簽名改為：
  `export function PaymentReview({ events, canWrite = false, pointsPerConfirm = 0 }: { events: HyroxEvent[]; canWrite?: boolean; pointsPerConfirm?: number })`
  預設 `false`／`0`（fail closed，與 `ResultsReview` 的 `canExport` 慣例一致）；未傳的兩個舊呼叫點（`HyroxAdmin.tsx:437`）自動沒有批量 UI。
- `src/app/admin/review/tabs/hyrox.tsx`：import `getAdminAccess`（`@/app/admin/_components/adminAccess`）與 `getPointRules`（`@/lib/queries`）；在 `isSupabaseConfigured` 檢查後並行取：
  ```tsx
  const [events, access, rules] = await Promise.all([
    getHyroxEvents({ includeArchived: true }),
    getAdminAccess(),
    getPointRules(),
  ]);
  const canWrite = access.review === "full";
  <PaymentReview events={events} canWrite={canWrite} pointsPerConfirm={rules.paidEventBonus} />
  ```
- `canWrite === false`（`read`／`none`；後者其實已被 page 的 `canView` 擋掉，但元件自身仍 fail-closed）：**不渲染任何 checkbox、不渲染 sticky 操作列、不渲染任何批量 modal**；其餘（單筆按鈕、點名、匯出、lightbox、場次選擇）行為完全不變。

**B. 選取狀態（只針對當前已載入的待審列）**

```ts
const [selected, setSelected] = useState<Set<string>>(new Set());
const [bulkMode, setBulkMode] = useState<null | { kind: "confirm" } | { kind: "reject" }>(null);
const [bulkNote, setBulkNote] = useState("");
const [bulkNoteError, setBulkNoteError] = useState<string | null>(null);
const [bulkError, setBulkError] = useState<string | null>(null);
const [bulkPending, setBulkPending] = useState(false);
const [bulkHint, setBulkHint] = useState<string | null>(null);
const [bulkOutcome, setBulkOutcome] = useState<null | {
  decision: "confirmed" | "rejected";
  results: BulkItemResult[];
  summary: PaymentBulkSummary;
  labels: Record<string, string>;
}>(null);
```

- 可選集合 `selectableRows = pendingRows`（`payment_status === "pending_review"`）；已確認／已拒絕分區**永不**渲染 checkbox。
- 切場次（`eventId` 變更）→ `setSelected(new Set())`、`setBulkHint(null)`、關閉 bulk modal。
- `fetchRows` 成功後修剪：`setSelected(prev => new Set([...prev].filter(id => (res.registrations ?? []).some(r => r.registration_id === id && r.payment_status === "pending_review"))))`。
- 單列勾選：`toggleSelect(id)`；若 `!selected.has(id) && selected.size >= BULK_MAX_IDS` → `setBulkHint("一次最多審核 50 筆，請分批處理。")` 並**不加入**；否則切換並清 `bulkHint`。
- 全選：`const allSelected = selectableRows.length > 0 && selectableRows.every(r => selected.has(r.registration_id));` `const someSelected = selectableRows.some(r => selected.has(r.registration_id));` `toggleAll()`：若 `allSelected` → 從 `selected` 移除所有 `selectableRows` 的 id；否則 → 設定為 `new Set(selectableRows.slice(0, BULK_MAX_IDS).map(r => r.registration_id))`（維持畫面順序），若 `selectableRows.length > BULK_MAX_IDS` → `setBulkHint("全選已達單次上限 50 筆，其餘請分批處理。")`。checkbox 用 ref 設 `indeterminate = someSelected && !allSelected`。

**C. 勾選框位置與可及性**

- `ReviewCard` 新增 props：`selectable: boolean`、`checked: boolean`、`onToggleSelect: () => void`、`selectDisabled?: boolean`（`bulkPending` 時 true）。
- 渲染位置：卡片最左（`<article>` 內 `div.flex.flex-col.gap-4.sm:flex-row` 的第一個子元素、縮圖 `div` 之前）：`{selectable && (<label className="flex shrink-0 items-center gap-2 sm:pt-1"> <input type="checkbox" checked={checked} onChange={onToggleSelect} disabled={selectDisabled} aria-label={`選取 ${name} 的付款審核`} className="h-4 w-4 accent-[var(--color-vital)]" /> <span className="sr-only">選取 {name}</span> </label>)}`。`name = row.full_name || row.display_name || "未填姓名"`。
- 待審分區（L767–787）傳 `selectable={canWrite}`；已確認（L801–822）與已拒絕（L832–853）傳 `selectable={false}`。
- 全選 checkbox 在 sticky 操作列內：`<input ref={...} type="checkbox" checked={allSelected} onChange={toggleAll} aria-label={`全選本頁待審（共 ${selectableRows.length} 筆）`} className="h-4 w-4 accent-[var(--color-vital)]" />` 外包 `<label className="flex min-h-11 items-center gap-2 text-xs text-white/75">…全選（{selectableRows.length}）</label>`。

**D. 操作列（sticky，位於元件 root `div.min-w-0.space-y-4` 結尾、所有 modal 之前）**

- 渲染條件：`canWrite && !loading && selectableRows.length > 0`。
- 容器：`<div role="region" aria-label="批量審核操作列" className="sticky bottom-0 z-20 border border-[var(--line-fine)] bg-ink-soft/95 px-3 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] backdrop-blur sm:rounded-xl">`，內層 `flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between`。
- 第一行（flex wrap items-center gap-x-3 gap-y-1）：全選 label；`<span className="text-xs text-white/70">已選 <strong className="text-white">{selected.size}</strong> 筆</span>`；金額摘要 `<span className="text-xs text-white/60">{selectedAmountText}</span>`。
  - 金額：對每個已選列 `resolveRowTier(row, tierStats)?.amountCents ?? row.payment_amount_cents ?? null` 加總；全都有值 → `合計 MOP ${mopText(sum)}`；有部分 null → `合計 MOP ${mopText(sum)}（另有 K 筆金額未知）`；全部 null → `金額未知`。（站上幣別是 **MOP**，不寫 HK$。）`selectedAmountCents: number`、`unknownAmountCount: number` 以 `useMemo` 算。
- 第二行（`flex flex-col gap-2 sm:flex-row`）：`<button … disabled={selected.size === 0 || bulkPending} className="btn-base btn-vital min-h-11 w-full px-4 text-sm sm:w-auto">批量確認收款（{selected.size}）</button>`；`<button … disabled={selected.size === 0 || bulkPending} className="btn-base btn-ghost min-h-11 w-full px-4 text-sm text-red-300 sm:w-auto">批量拒絕（{selected.size}）</button>`。點擊分別 `setBulkMode({ kind: "confirm" })` / `{ kind: "reject" }`、`setBulkNote("")`、`setBulkNoteError(null)`、`setBulkError(null)`。
- `bulkHint` 非空時在操作列內第三行：`<p role="status" className="text-[11px] text-amber-300">{bulkHint}</p>`，任何勾選變更或關閉 modal 時清除。
- 清單底部加 `pb-2` 以免最後一張卡被 sticky bar 遮住（bar 本身在文件流末端，sticky 只黏底）。

**E. 批量確認彈窗（付款）—— 重用 `ConfirmDialog`**

- 開啟：`bulkMode?.kind === "confirm"` 時 render：
  ```tsx
  <ConfirmDialog
    title={`確認收款 ${n} 筆？`}
    description={<div className="space-y-2">…摘要…</div>}
    confirmLabel={`確認 ${n} 筆收款`}
    pending={bulkPending}
    error={bulkError}
    onCancel={() => { if (!bulkPending) setBulkMode(null); }}
    onConfirm={() => void submitBulk("confirmed")}
  />
  ```
  `n = selected.size`。
- 摘要內容（用已載入列計算，`Array.from(selected)`，順序 = `pendingRows` 畫面順序）：
  1. `<p>將把以下 <strong>{n}</strong> 筆標記為「已確認收款」，並依積分規則發放付費活動報名獎。</p>`
  2. 報名費：`<p>合計報名費：<strong>MOP {mopText(selectedAmountCents)}</strong>{unknownAmountCount > 0 ? `（另有 ${unknownAmountCount} 筆金額未知）` : ""}</p>`（全 unknown 時顯示「合計報名費：金額未知」）。
  3. 積分：`pointsPerConfirm > 0 ? <p>每筆成功確認發放 <strong>{pointsPerConfirm}</strong> 分，最多 <strong>+{pointsPerConfirm * n}</strong> 分（已發過者不重複發放，實際以送出結果為準）。</p> : <p>目前「付費活動報名獎」積分規則為 0 分，確認收款不會發分。</p>`
  4. `<p className="text-xs text-white/55">操作送出後不可在頁面一鍵復原；若別的管理員已先審過，該筆會標示「已處理，略過」。</p>`
- 不使用 `requireCheck`（按「確認 N 筆收款」即送出，連同開啟共兩次點擊）。

**F. 批量拒絕彈窗（付款）—— 重用 `AdminModal`（因含 textarea）**

- 開啟：`bulkMode?.kind === "reject"` 時 render `AdminModal`：`title={`拒絕這 ${n} 筆付款`}`、`description="同一個原因會寫入這 N 筆的退回原因，會員都會看到。"`、`dismissible={!bulkPending}`、`onClose` 同取消、footer：取消（disabled={bulkPending}）＋「確定拒絕 {n} 筆」（`btn-base btn-vital`，pending 顯示 spinner＋「處理中…」，disabled={bulkPending}）。
- 內容：`{bulkError && <AdminError message={bulkError} />}`；`{bulkNoteError && <AdminError message={bulkNoteError} />}`；`<label className="label" htmlFor="bulk-payment-reject-note">拒絕原因（會員可見，必填 2–500 字）</label>`；`<textarea id="bulk-payment-reject-note" className="field min-h-24" maxLength={500} value={bulkNote} onChange={…} placeholder="例如：截圖看不到轉帳金額，請重新上傳完整截圖。" />`；`<p className="text-xs text-white/50">{Array.from(bulkNote.trim()).length} / 500</p>`。
- 送出前前端驗證：`const chars = Array.from(bulkNote.trim()).length; if (chars < 2 || chars > 500) { setBulkNoteError("請填寫拒絕原因（2–500 字），會員會看到這段文字。"); return; }`。

**G. 送出中狀態**

- `submitBulk(decision)`：
  1. `if (bulkPending || selected.size === 0) return;`
  2. reject 時先驗原因（F）。
  3. `setBulkPending(true); setBulkError(null); setBulkNoteError(null);`
  4. `const orderedIds = pendingRows.filter(r => selected.has(r.registration_id)).map(r => r.registration_id);`（畫面順序）
  5. `const res = await postHyrox<{ results: BulkItemResult[]; summary: PaymentBulkSummary }>("/api/admin/hyrox/review/bulk", decision === "confirmed" ? { ids: orderedIds, decision } : { ids: orderedIds, decision, note: bulkNote.trim() });`
  6. 請求層失敗（`!res.ok`，含 `NETWORK`/`BAD_RESPONSE`/400/403/500）：`setBulkPending(false); setBulkError(res.error);` **留在原彈窗**、`selected` 不變、不改 rows、不刷新（讓管理員可直接重試；重試時已處理的會回 `ALREADY_REVIEWED`）。
  7. 成功（`res.ok === true`）：見 H。

**H. 逐筆結果處理與呈現（付款）**

- 先快照名稱：`const labels = Object.fromEntries(pendingRows.map(r => [r.registration_id, r.full_name || r.display_name || "未填姓名"]));`
- 更新本地 rows（`decision` 為本次決定）：
  - `ok:true` 的 id → `payment_status: decision`；若 `decision === "rejected"` → `admin_note: bulkNote.trim()`（`confirmed` 不動 `admin_note`，後端 RPC 已把 `admin_note` 設為 null）。
  - `ALREADY_REVIEWED` 的 id → 從待審清單**移除**（`setRows(prev => prev.filter(r => !alreadyIds.includes(r.registration_id)))`；因為後端不知現值時無法歸入已確認／已拒絕分區，靠下一步刷新校正）。
  - `failed`（其他 code）→ 保留原列不動。
- `selected`：只保留 `failed` 那批 id（`new Set(results.filter(r => !r.ok && r.code !== "ALREADY_REVIEWED").map(r => r.id))`）；`ok` 與 `ALREADY_REVIEWED` 一律剔除。
- 關閉確認／拒絕彈窗：`setBulkMode(null); setBulkNote("");`；`setBulkPending(false);`
- `setBulkOutcome({ decision, results: res.results, summary: res.summary, labels })`。
- 刷新：`void fetchRows(eventId)`（沿用現有載入方式，含 seq 守衛；不再額外輪詢）；若 `res.summary.succeeded > 0` → `router.refresh()`（更新 `/admin/review` 分頁數字與伺服器端統計）。
- **結果彈窗**（`bulkOutcome` 非 null 時 render `AdminModal`，`dismissible`，`title` 依下列三分支；footer 單一按鈕「完成」`btn-base btn-cobalt`，`onClick={() => setBulkOutcome(null)}`）：
  - 三分支判斷：`const { total, succeeded, already_reviewed, failed } = summary;`
    1. **全部成功**（`succeeded === total`）：`title = decision === "confirmed" ? "批量確認完成" : "批量拒絕完成"`；`AdminNotice`：`已${decision === "confirmed" ? "確認收款" : "拒絕"}共 ${total} 筆。` +（`decision === "confirmed" && summary.points_awarded > 0` 時）`已發放積分合計 ${summary.points_awarded} 分。`；不列清單。
    2. **部分成功**（`0 < succeeded < total`）：`title = "批量審核結果：部分完成"`；`AdminNotice`：`共 ${total} 筆：成功 ${succeeded} 筆、已處理略過 ${already_reviewed} 筆、失敗 ${failed} 筆。`；列出所有 `!r.ok` 項目。
    3. **全未成功**（`succeeded === 0`）：`title = "批量審核結果：沒有項目被更新"`；`AdminError`：`共 ${total} 筆：成功 0 筆、已處理略過 ${already_reviewed} 筆、失敗 ${failed} 筆。`；列出所有 `!r.ok` 項目。
  - 每筆未成功項目列：`<li className="break-words text-xs leading-relaxed text-white/75"><span className="font-semibold text-white/90">{labels[r.id] ?? `${r.id.slice(0, 8)}…`}</span>：<span className={r.code === "ALREADY_REVIEWED" ? "text-amber-300" : "text-red-300"}>{r.code === "ALREADY_REVIEWED" ? "已處理，略過" : "失敗"}</span> — {r.message}{r.code === "ALREADY_REVIEWED" && r.status ? `（目前狀態：${PAYMENT_META[r.status]?.label ?? r.status}）` : ""}</li>`（`PAYMENT_META` 自 `@/components/hyrox/shared` import）。
  - 結果彈窗的 `error` 不需要；`dismissible` 為 true。
- 無權限（`canWrite=false`）：以上 B–H 全部不渲染／不可觸發。

### 4.2 完賽成績分頁（`ResultsReview.tsx`）

**A. 權限 prop 與伺服器接線**

- `ResultsReview` 簽名：`{ canExport = false, canWrite = false, initialStatus = "pending" }`（`canWrite` 預設 false）。
- `src/app/admin/review/tabs/hyrox-results.tsx`：`const canWrite = access.review === "full";`（與 `canExport` 同值）→ `<ResultsReview canExport={canExport} canWrite={canWrite} />`。
- 未傳 `canWrite` 的 `hyrox-divisions/page.tsx:73` → 無批量 UI（既定範圍）。
- `canWrite === false`：不渲染 checkbox／sticky 操作列／批量 modal；其餘（編輯、刪除、單筆核可／拒絕、匯出、lightbox）不變。

**B. 選取狀態**

- state 同付款：`selected: Set<string>`、`bulkMode: { kind: "approve" } | { kind: "reject" } | null`、`bulkNote`、`bulkNoteError`、`bulkError`、`bulkPending`、`bulkHint`、`bulkOutcome: { action: "approve"|"reject"; results: BulkItemResult[]; summary: ResultsBulkSummary; labels: Record<string,string> } | null`。
- 可選集合：`status === "pending"` 分頁的 `rows` 中 `r.status === "pending"` 的列（`selectableRows`）。切狀態分頁（`status` 改變）→ `setSelected(new Set())`、`setBulkHint(null)`、關閉 bulk modal。`fetchRows` 成功後修剪不在回傳清單或 `status !== "pending"` 的 id。
- 全選／單選／50 上限／`indeterminate` 與付款完全相同（`selectableRows.slice(0, BULK_MAX_IDS)`；提示文案 `一次最多審核 50 筆，請分批處理。`／`全選已達單次上限 50 筆，其餘請分批處理。`）。

**C. 勾選框位置與可及性**

- 在每列 `<li>` 的 `div.flex.flex-col.gap-4.md:flex-row` 內、`ProofThumb` 之前：`{selectable && (<label className="flex shrink-0 items-center gap-2 md:pt-1"><input type="checkbox" checked={checked} onChange={onToggleSelect} disabled={selectDisabled} aria-label={`選取 ${row.team_name || row.display_name || "會員"} 的完賽成績`} className="h-4 w-4 accent-[var(--color-vital)]" /><span className="sr-only">選取 {row.team_name || row.display_name || "會員"}</span></label>)}`。
- `selectable = canWrite && status === "pending" && row.status === "pending"`；已確認／已拒絕分頁永不渲染。

**D. 操作列（sticky）**

- 渲染條件：`canWrite && !loading && !error && selectableRows.length > 0`；容器與付款同款（`role="region" aria-label="批量審核操作列"`，`sticky bottom-0 z-20`）。
- 內容：全選 label「全選（M）」、`已選 N 筆`、第二行按鈕：`批量核可（N）`（`btn-base btn-cobalt min-h-11 w-full px-4 text-sm sm:w-auto`）、`批量拒絕（N）`（`btn-base btn-ghost min-h-11 w-full px-4 text-sm text-red-300 sm:w-auto`）；disabled 條件同付款。`bulkHint` 顯示在第三行。
- 注意：成績分頁還有「編輯／刪除」等單列按鈕；`bulkPending` 時只 disable checkbox 與批量按鈕，不影響既有 modal 邏輯。

**E. 批量核可彈窗（成績）—— `ConfirmDialog`**

- `title={`核可 ${n} 筆完賽成績？`}`、`confirmLabel={`核可 ${n} 筆`}`、`tone="danger"`（沿用元件預設 vital 樣式）、`pending`、`error={bulkError}`、`onCancel`（pending 時不可關）、`onConfirm={() => void submitBulk("approve")}`。
- 摘要（全部由已載入 `selectableRows` 的已選列計算）：
  1. `<p>將核可 <strong>{n}</strong> 筆完賽成績，核可後即時上榜（公開完賽排行榜 60 秒內更新）。</p>`
  2. 賽事：distinct `race_name`；≤3 個全列 `賽事：A、B、C`；>3 個 `賽事：A、B、C 等 K 場`。
  3. 類別分佈：按 `division_label` 計數，格式 `單人公開組 3、雙人接力 1`（順序依首次出現；最多列 4 個，其餘以 `等` 結尾）。
  4. 風險提示：`nearCount = 已選列中，在完整 rows 清單裡被標「相近」的筆數`（`i>0 && isNear(rows[i-1], rows[i])`），>0 時顯示 `當中有 {nearCount} 筆與上一列完賽時間相近（同類別同日 ±5 秒），請確認不是重複提交。`；`is_test` 筆數 >0 時顯示 `當中有 {t} 筆為測試帳號（核可後不列公開榜）。`。
  5. 小字：`完賽成績核可不發放積分；操作送出後不可在頁面一鍵復原。若別的管理員已先審過，該筆會標示「已處理，略過」。`

**F. 批量拒絕彈窗（成績）**

- `AdminModal`：`title={`拒絕這 ${n} 筆完賽成績`}`、`description="同一個原因會寫入這 N 筆的拒絕原因，會員都會看到。"`；textarea `id="bulk-result-reject-note"`、label `拒絕原因（會員可見，必填 2–500 字）`、`maxLength={500}`、`rows={3}`、placeholder `例：截圖看不到完賽時間，請補一張含時間的畫面。`、計數 `{Array.from(bulkNote.trim()).length} / 500`；錯誤 `bulkNoteError`；footer 取消＋`確定拒絕 {n} 筆`（`btn-vital`）。前端驗證同付款：`Array.from(trim).length` 必須 2–500，否則 `setBulkNoteError("請填寫拒絕原因（2–500 字），會員會看到這段文字。")`。（注意：不比照單筆 textarea 的 `maxLength={200}`，批量用 500，與後端一致。）

**G. 送出**

- `submitBulk(action)`：同付款流程；路徑 `postHyrox<{ results: BulkItemResult[]; summary: ResultsBulkSummary }>("/api/admin/hyrox/results/review/bulk", action === "approve" ? { ids: orderedIds, action } : { ids: orderedIds, action, admin_note: bulkNote.trim() })`；`orderedIds` 依畫面順序取已選列。
- 請求層失敗：`setBulkPending(false); setBulkError(res.error);` 留在原彈窗、選取與 rows 不變。
- 成功：`setBulkPending(false); setBulkMode(null); setBulkNote("");`
  - 本地 rows：`ok:true` 與 `ALREADY_REVIEWED` 的 id 一律 `setRows(prev => prev.filter(r => !resolvedIds.has(r.id)))`（待審清單移除）；`failed`（其他 code）保留。
  - `selected` 只保留 `failed`（非 `ALREADY_REVIEWED`）的 id。
  - `setBulkOutcome({ action, results, summary, labels })`，`labels` 快照：`row.team_name || row.display_name || "會員"`。
  - `void fetchRows(status)`；`summary.succeeded > 0` 時 `router.refresh()`。

**H. 結果彈窗（成績）**

- 與付款同一套三分支：
  1. 全部成功：`title = action === "approve" ? "批量核可完成" : "批量拒絕完成"`；`AdminNotice`：`已${action === "approve" ? "核可" : "拒絕"}共 ${total} 筆。`（無積分句）。
  2. 部分成功：`title = "批量審核結果：部分完成"`；`AdminNotice`：`共 ${total} 筆：成功 ${succeeded} 筆、已處理略過 ${already_reviewed} 筆、失敗 ${failed} 筆。`。
  3. 全未成功：`title = "批量審核結果：沒有項目被更新"`；`AdminError`：同格式 `成功 0 筆…`。
- 失敗清單格式同付款：`{labels[r.id] ?? r.id 前 8 碼}：{ALREADY_REVIEWED ? "已處理，略過"（amber）: "失敗"（red）} — {r.message}{r.status ? `（目前狀態：${r.status === "approved" ? "已確認" : r.status === "rejected" ? "已拒絕" : "待審核"}）` : ""}`。
- footer 按鈕「完成」關閉。

### 4.3 與現有分區／行為的互動（兩頁共通）

- 付款：成功確認的列搬到「已確認」（收起的 `<details>`），成功拒絕的搬到「已拒絕」；`ALREADY_REVIEWED` 的列移除後由 `fetchRows` 刷新歸位；失敗列留在待審分區原位。
- 成績：待審分頁只列 pending；成功／已處理的列即時從清單消失；失敗列留在原位。其他狀態分頁（已確認／已拒絕）無 checkbox、無操作列。
- 既有單筆 `review()`／`approve()`／`confirmReject()` 不改（仍用單筆端點、仍各自 `router.refresh()`）；`busyId` 與 `selected` 互不干擾。
- 既有 `AdminError`／`AdminNotice` 提示重用，不新增 toast 系統。

---

## 5. 邊界與失敗案例清單

| # | 情境 | 後端行為 | 前端行為 |
| :-: | :--- | :--- | :--- |
| 1 | 0 筆（`ids: []`） | 400 `VALIDATION` `fields.ids`「請選擇要審核的項目。」 | 按鈕 disabled；直接打 API 則顯示錯誤 |
| 2 | 去重後 > 50 筆 | 400 `VALIDATION`「一次最多審核 50 筆。」 | 第 51 筆無法勾選；全選只選前 50 筆並提示 |
| 3 | 原始 `ids` > 500 筆 | 400 `VALIDATION`「一次最多審核 50 筆。」 | 不可能產生（Set ≤ 50） |
| 4 | 重複 id（如 `[a,a,b]`） | 去重為 `[a,b]`（保序）；`results` 2 筆、`summary.total = 2`；只處理一次（不重複發分） | Set 天然去重 |
| 5 | 非 uuid／非字串／null | 400 `VALIDATION` `fields.ids`「編號格式錯誤。」整批不執行 | 前端資料來自伺服器 uuid，正常不發生 |
| 6 | 已是終態（付款 `confirmed`/`not_required`/`rejected`；成績 `approved`/`rejected`） | 逐筆 `ALREADY_REVIEWED`（付款附 `status`；成績附 `status`），其餘照做；HTTP 200 | 歸入「已處理，略過」，不當成失敗紅字 |
| 7 | 另一位管理員在名單載入後、送出前搶先審完 | 付款：RPC `for update` 後見非 `pending_review` → `ALREADY_REVIEWED`；成績：讀取或 update 0 列 → `ALREADY_REVIEWED`；不重複發分/不覆寫對方 | 同 #6；不 rollback 其他成功筆 |
| 8 | 網路中斷／送出後無回應，管理員重送 | 第一次可能已成功（伺服器端冪等）；第二次重送同 ids → 已處理那批回 `ALREADY_REVIEWED`，未處理的照做 | 請求層失敗留在彈窗顯示「網路中斷，請檢查連線後再試。」，選取保留可直接重送；重送結果如實顯示「已處理略過」 |
| 9 | RPC 回未知 code | `console.error`，逐筆 `INTERNAL`「伺服器錯誤，請稍後再試。」，繼續下一筆、不 revalidate 失敗項 | 顯示失敗與原因；該列留清單 |
| 10 | 請求層 400（字段驗證） | `{ ok:false, error, code:"VALIDATION", fields:{…} }`，**一筆都不執行** | `postHyrox` 回 `ok:false` → 彈窗 `error` 顯示 `res.error`（白客規則：可直接顯示繁中句） |
| 11 | 付款 reject `note` 少於 2 字／超過 500 字 | 400 `VALIDATION` `fields.note`（不截斷） | textarea 驗證擋在前；計數器以 `Array.from(trim).length` 顯示 |
| 12 | 付款 confirm 帶 `note` > 500 字 | 400 `VALIDATION` `fields.note`「備註最多 500 個字。」 | UI 不送 note |
| 13 | 成績 reject `admin_note` 少於 2 字／超過 500 字 | 400 `VALIDATION` `fields.admin_note`（不截斷） | 同上 |
| 14 | 成績表／欄未建（migration 未跑） | 首個 `SCHEMA_OUTDATED` → 整支回 400 `SCHEMA_OUTDATED`「完賽排行榜尚未開放，請稍後再試。」 | 彈窗顯示該句；名單本身 GET 早已降級為空 |
| 15 | 成績列在送出前被刪除 | 逐筆 `NOT_FOUND`「找不到這筆提交。」 | 顯示失敗；刷新後列自然消失 |
| 16 | 付款報名不屬 HYROX（偽造一般活動 id） | 逐筆 `NOT_FOUND`「找不到這筆報名。」 | 顯示失敗 |
| 17 | 請求 body 非 JSON／是陣列 | 付款 400 `VALIDATION`「資料格式錯誤。」；成績 400 `VALIDATION`「資料格式錯誤。」（無 fields） | 正常不發生 |
| 18 | 重複點擊送出按鈕 | — | `bulkPending` 時按鈕 disabled、modal 不可關 |
| 19 | 未登入打批量 API | 401 `UNAUTHENTICATED`「登入逾期，請重新登入。」 | — |
| 20 | 非 admin／`role=admin` 但 `admin_level IS NULL` 打批量 API | 403 `FORBIDDEN`「權限不足。」 | 頁面本身已被 `AdminDeniedCard` 擋；元件 `canWrite=false` |
| 21 | 第二級管理員（`admin_level=2`） | **現行 DB `review='full'` → 放行（與單筆一致）**；見 §2.4C | `canWrite=true`，可見勾選框 |
| 22 | `review='read'`（僅 migration 未跑失敗時降級出現） | `write:true` → 403 | `canWrite=false`，完全不渲染勾選框（不是變灰） |
| 23 | GET/PUT/PATCH/DELETE 打 `/bulk` | 405 `VALIDATION`「不支援此方法。」 | — |
| 24 | 全部項目失敗 | HTTP 200，`summary.succeeded=0`，不 revalidate、不寫任何 audit | 結果彈窗用 `AdminError` 樣式顯示「沒有項目被更新」＋逐筆原因 |
| 25 | 付款 confirmed 成功但 `award.skipped=true`（已發過／設定 0 分） | 該筆仍 `ok:true`（RPC 語意），`award` 原樣回；`points_awarded` 只加總數字 `points` | 全部成功彈窗不顯示積分句（`points_awarded=0`） |

---

## 6. 檔案改動清單

### 新增

| 檔案 | 內容 | 角色 |
| :--- | :--- | :--- |
| `src/lib/hyrox/bulk-types.ts` | 常數（50/500/2/500）＋ `BulkItemResult`、`PaymentBulkSummary`、`ResultsBulkSummary`、`PaymentBulkResponse`、`ResultsBulkResponse` | backend（frontend 共用型別） |
| `src/lib/hyrox/review-payment.ts` | `reviewHyroxPaymentOne()`、`PAYMENT_RPC_OUTCOME`（自單筆 route 移入）、auditLabel 查詢、audit 寫入（`batch` 前綴「批次 」） | backend |
| `src/lib/hyrox/review-result.ts` | `reviewHyroxResultOne()`、`formatFinish()`、`isSchemaMissing()`（自單筆 route 移入）、update 加 `.select("id")` 判 0 列、audit（`batch` 前綴「批次」） | backend |
| `src/app/api/admin/hyrox/review/bulk/route.ts` | 付款批量 POST（§3.2），其他方法 405 | backend |
| `src/app/api/admin/hyrox/results/review/bulk/route.ts` | 成績批量 POST（§3.3），其他方法 405 | backend |
| `src/components/admin/ImageLightbox.tsx` | 共用看圖元件（左右鍵／按鈕切換、計數、另開原圖、關閉） | frontend |

### 修改

| 檔案 | 改什麼 | 角色 |
| :--- | :--- | :--- |
| `src/app/api/admin/hyrox/review/route.ts` | 守衛／驗證／revalidate／回應原樣；series 檢查＋RPC＋audit 改呼叫 `reviewHyroxPaymentOne(..., { batch:false })`；`RPC_OUTCOME` 改 import `PAYMENT_RPC_OUTCOME`。對外零變化 | backend |
| `src/app/api/admin/hyrox/results/review/route.ts` | 守衛／驗證（含 slice(0,500)）／revalidate／回應原樣；讀取／update／audit 改呼叫 `reviewHyroxResultOne(..., { batch:false })`；失敗碼對映見 §3.4。對外僅競態時由 200 改 409 | backend |
| `src/app/admin/review/tabs/hyrox.tsx` | 並行取 `getAdminAccess()`、`getPointRules()`；傳 `canWrite={access.review === "full"}`、`pointsPerConfirm={rules.paidEventBonus}` | frontend |
| `src/app/admin/review/tabs/hyrox-results.tsx` | 傳 `canWrite={canExport}`（同 `access.review === "full"`） | frontend |
| `src/app/admin/hyrox/PaymentReview.tsx` | 新 props（`canWrite`/`pointsPerConfirm`）；`selected`／bulk state；`ReviewCard` 勾選框 props；sticky 操作列；`ConfirmDialog` 批量確認彈窗；`AdminModal` 批量拒絕彈窗；結果彈窗；`postHyrox` 呼叫 `/api/admin/hyrox/review/bulk`；本地 rows/selected 更新＋`fetchRows`＋`router.refresh()`；lightbox 改用 `ImageLightbox`（分區序列） | frontend |
| `src/components/hyrox/ResultsReview.tsx` | 新 prop `canWrite`；`selected`／bulk state；列勾選框；sticky 操作列；成績摘要 `ConfirmDialog`；批量拒絕 `AdminModal`；結果彈窗；`postHyrox` 呼叫 `/api/admin/hyrox/results/review/bulk`；本地 rows/selected 更新＋`fetchRows`＋`router.refresh()`；lightbox 改用 `ImageLightbox`（`proof_url`＋`split_proof_url`） | frontend |

**需更新的既有註解（順手、非功能）**：`src/app/admin/review/tabs/hyrox.tsx` L12 已寫 `POST /api/admin/hyrox/review`（正確）；`src/app/api/admin/hyrox/review/route.ts` L2 檔頭寫 `POST` 正確，但本次任務書寫 PATCH，實作時請勿改成 PATCH。

**不動**：`src/app/admin/review/page.tsx`、`src/lib/admin-guard.ts`、`src/lib/api.ts`、`src/lib/audit.ts`、`src/components/admin/ui.tsx`、`src/components/hyrox/shared.ts`、`src/components/hyrox/api.ts`、`supabase/**`、`HyroxAdmin.tsx`、`hyrox-divisions/page.tsx`。

**實作順序建議**：① `bulk-types.ts` → ② 兩個 helper → ③ 兩支單筆 route 改接 helper 並跑既有單筆驗收（零回歸） → ④ 兩支 bulk route → ⑤ `ImageLightbox` → ⑥ 兩個 client 元件 → ⑦ 兩個 tab server 檔 → ⑧ lint（只指定檔）＋ `tsc --noEmit`（以 `.\node_modules\.bin\` 執行；勿跑 `eslint .`）。

---

## 7. 驗收清單（QA 照做）

前置：測試場次一場 HYROX（≥3 筆 `pending_review` 報名、各有截圖）；完賽成績 ≥3 筆 `pending`（其中至少 1 筆有 `split_proof_url`、1 筆與另一筆同類別同日 ±5 秒、1 筆 `is_test`）。管理員帳號 A = 第一級；帳號 B = `role=admin, admin_level IS NULL`（用於測 403）；帳號 C = 一般會員。

### A. 權限

| # | 功能點 | 操作步驟 | 預期結果 |
| :-: | :--- | :--- | :--- |
| A1 | 一級管理員可見批量 UI | 帳號 A 開 `/admin/review?tab=hyrox` | 待審卡片左側有 checkbox、底部有 sticky 操作列；已確認／已拒絕分區無 checkbox |
| A2 | 成績分頁同 | 帳號 A 開 `/admin/review?tab=hyrox-results`（待審核分頁） | 每列有 checkbox、底部 sticky 操作列；切到「已確認」「已拒絕」分頁 checkbox 與操作列消失、選取清空 |
| A3 | 未登入批量 API | 無 cookie `curl -X POST https://www.mswmacau.com/api/admin/hyrox/review/bulk -H "Content-Type: application/json" -d '{"ids":["00000000-0000-0000-0000-000000000000"],"decision":"confirmed"}'`（成績端點同樣做一次） | 401 `{"ok":false,"error":"登入逾期，請重新登入。","code":"UNAUTHENTICATED"}` |
| A4 | 一般會員 | 帳號 C 登入後用其 cookie 打兩支 bulk API | 403 `{"ok":false,"error":"權限不足。","code":"FORBIDDEN"}` |
| A5 | 無級別管理員 | 帳號 B（`admin_level` 為 NULL）登入後打兩支 bulk API；並開 `/admin/review?tab=hyrox` | API 403 `FORBIDDEN`；頁面顯示拒訪卡（`canView` 擋） |
| A6 | （記錄用）第二級管理員 | `admin_level=2` 帳號打兩支 bulk API | **現行 DB 會放行（200）**，與單筆相同；若站主要求改 403 屬新需求 |
| A7 | 其他方法 | 對兩支 bulk 端點發 `GET` / `PATCH` | 405 `{"ok":false,"error":"不支援此方法。","code":"VALIDATION"}` |
| A8 | 舊入口無批量 UI | 帳號 A 開 `/admin/hyrox`、`/admin/hyrox-divisions` | 無 checkbox、無 sticky 操作列；其餘不變 |

### B. 付款分頁

| # | 功能點 | 操作步驟 | 預期結果 |
| :-: | :--- | :--- | :--- |
| B1 | 勾選與操作列 | 勾 2 筆待審 | 操作列顯示「已選 2 筆」、「合計 MOP X」（與卡片「應付」相符；卡片無金額則顯示自填金額）、按鈕「批量確認收款（2）」「批量拒絕（2）」可點；操作列貼在視窗底部（捲動時仍在） |
| B2 | 全選／取消全選 | 按操作列「全選（M）」再按一次 | 第一次全選（若 M>50 只選前 50 並顯示上限提示）；第二次全部取消；部分選取時全選框呈 indeterminate |
| B3 | 50 上限 | 準備 >50 筆待審，手動勾到第 51 筆 | 第 51 筆不被勾選，操作列顯示「一次最多審核 50 筆，請分批處理。」 |
| B4 | 全選不跨分區 | 展開已確認分區、拒絕分區 | 那些列沒有 checkbox；全選只影響待審列 |
| B5 | 二次確認摘要 | 勾 2 筆（含 1 筆有方案價）按「批量確認收款（2）」 | 彈 `ConfirmDialog`：標題「確認收款 2 筆？」；顯示合計報名費 MOP（與 B1 同值）、每筆發放分數與最多 +N 分（取自後台積分規則；0 分時顯示不發分）、不可復原提醒；按「取消」不發任何請求；按鈕焦點預設在「取消」 |
| B6 | 批量確認成功 | 在 B5 彈窗按「確認 2 筆收款」 | 按鈕變「處理中…」且不可關閉；完成後彈「批量確認完成」＋「已確認收款共 2 筆。已發放積分合計 60 分。」（數字依發分結果）；關閉後名單已刷新：2 筆從待審移到「已確認（N）」收起區、操作列選取清零；待審中心分頁數字減 2 |
| B7 | 積分發放正確 | 後端查 `point_transactions`（或會員積分） | 每筆成功 confirmed 各有 1 筆 `ref_type='event_participation', ref_id=registration_id` 的 ledger，合計分數＝結果彈窗顯示；無重複 |
| B8 | 批量拒絕（驗證） | 勾 1 筆按「批量拒絕（1）」，留空或輸入 1 個字按「確定拒絕 1 筆」 | 不出請求；顯示「請填寫拒絕原因（2–500 字）…」；輸入 2 字以上錯誤消失；計數器 `x / 500` |
| B9 | 批量拒絕成功 | 勾 2 筆，填共用原因「截圖看不到金額」，送出 | 完成彈窗「批量拒絕完成」；2 筆移到「已拒絕（2）」分區且卡片顯示「退回原因：截圖看不到金額」；會員端（或 DB `admin_note`）可見同一原因 |
| B10 | 部分失敗（已被審過） | 另開分頁用單筆把其中 1 筆確認收款；回到原分頁不刷新，勾該筆＋另 1 筆待審做批量確認 | HTTP 200；結果彈窗「部分完成」：成功 1、已處理略過 1、失敗 0；清單逐筆列「{會員名}：已處理，略過 — 這筆報名已經審核過，請重新整理後再試。（目前狀態：已確認）」；成功那筆搬到已確認，略過那筆刷新後也在已確認；不 rollback 成功筆 |
| B11 | 全失敗（全是舊列） | 同上讓 2 筆都先被單筆審完，再批量拒絕這 2 筆 | HTTP 200 `succeeded:0`；結果彈窗標題「沒有項目被更新」、用紅色錯誤樣式顯示逐筆「已處理，略過」；無 audit 新增 |
| B12 | 請求層錯誤留彈窗 | 在確認彈窗開啟時，用 DevTools 令請求回 400（或改攔截回 `{ok:false,error:"請檢查表單內容。",code:"VALIDATION"}`）後送出 | 彈窗不關、顯示錯誤訊息、選取不變；修正後可直接重送 |
| B13 | 網路失敗重送 | 送出瞬間斷網（DevTools offline） | 彈窗顯示「網路中斷，請檢查連線後再試。」；恢復網路再按確認 → 已處理的回「已處理，略過」，未處理的成功；最終結果如實 |
| B14 | 重複 id／非 uuid 直打 API | 帶 A 帳號 cookie POST `/api/admin/hyrox/review/bulk`：① `ids:[合法, 合法]`（同 id 兩次）② `ids:["abc"]` ③ `ids:[]` ④ `decision:"rejected"` 無 note ⑤ `decision:"rejected", note:"x"` ⑥ `ids` 51 個不同 uuid | ① 200 `summary.total:1`、`results.length:1`；② 400 `VALIDATION` `fields.ids`「編號格式錯誤。」；③ 400 `fields.ids`「請選擇要審核的項目。」；④ 400 `fields.note`「請填寫拒絕原因（至少 2 個字）。」；⑤ 400 同上；⑥ 400 `fields.ids`「一次最多審核 50 筆。」 |
| B15 | note 超長 | `decision:"rejected", note` 501 字 | 400 `VALIDATION` `fields.note`「備註最多 500 個字。」；一筆都不更新 |
| B16 | audit | 做一次批量確認 2 筆＋批量拒絕 2 筆後查後台稽核紀錄（`/admin/audit-log`） | 每個成功項目各 1 筆：module `hyrox`、action `confirmed`/`rejected`、摘要「批次 HYROX 報名付款審核通過：會員名（場次名）」／「…退回：…」；失敗與略過項目無紀錄 |

### C. 完賽成績分頁

| # | 功能點 | 操作步驟 | 預期結果 |
| :-: | :--- | :--- | :--- |
| C1 | 批量核可摘要 | 勾 2 筆（其中 1 筆相近、1 筆 is_test）按「批量核可（2）」 | 彈窗標題「核可 2 筆完賽成績？」；顯示賽事名稱、類別分佈、「當中有 1 筆與上一列完賽時間相近…」「當中有 1 筆為測試帳號…」、無積分與公開榜 60 秒更新提醒 |
| C2 | 批量核可成功 | 按「核可 2 筆」 | 完成彈窗「批量核可完成」＋「已核可共 2 筆。」；兩列從待審消失；切到「已確認」分頁可見 2 筆；`/hyrox/results` 60 秒內出現（測試帳號那筆不出現在公開榜） |
| C3 | 批量拒絕（驗證＋成功） | 勾 2 筆按「批量拒絕（2）」；先留空送出再填 2–500 字送出 | 留空不出請求並顯示錯誤；200 字以上可輸入（上限 500 非 200）；成功後彈「批量拒絕完成」，兩列從待審消失，切「已拒絕」分頁兩筆 `admin_note` 同為該原因 |
| C4 | 保存槽 0 列（搶先審） | 同一筆由單筆 API 先 approve，再於未刷新頁面對該筆批量 approve | HTTP 200；該筆 `code:"ALREADY_REVIEWED"`, `status:"approved"`（若走 update 0 列分支則無 status）；不覆寫對方結果、不重複寫 audit |
| C5 | 查無此列 | 對不存在的 uuid 批量 approve | `NOT_FOUND`「找不到這筆提交。」；其他筆照常 |
| C6 | 請求層驗證 | ① `ids:["x"]` ② 缺 ids ③ `action:"ok"` ④ `action:"reject"` 無 admin_note ⑤ `action:"reject", admin_note:"a"` ⑥ `admin_note` 501 字 ⑦ `ids` 去重後 51 個 ⑧ 非 JSON body | ① 400 `fields.ids`「編號格式錯誤。」；② 400 `fields.ids`；③ 400 `fields.action`「action 只接受 approve／reject。」；④⑤ 400 `fields.admin_note`「請填寫拒絕原因（至少 2 個字）。」；⑥ 400 `fields.admin_note`「拒絕原因最多 500 個字。」；⑦ 400 `ids`「一次最多審核 50 筆。」；⑧ 400 `VALIDATION`「資料格式錯誤。」 |
| C7 | 重複 id／上限 | 同 B14 ①⑥ | 去重後 `results` 1 筆；51 個不同 id → 400 |
| C8 | schema 缺失（可選，測試環境） | 在無 `hyrox_results` 表的環境打 bulk | 400 `SCHEMA_OUTDATED`「完賽排行榜尚未開放，請稍後再試。」 |
| C9 | audit | 批量核可／拒絕各 1 筆後查稽核 | module `hyrox_results`；摘要「批次核可 {姓名} {類別} HH:MM:SS（{賽事}）」／「批次拒絕 …，原因「前 60 字」」 |
| C10 | 匯出／編輯不受影響 | 批量後用「匯出 CSV」、單列「編輯」「刪除」 | 與改動前一致 |

### D. 看圖輔助（兩頁共通）

| # | 功能點 | 操作步驟 | 預期結果 |
| :-: | :--- | :--- | :--- |
| D1 | 點圖放大 | 付款頁點第 2 張卡片縮圖 | 開 `ImageLightbox`：標題「{會員} 的轉帳證明」、計數「第 2 / N 張」（N = 該分區有截圖的列數）、底部有「上一張」「下一張」「另開原圖」「關閉」 |
| D2 | 左右鍵切換 | 開圖後按 `→`、`←`（連按到頭尾） | 切到下一張／上一張；頭尾循環；每次計數更新；`Esc` 關閉並還原焦點到縮圖 |
| D3 | 按鈕切換（手機） | 390px 寬點「下一張」 | 正常切換、按鈕好按（≥44px）；footer 不溢出 |
| D4 | 成績頁雙圖 | 成績頁點某列完賽證明（有 split 圖），按 `→` | 先主圖再同列「項目時間截圖」，再下一列主圖；計數與順序一致 |
| D5 | 對應分區序列 | 付款頁在「已拒絕」分區點縮圖按 `→` | 只在已拒絕分區的截圖間切換，不混入待審列 |
| D6 | 單張情況 | 分區只有 1 張截圖時開圖 | 不顯示上一張／下一張按鈕，方向鍵不動作；計數「第 1 / 1 張」 |

### E. 回歸（單筆路徑零變化）

| # | 操作 | 預期 |
| :-: | :--- | :--- |
| E1 | 付款單筆確認收款（1 筆新的待審） | 與改動前相同：`POST /api/admin/hyrox/review` 200、`notice`「已確認收款，並發放 30 積分。」（依實際）、列搬到已確認 |
| E2 | 付款單筆拒絕（空原因／正常原因） | 空原因顯示「請填寫拒絕原因（至少 2 個字）…」；正常成功搬到已拒絕 |
| E3 | 付款單筆對已審過列（用 API 重打） | 409 `ALREADY_REVIEWED`「這筆報名已經審核過，請重新整理後再試。」＋`payment_status` |
| E4 | 成績單筆核可／拒絕 | 200 `{ok:true,message:"已確認。"}`／「已拒絕。」；名單即時移除、公開榜更新 |
| E5 | 成績單筆拒絕 1 字／200 字 | 1 字 400 `fields.admin_note`；200 字成功（沿用既有行為） |
| E6 | 成績單筆對非 pending（用 API 重打） | 409 `CONFLICT`「這筆提交已經審核過了。」 |
| E7 | 成績單筆競態（可選） | 兩位管理員同時審同一筆：一位 200、另一位 409 `CONFLICT`（原本可能兩人都 200） |
| E8 | 建置檢查 | `.\node_modules\.bin\tsc.cmd --noEmit` 通過；`.\node_modules\.bin\eslint.cmd <所有改動檔>` 無新增 error；`npm run build` 通過 |
