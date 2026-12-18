# 2026-12-18 上線驗收報告：排行榜／HYROX 控制台／報名彩帶／教練頭像群

- **被測版本**：`https://www.mswmacau.com`，`GET /api/health` → `{"ok":true,"db":"ok","version":"8b8a864","mode":"deep"}`（與 `git log -1` 的 `8b8a864` 一致）
- **驗收人**：秦戈（測試工程師）
- **驗收時間**：2026-12-18 09:20–09:40（UTC+8）
- **驗收依據**：`docs/plan-20261218-leaderboard-hyrox-ui.md`（第二版，§0 需求／§1.5、§2.5、§3.4、§4.4、§5.5、§6.4 驗收標準）
- **本輪只讀不寫**：未改動任何 `src/`、`supabase/` 檔案；未向資料庫或站內寫入任何資料列；新增產出僅本報告與 `docs/qa-20261218-shots/`（19 張截圖）
- **測試工具**：`curl`（匿名 REST，`.env.local` 的 `NEXT_PUBLIC_SUPABASE_URL`／`NEXT_PUBLIC_SUPABASE_ANON_KEY`）、Playwright 1.58.1 Chromium headless（`1280×900`、`1440×900`、`1024×900`、`768×900`、`390×844`，`isMobile/hasTouch` 另開 context）

---

## 一、測試範圍

| 類別 | 內容 |
| :--- | :--- |
| 資料層 | 匿名 REST：`monthly_leaderboard`、`monthly_running_stats`、`public_leaderboard`、`app_settings`、`coaches` |
| 前台頁面 | `/leaderboard`（含 `?m=` 各值）、`/`、`/hyrox/results`（含 `?d=`／`?s=` 8 站）、`/coaches` |
| 互動行為 | 頭像群 hover／focus／click／手機點擊；HYROX 篩選器 tab 順序；月份切換與非法參數 |
| 後台與 API | `/api/admin/coaches`（GET／POST／DELETE／PUT，未登入與偽造 Bearer）；`route.ts`／`CoachManager`／`ImageCropDialog`／`AssetUploader`／`queries.ts` 碼審 |
| 彩帶 | `confetti.ts` 與 5 個接入點碼審＋線上 JS bundle 實物比對 |
| 全站回歸 | 11 條主路由 HTTP 狀態 |

**未使用測試帳號**（沒有可用的會員／管理員測試會話，且本輪需求會寫入真實報名／教練資料，故涉及登入的項目改碼審或標「未測」，見第六節）。

---

## 二、執行摘要

| 層面 | 用例數 | 通過 | 失敗 | 未測 |
| :--- | :---: | :---: | :---: | :---: |
| 功能（線上實測） | 46 | 45 | 1 | 0 |
| 邊界（線上實測） | 7 | 7 | 0 | 0 |
| 安全（線上實測） | 8 | 8 | 0 | 0 |
| 碼審（對照線上 bundle；非實機點擊） | 11 | 11 | 0 | 0 |
| 需登入／需後台資料才能實測 | — | — | — | 7 項 |

- **P0 = 0**
- P1 = 1（`/coaches` 頭像浮層被 hero 的 `overflow-hidden` 裁切，CTA 整段不可見）
- P2 = 1（768–1023 站別 pill 英文截字，既有現象、本輪 +1px 稍惡化）
- P3 = 1（`PUT /api/admin/coaches` 未鑑權即回 405，既有行為、非本輪引入）

**一句話結論**：7 項需求＋2 項調整的主體都已上線且可實測通過（月榜資料恢復、標題文案、HYROX 控制台改版、教練頭像群與錨點、API 鑑權），但 `/coaches` 的懸停浮層有 1 個 P1 視覺缺陷，需修復後回歸。

> **更新（`b7bad33` 複驗後）**：上表「失敗 1」即 P1-1；該項與 P2-1、P3-1 已於 `b7bad33` 修復並回歸通過，最終結論改為**可以交付**（見第八節 8.2 與第九節附錄）。以下第三至八節為 `8b8a864` 首驗原始記錄。

---

## 三、逐項結果表（1–12）

### A. 資料層（匿名 REST）

| # | 測項 | 驗法 | 結果 | 證據 |
| :-: | :--- | :--- | :-: | :--- |
| 1 | 匿名讀 `monthly_leaderboard` | 實測 | **通過** | `HTTP 200`、`Content-Range: 0-4/*`，回 5 列：`{"public_code":"7cfb2e31","period_month":"2026-12","total_km":126.41,"runs":2,"display_name":"Nikolai Chow","points":366}` …；各月列數（`Prefer: count=exact`）：2026-12 = **13**、2026-11 = **1**、2026-10 = **1**、2026-09 = 0 |
| 2 | 匿名讀 `monthly_running_stats` 仍被拒 | 實測 | **通過** | `HTTP 401`，body：`{"code":"42501","message":"permission denied for view monthly_running_stats"}`（權限未被本輪放寬） |
| 3 | 匿名讀 `public_leaderboard` 不受影響 | 實測 | **通過** | `HTTP 200`，`[{"public_code":"92ed1785","display_name":"MenMen Cotton",...,"points":200},…]` |
| 4 | `app_settings.site_pages.leaderboard.page_title` | 實測 | **通過** | `HTTP 200`：`[{"key":"site_pages","leaderboard":{"page_title": "每月累積跑步排行榜", "empty_month": "本月尚無已確認紀錄，成為第一位上榜者。"}}]` |
| 5 | `coaches.avatar_path` 欄位可讀 | 實測 | **通過** | `HTTP 200`：`[{"id":"b456ce0c-29c6-4753-b61c-e4901baa8faf","name":"FLY哥","avatar_path":null,"photo_path":null,"is_visible":true}]`（欄位存在、目前為 null，與方案 V2 預期一致） |

實測命令（節錄）：

```bash
curl -s "$SB_URL/rest/v1/monthly_leaderboard?select=public_code,period_month,total_km,runs,display_name,points&order=period_month.desc,total_km.desc&limit=5" \
  -H "apikey: $SB_KEY" -H "Authorization: Bearer $SB_KEY"
# HTTP 200  Content-Range: 0-4/*
# [{"public_code":"7cfb2e31","period_month":"2026-12","total_km":126.41,"runs":2,"display_name":"Nikolai Chow","points":366}, ...]

curl -s -o /dev/null -w "%{http_code}" "$SB_URL/rest/v1/monthly_running_stats?select=*&limit=1" \
  -H "apikey: $SB_KEY" -H "Authorization: Bearer $SB_KEY"
# 401
```

補充：`monthly_leaderboard` 用 `select=*` 只回 7 個欄位（`public_code, period_month, total_km, runs, display_name, avatar_url, points`），**未暴露 `id`／`user_id`**，與方案 §1.3 一致。

### B. 前台頁面

| # | 測項 | 驗法 | 結果 | 證據 |
| :-: | :--- | :--- | :-: | :--- |
| 6 | `/leaderboard` 新標題＋月榜有資料 | 實測（curl HTML + Playwright 1280／390） | **通過** | 見下方「6. 證據」 |
| 7 | 首頁 h2 同步 | 實測 | **通過** | 見下方「7. 證據」 |
| 8 | `/hyrox/results` 刪 pill、回程提示、分組樣式 | 實測（curl + Playwright 5 檔寬度） | **通過** | 見下方「8. 證據」 |
| 9 | `/coaches` 頭像群 | 實測（curl + Playwright） | **通過** | 見下方「9. 證據」 |
| 10a | 頭像 hover 抬起／浮層 | 實測（Playwright） | **部分通過 → P1-1** | 抬起＋紅圈＋名字／簡介正常；**浮層被裁切、CTA 不可見**（第四節 P1-1） |
| 10b | 頭像 focus／鍵盤 | 實測 | **通過** | `:focus-visible` 命中、`data-active` 生效、白＋鈷藍雙圈、浮層可見 |
| 10c | 點擊頭像跳 `#coach-1` | 實測 | **通過** | `location.hash = "#coach-1"`、卡片 `animationName = coach-target-flash`、`cardTop = 119.2`（> Nav 80px 不被遮）、reload 後仍停在 `#coach-1` |
| 10d | 手機觸控（390） | 實測 | **通過** | 浮層 `display:none`；tap → `#coach-1`、`cardTop = 96.1`（Nav 高 65px） |
| 10e | 鄰居讓開 `is-prev`／`is-next` | — | **未測** | 線上只有 1 位教練（FLY哥），無法產生鄰居；碼審確認 `CoachAvatarGroup.tsx:140-141` 有 `is-prev`／`is-next` 與 CSS 位移規則 |
| 10f | 報名彩帶 5 個成功點 | 碼審＋線上 bundle 核對 | **碼審通過，未實機點擊** | 見「10f. 彩帶」 |
| 11 | 未登入打 `/api/admin/coaches` | 實測 | **通過** | `GET → 401 {"ok":false,"error":"登入逾期，請重新登入。","code":"UNAUTHENTICATED"}`；`POST → 401`（即使 body 帶 `"avatar_path":"https://evil.example/x.jpg"`）；偽造 Bearer → 401；`DELETE → 401`；`PUT → 405` |
| 12 | `avatar_path` 驗證／降級／裁剪接線 | 碼審 | **通過** | 見「12. 證據」 |

#### 6. 證據（`/leaderboard`）

`<title>`：`每月累積跑步排行榜 | MSW 街健館`

```html
<h1 class="display-xl lg:col-span-7 lg:-ml-[3vw] lg:w-[112%]">
  <span class="block text-white">每月累積</span>
  <span class="block text-white"><mark class="run-mark">跑步</mark>排行榜</span>
  <span aria-hidden="true" class="hero-en">MONTHLY RUNNING RANKINGS</span>
</h1>
<p class="text-base leading-relaxed text-white/70 lg:col-span-5">每月重新起算：只計當月經後台確認的跑步里程。累積總榜則是會員歷來累積的總里程與積分，兩張榜分開排名。</p>
```

```html
<div class="min-w-0">
  <p class="text-[11px] font-bold uppercase tracking-[0.2em] text-white/55 tnum">Monthly · <!-- -->2026 年 12 月</p>
  <h2 class="display-xl mt-1.5">每月累積<mark class="run-mark">跑步</mark>排行榜</h2>
</div>
<span class="text-[11px] font-semibold uppercase tracking-[0.22em] text-white/45">目標 <!-- -->300<!-- --> km</span>
```

- 月榜區塊實際資料（Playwright `innerText`）：`MONTHLY · 2026 年 12 月 / 每月累積跑步排行榜 / 目標 300 KM / 01 Nikolai Chow 126.4 KM 2 次提交 · 366 積分 / 02 大哈 85.3 KM / 03 大和 79.1 KM / 04 高佬 …`（頒獎台 3 張＋第 4 名起 ledger，**不再出現「本月尚無已確認紀錄」**，`document.body.innerText.includes('本月尚無已確認紀錄') === false`）
- 第二個 h2：`累積總榜`（未動）
- `?m=2026-12` 與預設 URL 內容一致（兩份 HTML 各含 4 次 `Nikolai Chow`／`大哈`／`大和`／`高佬`，0 次空狀態文案）
- 計算樣式（1280）：`mark.run-mark` → `color: rgb(255,45,45)`、`background-color: rgba(0,0,0,0)`、`background-image: linear-gradient(rgba(0,0,0,0) 66%, color(srgb 0.890196 0 0.105882 / 0.6) 66%, …93%, …)`、`font-size: 72px`（390 時 36px）；`.hero-en` → `color: rgba(0,0,0,0)` + `-webkit-text-stroke: 1px color(srgb 1 1 1 / 0.36)`
- 390：`document.documentElement.scrollWidth = 390 = clientWidth`，h1 三行各自高 33.1px，無「跑／步」破字（截圖 `docs/qa-20261218-shots/shot-leaderboard-390.png`）
- console error：0

#### 7. 證據（首頁）

```html
<h2 class="pub-head-title">
  <span class="text-accent-blue block text-[0.4em] font-semibold uppercase tracking-[0.22em]">2026 年 12 月</span>
  <span class="block">每月累積<mark class="run-mark">跑步</mark>排行榜</span>
</h2>
<p class="mt-4 max-w-sm text-sm leading-relaxed text-white/70">當月經後台確認的跑步里程排序，每月重新起算。</p>
```

- 區塊 `innerText`：`01 Nikolai Chow 126.4 KM / 02 大哈 85.3 KM / 03 大和 79.1 KM / 04 高佬 76.9 KM / 05 Nat 45.7 KM`（5 列）
- `document.body.innerText.includes('排行榜準備中') === false`
- `mark.run-mark` computed `color: rgb(255,45,45)`（截圖 `shot-home-ranking-1280.png`）

#### 8. 證據（`/hyrox/results`）

- 全頁 `innerText` 不含「總完賽榜」（HTML 檢索計數 **0**）；`?s=skierg`、`?d=all&s=skierg`、`?d=men_open&s=rowing` 亦為 0
- 預設視圖：

```html
<div class="card-dark p-4 md:p-5">
  <div class="hyrox-grp space-y-2.5">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <p class="hyrox-grp-title">比賽類別</p>
      <span class="text-[12px] text-white/50 md:hidden">左右滑動切換組別</span>
      <span class="hidden text-[12px] text-white/50 md:inline">共 <!-- -->12<!-- --> 個組別 · 點選篩選</span>
    </div>
    …
  <div class="hyrox-grp space-y-2.5">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <p class="hyrox-grp-title">8 站單項榜</p>
      <span class="text-[12px] leading-relaxed text-white/50">點任一站點查看單站排名</span>
```

- 站別視圖（`?s=skierg`）：

```html
<span class="text-[12px] leading-relaxed text-white/50">
  <span class="block">目前查看：<!-- -->SkiErg<!-- --> <!-- -->滑雪機</span>
  <span class="block text-white/40">再點一次同一站別，返回完賽榜</span>
</span>
```

- 回程連結：`?s=skierg` 時該站 pill `aria-current="true" href="/hyrox/results"`；`?d=men_open&s=rowing` 時 `href="/hyrox/results?d=men_open"`（保留 `d`）；8 站逐站（`skierg, sled_push, sled_pull, burpee_broad_jump, rowing, farmers_carry, sandbag_lunge, wall_ball`）全部 `HTTP 200` 且回程 href 正確
- 完賽榜視圖 8 個站 pill **均無** `aria-current`（只有預設挑中的組別 chip 有，屬既有行為）

**§4 字級與分組（Playwright 計算樣式，5 檔寬度結果一致）**

| 位置 | 預期 | 實測 |
| :--- | :--- | :--- |
| 組標題 `.hyrox-grp-title` | 12px / 800 / .2em / 白 82% / 3×14 色條 | `font-size:12px; font-weight:800; letter-spacing:2.4px; color:color(srgb 1 1 1 / 0.82)`；`::before` `3px × 14px`、`linear-gradient(rgb(0,87,255), rgb(255,45,45))` |
| 組 1 提示（3 條） | 12px | `12px ✓ 左右滑動切換組別`、`12px ✓ 共 12 個組別 · 點選篩選`、`12px ✓ 點任一站點查看單站排名` |
| 組別 chip 主標 | 15px | `15px`（`text-[15px]`） |
| 組別 chip 筆數 | 12px | `12px` |
| 組別 chip 英文副標 | 11px | `11px` |
| 站 pill 序號 | 11px | `11px` |
| 站 pill 英文 | 13→15px | `15px`（`text-[13px] sm:text-[15px]`） |
| 站 pill 筆數 | 12px | `12px` |
| 站 pill 中文 | 12px | `12px` |
| 觸控高度 | ≥48px | chip `57.1px`、pill `60.5px`（`min-h-12`） |
| 組間距 | 30 + 26 = 56px | `margin-top:30px`、`padding-top:26px`，`g1.bottom → g2.top` 實測 30.0px（含 padding 共 56px） |
| 分隔線 | 1px 白 15% ＋ 88×2 漸層 | `border-top: 1px color(srgb 1 1 1 / 0.15)`；`::before 88px × 2px`、`linear-gradient(90deg, rgb(0,87,255), rgb(255,45,45))`、`top:-1px; left:0` |
| 橫向滾動 | 無 | 1440／1280／1024／768／390 皆 `scrollWidth === clientWidth` |
| tab 順序 | 12 組別 chip → 8 站 pill（無空 stop） | 13 個（含「全部組別」）組別 chip → 8 個站 pill → 頁尾連結，中間無空停 |
| 站別視圖 390 提示 | 兩行不擠爆 | `innerText` 兩行正確、無橫向滾動（`shot-hyrox-station-390.png`） |

#### 9. 證據（`/coaches`）

```html
<h1 class="display-xl">教練團隊</h1>
<div class="mt-7">
  <div class="coach-stack" role="group" aria-label="教練團隊頭像">
    <div class="coach-item">
      <a class="coach-link" href="#coach-1" aria-label="FLY哥，查看教練介紹" aria-describedby="coach-peek-1" aria-expanded="false">
        <span class="coach-circle coach-initial c1" aria-hidden="true">F</span>
      </a>
      <div class="coach-pop" id="coach-peek-1" role="tooltip">
        <p class="coach-pop-name">FLY哥</p>
        <p class="coach-pop-bio">教練簡介即將更新。</p>
        <span class="coach-pop-cta">前往教練介紹 →</span>
      </div>
    </div>
  </div>
</div>
…
<li id="coach-1" tabindex="-1" class="coach-card fx-weight-card flex flex-col overflow-hidden border border-ink-line bg-ink-soft scroll-mt-24 md:scroll-mt-28">
```

- `.coach-stack` 1 個、`.coach-item` 1 個、`.coach-circle` 為 `SPAN.coach-circle coach-initial c1`（文字 `F`），`56×56`、x=64、與 h1 間距 `28px`（`mt-7`）
- `#coach-1` 卡片錨點、`tabindex="-1"`、`scroll-mt` 均在
- hover（1280）：`data-active` 生效、`transform: matrix(1.22, 0, 0, 1.22, 0, -12)`、`box-shadow` 含 `0 0 0 4px rgb(255,45,45)` 紅圈；`aria-expanded="true"`；浮層 `opacity:1; visibility:visible; pointer-events:auto`，內容 `FLY哥 | 教練簡介即將更新。 | 前往教練介紹 →`；浮層水平位置 x=16（被夾在左邊界 16px，符合 §6.4.4）
- 移開 600ms 後：`data-active` 消失、`visibility: hidden`
- focus：`:focus-visible` = true、`data-active` 生效、`box-shadow` 白 4px ＋ 鈷藍 7px 雙圈、浮層可見
- 390：`scrollWidth = 390 = clientWidth`、浮層 `display: none`（觸控）；tap → `#coach-1`

截圖：`shot-coaches-hover-1280.png`、`shot-coaches-focus-1280.png`、`shot-coaches-target-1280.png`、`shot-coaches-390.png`、`shot-coaches-390-after-tap.png`、`shot-coaches-pop-clip-*.png`（皆在 `docs/qa-20261218-shots/`）

#### 10f. 彩帶（碼審＋線上 bundle）

| 檢查 | 結果 | 依據 |
| :--- | :---: | :--- |
| `grep -nE "land|settle|hold|rest" src/components/fx/confetti.ts` | 零命中（exit 1） | 符合 §5.5.12「零停留」 |
| 參數：96 片、1.9s、z-index 60、`pointer-events:none`、`aria-hidden`、顏色讀 CSS 變數 | 通過 | `confetti.ts:60-75、107-129、150-198、271-283` |
| `prefersReducedMotion()` → `return false`（不建畫布） | 通過 | `confetti.ts:251`；`usePrefersReducedMotion.ts` 的 `prefersReducedMotion()` 回 `window.matchMedia(QUERY).matches` |
| SSR／不可見／錨點為 null／量不到 rect → `return false` | 通過 | `confetti.ts:250-258` |
| A `EventRegisterAction`：`!data.ok` 提前 return，成功後先 `fireConfettiFrom(btnRef.current)` 再 `router.refresh()` | 通過 | `EventRegisterAction.tsx:56-57`，`ref={btnRef}` 在 87 行的 `<button>` |
| B `SessionAction`：同上 | 通過 | `SessionAction.tsx:58-59`，`ref={btnRef}` 在 142 行 |
| C `DateSessionList`：`fireConfettiFrom(anchor)` 先於 `setMine(...)` | 通過 | `DateSessionList.tsx:226-227`；`onJoin={(el) => void join(session.id, el)}`（400）、`onClick={(e) => onJoin(e.currentTarget)}`（561） |
| D `RegisterWizard`：`useEffect(() => { if (done) fireConfettiFrom(cardRef.current, { origin: "top" }) }, [done])` | 通過 | `RegisterWizard.tsx:144-146`，`ref={cardRef}` 在 296 行成功卡 |
| E `RaceRegisterForm`：只在 `success === "created"` 播，`updated` 不播 | 通過 | `RaceRegisterForm.tsx:596-601`，`ref={cardRef}` 在 607 行 |
| 線上 JS bundle 實物 | 通過 | `/events` 引用的 `/_next/static/immutable/chunks/3w92w2tz0288e.js` 內含 `msw-confetti-canvas`、`zIndex:"60"`、`pointerEvents:"none"`、`t>=1.9`、96 片、無停留分支 |
| **實機點擊 5 個成功點** | **未測** | 需登入會員，且會寫入真實報名／打卡資料；見第六節 |

#### 12. 證據（`avatar_path` 驗證／降級／裁剪接線）

| 檢查 | 結果 | 位置 |
| :--- | :---: | :--- |
| 驗證：`rawAvatar.length > 200 \|\| rawAvatar.includes("..") \|\| !/^coaches\/[\w.-]+\.(jpg\|jpeg\|png\|webp)$/i.test(rawAvatar)` → 400 + `{ avatar_path: "頭像路徑格式不正確，請重新上傳。" }` | 通過 | `src/app/api/admin/coaches/route.ts:101-115` |
| 空字串／未帶 → `avatarPath = null`（整筆覆寫語意） | 通過 | 同上：`text(body.avatar_path)` 空 → 不進 if → `avatar_path: null` |
| `hasColumn("coaches","avatar_path")` 先問後寫，缺欄剝 key | 通過 | `route.ts:123、130` |
| 缺欄但有上傳頭像 → 成功訊息附加「（頭像欄位尚未啟用，今次未儲存頭像；請先執行 supabase/migration-20261218-coach-avatar.sql）」 | 通過 | `route.ts:135-138、158、170` |
| `CoachManager`：`EMPTY.avatar_path:""`、`startEdit` 帶入、`save` body 帶 `avatar_path: form.avatar_path \|\| null` | 通過 | `src/app/admin/coaches/CoachManager.tsx:32、60、105` |
| `CoachManager` 上傳器：`<AssetUploader kind="coach" cropMode="coach" … onChange={(path, avatar) => { set("photo_path", path ?? ""); set("avatar_path", avatar ?? ""); }}>`；圓形頭像預覽；列表「· 有頭像／· 無頭像」 | 通過 | `CoachManager.tsx:241-256、323` |
| `ImageCropDialog` `"coach"` 模式：`COACH_FRAMES` = `photo 900×1200`（caption「教練卡照片 3:4 · 輸出 900×1200」）＋ `avatar 512×512`（caption「頭像 1:1 · 輸出 512×512」、`round:true`） | 通過 | `src/components/admin/ImageCropDialog.tsx:97-117、275-277` |
| 輸出次序：`outputs[0]` → `desktop`（＝ `photo_path`）、`outputs[1]` → `mobile`（＝ 頭像 → `avatar_path`） | 通過 | `ImageCropDialog.tsx:492-512` 的 `onConfirm({ desktop: outputs[0], mobile: outputs[1] ?? null })`；`AssetUploader.tsx` `uploadCropped` 先 `uploadImageFile(result.desktop, kind)` 再 `result.mobile` → `onChange(desktopPath, mobilePath)` |
| 描述句、版面、凍結文案：`mode==="coach"` 才換「拖曳選取範圍；系統會同時輸出教練卡照片與頭像兩個尺寸」、`sm:grid-cols-[3fr_4fr]`；`dual`／`square` 原句與 `sm:grid-cols-[3fr_2fr]`／`max-w-md` 未動 | 通過 | `ImageCropDialog.tsx:620-624、658-663、575` |
| `KIND_HINTS.coach` = 「選檔後裁剪：教練卡照片 3:4（輸出 900×1200）＋ 頭像 1:1（輸出 512×512）。」 | 通過 | `AssetUploader.tsx:63` |
| `queries.ts`：`Coach.avatar_path`、`hasColumn` 二選一 select、缺欄回 `null` | 通過 | `src/lib/queries.ts:2253、2275-2294` |
| `admin/coaches/page.tsx`：同一招 `hasColumn` 探測 | 通過 | `src/app/admin/coaches/page.tsx:36-55` |
| 線上 bundle 內含頭像照片分支（`img.coach-circle.coach-photo`、`loading:"lazy"`、`decoding:"async"`、`draggable:false`、`onError` 回退） | 通過 | `/_next/static/immutable/chunks/3j_t73yr-y7ba.js` |
| **後台實機上傳／裁剪／儲存／取消（§6.4.20–6.4.25）** | **未測** | 無管理員會話；見第六節 |

---

## 四、缺陷清單

> **狀態更新（2026-12-18 10:50，複驗 commit `b7bad33`）**：**P1-1 已修復、P2-1 已修復、P3-1 已修復**，三項均已回歸實測通過，詳見第九節「附錄：b7bad33 回歸複驗」。以下 P0–P3 各條為 `8b8a864` 首驗時的原始記錄，保留原文以便追溯，另在每條末尾加「修復複驗」一行。

### P0

**P0 = 0**（無阻斷上線、無資料錯誤、無越權）

### P1

#### P1-1　`/coaches` 頭像懸停浮層被 hero 區塊裁切，「前往教練介紹 →」整段不可見　→　✅ 已修復（b7bad33）

- **描述**：滑鼠懸停頭像後，浮層（`.coach-pop`）下半部被所在 `<section>` 的 `overflow: hidden` 裁掉，浮層底部圓角、陰影與「前往教練介紹 →」CTA 全部看不到；把指標移向 CTA 位置時浮層會直接關閉。
- **復現步驟**：
  1. 桌面瀏覽器開 `https://www.mswmacau.com/coaches`（1280px 寬）；
  2. 滑鼠移到「教練團隊」下方的 `F` 圓形頭像；
  3. 觀察頭像下方浮層；
  4. 把滑鼠往下移到浮層原本 CTA 的位置（約 y=334）。
- **實際結果**：
  - 浮層只顯示「FLY哥 / 教練簡介即將更新。」，其餘被水平切齊（截圖 `shot-coaches-pop-clip-1280.png`）；`innerText` 雖含「前往教練介紹 →」，但 `elementFromPoint` 在 CTA 位置命中下一區塊 `DIV.container-msw pub-shell pub-pad`，表示 CTA 未真正繪出／不可及；
  - 滑鼠移到 CTA 位置（x=80, y=340）後：`data-active` 由 true → false、浮層 `visibility: hidden`。
- **預期結果**：浮層完整顯示（含 CTA 與底部圓角），且由頭像移入浮層（含 CTA 區）時浮層保持開啟（方案 §6.4.3、§6.4.5）。
- **量化證據**：

| 視窗寬 | hero `<section>` 底 | 浮層底 | 被裁高度 | CTA y 範圍 | CTA 可見高度 |
| :-: | :-: | :-: | :-: | :-: | :-: |
| 1280 | 327.2 | 356.0 | 28.8 px | 324.0–341.3 | 3.2 / 17.3 px |
| 1024 | 317.5 | 346.3 | 28.8 px | 314.3–331.6 | 3.2 / 17.3 px |
| 768 | 303.4 | 332.2 | 28.8 px | 300.2–317.4 | 3.2 / 17.3 px |
| 390（滑鼠模式） | 246.1 | 306.9 | 60.8 px | 274.9–292.2 | 0 |

  Playwright 檢出的裁切祖先（唯一一個）：

```json
{ "tag": "SECTION",
  "cls": "pub-shell pub-band-0 relative overflow-hidden border-b border-ink-line",
  "overflow": "hidden",
  "rect": { "top": 0, "bottom": 327.2, "left": 0, "right": 1280, "h": 327.2 } }
```

  截圖：`docs/qa-20261218-shots/shot-coaches-pop-clip-1280.png`（其餘 1024／768／390 同名前綴）。整頁截圖 `shot-coaches-hover-1280.png` 也可看到切齊線。

- **影響範圍**：所有桌面／平板寬度的 `/coaches` 訪客（方案主推的懸停浮層功能）；流動裝置因 `@media (hover: none)` 浮層本來就 `display:none`，不受影響。教練資料增多（名字／專長／簡介較長）時，浮層更高、被裁更多。
- **定位**：
  - `src/app/coaches/page.tsx:47`：`<section className="pub-shell pub-band-0 relative overflow-hidden border-b border-ink-line">`（裁切來源）
  - `src/app/coaches/page.tsx:57-69`：頭像群（含浮層）放在該 section 內
  - `src/app/coaches/coach-avatars.css`：`.coach-pop { top: calc(100% + 10px); }`（浮層必然伸出 hero 底部；hero 下方只有 `pb-12`／`md:pb-20`）
- **修復建議**（任選其一，建議第一項）：
  1. **移除 `page.tsx:47` 的 `overflow-hidden`**：該 section 的兩個裝飾層 `.grid-lines`／`.noise-overlay` 都是 `position:absolute; inset:0`（已核對 computed CSS），不會溢出，移除後浮層可正常超出 hero；
  2. 若因其他原因必須保留裁切：把 `overflow-hidden` 移到只包住兩個裝飾層的內層 `<div class="pointer-events-none absolute inset-0 overflow-hidden">`，section 本身不裁；
  3. 或把 `.coach-pop` 改為 `position: fixed` / portal 到 `body`（改動較大，需重算 `--shift`）。
- **回歸驗收（修復後必測）**：1280／1024／768／390（滑鼠模式）四檔，hover 後 `pop.bottom > cta.bottom` 且 `elementFromPoint(CTA 中心)` 命中 `.coach-pop-cta`；由頭像移入 CTA 後 `data-active` 保持 true。
- **修復複驗（b7bad33，2026-12-18 10:55）**：**通過**。`src/app/coaches/page.tsx` hero `<section>` 已改 `pub-shell pub-band-0 relative border-b border-ink-line`（computed `overflow: visible`），裝飾層改包在 `<div aria-hidden="true" class="pointer-events-none absolute inset-0 overflow-hidden">` 內。四檔實測 `clippers = []`、`elementFromPoint(CTA 中心) = SPAN.coach-pop-cta`、`hitAtPopBottom = DIV.coach-pop`、由頭像移入 CTA 後 `data-active = true / visibility: visible / opacity: 1`、移離後關閉、`scrollWidth === clientWidth`、console error 0。截圖 `docs/qa-20261218-shots/shot-coaches-pop-clip-regress-{1280,1024,768,390}.png`、`shot-coaches-hover-on-cta-regress-*.png`。詳見第九節 §9.2。

### P2

#### P2-1　768–1023px 站別 pill 英文標籤被截字（既有現象，本輪 +1px 後稍惡化）　→　✅ 已修復（b7bad33）

- **描述**：`/hyrox/results` 的「8 站單項榜」在 768px 寬為 4 欄格線，每欄可用寬不足，`Burpee Broad Jumps` 等英文名稱被 `truncate` 截斷。
- **復現步驟**：視窗設 768×900 → 開 `https://www.mswmacau.com/hyrox/results` → 看「8 站單項榜」第二行。
- **實際結果**（實測 `scrollWidth - clientWidth`）：`Burpee Broad Jumps` 截 50px、`Sandbag Lunges` 截 22px、`Farmers Carry` 截 4px；1024／1280 無截字。同頁「比賽類別」分組 chip 在 T12 改 3 欄後 768 全部 `clip = 0`（已修好）。
- **預期結果**：8 站名稱完整可讀（或至少與分組 chip 一樣不再截字）。
- **影響範圍**：768–1023px 平板／窄視窗訪客；`aria-label` 已含全名（`aria-label="Burpee Broad Jumps 波比跳遠，3 筆成績"`），不影響讀屏與功能。
- **證據**：`node t_chip_trunc.mjs` 輸出 `vw=768 {"cols":3, ..., "pillsTrunc":["Burpee Broad Jumps:50","Farmers Carry:4","Sandbag Lunges:22"]}`；截圖 `shot-hyrox-768.png`。
- **定位**：`src/components/hyrox/ChipScroller.tsx:63`（`variant === "stations"` 用 `md:grid-cols-4`）＋`src/app/hyrox/results/page.tsx:350`（本輪把英文由 `text-xs sm:text-sm` 改為 `text-[13px] sm:text-[15px]`，768 時 14→15px，截字加劇約 1 個字元）。方案 §4.3 末段已記述此為既有現象、列為可選。
- **修復建議**：把 stations 的格線改成 `md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-4`（與 divisions T12 同招，一行），768 每欄由 ~166px 升到 ~222px，即可容納；若不想改欄數，可只把 `sm:text-[15px]` 改回 `sm:text-sm`（但違反 §4.2 第 9 項，不建議）。
- **修復複驗（b7bad33）**：**通過**。`ChipScroller.tsx` stations 改 `md:grid md:grid-cols-3 lg:grid-cols-4 md:gap-2.5 md:overflow-visible`；768 實測 `stations cols=3, rows=[3,3,2], stationsTrunc=[]`、`divisions cols=3, rows=[3,3,3,3]`；1024 `stations cols=4, rows=[4,4]`、`divisions cols=4, rows=[4,4,4]`；1280 `divisions cols=6, rows=[6,6]`、`stations cols=4`；四檔皆 `scrollWidth === clientWidth`。截圖 `shot-hyrox-console-regress-768-full.png`、`shot-hyrox-console-regress-1024.png`。詳見第九節 §9.3。

### P3

#### P3-1　`PUT /api/admin/coaches` 未鑑權即回 405（既有行為，非本輪引入）　→　✅ 已修復（b7bad33）

- **描述**：同檔的 `GET` 已特意改成「先鑑權再回 405」（`route.ts:219-227` 註解說明是為了避免未登入者探知端點），但 `PUT` 仍是無條件 `jsonMethodNotAllowed()`。
- **實際結果**：`curl -X PUT https://www.mswmacau.com/api/admin/coaches` → `HTTP 405 {"ok":false,"error":"不支援此方法。","code":"VALIDATION"}`（無 401）。
- **預期結果**：與 `GET` 一致，未登入應回 401。
- **影響範圍**：僅信息洩漏（可探知該路徑存在且不支援 PUT），無資料風險；`git show 314dc27:src/app/api/admin/coaches/route.ts` 顯示上一版已如此，非本輪引入。
- **定位**：`src/app/api/admin/coaches/route.ts:229-231`
- **修復建議**：`PUT` 內先 `const guard = await requireAdmin(); if (guard.error) return guard.error;` 再回 405（3 行，與 `GET` 對稱）。
- **修復複驗（b7bad33）**：**通過**。`curl -X PUT https://www.mswmacau.com/api/admin/coaches` → `HTTP 401 {"ok":false,"error":"登入逾期，請重新登入。","code":"UNAUTHENTICATED"}`；偽造 Bearer 的 PUT 亦 401；`GET`／`POST`／`DELETE` 未登入仍全部 401（未被弄壞）。詳見第九節 §9.4。

---

## 五、驗收標準核對（對照 `docs/plan-20261218-leaderboard-hyrox-ui.md`）

| 方案條目 | 結論 | 依據 |
| :--- | :-: | :--- |
| §1.5.1–1.5.4（SQL NOTICE／各月列數／匿名 REST） | 通過（1.5.1 的 SQL Editor NOTICE 由站主執行，我無法查看，改以資料結果反證） | 2026-12 = 13 列、2026-11 = 1、2026-10 = 1；`monthly_running_stats` 仍 401 |
| §1.5.5–1.5.7（月榜頒獎台＋ledger／首頁 5 列） | 通過 | 見 §6、§7 證據 |
| §1.5.8（一般會員 JWT 讀 stats 只回自己） | 未測 | 無會員測試 JWT；`monthly_running_stats` 定義未動（`git show --stat` 無 SQL 檔改動涉它） |
| §2.5.1–2.5.6（h1 三行／mark 樣式／390／h2／總榜／title） | 通過 | 計算樣式與截圖 |
| §2.5.7（後台欄位值） | 通過（以 REST 讀 DB 值代替後台畫面） | `page_title = 每月累積跑步排行榜`，9 字 < 40 |
| §2.5.8／2.5.9（後台改標題反向測試） | 未測 | 需管理員會話，且會改動線上文案 |
| §2.5.10（對比） | 通過（手算） | `#ff2d2d` 對 `#0f0f0f` = 5.17:1、對 `#161616` = 4.88:1（≥ 大字 3:1、正文 4.5:1） |
| §3.4.1–3.4.7 | 通過 | 見 §8 證據與 tab 順序 |
| §3.4.8（與 `02-hyrox-filters.png` 截圖比對） | 通過（結構／樣式逐項核對，非像素級 diff） | 版面數值全對；未做像素 diff |
| §4.4.1–4.4.4、4.4.6、4.4.7 | 通過 | 計算樣式表（見 §8） |
| §4.4.5（四檔截圖） | 通過 | 1440／1024／768／390 截圖，無橫向滾動 |
| §4.4.8（與 `02b-before` 對照「無其他差異」） | 部分（逐項核對，非逐像素） | chip／pill 選中態、未選中態、零筆數 class 與 plan §4.1 一致 |
| §5.5.1–5.5.4（5 個成功點實機彩帶） | 未測（碼審通過） | 見 10f |
| §5.5.5–5.5.8、5.5.10–5.5.13 | 碼審通過／5.5.8 需實機（未測） | `confetti.ts:250-252`；bundle 比對；`pnpm lint`／`build` 由施工方執行，我未重跑 |
| §5.5.12（零停留 grep） | 通過 | `grep -nE "land\|settle\|hold\|rest"` 零命中 |
| §6.4.1（6 個頭像／重疊 14px／整排 266px） | 部分（資料現況只有 1 位） | 單個 56×56、`mt-7` = 28px 命中；`-14px` 重疊與 266px 群寬在碼與 CSS 中（`.coach-item + .coach-item { margin-left: -14px }`），線上無第 2 位可驗 |
| §6.4.2 鄰居讓開 | 未測 | 同上（碼審：`CoachAvatarGroup.tsx:140-141`＋CSS `.is-prev/.is-next`） |
| §6.4.3–6.4.5 浮層內容／夾邊／hover 橋 | 首驗 **不符預期 → P1-1**；**b7bad33 複驗通過** | 首驗：名字／簡介顯示、夾邊 x=16 正常；CTA 被裁、移入 CTA 即關閉。複驗：浮層完整（含 CTA）、四檔 `elementFromPoint(CTA 中心) = SPAN.coach-pop-cta`、移入 CTA 後浮層保持、移離關閉（第九節 §9.2） |
| §6.4.6–6.4.8 錨點／鍵盤／aria | 通過 | hash、閃示、`scroll-mt`、focus 雙圈、`aria-expanded` 切換、Tab 聚焦 |
| §6.4.9–6.4.11 reduced-motion／觸控／390 | 通過 | CSS `@media (prefers-reduced-motion: reduce)` 與 `(hover:none) and (pointer:coarse)` 規則在線上 CSS 內；390 實測 |
| §6.4.12–6.4.13（2 位／0 位教練） | 未測 | 需後台改資料 |
| §6.4.14–6.4.15（`avatar_path` null／`bio` null） | 通過 | 線上現況即為 null：顯示首字圓 `F`、浮層顯示「教練簡介即將更新。」、無破圖 |
| §6.4.16（截圖比對） | 通過（主體一致；浮層因 P1-1 不同） | `shot-coaches-hover-1280.png` vs `04-avatar-group.png` |
| §6.4.17–6.4.19（頭像照片 / 404 回退） | 未測 | 需後台上傳一次頭像；已核對線上 bundle 內 `img.coach-photo` + `onError` 分支存在 |
| §6.4.20–6.4.26（後台裁剪／驗證／舊 DB 降級） | 未測（碼審通過） | 見 #12；線上已跑 migration，舊 DB 降級無法在正式站重現 |
| §7 T18（`pnpm lint`／`build`） | 未由我重跑 | 交付時可加跑；線上版本可正常 render 間接說明 build 成功 |

---

## 六、未測項與原因（不以「基本覆蓋」含糊帶過）

| 編號 | 未測內容 | 原因 | 已做的替代驗證 |
| :--- | :--- | :--- | :--- |
| U1 | §5.5.1–5.5.4 彩帶在 5 個成功點的實機動畫（含 96 片、1.9s、零停留、success 卡 `origin:"top"`） | 五個入口都需登入會員，且按下報名會寫入真實的活動報名／訓練簽到／HYROX 報名／賽事報名資料；本輪無可用測試會員 | 逐檔碼審（見 10f）＋線上 JS bundle 實物比對 |
| U2 | §6.4.20–6.4.24 後台裁剪對話框兩框、拖曳縮放、完成裁剪後上傳兩張、儲存 | 無管理員會話（站主 Chrome 的登入會話不應被本輪操作改動真實教練資料） | `route.ts`／`CoachManager`／`ImageCropDialog`／`AssetUploader` 逐行碼審 |
| U3 | §6.4.17–6.4.19 頭像照片顯示、`object-fit`、404 回退 | 需後台為教練上傳頭像（線上 `avatar_path` 全為 null） | 線上 bundle 內 `<img class="coach-circle coach-photo" onError=…>` 分支核對 |
| U4 | §6.4.2 鄰居 `is-prev`／`is-next`、§6.4.1 六個頭像重疊 | 線上只有 1 位教練 | CSS（已被瀏覽器載入）與元件碼核對 |
| U5 | §2.5.8／2.5.9 後台把標題改成「跑步月榜」／「本月榜」的反向渲染 | 需管理員改動線上文案 | `splitTitle()` 邏輯碼審（無「跑步」→ 回 null → 整句一行） |
| U6 | §6.4.26 未跑 migration 的舊 DB 降級 | 線上四支 SQL 已執行 | `hasColumn` 三分支碼審；線上 `hasColumn` 正路徑（欄位存在）已由 REST 與前台首字圓實證 |
| U7 | §1.5.8 一般會員 JWT 讀 `monthly_running_stats` 只回自己 | 無會員 JWT | 匿名 401 已測；`git show --stat 8b8a864` 顯示本輪未改任何 SQL |

---

## 七、測試資料與清理

- **未建立任何測試資料**：全程只有 HTTP GET 與 Playwright 頁面操作（hover／focus／click／tap／Tab），所有登入後才會寫入的 POST 端點都未成功呼叫（未登入一律 401）。
- 未使用 `pretest_` 前綴（無寫入即無需清理）。
- 未開 Supabase SQL Editor、未動站主登入資料、未改 `src/`／`supabase/`。
- 本輪新增檔案：`docs/qa-20261218-leaderboard-hyrox-ui.md`、`docs/qa-20261218-shots/`（19 張 PNG，約 7.4MB）。臨時腳本與原始 HTML 在系統暫存目錄（`%TEMP%/qa20261218`），不進 repo。

---

## 八、測試結論

### 8.1 首驗結論（`8b8a864`，2026-12-18 09:40）

**有條件交付（需修復 P1-1 後回歸）**

- 7 項需求＋2 項調整的**主體**已上線且實測通過：月榜資料恢復（13 列，2026-12）、`monthly_running_stats` 隔離未破、新標題（hero／月榜 h2／首頁 h2／`<title>`／DB 值）、HYROX 紅 pill 已移除且回程提示與 8 站回程正常、字級 11 處與分組間距 56px／分隔線／標題樣式全部命中、教練頭像群（首字圓、懸停抬起、鍵盤、錨點、手機點擊）正常、`/api/admin/coaches` 未登入 401。
- **P0 = 0**，但 **P1-1** 令需求 7 的懸停浮層在桌面端顯示不完整（CTA 完全看不到、浮層底部被切），屬方案 §6.4.3／§6.4.5 明確要求的行為未達成，建議本輪一併修（一行：移除 `src/app/coaches/page.tsx:47` 的 `overflow-hidden`）。
- P2-1（768 站別 pill 截字）、P3-1（PUT 405）可排後續，不阻斷上線。
- 需登入／需後台操作的 7 項（U1–U7）本輪無法實機覆蓋，已在第六節列明；建議上線後由站主或具備測試帳號的 QA 補做（特別是 U2 後台裁剪與 U1 彩帶實機）。

### 8.2 複驗後最終結論（`b7bad33`，2026-12-18 10:55）

**可以交付（可上線）**

- P1-1、P2-1、P3-1 **三項全部修復並回歸實測通過**（證據見第九節）；P0 = 0、P1 = 0、P2 = 0、P3 = 0，**目前無任何未結缺陷**。
- 修復未引入回歸：`/`、`/leaderboard`、`/coaches`、`/hyrox/results` 於 1280 與 390 六項 smoke（HTTP 200／console error 0／無 ≥400 響應／無橫向滾動／`mark.run-mark` 仍在／舊「總完賽榜」仍為 0）全綠；`/coaches` 的 hover 抬起、focus 雙圈、click `#coach-1`、reload 保持、390 觸控浮層 `display:none` 與 tap 跳卡重跑仍全部通過；hero 高度、h1 位置、頭像與 h1 的 28px 間距、裝飾層（`grid-lines`／`noise-overlay`）渲染皆與首驗一致。
- 第六節列出的 U1–U7（需登入會員／管理員／實際教練資料才能實測）**仍然未測**，不在本次「可交付」判斷的覆蓋範圍內，建議上線後補做。

---

## 九、附錄：`b7bad33` 回歸複驗（2026-12-18 10:50–11:00）

- **被測版本**：`GET https://www.mswmacau.com/api/health` → `{"ok":true,"db":"ok","time":"2026-12-18T02:52:42.755Z","version":"b7bad33","db_ms":489,"mode":"deep"}`（與 `git log -1` 的 `b7bad33` 一致）
- **b7bad33 改動範圍**（`git show --stat b7bad33 -- src/ supabase/`）：只改 3 個檔案、+20／−6 行，無 SQL、無新增路由、無改資料
  - `src/app/coaches/page.tsx`（+14／−3）
  - `src/components/hyrox/ChipScroller.tsx`（+7／−3）
  - `src/app/api/admin/coaches/route.ts`（+5）
- **本輪同樣零寫入**：全部為 GET／頁面操作，未登入的 POST／DELETE 均 401；未改 `src/`、`supabase/`、未 commit／push

### 9.1 複驗摘要

| 修復項 | 驗法 | 結論 |
| :--- | :--- | :-: |
| P1-1 浮層裁切 | Playwright 四檔實測（1280／1024／768／390 滑鼠模式）＋截圖 | **通過** |
| P2-1 768 站別 pill 截字 | Playwright 768／1024／1280 格線與 `scrollWidth` 實測＋截圖 | **通過** |
| P3-1 PUT 未鑑權 405 | `curl` 未登入／偽造 Bearer | **通過** |
| 不被弄壞 | `/coaches` 互動重跑（hover／focus／click／reload／390 觸控）＋四頁 smoke ×2 寬度＋API 四方法 | **通過** |

### 9.2 P1-1 複驗（`/coaches` 浮層）

DOM／樣式（四檔一致）：

```
hero section class : pub-shell pub-band-0 relative border-b border-ink-line   → overflow: visible / visible
裝飾層容器         : DIV.pointer-events-none absolute inset-0 overflow-hidden（aria-hidden="true"）
  .grid-lines      : 存在，display block，background-image 仍為 repeating-linear-gradient(...)，rect = 0..hero 底−1px（邊框）
  .noise-overlay   : 存在，position absolute，opacity 0.045，rect 同上
浮層祖先中 overflow ≠ visible 者 : []
#about（BrandIntro）overflow : hidden（未改，正常）
```

hover 後（`.coach-pop` vs `.coach-pop-cta`）：

| 視窗寬 | hero 底 | 浮層 bottom | 浮層底超出 hero | CTA bottom 超出 hero | `elementFromPoint(CTA 中心)` | `elementFromPoint(浮層底−6)` |
| :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| 1280 | 327.2 | 356.0 | +28.8 | +14.0 | `SPAN.coach-pop-cta`（在 `.coach-pop` 內） | `DIV.coach-pop`（在 `.coach-pop` 內） |
| 1024 | 317.5 | 346.3 | +28.8 | +14.0 | 同上 | 同上 |
| 768 | 303.4 | 332.2 | +28.8 | +14.0 | 同上 | 同上 |
| 390（滑鼠） | 246.1 | 306.9 | +60.8 | +46.0 | 同上 | 同上 |

hover 橋／離開（四檔一致）：

```
由頭像移到 CTA 中心（steps:10，等 450ms）→ ON_CTA  {"dataActive":true,"popVis":"visible","popOpacity":"1"}
再移到 (5,400)（等 500ms）              → AFTER_LEAVE {"dataActive":false,"popVis":"hidden"}
```

版面無回歸（與 `8b8a864` 首驗逐項對比）：

| 項目 | 首驗（8b8a864） | 複驗（b7bad33） |
| :--- | :--- | :--- |
| h1 rect（1280） | top 96、h 66.2、w 1160 | top 96、h 66.2、w 1160（相同） |
| `.coach-stack`（1280） | top 190.2、h 56 | top 190.2、h 56（相同） |
| h1 → 頭像群間距 | 28px | 28px（相同） |
| hero 高度 | 1280: 327.2／1024: 317.5／768: 303.4／390: 246.1 | 完全相同 |
| `scrollWidth === clientWidth` | 四檔成立 | 四檔仍成立 |

截圖（`docs/qa-20261218-shots/`）：`shot-coaches-pop-clip-regress-1280.png`（浮層完整含藍色「前往教練介紹 →」與底部圓角）、`-1024`、`-768`、`-390`；`shot-coaches-hover-on-cta-regress-{1280,1024,768,390}.png`（鼠標停在 CTA 上浮層仍開）；`shot-coaches-hover-regress-1280.png`（整頁，hero 網格底紋仍在）。

### 9.3 P2-1 複驗（`/hyrox/results` 格線與截字）

| 視窗寬 | 比賽類別（divisions） | 8 站單項榜（stations） | stations 截字 | divisions 截字 | scrollW / clientW |
| :-: | :--- | :--- | :---: | :---: | :---: |
| 768 | cols 3，rows `[3,3,3,3]` | **cols 3，rows `[3,3,2]`** | **`[]`** | `[]` | 768 / 768 |
| 1024 | cols 4，rows `[4,4,4]` | **cols 4，rows `[4,4]`** | `[]` | `[]` | 1024 / 1024 |
| 1280 | cols 6，rows `[6,6]` | cols 4，rows `[4,4]` | `[]` | `[]` | 1280 / 1280 |

- 768 首驗時被截的三個（`Burpee Broad Jumps` 50px、`Sandbag Lunges` 22px、`Farmers Carry` 4px）複驗全部 `clip = 0`；截圖 `shot-hyrox-console-regress-768-full.png` 可見三個英文全名。
- 768 站別視圖 `?s=skierg`：HTTP 200、rows `[3,3,2]`、`aria-current` 落在 `SkiErg 滑雪機，4 筆成績`、無橫向滾動（`shot-hyrox-station-regress-768.png`）。
- 未被弄壞：無「總完賽榜」文字、預設視圖提示仍為「點任一站點查看單站排名」、分組間距／分隔線／標題樣式（首驗已核對的 CSS 未改動，本次 768 截圖可見 88px 漸層分隔條與 `.hyrox-grp-title` 色條仍在）、console error 0。

### 9.4 P3-1 複驗（`/api/admin/coaches` 鑑權）

| 請求 | 首驗（8b8a864） | 複驗（b7bad33） |
| :--- | :--- | :--- |
| `GET`（未登入） | 401 `UNAUTHENTICATED` | 401 `UNAUTHENTICATED`（不變） |
| `PUT`（未登入） | **405** `VALIDATION` | **401** `UNAUTHENTICATED`（已修） |
| `POST`（未登入，body 帶 `avatar_path:"https://evil.example/x.jpg"`） | 401 | 401 `UNAUTHENTICATED`（不變） |
| `DELETE`（未登入） | 401 | 401 `UNAUTHENTICATED`（不變） |
| `PUT`（偽造 Bearer） | — | 401 |

對照：`/api/admin/events`、`/api/admin/slides` 未登入 GET 亦為 401（同批端點行為一致）。已登入管理員的 PUT 仍會回 405（碼審：`requireAdmin()` 通過後 `return jsonMethodNotAllowed()`），本輪無法以管理員實測，屬碼審覆蓋。

### 9.5 四頁 smoke 回歸（1280 與 390）

| 頁面 | HTTP | console error | ≥400 響應 | scrollW / clientW | 關鍵內容 |
| :--- | :-: | :-: | :-: | :-: | :--- |
| `/` | 200／200 | 0／0 | 無 | 1280=1280／390=390 | `mark.run-mark` 存在、h2 5 個 |
| `/leaderboard` | 200／200 | 0／0 | 無 | 1280=1280／390=390 | `<title>` 每月累積跑步排行榜、h1 含 `MONTHLY RUNNING RANKINGS`、`mark.run-mark` 存在、h2 3 個 |
| `/coaches` | 200／200 | 0／0 | 無 | 1280=1280／390=390 | h1 教練團隊、h2 3 個 |
| `/hyrox/results` | 200／200 | 0／0 | 無 | 1280=1280／390=390 | 無「總完賽榜」 |

`/coaches` 互動重跑（`t_coaches.mjs`／`t_coaches_touch.mjs`）：hover `transform: matrix(1.22, 0, 0, 1.22, 0, -12)`、紅圈 `0 0 0 4px rgb(255,45,45)`、`aria-expanded=true`；移開 `visibility: hidden`；focus `data-active`＋浮層可見；click → `#coach-1`、`animName: coach-target-flash`、`cardTop 119.2`、`scrollY 295`；reload 後仍在 `#coach-1`；390 `scrollW 390`、浮層 `display:none`；tap → `#coach-1`、`cardTop 96.1`（Nav 65）；console error 0。

### 9.6 本節新增／備註

- 新增截圖 15 張（檔名含 `-regress-`，與首驗證據分開）：`shot-coaches-pop-clip-regress-{1280,1024,768,390}.png`、`shot-coaches-hover-on-cta-regress-{1280,1024,768,390}.png`、`shot-coaches-hover-regress-1280.png`、`shot-hyrox-regress-{768,1024,1280}.png`、`shot-hyrox-console-regress-{768-full,1024}.png`、`shot-hyrox-station-regress-768.png`。
- 複驗腳本（暫存目錄，不進 repo）：`t_regress_coaches.mjs`、`t_regress_hyrox.mjs`、`t_regress_hyrox_shot*.mjs`、`t_regress_smoke.mjs`。
- 觀察（非本輪缺陷、非我改動）：工作區有一個未提交的追蹤檔改動 `M supabase/README-執行順序.md`，非本次驗收產生，提交前請確認歸屬。
