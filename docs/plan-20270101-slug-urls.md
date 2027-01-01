# URL slug 化方案（站主 2027-01-01 提問：「網址中間一堆數字可以改嗎？」）

- 撰寫：任析－定案（product-architect）
- 日期：2027-01-01
- 狀態：**方案（未實作）**。本檔係唯一新增／改動嘅檔案；**冇改任何 `src/`、`supabase/`、`package.json`，冇跑 build，冇 commit。**
- 站主原話（逐字）：

  > 「https://www.mswmacau.com/races/5ea0b038-31d0-4c9f-bd84-622a63e691ed/prep
  > 網址中間一堆數字可以改嗎? [5ea0b038-...] 其他很多分頁都是這樣」

---

## 0. 一頁結論（TL;DR）

| 項目 | 決定 |
|---|---|
| 核心改動 | **`events` 加 `slug text` 欄**（一支 migration，可空、全站唯一）＋ 前台同時接受 `slug`／`uuid` |
| 要唔要 migration？ | **要**（1 支：`add column` ＋ CHECK ＋ partial unique index；**零新表、零 RLS 改動、零新 policy**） |
| 生成方式 | **後台手填為主**（1 格輸入框＋「自動建議」掣），自動建議由 `title` 抽 ASCII 片段；**唔做拼音、唔用中文 URL** |
| 唔用 runtime 由 title 計 | ❌ 標題一改 URL 就變、同名活動撞、做唔到站主自訂 → 唔採用（見 §2.2） |
| 舊 UUID 連結 | **繼續 200**（唔 308）。canonical 指 slug，SEO 收斂靠 canonical（見 §2.7） |
| ⚠️ 最容易漏嘅一點 | **`src/proxy.ts` 現時會把「非 UUID 嘅 `/races/<seg>`、`/hyrox/<seg>`」改寫成 404**（`:63-88`）→ **唔改 proxy 就一定 404**。呢點 Antigravity 完全冇提（見 §1.2） |
| 分期 | **Phase A**（SQL＋後台欄）→ **Phase B**（`/races/*` 前台）→ **Phase C**（`/hyrox/*`）→ **Phase D**（可選：`/admin/hyrox/[id]/form`、`/dashboard/rewards/[id]`、308） |
| 唔改 | 所有 `/api/**/[id]`、`/v/[code]`、`/training/[date]`、`?event=<uuid>`（Phase C 可選收 slug）、子表（`race_registrations` 等）唔加 slug |

---

## 1. 現況核實（全部 `grep -n`／實讀，附 檔案:行號）

### 1.1 `events` 表到底有冇 slug？—— **冇**

| 查法 | 結果 |
|---|---|
| `supabase/schema-r6.sql:16-38` | `create table if not exists public.events ( id uuid primary key …, title …, event_date …, status …, sort_order …, created_by …, created_at, updated_at )` —— **38 行完，冇 slug 欄** |
| 之後所有 migration 加過嘅 events 欄 | `series`／`fee_cents`／`payment_qr_path`／`payment_phone`／`payment_note`（`migration-paid-events-1.sql:122-127`）、`album_url`／`album_label`（`migration-races.sql:69-70`）、`promo_on_home`／`promo_note`／`registration_deadline`／`logistics_note`、`photographer_note`／`source_url`／`source_name`（`migration-20261221a-race-extras.sql`）→ **從來冇 slug** |
| 全 repo `slug` 命中 | 只有 `training_classes.slug text unique not null`（`migration-training-schedule.sql:38`）→ 站內**已經有 slug 概念**，只係 `events` 冇 |
| 程式註釋自己講明 | `src/app/races/_data.ts:19-20`「**events 沒有 slug 欄位** → 對外 slug 一律用 id（uuid），日後加了 slug 欄位只要改 mapRow 一行」；`:63-64`「目前等於 id」；`:422-423`「events 沒有 slug 欄位 → 用 id；日後新增 slug 只要改這一行」 |
| 名字呃人嘅函式 | `src/lib/races.ts:222-224` `getRaceBySlugOrId(idOrSlug)` 第一行 `if (!isUuid(key)) return Promise.resolve(null)` → **名有 slug，實際只收 uuid**；而且**全 repo 冇任何呼叫者**（只有 `_data.ts:7` 註釋提過） |

**有冇其他欄位可當 slug？** 冇一個合格：

| 候選 | 問題 |
|---|---|
| `title` | 可重複（月度「MSW 戶外 HYROX」同名）、可隨時改、多數係中文 |
| `location` | 可空、可重複、中文（`AsiaWorld-Expo, Hong Kong` 算唯一可用嘅英文） |
| `event_date` | 唔唯一（同年多場）、改日期就變 URL |
| `series` | 只係 `race`／`hyrox` 兩值 |
| `id` | 就係問題本身 |
| 組合（`series`＋`event_date`） | 唯一性靠日期，站主一改期 URL 就變；而且唔好睇（`race-2027-01-07`） |

→ **結論：必須新增 `events.slug`。**

### 1.2 ⚠️ 關鍵發現：`src/proxy.ts` 而家會擋走 slug（Antigravity 冇提）

`src/proxy.ts` 係 Next 16 嘅 **Proxy**（即舊 `middleware`，`:2-17` 註釋明講「勿改名 `middleware.ts`」；Node.js runtime）。佢做兩件事：`M-10` 格式驗證＋登入 session 刷新。

- `:34` `const HYROX_STATIC_SEGMENTS = new Set(["register", "results", "submit", "admin"]);`
- `:35-37` `UUID_RE`／`DATE_RE`
- `:63-88` `isBadDynamicPath(pathname)`：
  - `:65` `if (segs.length !== 2) return false;` → **只驗 2 段路徑**（即 `/races/<seg>`、`/hyrox/<seg>`、`/training/<seg>`；`/races/<seg>/prep`、`/races/<seg>/register` **唔受影響**）
  - `:78-80` `hyrox`：`!HYROX_STATIC_SEGMENTS.has(segs[1])` → `return !UUID_RE.test(segs[1])`
  - `:83-85` **`races`：`return !UUID_RE.test(segs[1])`**
- `:98-103`：`isBadDynamicPath` 為真 → `NextResponse.rewrite("/not-found-page", { status: 404 })`
- `:201-210` matcher 已包含 `"/races/:path*"`、`"/hyrox/:path*"`

**即係話：一旦前台出 `/races/aia-hyrox-hong-kong`，而 `proxy.ts:83-85` 唔改，該 URL 會即時 404（而且係 404 rewrite，唔會入到 page）。** 呢個係「零改動方案」最大嘅隱藏成本。

附註（細）：`proxy.ts:6` 寫「本站 next 版本為 16.3.6」，`package.json:17` 實際係 `16.4.6` —— 註釋數字過時，唔影響行為，順手可改。

### 1.3 用 UUID／動態段嘅路由全清單（`find src/app -type d -name '[*]'` = 12 個）

| # | 路由 | 檔案 | 受眾 | 會唔會對外分享 | 參數現況 | 本方案 |
|---|---|---|---|---|---|---|
| 1 | `/races/[slug]` | `src/app/races/[slug]/page.tsx` | **公開** | **會**（站主貼群組／微信） | uuid（＝id） | ✅ **Phase B 改 slug** |
| 2 | `/races/[slug]/prep` | `src/app/races/[slug]/prep/page.tsx` | 公開（內容未開放時顯示「未開放」） | 會（站主截圖嗰條就係呢個） | uuid | ✅ Phase B |
| 3 | `/races/[slug]/register` | `src/app/races/[slug]/register/page.tsx` | 會員（未登入顯示登入引導，URL 仍帶 id） | 會（站主講過會貼報名連結） | uuid | ✅ Phase B |
| 4 | `/hyrox/[id]` | `src/app/hyrox/[id]/page.tsx` | **公開** | 會 | uuid | ✅ **Phase C** |
| 5 | `/dashboard/rewards/[id]` | `src/app/dashboard/rewards/[id]/page.tsx` | 會員（`robots` 已 disallow `/dashboard/`） | 唔會（會員自己點入） | uuid（`:26-27` 自帶 `UUID_RE`；`:36` login next 都帶 id） | ⏸ Phase D（可選） |
| 6 | `/admin/hyrox/[id]/form` | `src/app/admin/hyrox/[id]/form/page.tsx` | 後台 | 唔會（`robots.txt:3` disallow `/admin/`） | uuid | ⏸ Phase D（可選，**唔建議**） |
| 7 | `/v/[code]` | `src/app/v/[code]/page.tsx` | 公開核銷（券碼） | 唔會 | **券碼，唔係 uuid** | ❌ 唔關事 |
| 8 | `/training/[date]` | `src/app/training/[date]/page.tsx` | 公開 | — | **日期 `YYYY-MM-DD`（`:281-283`）** | ❌ 唔關事 |
| 9-12 | `api/admin/events/[id]`、`api/admin/hyrox/registrations/[id]`、`api/admin/members/[id]`、`api/admin/races/[id]`、`api/admin/races/registrations/[id]`、`api/races/[id]`（共 6 個 API 目錄） | `src/app/api/**/route.ts` | API | 唔會（唔係人睇嘅 URL；`robots.txt:4` disallow `/api/`） | uuid | ❌ **全部唔改**（改咗要動全部 fetch 呼叫，零好處） |

**「其他很多分頁」＝ 其實只有 5 個會俾人見到 uuid**（#1–#5）。其中 #5 係會員限定；#6 係後台。真正對外只有 #1–#4。

### 1.4 內部連結產生點（實測數量）

**A. `/races/...` 連結：31 處／13 個檔（唔計 `/api/`）**

| 檔案 | 行號 | 用咩砌 |
|---|---|---|
| `src/app/races/[slug]/register/page.tsx` | `:112`、`:123`（`next` 參數）、`:148`、`:213`、`:321` | `race.slug` |
| `src/app/races/[slug]/prep/page.tsx` | `:67`（canonical）、`:84`、`:139`、`:177`、`:185` | `race.slug` |
| `src/app/dashboard/page.tsx` | `:209`、`:223`、`:669`、`:698`、`:715` | `r.event_id`／`promo.slug`（**`getMyRaceRegistrations` 嘅 `event_id`**） |
| `src/app/races/_components/RaceStagesCard.tsx` | `:86`、`:87`（login next）、`:205` | `race.slug` |
| `src/app/races/[slug]/page.tsx` | `:158`（canonical）、`:411` | `race.slug` |
| `src/app/races/page.tsx` | `:46` | `race.slug` |
| `src/app/races/_components/RacePromoBand.tsx` | `:82` | `race.slug` |
| `src/app/races/_components/RaceRegisterForm.tsx` | `:697` | `eventSlug` prop |
| `src/app/dashboard/records/page.tsx` | `:308` | `r.event_id`（**raw select，冇 slug**） |
| `src/app/events/page.tsx` | `:296`、`:297` | `event.id`（`CalendarRaceRow`） |
| `src/app/page.tsx`（首頁） | `:247`、`:248` | `event.id` |
| `src/app/training/[date]/page.tsx` | `:250` | `row.id` |
| `src/components/schedule/ScheduleCalendar.tsx` | `:390`、`:497` | `session.id`／`firstRace.id`（`ScheduleSessionView`） |

> ✅ 好消息：**已經用 `race.slug` 嘅 8 個檔（上面 `race.slug` 那些）一行都唔使改** —— 因為 `_data.ts:422-423` 一旦 `slug: str(row.slug) ?? id`，呢 19 處自動變真 slug。
> ⚠️ 要改嘅係**用 `event_id` / `event.id` / `session.id` 嘅 6 個檔**（dashboard、records、events、page、training/[date]、ScheduleCalendar）。

**B. `/hyrox/...` 連結（前台）**：9 處／5 個檔
`src/app/hyrox/page.tsx:201、:251、:342、:367、:417`｜`src/app/events/page.tsx:230`｜`src/app/hyrox/register/page.tsx:225`｜`src/app/page.tsx:197`｜`src/app/training/[date]/page.tsx:213`

**C. `/admin/hyrox/.../form`（後台）**：5 處／5 個檔
`src/app/admin/event-roster/page.tsx:353`｜`src/app/admin/events/EventManager.tsx:1044`｜`src/app/admin/hyrox/HyroxAdmin.tsx:412`｜`src/app/admin/hyrox/HyroxEventForm.tsx:279`｜`src/app/admin/hyrox/PaymentReview.tsx:941`

**D. `/dashboard/rewards/...`**：2 處／2 個檔
`src/components/RewardCard.tsx:42`｜`src/app/dashboard/rewards/[id]/page.tsx:36`（login `next`）

**E. query param 帶 uuid**：5 處
`src/app/events/page.tsx:225`、`src/app/hyrox/page.tsx:344、:360、:381`（`/hyrox/register?event=<uuid>`）｜`src/app/api/training/checkins/route.ts:102`

### 1.5 已對外發出嘅舊連結（風險面）

- 站主今次貼嘅就係 `/races/5ea0b038-31d0-4c9f-bd84-622a63e691ed/prep` → **即係 `/prep` 連結已經喺群組／對話流傳過**。
- 舊方案文件亦有記：線上廣州場 `/races/f807a3e1-…`（`docs/plan-20261221-hyrox-hub-and-races.md:96`）。
- `sitemap.ts:20-33` **冇列任何詳情頁**（只有 `/races` 等靜態路由）→ Google 收錄要靠外部連結；一旦有人貼過 uuid 連結，Google 就可能收錄咗 uuid 版。
- 會員中心、首頁、月曆、WhatsApp／微信分享、書籤全部用 uuid。
- **結論：舊 uuid 一定要繼續開得返**（唔可以「改咗就 404」）。本方案保證：uuid 同 slug **兩者都 200**。

### 1.6 對 Antigravity 講法逐條核實

| 佢講 | 核實結果 |
|---|---|
| 「`events` 表目前沒有 slug 欄位，所以前台直接拿內部 id 組網址」 | ✅ **對**（`schema-r6.sql:16-38`；`_data.ts:19-20`） |
| 「主要影響 3 類：`/races/[編號]`（含 `/prep`、`/register`）、`/hyrox/[編號]`、`/dashboard/rewards/[編號]`」 | ⚠️ **唔完整**：仲有 **`/admin/hyrox/[id]/form`**（後台）、6 個 `/api/**/[id]` 目錄；而 `/v/[code]`、`/training/[date]` **唔係 uuid**（唔關事）。真正「對外會見到」只有 `/races/*`（3 個子路徑）＋`/hyrox/[id]` |
| 「方案 A（推薦，**零 SQL migration**）：自動產生好記短網址…」 | ❌ **兩個錯處**：① 「零 migration」只成立於「runtime 由 title 計」——但 title 可改、可重名、做唔到自訂，穩定性唔合格（§2.2）；② **佢完全冇提 `src/proxy.ts:83-85`**：現時任何非 UUID 嘅 `/races/<seg>` 都會被改寫成 **404**，所以就算零 migration，都**一定要改 proxy.ts**（1 個檔） |
| 「舊 UUID 連結 308 轉跳新短網址」 | ⚠️ **做得到但唔建議**：`next.config.ts:61-118` 嘅 `redirects()` 係**靜態 source→destination**，做唔到「uuid → 查 DB 得 slug」；要做就要喺 `src/proxy.ts`（Node runtime，已經存在）加動態查詢 → 每個 `/races/*` 請求多一次 DB 查（`proxy.ts:105-109` 自己寫明「唔好為公開頁建立 Supabase client、唔好每訪客多打一次 auth round-trip」）。**本方案唔做**，改用 canonical（§2.7） |
| 「可一併涵蓋 `/races/*` 與 `/hyrox/*`」 | ✅ **對**（同一個 `events` 表、同一條 `slug` 欄、同一個 `proxy.ts` 白名單）；但佢假設嘅「同一個 slug 可兩邊通用」要留意 namespace 衝突（§2.3 唯一性） |

---

## 2. 推薦方案（直接拍板，唔係選擇題）

### 2.1 一句話

**`events.slug text`（可空、全站唯一、小寫英數＋連字號）＋ 後台表單手填（附自動建議）＋ 前台 `/races/<slug>` 同時接受 `slug` 或 `uuid`（兩者都 200）＋ canonical 一律輸出 slug ＋ 改 `src/proxy.ts` 白名單。**

### 2.2 為何唔用「runtime 由 title 計」（零 migration）

| 問題 | 說明 |
|---|---|
| 標題一改 URL 就變 | 站主今日已經會改賽事名（`RaceForm` 可直接改 `title`）→ 一改，之前貼落群組嘅連結即刻 404；而且 Google 收錄嘅舊址變死鏈 |
| 同名活動撞 | 月度「MSW 戶外 HYROX」每月同名 → 要靠後綴／日期分辨，規則一改全部 URL 跟住變 |
| 做唔到站主自訂 | 站主想叫 `hk-2027`、`gz-2026` 呢類好記短名 → runtime 計唔到 |
| 中文處理唔好 | 要拼音就要加依賴（違反「少依賴」）；用中文入 URL 會變 `%E9%A6%99%E6%B8%AF`（微信／WhatsApp 分享更難睇） |
| 每次查詢要全表掃 | 而家 `_data.ts:580` 就係 `races.find(r => r.slug === key)`（全表讀完再 JS find）；加欄之後可以用 `.eq("slug")` 或至少同一個 find 加條件，冇變差 |
| 改唔到既有資料 | 冇欄位＝冇地方記「站主心目中嘅短名」 |

→ **「零 migration」唔係免費**：省一支 SQL，換嚟 URL 永久唔穩定。**唔採用。**

### 2.3 slug 生成規則（後台「自動建議」＋站主可改）

**格式（DB CHECK 與 `proxy.ts` 用同一條 regex）**

```
^[a-z0-9]+(-[a-z0-9]+)*$     長度 2–60
```

- 只准小寫英文字母、數字、單個連字號（`-`）；首尾唔可以係 `-`；唔可以有連續 `--`。
- **唔可以用嘅保留字（2027-01-01 定案，共 8 個）**：`register`、`results`、`submit`、`admin`、`prep`、`new`、`edit`、`api`
  - 原因：`/hyrox/register` 係真實靜態路由（`src/app/hyrox/register/page.tsx`），`proxy.ts:34` 亦已經有 `HYROX_STATIC_SEGMENTS = ["register","results","submit","admin"]`；如果某場活動 slug 叫 `register`，`/hyrox/register` 會被靜態頁搶走，個活動就永遠入唔到。
  - **定案**：保留字清單同 `proxy.ts:34` 的 `HYROX_STATIC_SEGMENTS`（`register`、`results`、`submit`、`admin`）對齊，再加 `prep`、`new`、`edit`、`api` → **共 8 個**（已同步入 §6 SQL CHECK、§2.6 草稿與後台 API 白名單）。
- **唔可以係 uuid 形狀**（`8-4-4-4-12` hex）→ 否則 `/races/<slug>` 同「用 id 查」撞語意。
- **唯一性＝全站 `events` 一張表**（race 同 hyrox 共用 namespace）：避免 `/races/foo` 同 `/hyrox/foo` 兩個唔同活動同時存在，站主同會員都會混亂。

**自動建議算法（純前端字串處理，唔加依賴）**

1. `title` → 轉小寫 → 保留 `a-z0-9` → 其餘（中文、空格、標點、emoji）→ 換 `-` → 收斂多個 `-` → 去頭尾 `-`。
2. 結果長度 < 3，或**只含數字** → fallback：`{series}-{event_date}`（例 `race-2027-01-07`、`hyrox-2026-12-06`）。
3. 斬到 ≤ 60 字（喺 `-` 邊界斬，唔好斬斷字）。
4. 撞名（後端 409 或前端已知清單）→ 依次試 `-{event_date 年}`（例 `aia-hyrox-hong-kong-2027`）→ `-2`、`-3`。
5. 站主可**隨時手改**（包括改成 `hk-2027` 這種純自訂）。

**中文標題怎樣處理（實例）**

| title | series | 日期 | 自動建議 | 站主可能想改做 |
|---|---|---|---|---|
| `AIA HYROX Hong Kong` | race | 2027-01-07 | `aia-hyrox-hong-kong` | `hk-2027`／`hongkong-2027` |
| `廣州 HYROX 2026` | race | 2026-11-20 | `hyrox-2026`（`廣州` 被剝走） | `guangzhou-2026`／`gz-2026` |
| `MSW 戶外 HYROX` | hyrox | 每月場 | `msw-hyrox`（第 2 場撞 → `msw-hyrox-2026-12`） | `hyrox-2026-12` |
| `街健花式動態` | hyrox | 2026-12-06 | `hyrox-2026-12-06`（全中文 → fallback） | `street-2026-12` |
| `2027 春季障礙賽` | race | 2027-03-01 | `race-2027-03-01` | `spring-2027` |

> **唔做拼音**（要多一個依賴、多音字仲會錯）；**唔用中文入 URL**。站主想好睇，就喺後台打英文短名（一句話、10 秒）。

### 2.4 URL 規則（改後）

| 現時 | 改後（canonical） | 舊 uuid 連結 |
|---|---|---|
| `/races/<uuid>` | `/races/<slug>` | **仍 200**（同一個 page 檔，見 §2.5） |
| `/races/<uuid>/register` | `/races/<slug>/register` | 仍 200 |
| `/races/<uuid>/prep` | `/races/<slug>/prep` | 仍 200 |
| `/hyrox/<uuid>` | `/hyrox/<slug>` | 仍 200 |
| `/dashboard/rewards/<uuid>` | （Phase D 可選） | 不變 |
| `/admin/hyrox/<uuid>/form` | **唔改**（後台，唔對外） | 不變 |
| `/hyrox/register?event=<uuid>` | （Phase C 可選：收 slug） | 不變 |
| `/training/<date>`、`/v/<code>` | **唔關事**（唔係 uuid） | — |

**唔使改 route 檔名**：`src/app/races/[slug]/**` 個 segment 本身已經叫 `[slug]`；`src/app/hyrox/[id]/**` 個 `[id]` 只係參數名（改唔改名都得，建議唔改，減少 diff）。

### 2.5 解析優先序（一個 page 檔食兩種）

**`src/app/races/_data.ts` `getRace(key)`（`:569-580`）**：

```
1) 先當 slug 搵：races.find(r => r.slug === key)
2) 搵唔到 → 當 uuid 搵：races.find(r => r.id === key)
3) 兩者都冇 → null → page notFound()
```

- `mapRow`（`:405-430`；`slug: id` 喺 `:423`）改：`slug: str(row.slug) ?? id`（**未貼 SQL → 退 id，行為同今日一模一樣**）。
- `Race` 型別（`:63-64`）不變（`slug: string` 仍然必填，只係來源由 `id` 變 `row.slug ?? id`）。
- ⚠️ 注意：**唔可以**把 `slug` 改成 nullable，否則所有 `race.slug` 用法（19 處）都要加 fallback；維持「`race.slug` 一定有個值」嘅不變量最省事。
- 正則判斷唔需要：slug 唔可能等於 uuid（DB CHECK 已禁），直接用 find 兩次就夠（`n` 只有幾場）。
- 其他資料層（`lib/races.ts:222 getRaceBySlugOrId`）如果日後有人用：`isUuid(key) ? .eq("id", key) : .eq("slug", key)`。

**`/hyrox/[id]`（Phase C）**：`src/components/hyrox/data.ts:43-54 loadPastEvent(id)` → 先 `past.find(e => e.id === key || e.slug === key)`，再 `getHyroxEventById(key)`；`getHyroxEventById`（`lib/queries.ts:1230-1251`）第一行 `if (!isUuid(id)) return null` → 要改成「uuid → `.eq("id")`；否則 → `.eq("slug")`」。

### 2.6 資料模型＋SQL 草稿（**唔執行**，全文見 §6）

```sql
alter table public.events add column if not exists slug text;
comment on column public.events.slug is
  '對外短網址代稱（小寫英數＋連字號，2–60 字；全站唯一，race 與 hyrox 共用）；NULL＝前台照舊用 uuid';

alter table public.events drop constraint if exists events_slug_fmt;
alter table public.events add constraint events_slug_fmt check (
  slug is null or (
    length(slug) between 2 and 60
    and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    and slug <> all (array['register','prep','new','edit','admin','api','results','submit'])
    and slug !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  )
);

create unique index if not exists events_slug_key
  on public.events (slug) where slug is not null;

notify pgrst, 'reload schema';
```

- 點解 partial index（`where slug is not null`）而唔用 `unique (slug)`：兩者在 Postgres 都容許任意多個 NULL，但 partial index 意圖寫得白啲、檔細啲；亦係本 repo 慣用寫法（`migration-races.sql` 有 partial unique index 先例）。
- **唔做自動 backfill**：slug 係站主意願（叫 `hk-2027` 定 `aia-hyrox-hong-kong`），migration 唔應該幫佢決定。得幾場賽事，後台逐場打最快。若真要一句示範：見 §6 尾。
- **零 RLS 改動**：`events` 已有 `events_*` policy；加欄唔影響（欄級 grant 無變）。**零新表。零新 policy。**

### 2.7 308 重定向：**唔做**（＋如果站主堅持咁做）

**唔做嘅理由（4 條）**
1. `next.config.ts:61-118` 嘅 `redirects()` 係**靜態列舉**（`source` 寫死），做唔到「uuid → 查 DB 得 slug」。
2. 頁面層 `redirect()`／`permanentRedirect()` 唔可靠：本 repo 有 **`src/app/loading.tsx`**（root 串流外殼），`next.config.ts:52-56` 自己寫明「page 層 redirect 只會變客戶端跳轉，`GET` 回 **200** 唔係 3xx」→ 做唔到真 308。
3. 唯一可以回真 3xx 嘅係 `src/proxy.ts`（已有，Node runtime，可以建 Supabase client）——但 `proxy.ts:105-109` 明確寫住：**公開路徑唔應該為每個訪客建 Supabase client／多打一次 round-trip**。加 uuid→slug 查詢＝每張賽事頁請求多一次 DB 查。
4. 收益細：舊 uuid 連結**照樣開得返**（200），canonical（`page.tsx:158`）已經指去 slug → Google 會收斂到 slug，唔會出現兩個版本都當重複內容。

**如果站主堅持要 308（Phase D 可選，寫明做法）**
- 只喺 `src/proxy.ts` `:83-85` 之前加一段：`/races/<seg>` 且 `UUID_RE.test(seg)` → 查「uuid→slug」map（module 級 `Map`＋TTL 60 秒，抄 `src/lib/schema-probe.ts:127-152` 嘅 cache 寫法；一個 `supabase.from("events").select("slug").eq("id", seg).maybeSingle()`）→ 有 slug 就 `NextResponse.redirect(url, 308)`；冇就放行。
- 只做 `/races/*`（唔做 `/hyrox/*`）；`?query` 要一併帶走。
- 驗收：`curl -I /races/<uuid>` → `308` ＋ `Location: /races/<slug>`；`/races/<slug>` → `200`（唔可以無限重導）。
- **仍然建議唔做**：省唔到嘢，仲多一個查詢喺最熱路徑。

### 2.8 降級（SQL 未貼都唔可以 500）

| 位置 | 未貼 SQL 時行為 |
|---|---|
| `_data.ts` `loadRaces`（`:351-366`） | 加第 0 層：`selectRows(FULL_COLUMNS + ",slug")` 失敗（42703／PGRST204）→ 落返現有 `FULL_COLUMNS` → 行為同今日一模一樣（`slug: id`）。**唔會**跌落 `LEGACY_COLUMNS`（唔會無咗 `album_url` 等欄） |
| `lib/races.ts` `RACE_COLUMNS`（`:64-75`） | 加 `slug`；42703 → 落 `RACE_COLUMNS_LEGACY`（`:76-84`，本身已經係「a 檔之前」清單）→ 前台照跑（slug 由 id 頂） |
| `api/admin/races/_shared.ts` `RACE_EVENT_COLUMNS`（`:91-96`）＋`RACE_NEW_COLUMNS`（`:106`） | 加 `"slug"` → 撞 42703 → 現有 `withoutNewRaceColumns()` 剝走 4 欄重試 `RACE_EVENT_COLUMNS_LEGACY`（`:99-104`）→ 後台表單「網址代稱」欄暫時唔顯示（前端要 `slug ?? ""`，唔可以 `undefined` 直接入 input） |
| `lib/queries.ts` `hyroxEventColumns()`（`:1151-1160`） | 加 `hasColumn("events","slug")`（`src/lib/schema-probe.ts:159`，已有 module cache＋負面 TTL）→ false 就唔加 `,slug` |
| `lib/queries.ts` `RACE_CALENDAR_COLUMNS`（`:1298-1299`） | 同上用 `hasColumn` 拼（呢個係 const，要改做 function 或另加一個 `raceCalendarColumns()`） |
| `src/proxy.ts` | **唔可以靠 `hasColumn`**（proxy 唔應該查 DB）。做法：**冇條件放行 slug 格式**（`SLUG_RE`）；slug 唔存在 → 交返 page notFound（同今日 uuid 唔存在一樣，soft 404 由頁面決定）。**唔會**因為未貼 SQL 而 404 任何正常連結 |

### 2.9 canonical／sitemap／OG／robots

| 項目 | 現況 | 要唔要改 |
|---|---|---|
| `/races/[slug]` canonical | `page.tsx:158` `alternates: { canonical: `/races/${race.slug}` }` | ❌ **唔使改**（`race.slug` 一變真 slug 就自動正確）；✅ 加一句：uuid 版頁面 canonical 會指去 slug 版 → Google 自動收斂 |
| `/races/<slug>/register`、`/prep` | `prep` 有 canonical（`prep/page.tsx:67`）；`register` 冇 canonical（會員頁，`register/page.tsx:73-83` 有 `robots: noindex`） | ❌ 唔使改（`register` 唔應該收錄） |
| `/hyrox/[id]` | **冇 canonical**（grep 0） | ✅ Phase C 順手加 `alternates: { canonical: `/hyrox/${event.slug ?? event.id}` }` |
| `sitemap.ts` | 只列 12 條靜態路由（`:20-33`），**冇任何詳情頁** | ⏸ 唔改。日後想收錄詳情頁＝Phase D（要留意賽事頁 `force-dynamic`） |
| OG | `page.tsx:159-162` 用 title／description；`layout.tsx:47` `metadataBase` 補絕對網址 | ❌ 唔使改 |
| `robots.txt` | `:3-5` disallow `/admin/`、`/api/`、`/dashboard/` | ❌ 唔使改（slug 唔影響） |
| 分享預覽 | 微信／WhatsApp 抓 OG | 改 slug 後分享預覽不變（title／desc 一樣） |

---

## 3. 影響檔案清單

> ⚠️ 下面所有行號係 **2027-01-01 實測**。賽事模組施工仲進行中（`src/app/races/**`、`src/app/dashboard/**` 最近有改動，例如 `_data.ts` 嘅欄位清單已經搬過位），動工前請以 `grep -n` 覆核；**驗收標準以行為為準，行號只係導航**。

### 3.1 必須改（核心 4 個檔）

| 檔案 | 行號 | 改動 |
|---|---|---|
| `supabase/migration-20270101-events-slug.sql`（**新檔**，草稿見 §6） | 全新 | `add column slug`＋CHECK＋partial unique index＋註釋＋回滾註解 |
| `src/proxy.ts` | `:34`、`:35-37`、`:78-85` | ① 新增 `SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/`（長度 2–60）；② `:83-85` races：`return !(UUID_RE.test(seg) || isSlug(seg))`；③ `:78-80` hyrox：同樣放行 slug（同時保留 `HYROX_STATIC_SEGMENTS`）；④ `:34` 保留字清單可同 DB CHECK 對齊（加 `prep`／`new`／`edit`／`api`，或最小改動：只加 slug 放行，保留字由 DB CHECK 擋） |
| `src/app/races/_data.ts` | `:295-315`（現時 `FULL_COLUMNS` ＝ `LEGACY_COLUMNS` ＋ `photographer_note,source_url,source_name`，`:315`）（`LEGACY_COLUMNS`／`FULL_COLUMNS`）、`:351-366`（`loadRaces`）、`:405-430`（`mapRow`）、`:569-581`（`getRace` 找法） | 加 `FULL_PLUS` 第 0 層；`slug: str(row.slug) ?? id`；`getRace` 先搵 slug 再搵 id |
| `src/lib/races.ts` | `:64-75` `RACE_COLUMNS`、`:222-264` `getRaceBySlugOrId` | `RACE_COLUMNS` 加 `slug`；`getRaceBySlugOrId` 改「uuid → eq id；否則 → eq slug」 |

### 3.2 前台連結（改用 slug）—— Phase B

| 檔案 | 行號 | 改動 |
|---|---|---|
| `src/app/dashboard/page.tsx` | `:121-129`（`raceEvents` 型別）、`:133-137`（查 events：`select("id,title,event_date,end_date,body,registration_note")`）、`href` 五處 `:209`／`:223`／`:669`／`:698`／`:715` | events 查詢加 `slug`；`raceEvents` 型別加 `slug: string | null`；`:209`／`:669`／`:698`／`:715` 用 `ev?.slug ?? r.event_id`。`:223` 已經用 `promo.slug`（`getPromoRace` → `_data.ts`，自動正確） |
| `src/app/dashboard/records/page.tsx` | `:233-236`（查 events：`select("id,title,event_date,end_date")`）、`:308` | 同上加 `slug`；`titles` Map 值型別加 `slug: string | null`；`href` 用 `ev?.slug ?? r.event_id` |
| `src/app/events/page.tsx` | `:296`、`:297` | `raceToViews()` 用 `event.slug ?? event.id` |
| `src/app/page.tsx`（首頁） | `:247`、`:248` | 同上（同一個轉換） |
| `src/app/training/[date]/page.tsx` | `:250` | 用 `row.slug ?? row.id` |
| `src/components/schedule/ScheduleCalendar.tsx` | `:390`、`:497` | `ScheduleSessionView` 加 `slug?: string | null`；`session.cta?.href` 已有（由 `events/page.tsx` 砌），fallback 用 `firstRace.slug ?? firstRace.id` |

### 3.3 資料層（要令 slug 出現在「來源」）

| 檔案 | 行號 | 改動 |
|---|---|---|
| `src/lib/queries.ts` | `:1151-1160` `hyroxEventColumns()` | 加 `hasColumn("events","slug")` → 拼 `,slug` |
| `src/lib/queries.ts` | `:1282-1299` `CalendarRaceRow` + `RACE_CALENDAR_COLUMNS` | 型別加 `slug?: string | null`；欄位清單改成會探測（`raceCalendarColumns()`） |
| `src/lib/types.ts` | `RaceEvent`／`HyroxEvent`／`HyroxPastEvent` | 加 `slug?: string | null` |
| `src/app/api/admin/races/_shared.ts` | `:91-96`、`:99-104`、`:106`、`:359-366` 附近 | `RACE_EVENT_COLUMNS` 加 `,slug`；`RACE_NEW_COLUMNS` 加 `"slug"`；`parseRaceFields` 加 `slug` 白名單＋格式／保留字驗證（見 §3.4） |

### 3.4 後台（Phase A）

| 檔案 | 行號 | 改動 |
|---|---|---|
| `src/app/api/admin/races/_shared.ts` | `parseRaceFields`（`:275` 起，`put(...)` 一列一欄） | 加 `slug`：`takeText` 之後再驗格式；空字串 → `null`；唔合格式 → `fields.slug = "網址代稱只接受小寫英文字母、數字與單一連字號（2–60 字）。"`；保留字 → `fields.slug = "這個網址代稱是系統保留字，請改用其他。"` |
| `src/app/api/admin/races/route.ts`（POST） | `:87-89`（insert＋LEGACY 重試） | `23505` → `jsonConflict("這個網址代稱已被使用。")` |
| `src/app/api/admin/races/[id]/route.ts`（PATCH） | `:122-127` | 同上 23505 → 409 |
| `src/app/api/admin/races/[id]/duplicate/route.ts` | `:137-139`（讀來源）、`:183-186`（複製欄位）、`:203-207`（插入） | **唔可以複製 slug**（撞唯一鍵）→ 複製後 `slug: null`，由站主自己填 |
| `src/app/admin/events/RaceForm.tsx` | `:98`（表單型別）、`:155`（初始值）、`:235-236`（送出 payload）、`:284-310`（前置校驗）、`:729-760`（「官方資料」區塊） | 加「網址代稱」輸入框（`id="rf-slug"`、`data-field="slug"`、`maxLength={60}`、placeholder `例：hk-2027`）＋「自動建議」掣（用 §2.3 算法由 `form.title` 算）＋細字提示「留空＝沿用系統編號；一旦發出去就唔建議再改」；即時預覽 `https://www.mswmacau.com/races/<slug>` |
| `src/app/admin/events/RacesAdmin.tsx` | 列表卡（可選） | 顯示 `/races/<slug>` 一行（方便複製）；唔做都得 |

### 3.5 可選（Phase C／D）

| 檔案 | 行號 | 改動 |
|---|---|---|
| `src/components/hyrox/data.ts` | `:43-54` `loadPastEvent` | 先按 slug 搵、再按 id 搵 |
| `src/lib/queries.ts` | `:1230-1251` `getHyroxEventById` | 非 uuid 用 `.eq("slug")`（改名 `getHyroxEventBySlugOrId`，舊名 re-export） |
| `src/app/hyrox/page.tsx` | `:201、:251、:342、:367、:417` | 用 `e.slug ?? e.id` |
| `src/app/hyrox/register/page.tsx` | `:225` | 用 `endedEvent.slug ?? endedEvent.id` |
| `src/app/hyrox/[id]/page.tsx` | `:74-88`（metadata） | 加 `alternates.canonical`（§2.9） |
| `src/app/admin/hyrox/.../form` 連結（5 個檔） | 見 §1.4 C | ⏸ 唔建議改（後台） |
| `src/app/dashboard/rewards/[id]/page.tsx` | `:26-27`、`:36` | ⏸ Phase D：`rewards` 要另一個欄位（`rewards.name` 亦係中文） |
| `src/proxy.ts`（308 分支） | 見 §2.7 | ⏸ Phase D 可選 |

### 3.6 明確唔改

- 任何 `src/app/api/**` 路徑與 client `fetch()`（全部 `/api/.../<uuid>` 保持不變）。
- `src/app/v/[code]/page.tsx`、`src/app/training/[date]/page.tsx` 路由本身。
- `src/app/races/[slug]/*` 三個 page 檔**嘅頁面內容**（`getRace` 支援咗就自動通；只有 `page.tsx:158` canonical 已經係 `race.slug` 唔使動）。
- `race_registrations`／`race_entries`／`race_categories` 等子表：唔加 slug（唔對外）。
- `robots.txt`、`sitemap.ts`、`layout.tsx` metadataBase、OG。
- `package.json`：**零新依賴**（唔用 slugify／pinyin）。

---

## 4. 分期任務清單（每項附可驗證嘅驗收標準）

> 假設：Phase A 先落地（SQL 由站主貼）。以下全部要 390×844 與 1440×900 兩個闊度實測、console 0 error。

### Phase A — 資料層＋後台（3 個 commit 內可完成）

| # | 任務 | 檔案 | 驗收標準 |
|---|---|---|---|
| A-1 | SQL 入 repo（交站主貼） | `supabase/migration-20270101-events-slug.sql`（新） | ① 連續貼兩次都成功；② §7 嘅 s-1～s-7 全部符合預期；③ 貼完 `select slug from events` 全部係 `NULL`（唔會偷偷改資料） |
| A-2 | 後台白名單＋驗證 | `api/admin/races/_shared.ts`（`parseRaceFields`） | ① PATCH `{slug:"hk-2027"}` → 200、DB 值 `hk-2027`；② `{slug:"HK 2027"}` → 400 `fields.slug`；③ `{slug:"register"}` → 400 `fields.slug`；④ `{slug:""}` → 200 且 DB `NULL`；⑤ `{slug:"5ea0b038-31d0-4c9f-bd84-622a63e691ed"}`（uuid 形）→ 400；⑥ `{slug:"a".repeat(61)}` → 400 |
| A-3 | 撞名 409 | `api/admin/races/route.ts`、`[id]/route.ts`、`duplicate/route.ts` | ① 兩個賽事填同一個 slug → 第二個 409 中文訊息（唔係 500）；② `duplicate` 出嚟嘅新場 `slug` 係 `NULL`（唔會撞） |
| A-4 | 後台表單欄位 | `RaceForm.tsx` | ① 編輯模式見到「網址代稱」欄，值正確預填；② 按「自動建議」→ `AIA HYROX Hong Kong` 出 `aia-hyrox-hong-kong`；`街健花式動態` 出 `hyrox-<日期>`；③ 留空儲存 → 200（DB `NULL`）；④ 撞名 → 表單顯示 409 訊息；⑤ SQL 未貼（模擬）→ 表單冇呢一欄、其他欄位正常、儲存仍 200 |

### Phase B — `/races/*` 前台（本期主打）

| # | 任務 | 檔案 | 驗收標準 |
|---|---|---|---|
| B-1 | `_data.ts` 支援 slug | `src/app/races/_data.ts` | ① 賽事 A 設 `slug='hk-2027'` → `GET /races/hk-2027` 200 且標題正確；② `GET /races/5ea0b038-…`（同場 uuid）**仍然 200**；③ 兩者 HTML 內 `<link rel="canonical">` 都係 `/races/hk-2027`；④ 亂打 `/races/no-such-slug` → 404（唔係 500）；⑤ SQL 未貼 → `/races/<uuid>` 照舊 200 |
| B-2 | `lib/races.ts` | `RACE_COLUMNS`、`getRaceBySlugOrId` | ① 函式傳 slug → 回該場；傳 uuid → 回該場；傳亂字 → `null`（唔 throw） |
| B-3 | proxy 放行 slug | `src/proxy.ts` | ① `curl -I /races/hk-2027` → **200**（唔再係 404 rewrite）；② `/races/no-such-slug` → 頁面 notFound（錄實際 HTTP 碼；因為 `root loading.tsx` 串流，可能係 200＋not-found UI，屬既有 M-10 行為，唔係本方案新增）；③ `/races/<uuid>` → 200；④ `/races/hk-2027/prep`、`/races/hk-2027/register` → 200（3 段路徑本身唔受 proxy 檢查）；⑤ `/hyrox/register` 仍然入到靜態註冊頁（唔可以被動態 slug 搶）；⑥ `/hyrox/<uuid>` → 200 |
| B-4 | 6 個檔改用 slug 出連結 | dashboard、records、events、page、training/[date]、ScheduleCalendar（§3.2） | ① 首頁、`/events` 月曆、`/dashboard`、`/dashboard/records`、`/training/<date>` 全部 `/races/<slug>`（HTML grep 唔到 `/races/<uuid>`）；② 未有 slug 嘅賽事（slug NULL）→ 連結退回 uuid，仍然 200 |
| B-5 | 驗收（一輪） | — | ① 由 `/races` 列表點入詳情 → URL 係 slug；② 詳情頁「報名」→ `/races/<slug>/register` → 提交表單成功；③ 詳情頁「賽前須知」→ `/races/<slug>/prep` 正常；④ 會員中心「查看／修改報名」→ `/races/<slug>/register` 且表單已預填；⑤ 用舊 uuid 連結逐頁試（詳情／register／prep）→ 全部 200；⑥ 兩個闊度、console 0 error |

### Phase C — `/hyrox/*` 前台

| # | 任務 | 檔案 | 驗收標準 |
|---|---|---|---|
| C-1 | hyrox 資料層支援 slug | `queries.ts`（`hyroxEventColumns`、`getHyroxEventById`）、`components/hyrox/data.ts` | ① 某 hyrox 場設 slug → `/hyrox/<slug>` 200；② `/hyrox/<uuid>` 仍 200；③ 相片區／活動資訊唔變 |
| C-2 | hyrox 連結（5 個檔 9 處） | `hyrox/page.tsx`、`events/page.tsx`、`hyrox/register/page.tsx`、`page.tsx`、`training/[date]/page.tsx` | ① 首頁／`/hyrox`／月曆嘅往期場次連結係 slug；② `?event=` 維持 uuid（唔改，唔會爆） |
| C-3 | metadata canonical | `hyrox/[id]/page.tsx` | ① `<link rel=canonical>` 指 `/hyrox/<slug>` |

### Phase D — 可選（唔建議現階段做）

| # | 任務 | 驗收標準 |
|---|---|---|
| D-1 | `src/proxy.ts` uuid→slug 308（§2.7） | `curl -I /races/<uuid>` → 308 → `/races/<slug>`；`/races/<slug>` 200；唔可以無限重導 |
| D-2 | `/dashboard/rewards/[id]` slug 化（`rewards.slug` 欄） | 同 B 咁驗；`rewards` 要另支 migration |
| D-3 | `sitemap.ts` 收錄詳情頁 | sitemap 含 `/races/<slug>`，全部 200 |

---

## 5. 風險與對策

| # | 風險 | 影響 | 對策 |
|---|---|---|---|
| 1 | **忘記改 `src/proxy.ts`** | 所有 slug URL 即時 404（rewrite 到 `/not-found-page`） | Phase B 的 B-3 係**硬前置**；驗收一定要 `curl -I /races/<slug>` 見到 200 |
| 2 | **改咗 slug（已發出去之後）** | 之前貼落群組嘅 slug 連結 404 | ① 後台欄位旁寫明「一旦發出去就唔建議再改」；② 改嘅時候喺儲存成功訊息加提示（可選）；③ **uuid 連結永遠有效**（id 唔會變）→ 至少有退路；④ 唔做 alias 表（`events_slug_history`）—— 過度設計，唔值得 |
| 3 | slug 撞名 | 第二個儲存 409 | 訊息直接用「這個網址代稱已被使用。」；自動建議會加 `-{年}`／`-2` |
| 4 | slug 撞保留字（`register` 等） | `/hyrox/register` 被搶 | DB CHECK 擋（就算繞過 API 都寫唔入）＋ API 400 ＋ `proxy.ts:34` 靜態清單 |
| 5 | 未貼 SQL 就上代碼 | `/races/<slug>` 404（因為搵唔到）、後台冇欄位 | 降級見 §2.8：uuid 照舊 200、前台 `slug: id`；**次序建議：先貼 SQL（A-1）→ 部署代碼** |
| 6 | 只改一半（`_data.ts` 改咗，`queries.ts` 冇改） | 首頁／月曆／dashboard 連結仲係 uuid（唔會爆，但新舊並存） | B-4 驗收要逐頁 grep（唔可以只睇 `/races` 列表） |
| 7 | 中文 URL 誘惑 | 站主要求「中文名都出得」 | 已寫明唔做（§2.2／§2.3）；如站主真係堅持中文 slug，DB CHECK 要放寬到 `[\p{L}0-9-]`、`proxy.ts` 要 decode 再驗、分享預覽會變 `%E9%A6%99…` → **唔建議**，要另出細則 |
| 8 | SEO 重複內容（uuid 與 slug 同時 200） | Google 可能收錄 uuid 版 | 兩版都有 `canonical` 指 slug（`page.tsx:158` 已做，只要 `race.slug` 係真 slug）；另外 `sitemap.ts` 冇詳情頁，唔會主動推 uuid |
| 9 | `hasColumn` 負面快取 | 貼 SQL 後最長要等 TTL 才轉 true | 已有機制（`schema-probe.ts` 負面 TTL）；前台主要路徑唔靠 `hasColumn`（靠 `selectRows` 嘅 try-cascade），即貼即生效 |
| 10 | 舊文檔／截圖指「slug 一律用 id」 | 之後維護的人混淆 | 更新 `_data.ts:19-20`、`:63-64`、`:422-423` 三處註釋（隨 B-1 一齊改） |

---

## 6. 附錄 A：SQL 草稿全文（**未執行**，可貼）

```sql
-- =============================================================
-- migration-20270101-events-slug.sql  【草稿／未執行】
-- events.slug：對外可讀短網址代稱（/races/<slug>、/hyrox/<slug>）
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上
-- 幂等：add column if not exists／drop … if exists／create … if not exists
-- 依賴：supabase/schema-r6.sql（public.events）
-- 唔改任何既有資料列：slug 一律 NULL，由後台逐場填（見方案 §2.6）
-- 零新表、零 RLS／policy 改動（加欄自動繼承 events 既有 policy）
-- 回滾：見檔尾註解
-- =============================================================

-- §0 前置檢查（fail-fast）
do $$
begin
  if to_regclass('public.events') is null then
    raise exception '找不到 public.events：請先執行 supabase/schema-r6.sql';
  end if;
end $$;

-- §1 欄位（可空：NULL＝前台照舊用 uuid）
alter table public.events add column if not exists slug text;

comment on column public.events.slug is
  '對外短網址代稱（小寫英數＋單一連字號，2–60 字；全站唯一，race 與 hyrox 共用 namespace）；NULL＝前台照舊用 uuid';

-- §2 格式護欄
--   · 只准 [a-z0-9-]，首尾唔可以係 -，唔可以連續 --
--   · 唔准保留字（/hyrox/register 等靜態路由；對齊 src/proxy.ts 的 HYROX_STATIC_SEGMENTS）
--   · 唔准 uuid 形狀（避免同「用 id 查」撞語意）
alter table public.events drop constraint if exists events_slug_fmt;
alter table public.events add constraint events_slug_fmt check (
  slug is null or (
    length(slug) between 2 and 60
    and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    and slug <> all (array['register', 'prep', 'new', 'edit', 'admin', 'api', 'results', 'submit'])
    and slug !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  )
);

-- §3 唯一（NULL 可以多個，所以用 partial unique index）
create unique index if not exists events_slug_key
  on public.events (slug)
  where slug is not null;

-- §4（刻意唔做）自動 backfill
--   slug 係站主意願（hk-2027 定 aia-hyrox-hong-kong；中文名要人決定），migration 唔代佢決定。
--   要一句示範（逐場執行，唔好一次過跑）：
--     update public.events set slug = 'hk-2027' where id = '<uuid>' and slug is null;
--   跑之前先查有冇人用咗：
--     select id, title, slug from public.events order by event_date;

-- §5 通知 PostgREST 重載 schema（唔做就要等，前台會一直 42703）
notify pgrst, 'reload schema';

-- =============================================================
-- 回滾（只寫註解，唔執行；次序：先拆索引，再拆約束，最後拆欄）
-- =============================================================
-- drop index if exists public.events_slug_key;
-- alter table public.events drop constraint if exists events_slug_fmt;
-- alter table public.events drop column if exists slug;
-- notify pgrst, 'reload schema';
-- =============================================================
```

---

## 7. 附錄 B：驗證 SQL（貼完之後逐條跑）

```sql
-- s-1 欄位在（預期 1 列：slug / text / YES）
select column_name, data_type, is_nullable
  from information_schema.columns
 where table_schema = 'public' and table_name = 'events' and column_name = 'slug';

-- s-2 CHECK 在（預期見到 slug IS NULL OR …）
select conname, pg_get_constraintdef(oid) as def
  from pg_constraint
 where conrelid = 'public.events'::regclass and conname = 'events_slug_fmt';

-- s-3 partial unique index 在（預期見到 WHERE (slug IS NOT NULL)）
select indexname, indexdef
  from pg_indexes
 where schemaname = 'public' and tablename = 'events' and indexname = 'events_slug_key';

-- s-4 行為：合法（預期 UPDATE 1）
update public.events set slug = 'hk-2027' where id = '<uuid>' and slug is null;
-- s-5 行為：唔合法（預期全部 23514 違反 events_slug_fmt）
update public.events set slug = 'HK 2027'    where id = '<uuid>';  -- 大寫＋空格
update public.events set slug = '-hk'        where id = '<uuid>';  -- 開頭連字號
update public.events set slug = 'hk--2027'   where id = '<uuid>';  -- 連續連字號
update public.events set slug = 'h'          where id = '<uuid>';  -- 太短（1 字）
update public.events set slug = 'register'   where id = '<uuid>';  -- 保留字
update public.events set slug = '5ea0b038-31d0-4c9f-bd84-622a63e691ed' where id = '<uuid>'; -- uuid 形

-- s-6 行為：撞名（預期 23505 違反 events_slug_key）
--   先將另一場 id 設成同一個 slug：
update public.events set slug = 'hk-2027' where id = '<另一個 uuid>';

-- s-7 多個 NULL 唔算撞（預期成功）
update public.events set slug = null where id in ('<uuid A>', '<uuid B>');

-- s-8 睇現況（貼完應該全部 NULL）
select id, title, series, event_date, slug from public.events order by event_date;
```

---

## 8. 附錄 C：行號覆核表（俾白客／方砚核對用）

| 事實 | 位置 |
|---|---|
| events 表定義（無 slug） | `supabase/schema-r6.sql:16-38` |
| 站內唯一既有 slug 欄（另一個表） | `supabase/migration-training-schedule.sql:38` |
| 「events 沒有 slug 欄位」註釋 | `src/app/races/_data.ts:19-20`、`:63-64`、`:422-423` |
| `getRace` 現時用 `r.slug === key` 搵 | `src/app/races/_data.ts:569-581` |
| `loadRaces` 4 層降級 | `src/app/races/_data.ts:351-366`（`FULL` `:315`、`LEGACY` `:295-312`、`MID` `:317-329`、`BASE` `:330-341`） |
| `getRaceBySlugOrId` 只收 uuid（且冇呼叫者） | `src/lib/races.ts:222-224`；呼叫者：無 |
| `RACE_COLUMNS` / `RACE_COLUMNS_LEGACY` | `src/lib/races.ts:64-75` / `:76-84` |
| `proxy.ts` 擋非 uuid 的 `/races/*`、`/hyrox/*` | `src/proxy.ts:63-88`（`:83-85` races、`:78-80` hyrox）、`:98-103` 404 rewrite、`:201-210` matcher |
| `HYROX_STATIC_SEGMENTS` | `src/proxy.ts:34` |
| `next.config.ts` 308 只係靜態列舉；`loading.tsx` 令 page redirect 變 200 | `next.config.ts:46-118`（說明 `:52-56`）；`src/app/loading.tsx` 存在 |
| 前台「唔好為公開頁建 Supabase client」 | `src/proxy.ts:105-109` |
| Next 16 已把 middleware 改名 proxy（Node runtime） | `src/proxy.ts:2-11`；官方升級指南「middleware to proxy」（nextjs.org/docs/app/guides/upgrading/version-16） |
| `hasColumn` 探測（可重用） | `src/lib/schema-probe.ts:159-169` |
| `hyroxEventColumns()` 用 `hasColumn` | `src/lib/queries.ts:1151-1160` |
| `RACE_CALENDAR_COLUMNS`／`CalendarRaceRow` | `src/lib/queries.ts:1298-1299`／`:1282-1293` |
| `getHyroxEventById` 只收 uuid | `src/lib/queries.ts:1230-1232` |
| `loadPastEvent` 按 id 搵 | `src/components/hyrox/data.ts:43-54` |
| 後台白名單欄清單 | `src/app/api/admin/races/_shared.ts:91-96`（`RACE_EVENT_COLUMNS`）、`:99-104`（LEGACY）、`:106`（`RACE_NEW_COLUMNS`）、`:109-115`（`withoutNewRaceColumns`） |
| `parseRaceFields` 加欄位嘅位置 | `src/app/api/admin/races/_shared.ts:359-366` |
| 後台表單「官方資料」區塊 | `src/app/admin/events/RaceForm.tsx:729-760`（`:98`／`:155`／`:235-236`／`:284-310` 是型別／初始／payload／校驗） |
| `duplicate` 複製欄位（唔可以複製 slug） | `src/app/api/admin/races/[id]/duplicate/route.ts:183-186` |
| canonical 已經係 `race.slug` | `src/app/races/[slug]/page.tsx:158` |
| `/prep` canonical | `src/app/races/[slug]/prep/page.tsx:67` |
| `sitemap.ts` 只有靜態路由 | `src/app/sitemap.ts:20-33` |
| `robots.txt` disallow | `public/robots.txt:3-5` |
| `metadataBase` | `src/app/layout.tsx:47` |
| 舊方案記錄線上賽事 uuid 連結 | `docs/plan-20261221-hyrox-hub-and-races.md:96` |
