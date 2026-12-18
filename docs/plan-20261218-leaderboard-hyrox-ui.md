# 2026-12-18 站主七項修改：方案書（排行榜／HYROX 控制台／報名彩帶／教練頭像群）

- **日期**：2026-12-18
- **專案目錄**：`C:\Users\nokia\OneDrive\Desktop\mswsupabase`（Next.js 16 App Router + React 19 + Tailwind 4 + Supabase）
- **基準 commit**：`314dc27`（main，工作區 `src/` 乾淨；本文所有行號以此為準）
- **文件狀態**：**方案（未實作）**。本輪只寫本文件，不改 `src/`、不跑 SQL、不部署。
- **版本**：**第二版（2026-12-18，站主睇完方案與預覽後提出兩項調整）**
  - 調整 1（需求 6 彩帶）：**取消「部分彩帶回落停在按鈕上」**——全部彩帶散開飛走／淡出，按鈕表面零停留；`land` 參數移除、總時長 2.35s → 1.9s。已改寫 §5、§0、§7、§8、§9、§10。
  - 調整 2（需求 7 頭像群）：**頭像改用教練真實頭像照片；後台教練圖片上傳加入可裁剪頭像尺寸**（`ImageCropDialog` 新 `"coach"` 模式、新欄位 `coaches.avatar_path`、新 migration）。已改寫 §6、§0、§7、§8、§9、§10（新增 §6.0 資料流、§6.3(e)–(k)、§6.4.17–6.4.26、T20–T25）。
  - 其餘五項（§1–§4）與第一版相同，未改。
- **配套文件（同一天產出）**
  - 預覽：`docs/preview-20261218/index.html`（7 項的可視化方案，含 `?only=` 定格模式；第二版已同步：彩帶 `?confetti=burst | fade`、頭像改示例照片、新增後台裁剪段 `#s9`）＋ 截圖 `01-leaderboard-title.png`、`02-hyrox-filters.png`／`02b-…-before.png`、`03-confetti-burst.png`／`03b-confetti-fade.png`（**取代原 `03b-confetti-settle.png`；檔名以方硯回報為準**）、`04-avatar-group.png`（更新：示例頭像照片）、`05`～`07`（390 寬；`07` 更新）、`08-mobile-confetti.png`（390 寬彩帶）、`09-admin-coach-avatar-crop.png`（後台裁剪對話框 mock：教練卡 3:4＋頭像 1:1）；示例頭像素材在 `docs/preview-20261218/avatars/`（`coach-1.jpg`～`coach-6.jpg`，僅供預覽）。
  - SQL 草稿：`docs/preview-20261218/proposed-migration-fix-monthly-leaderboard.sql`（白客）。
  - 本輪新增的 SQL 全文寫在本文件 §6.3(e)（`supabase/migration-20261218-coach-avatar.sql`），白客施工時直接搬出即可。
- **本文件與預覽的關係**：預覽是「看得見的方案」，本文件是「可施工的規格」。**數值一律以本文件 §4（字號／間距）／§5（彩帶參數）／§6（頭像群）的表格為準，兩邊已逐項對齊**；若之後改動預覽，請同步改本文件對應列。

---

## 0. 一頁總覽

| # | 站主要求（原文摘要） | 結論 | 動到哪裡 | 要跑 SQL？ | 預覽 |
| :-: | :--- | :--- | :--- | :-: | :--- |
| 1 | 里程榜看不到當月，只看到累積總榜 | **DB view 壞了（匿名讀到 0 列）**，純資料層修復，前端一行都不用改 | `public.monthly_leaderboard` 重建 | **要** | —（修好前後對照） |
| 2 | 改為「每月累積『跑步』排行榜」，突出「跑步」 | h1 拆兩行＋「跑步」紅字螢光底線；月度榜 h2 同步；**文案在 DB，須一併更新** | `leaderboard/page.tsx`、`LeaderboardSearch.tsx`、`globals.css`、`content.ts`、`app_settings.site_pages` | 要（改文案值） | `01`、`05` |
| 3 | 取消 HYROX「總完賽榜」紅色 pill | 刪該 `<Link>`；回總榜的路徑本來就有（再點已選站別／預設入頁），補一句提示 | `hyrox/results/page.tsx` | 否 | `02` |
| 4 | 比賽類別／8 站單項榜字號 +1px | 兩個群組內 **11 處字級**逐一 +1px（表見 §4.2） | 同上（＋`public-ui.css`） | 否 | `02`、`06` |
| 5 | 兩組要分隔開一些、更突出醒目 | 組間距 36→56px、分隔線 10%→15%＋88×2px 漸層強調線、組標題白 50%→82%／字重 700→800／左側 3×14px 色條 | `hyrox/results/page.tsx`、`public-ui.css` | 否 | `02` |
| 6 | 報名成功後彩帶由按鈕爆發（**12-18 調整：取消「部分彩帶回落停在按鈕上」**） | 新增零依賴 Canvas 2D 元件；**96 片全部散開、飛走／淡出（1.9 秒），按鈕表面零停留**；**5 個報名成功點**接入 | 新 `fx/confetti.ts` ＋ 5 個檔 | 否 | `03`、`03b`、`08` |
| 7 | `/coaches` 標題下加 6 個重疊頭像群懸停（**12-18 調整：頭像顯示教練真實頭像照片；後台上傳教練圖片加可裁剪頭像尺寸**） | 新增 client 元件（56px／−14px 重疊／懸停放大抬起＋鄰居讓開＋浮層名字簡介；**有頭像照片顯示照片，冇就回退姓氏首字**）；**點擊＝錨點跳下方卡片**（不新增路由）；**新欄位 `coaches.avatar_path`＋`ImageCropDialog` 新 `"coach"` 模式（一框裁 3:4 教練卡 900×1200、一框裁 1:1 頭像 512×512）** | 新 `coaches/CoachAvatarGroup.tsx`、`coaches/coach-avatars.css`、`admin` 端改 `ImageCropDialog.tsx`／`AssetUploader.tsx`／`CoachManager.tsx`／`api/admin/coaches/route.ts`、資料層改 `queries.ts`／`admin/coaches/page.tsx`、`coaches/page.tsx` | **要**（新 migration `migration-20261218-coach-avatar.sql`） | `04`、`07`、`09` |

**依賴關係**：第 1 項完全獨立（只需 SQL）；第 2 項的文案需要一支小 SQL 更新 DB 值（否則後台已存的「排行榜」會蓋過新預設）；第 3/4/5 項同一檔，一起改；第 6 項獨立。**第 7 項自 12-18 起亦要一支 SQL（`coaches.avatar_path`）**：前端三處（前台 select／後台 select／API 寫入）都有 `hasColumn` 降級，未跑 SQL 都唔會爆（只係冇頭像、退回姓氏首字圓），但部署建議 SQL 先行。第 1／2／7 項三支 SQL 互不相干、可獨立執行。

---

## 1. 需求 1：月度里程榜為空，只剩累積總榜

### 1.1 現況（已逐檔核對）

| 位置 | 內容 | 判讀 |
| :--- | :--- | :--- |
| `supabase/migration-20261211-leaderboard-runs.sql:55–68` | 重建 `public.monthly_leaderboard` 時寫成 `from public.monthly_running_stats s` | **引入點** |
| `supabase/migration-security-monthly-stats.sql:79–89` | `monthly_running_stats` 加 `and (user_id = auth.uid() or public.is_admin())` | 2026-11-23 的資安修補 |
| `supabase/migration-security-monthly-stats.sql:55–69` | 同一天本來把 `monthly_leaderboard` 改成「直接聚合 `run_submissions`」 | 正確定義；被 12-11 那支蓋回去 |
| `src/lib/queries.ts:1568–1601` | `getCachedMonthlyLeaderboard()`：`from("monthly_leaderboard").eq("period_month", month)`，失敗 fallback 也查同一 view | 前端無責；view 本身 0 列 |
| `src/app/leaderboard/page.tsx:26、33–35` | `month` 預設 `currentMonth()`；另有 `prevMonth` | 月份參數正確 |
| `src/components/fx/LeaderboardSearch.tsx:254–264` | `monthly.length === 0` → 顯示「本月尚無已確認紀錄，成為第一位上榜者！」 | **站主看到的「看不到當月排行」就是這塊** |
| `src/app/page.tsx:317、941` | 首頁 `getCachedMonthlyLeaderboard(month, 5)`；空的時候顯示「排行榜準備中。」 | 同一個 bug 的第二個受害者（修好會一併恢復） |

### 1.2 根因（一句話）

`monthly_leaderboard` 是 `security_invoker = false` 的 view，本身跑得過；但它**讀的是另一張已被鎖權的 view**。`security definer` 只改「用誰的權限讀底表」，**不會改 `auth.uid()`**——匿名訪客的 JWT 沒有 sub，`auth.uid()` 是 `null`、`public.is_admin()`（`supabase/schema.sql:71–82`）是 `false`，於是 `monthly_running_stats` 回 0 列，建在它上面的 `monthly_leaderboard` 也回 0 列。已登入的一般會員只看得到自己那一列、管理員看得到全部——所以**只有公開前台壞**，後台一切正常，這就是為什麼站主「只看到累積總榜」（`public_leaderboard` 直接讀 `profiles`，不經 stats）。

### 1.3 修復方案

**直接採用白客的草稿**：`docs/preview-20261218/proposed-migration-fix-monthly-leaderboard.sql`（§B 單一交易：`drop view if exists` → `create view` → 補 comment／grant → 交易內自檢 → `commit` → `notify pgrst, 'reload schema'`）。

定義（＝11-23 版＋12-11 版的測試帳號過濾）：

- 來源 `public.run_submissions s` join `public.profiles p on p.id = s.user_id`
- 條件 `s.status = 'approved' and p.role = 'member' and coalesce(p.is_test, false) = false`
- 聚合 `group by s.user_id, s.period_month, p.display_name, p.avatar_url, p.points`
- 欄位順序／型別**不變**：`public_code text, period_month text, total_km numeric, runs bigint, display_name text, avatar_url text, points integer`
- `with (security_invoker = false)`、`grant select to anon, authenticated`、不暴露 `id`／`user_id`

**刻意不動**：`monthly_running_stats`（含 `auth.uid() or is_admin()` 條件與 anon revoke）、`public_leaderboard`、任何 RLS、任何資料列。
**禁止的做法**：為了讓公開榜有數而「移除 stats 的 auth 條件」或「把 stats 重新 grant 給 anon」——那是把 2026-11-23 修的「authenticated 可讀全體 UUID＋月跑量」外洩重新打開。

### 1.4 部署順序與回滾

1. 先跑草稿 §A（唯讀檢查：`is_test` 存在、抄下現行 `pg_get_viewdef` 作回滾依據、確認 view 沒有相依物件）。
2. 低流量時段跑 §B（`drop view` 會取 AccessExclusiveLock，正常 <1 秒）。**不需要部署前端**——修復 100% 在 DB 層。
3. 跑 §C 驗證（C1 欄位、C2 各月列數、C5 三個安全性斷言、C6 切 `anon` 角色實測、C8 匿名 REST）。
4. 前台最多等 **60 秒**（`queries.ts:1598–1599` 的 `unstable_cache` revalidate 60，key = `["monthly-leaderboard", month, limit]`），refresh 一次即可，不用重新部署。
5. 回滾＝把 §A-A2 抄下的舊定義貼回去（＝回到壞狀態，正常不應回滾）。

### 1.5 驗收標準

| # | 步驟 | 預期 |
| :-: | :--- | :--- |
| 1.5.1 | 跑 §B，看 SQL Editor 的 NOTICE | 出現 `B3 OK — monthly_leaderboard 目前 N 列、總里程 X km（與來源聚合一致）`；無 exception |
| 1.5.2 | `select period_month, count(*) from public.monthly_leaderboard group by 1 order by 1 desc;` | 至少一個月 `count > 0`；當月（2026-12）可能是 0（見 1.6 第 3 點） |
| 1.5.3 | 匿名 REST `GET /rest/v1/monthly_leaderboard?select=period_month,total_km&limit=1` | HTTP 200，`Content-Range` 不再是 `*/0` |
| 1.5.4 | 匿名 REST `GET /rest/v1/monthly_running_stats?select=user_id` | 仍 `42501`（沒被本修復打穿） |
| 1.5.5 | 開 `https://www.mswmacau.com/leaderboard` | 月度榜區出現頒獎台 3 張卡＋第 4 名起 ledger；不再出現「本月尚無已確認紀錄」 |
| 1.5.6 | 若當月真的 0 列：開 `/leaderboard?m=<有資料的月份>` | 該月榜單正常顯示，且「目標 200 km」標籤仍在 |
| 1.5.7 | 開首頁 `/` | 「本月排行榜」區塊由「排行榜準備中。」變成最多 5 列（`page.tsx:941` 分支不再命中） |
| 1.5.8 | 以一般會員 JWT 讀 `monthly_running_stats` | 只回自己那一列（沒被本修復改動） |

### 1.6 風險

1. **鎖表排隊**：`drop view` 需 AccessExclusiveLock；有長查詢在讀時會排隊（正常 <1 秒）。低流量時段執行。
2. **有未預期相依物件**：草稿刻意不寫 `cascade`，會直接報錯並整段回滾（不會靜默砍掉別的 view）。先跑 §A-A3。
3. **修好後當月仍是空的**：這是**資料事實**，不是 bug——`run_submissions` 當月真的沒有 approved 的會員提交。用 §C-C2 查各月列數，用 `?m=` 切到有資料的月份。驗收時不要把它判成「修復失敗」。
4. **快取延遲 60 秒**：不是部署問題，等或 refresh。
5. **舊資料相容**：`period_month` 格式異常或 `profiles.points` 為 null 的舊列，行為與 11-23 版一致（同樣是 `p.points` 直出）；不改語意。

---

## 2. 需求 2：排行榜改為「每月累積跑步排行榜」，突出「跑步」

### 2.1 現況

| 位置 | 內容 |
| :--- | :--- |
| `src/app/leaderboard/page.tsx:15–18` | `<title>` ＝ `pages.leaderboard.page_title` |
| `src/app/leaderboard/page.tsx:78–90` | h1 兩行：第 1 行 `{t.page_title}`（白，79 行）；第 2 行裝飾英文 `Rankings`——`data-dup` 描邊 ghost（83–85 行）＋ 實心 `text-vital-bright`（86–88 行） |
| `src/app/leaderboard/page.tsx:92–94` | 導言：「月度榜以當月經後台確認的跑步里程排序；總榜則是會員累積的總里程與積分。」 |
| `src/components/fx/LeaderboardSearch.tsx:196` | 月度榜 h2：`{monthLabel} 里程榜`（`display-xl`，最大 72px） |
| `src/components/fx/LeaderboardSearch.tsx:273` | 總榜 h2：「累積總榜」（不動） |
| `src/app/page.tsx:888–893、895` | 首頁 ranking 區塊 h2「排行榜」＋「依當月已確認的跑步里程排序。」 |
| `src/lib/content.ts:211–214` | `SitePageLeaderboard = { page_title, empty_month }`（只有兩個欄位） |
| `src/lib/content.ts:491–494` | `DEFAULT_PAGES.leaderboard.page_title = "排行榜"` |
| `supabase/migration-site-content.sql:274–277` | DB seed：`site_pages.leaderboard.page_title = "排行榜"` |

**關鍵事實（決定方案）**：`src/lib/content.ts:597–616` `textValue()`——DB 的值只要是**非空字串**就原樣採用，`coercePages`（`1165–1167`）不會用新預設蓋回去。所以**只改 `DEFAULT_PAGES` 不會令線上字樣改變**，必須同時更新 `app_settings.site_pages`。反過來說：若只更新 DB、未部署前端，舊前端只是繼續顯示舊字（不會壞）。

### 2.2 目標與選定文案

| 位置 | 現況 | 新文案 | 說明 |
| :--- | :--- | :--- | :--- |
| `page_title`（＝`<title>`、hero 第 1/2 行來源） | 排行榜 | **每月累積跑步排行榜** | 9 字，未超過 `page_title` 上限 40（`content.ts:1082`） |
| hero 斷行 | `排行榜` / `Rankings` | **`每月累積`** / **`跑步`＋`排行榜`** | 由 `splitTitle()` 以「跑步」二字為切點自動拆，見 §2.3 |
| hero 第 3 行（裝飾英文，`aria-hidden`） | `Rankings`（描邊 ghost + 實心紅） | **`MONTHLY RUNNING RANKINGS`**（只描邊、不實心） | 現時實心紅那層拿掉，避免與「跑步」搶紅 |
| 月度榜 h2（`LeaderboardSearch.tsx:196`） | `{monthLabel} 里程榜` | 小字 eyebrow `Monthly · {monthLabel}` ＋ 主標 **每月累積跑步排行榜**（「跑步」同一套 highlight） | 月份退成小字，主標與 hero 同口徑 |
| 總榜 h2（273 行） | 累積總榜 | **不動** | 形成「月度＝跑步／總榜＝累積」的對比 |
| hero 導言（`page.tsx:92–94`） | 月度榜以當月… | 「**每月重新起算：只計當月經後台確認的跑步里程。累積總榜則是會員歷來累積的總里程與積分，兩張榜分開排名。**」 | 順手解釋站主今次的疑惑（為何兩張榜數字不一樣） |

**未採用的候選**（記錄理由，免得重議）：

- 「每月累積『跑步』排行榜」逐字加引號 → 引號在 72px 標題上很醜，且 `display-xl` 已有字距，靠顏色／底線強調已足夠。
- 方案 B（「跑步」做成紅底白字斜切色塊）→ 預覽 `01` 已並列比較：像可按的按鈕、390 寬必折兩行、且全站只有 `.btn-vital` 用實心紅（會分薄 CTA 的唯一性）。**不採用**。
- 把月份留在主標（`2026 年 12 月 · 每月累積跑步排行榜`）→ 390 寬必折兩行、月份與主標搶字級。**不採用**。
- 新增 `page_title_highlight` 之類的 DB 欄位 → 要動 `PAGE_KEYS`／後台表單／`SitePageLeaderboard`，只為兩個字，違反「不為未來設計」。**不採用**。

### 2.3 實作規格

**(a) hero 拆分（`src/app/leaderboard/page.tsx`）**——不新增檔案，頁面內放一個純函式：

```ts
/** 「每月累積跑步排行榜」→ { lead: "每月累積", keyword: "跑步", tail: "排行榜" }；標題無「跑步」二字回 null */
function splitTitle(title: string): { lead: string; keyword: string; tail: string } | null {
  const i = title.indexOf("跑步");
  if (i < 0) return null;
  return { lead: title.slice(0, i), keyword: "跑步", tail: title.slice(i + 2) };
}
```

- 有命中：第 1 行 `lead`（`text-white`）；第 2 行 `<mark className="run-mark">跑步</mark>` ＋ `tail`（`text-white`）。
- 未命中（站主把文案改成不含「跑步」的字）：整句一行 `text-white`，**不顯示 highlight、不報錯**——後台可自由改文案的承諾不變。
- 第 3 行英文固定寫 `MONTHLY RUNNING RANKINGS`（`className="hero-en"`、`aria-hidden="true"`）：裝飾不跟隨後台文案（若站主改中文，英文仍是「Monthly Running Rankings」，可接受）。

**(b) 兩條新 CSS（`src/app/globals.css`，加在 `@layer components` 內）**

```css
/* 「跑步」二字：紅字 + 66%–93% 高度的半透明紅螢光底線（mark 感） */
.run-mark {
  color: var(--color-vital-bright);
  background-color: transparent;            /* 蓋掉 UA 預設黃底，不可省 */
  background-image: linear-gradient(180deg,
    transparent 66%,
    color-mix(in srgb, var(--color-vital) 60%, transparent) 66%,
    color-mix(in srgb, var(--color-vital) 60%, transparent) 93%,
    transparent 93%);
  padding: 0 0.05em;
  text-shadow: 0 0 34px color-mix(in srgb, var(--color-vital) 45%, transparent);
}

/* hero 第 3 行：只描邊的英文副標（取代原本「ghost + 實心紅」兩層） */
.hero-en {
  display: block;
  margin-top: 0.875rem;
  font-size: 0.875rem;
  font-weight: 900;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: transparent;
  -webkit-text-stroke: 1px color-mix(in srgb, var(--color-white) 36%, transparent);
  white-space: nowrap;
  overflow: hidden;
}
```

- 顏色全部走 `--color-*`，不寫死 hex。`#ff2d2d` 對 `#0f0f0f` ≈ 5.1:1（`globals.css:214` 已有同樣註記），大字過 AA。
- 若站主覺得螢光底線太搶：把 `60%` 降到 `42%`（只改一個數字）。

**(c) 月度榜 h2（`src/components/fx/LeaderboardSearch.tsx:194–201`）**

現在：

```jsx
<div>
  <h2 className="display-xl mt-5">{monthLabel} 里程榜</h2>
</div>
```

改成：

```jsx
<div className="min-w-0">
  <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-white/55 tnum">
    Monthly · {monthLabel}
  </p>
  <h2 className="display-xl mt-1.5">
    每月累積<mark className="run-mark">跑步</mark>排行榜
  </h2>
</div>
```

- 右側「目標 {goalKm} km」標籤（198–200 行）、`flex-wrap items-end justify-between gap-6 border-b border-white/10 pb-8`（194 行）都不動。
- `monthLabel` 仍是 `2026 年 12 月`（`src/lib/utils.ts:90–93`），6 個月 chips 的月份切換邏輯（`111–116` 行的 `useEffect`、`153–166` 行的 `<Link>`）完全不受影響。
- **不經 `site_content`**：這句與 hero 同口徑，屬版面文案；站主日後要改 hero 標題時，h2 不會跟著變——這是刻意的（h2 是區塊標題，不是頁名）。記在 §10 假設。

**(d) 資料層文案（要跑 SQL）**——新檔 `supabase/migration-20261218-leaderboard-copy.sql`（可用同一個交易做完，或獨立一支）：

```sql
-- 只改「仍是原始文案」的情況；站主自己改過就尊重他的版本（與 migration-20261202-points-consistency.sql 同一套路）
do $$
declare
  v_pages jsonb;
  v_old text := '排行榜';
  v_new text := '每月累積跑步排行榜';
begin
  select value into v_pages from public.app_settings where key = 'site_pages';
  if v_pages is null then
    raise notice 'site_pages 不存在，略過。';
    return;
  end if;
  if (v_pages #>> '{leaderboard,page_title}') = v_old then
    update public.app_settings
       set value = jsonb_set(v_pages, '{leaderboard,page_title}', to_jsonb(v_new), false),
           updated_at = now()
     where key = 'site_pages';
    raise notice 'leaderboard.page_title 已更新為：%', v_new;
  else
    raise notice 'leaderboard.page_title 目前是「%」，非原值，未覆寫。',
      coalesce(v_pages #>> '{leaderboard,page_title}', '(空)');
  end if;
end $$;

notify pgrst, 'reload schema';
```

同時把 `src/lib/content.ts:492` 的預設改成 `page_title: "每月累積跑步排行榜"`（讓新環境／`site_pages` 無值時一致）。
**不改 `SitePageLeaderboard` 介面**（仍只有 `page_title`／`empty_month`），所以後台 `ContentManager` 的表單欄位數不變。

**(e) 可選（建議一併做）**：首頁 `src/app/page.tsx:892` 的 h2「排行榜」→「每月累積<mark class="run-mark">跑步</mark>排行榜」，895 行說明改成「當月經後台確認的跑步里程排序，每月重新起算。」。`pub-head-title` 是 `clamp` 字級（不是 `display-xl`），9 字一行在 390 約 2 行，可接受。不做也不會與 `/leaderboard` 矛盾（首頁本來就有月份 eyebrow）。**待主理人拍板**。

### 2.4 部署順序

任意順序都不會壞：

- 先 SQL 後前端：DB 值已新，舊前端仍顯示「排行榜 / Rankings」（舊 h1 讀 `page_title`），只是文案沒生效。
- 先前端後 SQL：新 h1 讀到 DB 的「排行榜」→ `splitTitle()` 回 `null` → 顯示一行「排行榜」＋英文副標，**無 highlight、無排版破**。

建議：**先部署前端（含 `splitTitle` 的 fallback）→ 再跑文案 SQL → 硬刷新一次**。

### 2.5 驗收標準

| # | 步驟 | 預期 |
| :-: | :--- | :--- |
| 2.5.1 | 開 `/leaderboard`（1280 寬） | h1 三行：`每月累積` / `跑步排行榜`（「跑步」紅字＋紅色螢光底線，其餘白）/ 描邊英文 `MONTHLY RUNNING RANKINGS` |
| 2.5.2 | DevTools 看 `<mark>` | `color: #ff2d2d`；`background-image` 是 linear-gradient（**不是**黃色 `background-color`） |
| 2.5.3 | 390 寬 | 不出現破字（不會斷成「跑／步」）；`document.documentElement.scrollWidth === clientWidth`（無橫向滾動） |
| 2.5.4 | 月度榜區塊 | eyebrow「Monthly · 2026 年 12 月」；h2「每月累積跑步排行榜」，「跑步」同樣紅字螢光；右側「目標 N km」仍在 |
| 2.5.5 | 總榜區塊 | h2 仍是「累積總榜」 |
| 2.5.6 | 瀏覽器分頁標題 | `每月累積跑步排行榜`（SQL 跑完後） |
| 2.5.7 | 後台 → 內容管理 → 排行榜 → 頁面標題 | 欄位值＝`每月累積跑步排行榜`（9 字，未超 40 上限） |
| 2.5.8 | 反向測試：後台把頁面標題改成 `跑步月榜` 並儲存 | `splitTitle` 找到「跑步」且 `lead` 為空 → 第 1 行不渲染、第 2 行 `跑步`（紅）＋`月榜`；無破版、無 console error |
| 2.5.9 | 再改成不含「跑步」的字（例：本月榜） | h1 一行「本月榜」，無 highlight，無 error |
| 2.5.10 | 深色對比（axe／手算） | 「跑步」紅字對 `#0f0f0f` ≈ 5.1:1（與 `globals.css:214` 的註記一致；對卡片底 `#161616` ≈ 4.8:1）；`display-xl` 大字門檻 3:1，通過 |

---

## 3. 需求 3：取消「總完賽榜」紅色 pill

### 3.1 現況

`src/app/hyrox/results/page.tsx`

| 行 | 內容 |
| :--- | :--- |
| 248–252 | 篩選控制台：`<section className="container-msw mt-2">` 內 `<div className="card-dark space-y-5 p-4 md:p-5">` |
| 305–328 | 「8 站單項榜」標題列：左邊是標題 `<p>`（307–309）＋**紅色 pill `<Link>`「🏆 總完賽榜」（310–321）**；右邊是提示 `<span>`（323–327） |
| 313–317 | pill 樣式：`!activeStation` 時 `border-vital/80 bg-vital text-white`（就是截圖那粒紅 pill）；已選站別時變白框 |
| 170–172 | `totalHref`：`?d=` 是有效組別才帶上，否則 `/hyrox/results` |
| 336–339 | 站點 pill：`href={isActive ? totalHref : stationHref(station.code)}`——**再點一次已選站別＝回完賽榜**（既有行為） |
| 118、132–135 | `activeStation === null` 就是「完賽榜」視圖（按比賽類別）；有 `?s=` 才是單項榜 |

### 3.2 目標

截圖中那粒 pill 消失；**「怎樣回完賽榜」不能因此變成死路**。

### 3.3 方案

1. **刪掉 310–321 行的整個 `<Link>`**（`<Trophy size={12} />` + `總完賽榜` 一起）。`Trophy` 仍在 424、454 行使用、`totalHref` 仍在 338 行使用，所以 import 與常數都**不需要**改（不會出現 unused 警告）。
2. 306 行的 `<div className="flex flex-wrap items-center gap-2.5">` 只剩一個 `<p>`，可直接刪掉這層 wrapper（保留 `<p>`）。
3. **補回程提示**（預設做法，與預覽一致）：右邊提示（323–327 行）在 `activeStation` 時改成兩行——

```jsx
<span className="text-[12px] leading-relaxed text-white/50">
  {activeStation ? (
    <>
      <span className="block">目前查看：{activeStation.en} {activeStation.zh}</span>
      <span className="block text-white/40">再點一次同一站別，返回完賽榜</span>
    </>
  ) : (
    "點任一站點查看單站排名"
  )}
</span>
```

4. 站點 pill 的 `isActive ? totalHref : stationHref(...)` **保持不變**（回程就是它）。
5. `aria-current` 只保留在站點 pill（338–339 行），完賽榜視圖時 8 個站 pill 都沒有 `aria-current`——正確，因為「完賽榜」不再是這個群的 tab。

**備選（若站主覺得「再點一次」不夠直覺）**：在單項榜視圖時，於 `StationBoard` 標題旁加一行文字連結「← 返回完賽榜」（`<Link href={totalHref}>`，`min-h-11 inline-flex` 文字連結，非 pill、非紅底）。成本一行 JSX；但會多一個視覺元素，**預設不做**。→ §11 拍板項 B。

### 3.4 驗收標準

| # | 步驟 | 預期 |
| :-: | :--- | :--- |
| 3.4.1 | 開 `/hyrox/results`（無 `?s=`） | 頁面上**找不到**「總完賽榜」四個字（`document.body.innerText.includes("總完賽榜") === false`）；8 站標題列右邊是「點任一站點查看單站排名」 |
| 3.4.2 | 點「01 SkiErg」 | 進 `?d=all&s=skierg`；標題列右邊變「目前查看：SkiErg 滑雪機 / 再點一次同一站別，返回完賽榜」；該站 pill 紅框＋底部紅線（不變） |
| 3.4.3 | 再點一次同一粒站 pill | 回到完賽榜視圖（沿用既有 `totalHref`），URL 去掉 `s=` |
| 3.4.4 | 逐一點 8 站再點回 | 8 次都回得去、無 404、無 500 |
| 3.4.5 | 帶 `?d=men_open&s=rowing`（鎖定組別）逐一點回 | 回程 URL 保留 `?d=men_open`（`totalHref` 170–172 行） |
| 3.4.6 | 390 寬 | 提示兩行不擠爆、不出現橫向滾動 |
| 3.4.7 | 鍵盤 Tab 走過整個控制台 | 焦點順序：12 個組別 chip → 8 個站 pill，中間沒有被刪 pill 的空 tab stop |
| 3.4.8 | 截圖比對 | `02-hyrox-filters.png` 與實際 render 一致；`02b-…-before.png` 的紅 pill 不再出現 |

---

## 4. 需求 4＋5：字號 +1px、兩組分隔並更醒目

兩項同一段 JSX（`src/app/hyrox/results/page.tsx:252–388`），一起改。

### 4.1 現況（class 逐個抄自原始碼）

| 元素 | 行 | 現況 class（節錄） |
| :--- | :-: | :--- |
| 控制台外框 | 252 | `card-dark space-y-5 p-4 md:p-5` |
| 組 1 容器 | 254 | `space-y-2.5` |
| 「比賽類別」標題 | 256 | `text-[11px] font-bold uppercase tracking-[0.22em] text-white/50` |
| 組 1 左／右提示 | 259、262 | `text-[11px] text-white/35` |
| 組 2 容器 | 304 | `space-y-2.5 border-t border-white/10 pt-4` |
| 「8 站單項榜」標題 | 307 | `text-[11px] font-bold uppercase tracking-[0.22em] text-white/50` |
| 組 2 提示 | 323 | `text-[11px] text-white/40` |
| `DivisionChip` 中文 label | 554 | `truncate text-sm font-bold leading-snug` |
| `DivisionChip` 筆數 badge | 557 | `tnum shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-bold leading-none` |
| `DivisionChip` 英文副標 | 570 | `mt-0.5 truncate text-[10px] font-medium tracking-wide` |
| 站 pill 序號 | 353 | `tnum text-[10px] font-bold` |
| 站 pill 英文 | 359 | `truncate text-xs font-bold tracking-tight sm:text-sm` |
| 站 pill 筆數 badge | 365 | `tnum shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-bold leading-none` |
| 站 pill 中文 | 377 | `mt-0.5 truncate text-[11px]` |

### 4.2 字號對照（+1px，11 個位置）

| # | 元素 | 檔案:行 | 現值 | 新值 |
| :-: | :--- | :--- | :--- | :--- |
| 1 | 「比賽類別」組標題 | `results/page.tsx:256` | `text-[11px]` | **`text-[12px]`** |
| 2 | 組 1 提示（左右滑動／共 N 組別） | `259`、`262` | `text-[11px]` | **`text-[12px]`** |
| 3 | 組別 chip 主標 | `554` | `text-sm`（14） | **`text-[15px]`** |
| 4 | 組別 chip 英文副標 | `570` | `text-[10px]` | **`text-[11px]`** |
| 5 | 組別 chip 筆數 | `557` | `text-[11px]` | **`text-[12px]`** |
| 6 | 「8 站單項榜」組標題 | `307` | `text-[11px]` | **`text-[12px]`** |
| 7 | 組 2 提示 | `323` | `text-[11px]` | **`text-[12px]`** |
| 8 | 站 pill 序號 | `353` | `text-[10px]` | **`text-[11px]`** |
| 9 | 站 pill 英文 | `359` | `text-xs sm:text-sm`（12／14） | **`text-[13px] sm:text-[15px]`** |
| 10 | 站 pill 筆數 | `365` | `text-[11px]` | **`text-[12px]`** |
| 11 | 站 pill 中文 | `377` | `text-[11px]` | **`text-[12px]`** |

- **觸控目標不變**：兩個 chip 都保持 `min-h-12`（48px）；pill 的 `px-3 py-2` 不變。
- **未動**：`hyrox-filter-pill` 底線指示（`public-ui.css:446–454`）、選中態配色、`aria-*`、`ChipScroller` 手機 `chip-rail` 橫滑。

### 4.3 分隔與醒目度（需求 5）

**做法**：把兩個群組由「同一個 `card-dark` 內 `space-y-5` + `border-t white/10 pt-4`」改成**用 CSS class 定義層級**，JSX 只掛 class（`public-ui.css` 本來就住著 `hyrox-filter-pill`，一起放這裡）：

新規則（加在 `src/app/public-ui.css` 尾段）：

```css
/* HYROX 篩選控制台：兩組的分隔與標題層級（2026-12-18） */
.hyrox-grp + .hyrox-grp {
  position: relative;
  margin-top: 30px;                 /* 原 space-y-5 = 20px */
  padding-top: 26px;                /* 原 pt-4 = 16px */
  border-top: 1px solid color-mix(in srgb, var(--color-white) 15%, transparent);
}
.hyrox-grp + .hyrox-grp::before {   /* 88×2px 鈷藍→活力紅強調線 */
  content: "";
  position: absolute;
  top: -1px;
  left: 0;
  width: 88px;
  height: 2px;
  background: linear-gradient(90deg, var(--color-cobalt-bright), var(--color-vital-bright));
}
.hyrox-grp-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: color-mix(in srgb, var(--color-white) 82%, transparent);
  line-height: 1.4;
}
.hyrox-grp-title::before {          /* 3×14px 品牌漸層色條 */
  content: "";
  flex: none;
  width: 3px;
  height: 14px;
  border-radius: 1px;
  background: linear-gradient(180deg, var(--color-cobalt-bright), var(--color-vital-bright));
}
```

JSX 改動：

| 位置 | 現況 | 新值 |
| :--- | :--- | :--- |
| 252 行 | `className="card-dark space-y-5 p-4 md:p-5"` | `className="card-dark p-4 md:p-5"`（**移除 `space-y-5`**：組間距交給 `.hyrox-grp + .hyrox-grp`） |
| 254 行 | `<div className="space-y-2.5">` | `<div className="hyrox-grp space-y-2.5">` |
| 256 行 | `text-[11px] font-bold uppercase tracking-[0.22em] text-white/50` | `hyrox-grp-title`（字級／字重／字距／顏色／色條全由 class 決定） |
| 259、262 行 | `text-[11px] text-white/35` | `text-[12px] text-white/50` |
| 304 行 | `className="space-y-2.5 border-t border-white/10 pt-4"` | `className="hyrox-grp space-y-2.5"`（`border-t`／`pt-4` 交給 CSS） |
| 307 行 | `text-[11px] font-bold uppercase tracking-[0.22em] text-white/50` | `hyrox-grp-title` |
| 323 行 | `text-[11px] text-white/40` | `text-[12px] text-white/50` |

**淨效果**：組間距 `20+16 = 36px` → `30+26 = 56px`；分隔線由 white 10% 提到 15%，左端多一段 88×2px 鈷藍→紅漸層；兩個組標題由白 50%／700 升到白 82%／800，左側多 3×14px 品牌色條。**卡片底色、邊框、chip 選中態、格線全部不動**——醒目度只來自標題與分隔，不動既有配色語彙。

**390 寬**：`p-4`（16px）→ 內寬 318px；兩個組標題（4 個中文字＋色條＋8px gap＋0.2em 字距）≈ 75px，右側提示「左右滑動切換組別」12px ≈ 100px，`flex-wrap` 不會擠爆；8 站 pill 與組別 chip 在 `<768` 仍是 `chip-rail` 橫滑（`ChipScroller.tsx:62–65` 只在 `md:` 才轉格線）。

**md（768–1023）字被截的既有現象（非本輪新增）**：`ChipScroller` divisions 4 欄時每欄約 166px，`男子單人 Pro`（14px 時 ≈109px／15px 時 ≈118px）已超出 label 可用寬（≈106px），**現行版本就已截字**，本輪只是多截約 1 個字元。要徹底解決，把 `ChipScroller.tsx:65` 的 divisions 由 `md:grid-cols-4 xl:grid-cols-6` 改成 `md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6`（每欄 224px，不再截字；代價：md 由 4 列變 3 列、12 個組別多一行）。**列為可選（P2）**，不影響預設施工。站 pill 的 `Burpee Broad Jumps` 亦有同樣的既有截字（`aria-label` 已帶全名，見 340 行）。

### 4.4 驗收標準

| # | 步驟 | 預期 |
| :-: | :--- | :--- |
| 4.4.1 | DevTools Computed 逐個量 | 表 §4.2 的 11 個元素 `font-size` 各自＝新值（11→12、14→15、10→11、12→13、sm 14→15） |
| 4.4.2 | 量兩組之间的距離 | 組 1 最後一列底 → 組 2 第一列頂 = **56px**（`30px margin + 26px padding`） |
| 4.4.3 | 看分隔線 | 1px `rgba(255,255,255,.15)` + 左端 88×2px 漸層（鈷藍→紅） |
| 4.4.4 | 看兩個組標題 | `font-size:12px; font-weight:800; letter-spacing:.2em; color: rgba(255,255,255,.82)`；左側 3×14px 色條 |
| 4.4.5 | 1440／1024／768／390 四檔截圖 | 無橫向滾動、無元素重疊；390 沿用橫滑 chip-rail |
| 4.4.6 | 對比 | 組標題白 82% 對卡片底（`ink-soft` 88%）> 9:1；提示白 50% 約 5:1（12px 過 AA 4.5:1） |
| 4.4.7 | 鍵盤操作仍可用 | 焦點環、`:focus-visible` 與本輪前一致 |
| 4.4.8 | 選中／未選中／零筆數三態視覺 | 與 `02b-…-before.png` 對照，除上述改動外**無其他差異** |

---

## 5. 需求 6：報名成功彩帶爆發（Confetti burst）

> **站主 2026-12-18 調整（已套用本節）**：原文「全站報名按鈕：取消部分回落停在按鈕上」。本節已**完全移除**「6 片指定彩帶回落停在按鈕表面」的粒子、落點、停留、壓扁回彈與 `land` 參數；新行為＝**96 片全部散開、飛走／淡出，按鈕表面零彩帶停留**；總時長由 2.35 秒縮到 **1.9 秒**。

### 5.1 現況（全站「報名」入口盤點，已 grep 全部 POST 點）

| # | 入口 | 檔案:行 | 成功那一刻 | 按鈕 | 成功後 |
| :-: | :--- | :--- | :--- | :--- | :--- |
| A | 活動卡「站內報名」 | `src/components/EventRegisterAction.tsx:39–59`（`join`） | `data.ok === true`（53 行前） | `<button>` 82–95 行 | `router.refresh()` → 按鈕換成「已報名」徽章（72–78 行） |
| B | 訓練頁「報名這一場」 | `src/components/SessionAction.tsx:35–61`（`join`） | 同上（55 行前） | `<button>` 137–150 行 | `router.refresh()` → 換成狀態徽章（78–125 行） |
| C | 日期班表頁「報名這一場」 | `src/app/training/[date]/_components/DateSessionList.tsx:200–231`（`join`） | `data.ok`（223 行前） | `SessionActionArea` 的 `<button>` 554–568 行 | `setMine(...)` 立即換成徽章（452–498 行） |
| D | HYROX 報名三步精靈 | `src/components/hyrox/RegisterWizard.tsx:256–284`（`submit`） | `res.ok` → `setDone(...)`（272–274 行） | `<button type="submit">` 836–854 行 | 整頁換成成功卡（287–352 行）＋ `scrollTop()`（274 行） |
| E | 賽事報名表單 | `src/app/races/_components/RaceRegisterForm.tsx:500–565`（`onSubmit`） | `ok === true` → `setSuccess(...)`（548 行） | 送出按鈕（表單內） | 整頁換成成功卡（593–695 行） |

**不會有彩帶的「報名」**（都是導航連結，不是成功事件）：`/leaderboard` hero 的「報名訓練場次」、首頁 `NextSessionCard`「馬上報名」、`DateSessionList` 的 HYROX／賽事 CTA（400–409 行）、`RegisterBar`（`hyrox/[id]/RegisterBar.tsx:74–80`）、`EventCard`「了解 HYROX 系列與報名」、未登入時的「立即報名／登入後報名」連結（`EventRegisterAction:66`、`SessionAction:69`、`DateSessionList:544`）。**理由**：彩帶是「完成」的回饋，不是「前往」的裝飾；而且導航頁一換頁，動畫會被切斷。

### 5.2 方案：新檔 `src/components/fx/confetti.ts`（零依賴，Canvas 2D）

**為什麼是 imperative 函式而不是 React 元件**：四個成功處理器都在 `async` 函式裡、而且 A／B／C 成功後按鈕會**即時被 React 換掉（unmount）**。若把粒子掛在按鈕底下，React 一 unmount 就一起消失。所以畫布是**模組層單例、掛在 `document.body`**，不進 React 樹：`router.refresh()` 重繪、按鈕卸載都不影響它。

```ts
export type ConfettiBurstOptions = {
  /** center（預設）＝錨點正中心；top ＝成功卡模式（爆發點改水平扇形，見下） */
  origin?: "center" | "top";
  count?: number; // 預設 96
};
/** 由 anchor 的位置引爆。SSR／reduced-motion／頁面不可見時回 false 且什麼都不做。 */
export function fireConfettiFrom(anchor: Element | null | undefined, options?: ConfettiBurstOptions): boolean;
```

**`land` 參數：直接移除，不保留為 `land: 0`。** 理由：
1. 站主 12-18 已明確取消「停在按鈕上」這個行為——保留一個只會產生被否決效果的死參數，等於留了一個隨時被誤開的開關；
2. 移除後 `ConfettiBurstOptions` 只剩「爆發原點」與「數量」兩個真正會用到的維度，API 表面最小；
3. 全部呼叫端都在站內（§5.3 五個接入點，都是我們的碼），零外部相容包袱；日後真要恢復，git 歷史留有第一版（v1）的完整停留邏輯可查。

**畫布**：首次呼叫時 lazy 建立 `<canvas id="msw-confetti-canvas" aria-hidden="true">`，`position:fixed; inset:0; width:100%; height:100%; pointer-events:none; z-index:60`（高於 Nav 的 z-50，見 `RegisterBar.tsx:26` 的層級註記；因為 `pointer-events:none`，不擋任何點擊），`devicePixelRatio` 縮放，`resize` 時重設。常駐重用（不清掉元素，只清畫布）。

**粒子參數（與預覽 `03` 一致）**

| 項目 | 值 |
| :--- | :--- |
| 快速粒子 | 96 片；起點 `cx ± 0.33w`、`cy ± 0.20h`（w／h 為錨點寬高）；角度 **−150°～−30°**（上拋扇形）；初速 380–1020 px/s；重力 1750–2250 px/s²；空氣阻力 k 1.1–1.6；旋轉初速 ±11 rad/s |
| 形狀 | 長條紙片 7–15px、細帶 4–6px、圓點（約 7%）5–8px；翻面 flutter 以 `cos(t·flip + phase)` 模擬 3D |
| 壽命 | 1.15–1.9 秒（末 25% 線性淡出） |
| 落點行為 | **無**。每粒只有「爆炸初速＋重力＋阻力＋旋轉」，**冇**任何回落、落地、停留、壓扁回彈或停駐錨點表面的分支（站主 12-18 取消）。粒子喺空中劃過按鈕位置係正常物理，但唔會「停」喺上面 |
| 總長 | **1.9 秒**（＝最長壽命）＋ 1 幀：`t ≥ 1900ms` 即 `cancelAnimationFrame` ＋清畫布。重力 1750–2250 px/s² 之下，粒子最遲約 1.0–1.4 秒已跌出視窗下緣，其餘喺 1.9 秒前淡出到 0 |
| 顏色 | `getComputedStyle(document.documentElement)` 讀 `--color-vital`／`--color-vital-bright`／`--color-cobalt-bright`／`--color-white`／`--color-gold`（**不寫死 hex**） |
| 隨機 | 正式版 `Math.random()`；預覽的 `mulberry32(20261218)` 種子只用於截圖可重播，不要帶進正式碼 |

**`origin: "top"`（成功卡模式）**：D、E 兩個入口的成功畫面是「整塊卡換掉」，按鈕已卸載；爆發點取成功卡標題列（`cx = 卡片中心 x`，`cy = rect.top + min(rect.height/2, 80)`），角度改成**以水平線為中心的扇形（±80°）**，避免粒子一飛出視窗上緣被裁掉。（此模式同樣**冇**任何「停在卡片上」的粒子，`count` 與壽命同 center 模式。）

**安全閥**

- `typeof document === "undefined"` → `return false`（SSR）。
- `prefersReducedMotion()`（重用 `src/components/fx/home/usePrefersReducedMotion.ts` 的純函式，**不新增第二個 hook**）→ `return false`，**不建立畫布、不跑 rAF**。
- `document.visibilityState === "hidden"` → `return false`。
- 每次觸發先取消上一輪 rAF（連按／重播只有一輪動畫）。
- 失敗（`ok:false`、401、網路錯）**不播**。
- 不 import `motion/react`、不 import `motionConfig`（後者有「只准 /events、/training 引用」的邊界註記，見 `src/components/motion/motionConfig.ts:1–20`）；`prefersReducedMotion()` 所在檔案只有 `useEffect/useState`，可安全 import。

### 5.3 五個接入點（逐一給改法）

| # | 檔案 | 改動 |
| :-: | :--- | :--- |
| A | `EventRegisterAction.tsx` | `const btnRef = useRef<HTMLButtonElement>(null)`；按鈕（82 行）加 `ref={btnRef}`；`join()` 內 `if (!data.ok) {…return;}` 之後、`router.refresh()`（53 行）**之前**加 `fireConfettiFrom(btnRef.current)` |
| B | `SessionAction.tsx` | 同上：ref 加在 137 行按鈕；`router.refresh()`（55 行）之前觸發 |
| C | `DateSessionList.tsx` | `join(sessionId, anchor: HTMLElement \| null)`；`SessionActionArea` 的 `onJoin` 型別由 `() => void`（441 行）改 `(anchor: HTMLButtonElement) => void`，按鈕 `onClick={(e) => onJoin(e.currentTarget)}`（557 行）；呼叫端 396 行由 `onJoin={() => void join(session.id)}` 改 `onJoin={(el) => void join(session.id, el)}`；`join` 內成功後**先** `fireConfettiFrom(anchor)`、**再** `setMine(...)`（223 行）——順序不可倒，`setMine` 會令該按鈕立即 unmount，之後就量不到 rect |
| D | `RegisterWizard.tsx` | 成功卡（289 行）加 `ref={cardRef}`；`useEffect(() => { if (done) fireConfettiFrom(cardRef.current, { origin: "top" }) }, [done])`。**不**在 `submit()` 內對按鈕觸發（`res.ok` 之後同一 tick 就 `scrollTop()`，按鈕會被換掉、座標失效） |
| E | `RaceRegisterForm.tsx` | 成功卡（598 行）加 `ref={cardRef}`；`useEffect(() => { if (success === "created") fireConfettiFrom(cardRef.current, { origin: "top" }) }, [success])`。`"updated"`（修改既有報名）**不播** |

- 五處都只加 1～3 行，不改任何既有流程、狀態機、錯誤訊息。
- `EventRegisterAction`／`SessionAction`／`DateSessionList` 三個檔本來就是 `"use client"`；`confetti.ts` 不需 `"use client"`（純模組，只在瀏覽器執行）。

### 5.4 無障礙與其他

- 畫布 `aria-hidden="true"`，無文字、不進 a11y tree；不改變焦點；`pointer-events:none` 不擋任何點擊。
- 成功狀態本身**仍然靠原有文字**（徽章／成功卡），彩帶純裝飾——所以 reduced-motion 不播也不損失資訊。
- 不會造成版面位移（`position:fixed`，不在 flow 內）。
- 效能：96 片、**1.9 秒**、單一 rAF loop、只畫 fillRect＋少量 arc；與首頁既有 Canvas／rAF 動效同級。
- 已知限制（可接受）：`z-index:60` 會蓋在 sticky Nav 之上（粒子飄過導覽列）；若站主不喜歡，改成 `z-index:40`（在 Nav 之下、內容之上）——一行常數。

### 5.5 驗收標準

| # | 步驟 | 預期 |
| :-: | :--- | :--- |
| 5.5.1 | 登入會員 → `/events` → 按「站內報名」 | 按鈕中心爆出 96 片彩帶，上拋扇形散開、受重力飛走／淡出；**按鈕表面全程冇任何彩帶停留**（冇「落地／停一停／壓扁回彈」）；按鈕同時變「已報名」徽章 |
| 5.5.2 | `/training` 與 `/training/<日期>` 各按一次「報名這一場」 | 同 5.5.1（兩個不同入口都播） |
| 5.5.3 | `/hyrox/register?event=…` 完成三步 | 成功卡出現時在卡片標題列爆發（水平扇形 ±80°）；**卡片上緣一帶亦冇停留粒子** |
| 5.5.4 | `/races/<slug>/register` 送出新增報名 | 成功卡出現時同 5.5.3；**修改既有報名（updated）不播** |
| 5.5.5 | 重複報名／未登入被 401／網路斷線 | **完全沒有**彩帶、沒有畫布建立（`document.querySelector('#msw-confetti-canvas') === null`） |
| 5.5.6 | 動畫期間連按其他連結／按鈕 | 全部照常可點（`pointer-events:none`） |
| 5.5.7 | 2.0 秒後檢查 | `canvas` 仍在 DOM 但已清空；`cancelAnimationFrame` 已執行（無持續 rAF）；1.9 秒後視窗內（含按鈕位置）冇任何粒子 |
| 5.5.8 | 系統開「減少動態效果」（或 DevTools emulate `prefers-reduced-motion: reduce`） | 不建立畫布、不播；按鈕照樣變「已報名」 |
| 5.5.9 | 390 寬手機 | 無橫向滾動條；粒子不超出視窗造成捲動；1.9 秒內全部離場或淡出；彩帶色用返 CSS 變數（深底睇得清） |
| 5.5.10 | 鍵盤：Tab 到按鈕按 Enter | 同樣播彩帶 |
| 5.5.11 | 截圖比對 | `03-confetti-burst.png`（t≈0.30s，爆發中）、`03b-confetti-fade.png`（t≈0.85s，已散開／下落淡出途中，按鈕上零停留；**取代原 `03b-confetti-settle.png`，檔名以方硯回報為準**）、`08-mobile-confetti.png`（390 寬） |
| 5.5.12 | 「零停留」專項檢查（錄影逐幀） | 由 t=0.30s 到 t=1.9s 逐幀睇（或 60fps 螢幕錄影抽幀）：**錨點按鈕矩形內冇「靜止」粒子**——冇任何粒子連續 3 幀以上位移 < 0.5px 而又仍在按鈕矩形內；程式碼 `grep -nE "land|settle|hold|rest" src/components/fx/confetti.ts` 零命中 |
| 5.5.13 | `pnpm lint`／`pnpm build` | 無新增 warning（無 unused import、無 `any`） |

---

## 6. 需求 7：`/coaches` 頭像群懸停（Avatar group hover）＋ 教練頭像照片

> **站主 2026-12-18 調整（已套用本節）**：原文「頭像群懸停：頭像顯示圖片(教練的頭像)，後台上傳教練圖片時要加入可裁剪頭像的尺寸 (像網站輪播圖片上傳的功能類似)」。本節在原本的懸停／鄰居讓開／浮層／錨點規格之上新增：**頭像圓圈改為顯示 `coaches.avatar_path` 的頭像照片（無則回退姓氏首字）**、**新欄位 `coaches.avatar_path`＋新 migration**、**`ImageCropDialog` 新增 `"coach"` 模式（一框裁教練卡照片 3:4 → 900×1200；一框裁頭像 1:1 → 512×512，各自拖曳縮放）**、`AssetUploader`／`CoachManager`／`/api/admin/coaches`／`queries.ts`／`admin/coaches/page.tsx` 對應改動。**§6.2 原有的懸停、放大、鄰居、浮層、鍵盤、錨點行為完全不變。**

### 6.0 資料流一覽（12-18 新增）

| 層 | 位置 | 內容 |
| :--- | :--- | :--- |
| DB（新） | `coaches.avatar_path text` ← `supabase/migration-20261218-coach-avatar.sql` | 頭像 1:1（512×512）在 `site-assets` bucket 的相對路徑，如 `coaches/1734500000000-k3f9a2.jpg`；NULL＝無頭像（前台回退姓氏首字） |
| DB（不動） | `coaches.photo_path` | 教練卡 3:4 照片（`migration-coaches.sql:21–29` 原有欄）；前台卡片繼續用，**不改比例** |
| DB（不動） | `coaches.photo_mobile_path` | `migration-20261128-mobile-variants.sql:84–99` 加的 4:3 欄；**`/coaches` 全文 128 行冇引用過**（已逐行核實），本輪也不動 |
| 後台裁剪 | `CoachManager` → `AssetUploader cropMode="coach"` → `ImageCropDialog mode="coach"` → 兩張圖各自 `uploadImageFile(file, "coach")` → `coaches/<ts>-<rand>.jpg` ×2 | 第 1 張＝教練卡照片（3:4 900×1200）→ `onChange` 第 1 參數 → `photo_path`；第 2 張＝頭像（1:1 512×512）→ `onChange` 第 2 參數 → `avatar_path` |
| 後台 API | `POST /api/admin/coaches`（`route.ts`） | 驗 `avatar_path`（同 `photo_path` 的 regex／長度／禁 `..`）；`hasColumn("coaches","avatar_path")` 先問後寫（缺欄剝 key，唔讓整筆儲存 400） |
| 查詢層 | `src/lib/queries.ts`（`Coach.avatar_path`、`getVisibleCoaches`）、`src/app/admin/coaches/page.tsx`（select） | select 加 `avatar_path`；`hasColumn` 探測，舊 DB 退回舊 select、值為 `null` |
| 前台 | `src/app/coaches/page.tsx` → `CoachAvatarGroup` | `avatarUrl: publicAssetUrl(c.avatar_path)`（**只用 `avatar_path`，唔回退 `photo_path`**，理由見 §10.2-1）→ `<img>` 圓形 56px、`object-fit: cover`、`alt={name}`；`null` 或載入失敗（`onError`）→ 姓氏首字圓 |

### 6.1 現況（已逐檔核對）

| 位置 | 內容 |
| :--- | :--- |
| `src/app/coaches/page.tsx:34–40` | `getVisibleCoaches(50)` → `Coach[]`（`id, name, specialty, bio, photo_path, sort_order, is_visible`，見 `src/lib/queries.ts:2242–2250`；**現時未有 `avatar_path`**） |
| `src/app/coaches/page.tsx:51` | `<h1 className="display-xl">{t.page_title}</h1>`（站上字樣「教練團隊」，DB 值） |
| `src/app/coaches/page.tsx:66–104` | 教練卡片 `<ul class="grid gap-4 sm:grid-cols-2 md:gap-8 lg:grid-cols-3">`；每張 `<li key={c.id} class="fx-weight-card …">`，內含 `<img src={publicAssetUrl(c.photo_path)}>`（74–88 行，無圖時 85–87 行佔位）、`h2` 名字、`specialty`、`bio`（90–100 行） |
| `src/app/coaches/page.tsx:109–125` | 頁尾 BrandIntro「關於我們」（`#about`） |
| `src/app/coaches/` 目錄 | **只有 `page.tsx`**——沒有 `[id]` 或 `[slug]` 詳情路由 |
| `supabase/migration-coaches.sql:21–29` | `coaches` 表：無 `slug` 欄，`bio`／`specialty` 可為 null；相片欄只有 `photo_path text`，**冇頭像欄**；RLS 政策 `coaches_select_public`（anon／authenticated，`is_visible = true`）＋`coaches_admin_all`，都係表層政策 → 加新欄自動受管，**唔使改 RLS／GRANT** |
| `supabase/migration-20261128-mobile-variants.sql:84–99` | `do $$ … to_regclass('public.coaches') … alter table public.coaches add column if not exists photo_mobile_path text; comment on column … end $$;`（4:3 手機版相片）——欄位存在，但 `/coaches` 未用；本輪**新 migration 直接抄呢個寫法** |
| **線上演況（主理人 12-18 查）** | `coaches` 只有 1 列：`FLY哥`，`photo_path = null`、`photo_mobile_path = null`、`is_visible = true` → **上線初期頭像群係「1 個姓氏首字圓」（FLY哥）**，直到站主喺後台上傳頭像（一次裁剪出兩張） |
| `src/components/admin/ImageCropDialog.tsx:46–77` | `export type ImageCropMode = "dual" \| "square"`（46 行）；`export interface CropOutput { desktop: File; mobile: File \| null }`（49–52 行，註解「mobile 只有 dual 才有」）；`interface FrameSpec { key; w; h; label; short }`（54–63 行，`label`／`short` 都係讀屏用、**不是可見文案**）；`DUAL_FRAMES`（65–73 行：desktop 1680×720 21:9、mobile 1200×900 4:3）；`SQUARE_FRAMES`（75–77 行：square 1200×1200）；`MIN_ZOOM=1`／`MAX_ZOOM=3`（80–81 行） |
| `src/components/admin/ImageCropDialog.tsx:232、437–473、555、568–608` | `const frames = mode === "square" ? SQUARE_FRAMES : DUAL_FRAMES;`（232 行）；每框獨立 `views: Record<string, View>`，`views[frame.key]`（284–296 行，ISSUE-28）；`handleConfirm` 逐 frame 輸出 → `onConfirm({ desktop: outputs[0], mobile: outputs[1] ?? null })`（437–473 行，467 行係關鍵）；縮放滑桿 `aria-label={`${frame.short}縮放`}`（555 行）；`AdminModal` title「裁剪圖片」、description「拖曳選取範圍；系統會同時輸出電腦與手機兩個尺寸」（569–570 行；**檔頭 7–8 行註明「文案凍結：本檔只出現四條」**）；`width={mode === "square" ? "max-w-md" : "max-w-2xl"}`（575 行）；版面 `mode === "square" ? "mx-auto w-full max-w-[240px]" : "grid grid-cols-1 gap-3 sm:grid-cols-[3fr_2fr]"`（600–605 行）；`renderBox`（476–563 行）＝框＋（`lockX／lockY` 提示）＋縮放 slider，**現時冇任何可見框標題** |
| `src/components/AssetUploader.tsx:36–62、119–135、217–226` | props：`kind`（含 `"coach"`）／`value`／`onChange: (path: string \| null, mobilePath?: string \| null) => void`（43 行；39–42 行註解：第二參數只在 `cropMode !== "none"` 時出現，「square」一律 null）／`aspect?: "16/9" \| "2/1" \| "1/1" \| "auto"`（45 行，**冇 `3/4`**）／`cropMode?: ImageCropMode \| "none"`（52 行）；`KIND_HINTS.coach = "建議 900×1200 直式（3:4）。"`（60 行）；`uploadCropped`：先 `uploadImageFile(result.desktop, kind)`、再（如有）`uploadImageFile(result.mobile, kind)`，**兩張都成功才一次 `onChange(desktopPath, mobilePath)`**（119–135 行）；`<ImageCropDialog key={cropFile.id} file mode={cropMode} onCancel={…} onConfirm={(result) => void uploadCropped(result)} />`（217–226 行） |
| `src/app/admin/slides/SlidesManager.tsx:161–230、949–958`（**參考，唔改**） | 輪播圖裁剪流程：揀檔 → `cropOne(file)` 回 Promise → `ImageCropDialog mode="dual"` → `uploadSlideImage` ×2 → `POST /api/admin/slides` `{action:"create", path, path_mobile_path, alt, placement}`；state `cropFile {id, file}`、`cropResolveRef` |
| `src/app/admin/coaches/CoachManager.tsx:20–33、46–60、67–118、230–239、293–297` | `EMPTY` 只有 `photo_path: ""`（25 行）；`startEdit(c)` 只帶 `photo_path: c.photo_path ?? ""`（52 行）；`save()` POST body 只有 `photo_path: form.photo_path \|\| null`（96 行）；表單 230–239 行 `<AssetUploader kind="coach" aspect="1/1" value={form.photo_path \|\| null} onChange={(path) => set("photo_path", path ?? "")} hint="建議 900×1200 直式構圖（3:4），系統會自動壓縮。" />`——**冇傳 `cropMode`**；列表 296 行只顯示「· 有相片／· 無相片」 |
| `src/app/api/admin/coaches/route.ts:79–102、111–134` | POST 只驗 `photo_path`：`rawPhoto.length > 200 \|\| rawPhoto.includes("..") \|\| !/^coaches\/[\w.-]+\.(jpg\|jpeg\|png\|webp)$/i.test(rawPhoto)` → `jsonValidation({ photo_path: "相片路徑格式不正確，請重新上傳。" }, 同句)`；`payload = { name, specialty: slice(120) \|\| null, bio: slice(2000) \|\| null, photo_path: photoPath, sort_order: clampInt(-99999, 99999), is_visible: body.is_visible !== false }`——**冇 `avatar_path`**；update `.update(payload).eq("id", id).select("id")`（0 列 → 404）、insert `.insert(payload).select("id").maybeSingle()`；`revalidateCoachPages()`（56–59 行）→ `/coaches`、`/admin/coaches`；`writeAuditLog(...)` 記「更新教練『名』」 |
| `src/lib/queries.ts:2242–2283` | `export interface Coach`（2242–2250 行：`id, name, specialty, bio, photo_path, sort_order, is_visible`，**冇 `avatar_path`**）；`getVisibleCoaches(limit = 50)`（2257–2283 行）用 `anonClient()`、`.select("id, name, specialty, bio, photo_path, sort_order, is_visible")`（2264 行）、`unstable_cache(["visible-coaches", String(limit)], { revalidate: 60 })`；**現時完全冇欄位探測／降級**（`if (error \|\| !data?.length) return []`） |
| `src/app/admin/coaches/page.tsx:29–45` | server page（`dynamic = "force-dynamic"`）用登入 client（走 RLS `coaches_admin_all`）`.select("id, name, specialty, bio, photo_path, sort_order, is_visible")`（32 行）→ map 成 `Coach[]`（38–45 行）——**要一併加 `avatar_path`**，否則 `CoachManager` 收唔到頭像值（一編輯就會清空） |
| 降級慣例（施工照抄） | `src/lib/schema-probe.ts`：`hasColumn(table, column)` → module 級快取、**正面答案永久／負面答案 TTL 60 秒**（`NEGATIVE_TTL_MS`，44 行）、`anonClient()` `select(column).limit(0)`、42703／PGRST204 → false、任何例外一律 false（寧可保守）；用法例 `queries.ts:1150–1159` `hyroxEventColumns()`、`home-slides.ts:125,218`；寫入端「先問後寫、缺欄就剝 key」例 `api/admin/slides/route.ts:618–631、870–871`。⚠️ **`queries.ts` 內冇叫 `isMissingColumn` 的函式**（`isMissingColumnError` 係 `schema-probe.ts:54` 的私有函式）——本方案一律用 `hasColumn` |

**「點擊可進入教練介紹」的實作抉擇**

| 選項 | 成本 | 結論 |
| :--- | :--- | :--- |
| 新增 `/coaches/[id]` 路由 | 要新路由、新 query、SEO metadata、sitemap、處理 404；卡片已有完整 bio，新頁只是重複 | ✗ 過度設計 |
| Modal／展開面板 | 要新增 dialog 狀態管理、焦點鎖、ESC、scroll lock | ✗ 與「卡片已完整顯示 bio」重複 |
| **錨點跳到下方對應卡片（`#coach-N`）** | 一個 `id`、一個 `tabIndex={-1}`、一段 `:target` CSS | ✓ **採用** |

理由：卡片本身已有名字／專長／完整 bio，錨點＝真·「進入教練介紹」，零 DB、零新路由、零新查詢，且**無 JS 也能用**（純 `<a href="#coach-3">`）。錨點用**序號**（`coach-1`…`coach-6`）而不是 UUID，URL 不帶內部 id。

### 6.2 目標與行為

- **頭像圓圈內容（12-18 調整）**：有 `avatar_path` → 顯示**教練頭像照片**（`<img>` 56×56、`object-fit: cover`、圓形由 `.coach-circle` 的 `border-radius: 9999px; overflow: hidden` 提供）；**冇**（`avatar_path` 為 NULL／未跑 migration／圖片載入失敗）→ 回退**姓氏首字＋漸層底**（原方案做法，6 組 token 混色）。頭像照片**只用 `avatar_path`，不回退 `photo_path`**（3:4 卡片相直接裁圓容易裁到身、裁走頭；理由與替代方案見 §10.2-1）。
- h1「教練團隊」下方放一排 **6 個 56px 圓形頭像、重疊 −14px**（群寬 266px，390 寬可用 350px，**不做響應式縮小**）。
- 懸停／鍵盤聚焦某個頭像：該頭像 `translateY(-12px) scale(1.22)` ＋ 2px 紅外圈；**左右鄰居**被推開：`translateY(-7px) translateX(±8px) scale(1.08)`；同時在頭像下方顯示**浮層卡**（名字、專長、簡介、CTA 文字）。
- 點擊：`<a href="#coach-N">` 跳去下方第 N 張教練卡（平滑滾動沿用 `html { scroll-behavior: smooth }`，`globals.css:28–30`）；目標卡閃一下。
- **以上尺寸／重疊／懸停／鄰居／浮層／鍵盤／錨點一律照舊**——12-18 只換「圓圈裡面係字定係相」，其他一行都唔改。

### 6.3 新檔與改動

**(a) 新檔 `src/components/coaches/CoachAvatarGroup.tsx`（`"use client"`）**

```ts
export interface CoachPeek {
  id: number;                 // 1..6，對應 #coach-N（由 page.tsx 用 index+1 產生）
  name: string;
  specialty: string | null;
  bio: string | null;
  avatarUrl: string | null;   // 由 page.tsx 用 publicAssetUrl(c.avatar_path) 算好，client 不碰 env；null＝用姓氏首字
}
export function CoachAvatarGroup({ coaches }: { coaches: CoachPeek[] });
```

> `avatarUrl` 係 12-18 由 `photoUrl` 改名並改為讀 `avatar_path`（原 `photoUrl` 喺第一版從未真正用嚟畫圖，只係預留位）。

`coaches.length === 0` → 回 `null`（**不渲染空區域**，頁面原本的 `empty_state` 照舊）。
1–5 位 → 有幾位畫幾位（不補佔位）。
> 6 位 → 取前 6（`sort_order` 排序）；可選：後面加一個靜態圓「+N」（非連結、`aria-hidden`，另加 `sr-only`「另有 N 位教練」）。**預設不做**，列 P2。

DOM 結構（`div` 不用 `ul/li`——`+` 相鄰選擇器要作用在頭像本身，`li` 會隔斷）：

```jsx
const [broken, setBroken] = useState<Record<number, boolean>>({}); // 圖片載入失敗 → 回退首字
…
<div className="coach-stack" role="group" aria-label="教練團隊頭像">
  <div className="coach-item" data-active={active === 0 ? "" : undefined}>
    <a className="coach-link" href="#coach-1" aria-label="陳子朗，街健・力量，查看教練介紹"
       aria-describedby="coach-peek-1" aria-expanded={active === 0}>
      {/* 圓形（12-18）：avatarUrl 有值且未 onError → 頭像照片；否則姓氏首字（沿用下面 6 組 token 漸層底） */}
      {c.avatarUrl && !broken[c.id] ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={c.avatarUrl}
          alt={c.name}
          width={112}
          height={112}
          loading="lazy"
          decoding="async"
          draggable={false}
          className="coach-circle coach-photo"
          onError={() => setBroken((prev) => ({ ...prev, [c.id]: true }))}
        />
      ) : (
        <span className={`coach-circle coach-initial c${idx}`} aria-hidden="true">{initial}</span>
      )}
    </a>
    <div className="coach-pop" id="coach-peek-1" role="tooltip">
      <p className="coach-pop-name">{name}</p>
      {specialty && <p className="coach-pop-spec">{specialty}</p>}
      <p className="coach-pop-bio">{bio?.trim() || "教練簡介即將更新。"}</p>
      <span className="coach-pop-cta">前往教練介紹 →</span>
    </div>
  </div>
  …
</div>
```

- **`<img>` 規格**：`src = publicAssetUrl(c.avatar_path)`（由 page.tsx 算好傳入，client 唔碰 env）；顯示尺寸由 CSS 鎖死 56×56（`width`／`height` 屬性寫 112 只係 2× 提示，實際檔案係後台裁出嘅 512×512）；`alt={c.name}`（按主理人指示用教練名；因為 `<a>` 已有 `aria-label`＝「名字，專長，查看教練介紹」，讀屏會讀 aria-label、唔會重複讀 alt；若日後拎走 aria-label，alt 仍提供名字）；`loading="lazy"`（頭像群在首屏 hero 下方，唔搶 hero 圖頻寬）；`decoding="async"`；`draggable={false}`（避免拖拽出 ghost 圖）。
- **`onError` 回退**：storage 檔被刪／路徑過期 → `broken[c.id] = true` → 同一個位即時改畫姓氏首字圓（唔會出現破圖 icon／空白圈），hover／浮層／錨點完全唔受影響。
- **無頭像時的「姓氏首字」**：`name.trim().charAt(0)`；底色用 6 組由 token 混出來的斜向漸層（**不用 gold／silver**——`globals.css:14–15` 註明獎牌色只給完賽榜頒獎台），按 index 循環：

```
1: linear-gradient(140deg, var(--color-cobalt-bright), var(--color-cobalt))
2: linear-gradient(140deg, var(--color-vital-bright), var(--color-vital))
3: linear-gradient(140deg, var(--color-cobalt-bright), var(--color-vital))
4: linear-gradient(140deg, var(--color-vital-bright), var(--color-cobalt))
5: linear-gradient(140deg, var(--color-cobalt), var(--color-vital))
6: linear-gradient(140deg, color-mix(in srgb, var(--color-cobalt-bright) 70%, var(--color-white)), var(--color-cobalt))
```

**狀態機（與預覽 JS 一致）**

| 事件 | 行為 |
| :--- | :--- |
| `pointerenter`（item） | `clearTimeout` → `setActive(i)` |
| `pointerleave`（item） | 延遲 **120ms** → 若焦點不在 item 內且 `active === i` → `setActive(null)`（讓指標可以移進浮層；浮層 `::before` 有 14px 的 hover 橋） |
| `focus`（link） | `setActive(i)`（鍵盤 Tab 同樣抬起） |
| `blur`（link） | `setTimeout(…, 0)` → 若 `active === i` 且焦點不在 item 內 → 清 |
| `click` | 不 `preventDefault`：瀏覽器自己跳到 `#coach-N` |
| `resize`／`scroll`（捕獲，passive） | `active !== null` 時重算浮層水平夾邊 |

**浮層水平夾邊**：浮層固定寬 264px、`max-width: calc(100vw - 32px)`、絕對定位在頭像下方 `top: calc(100% + 10px)`、`left: 50%`；以頭像中心為基準，夾在 `[16 + w/2, innerWidth - 16 - w/2]`，差額寫進 CSS 變數 `--shift`，`transform: translateX(calc(-50% + var(--shift, 0px)))`。第 1、6 個頭像的浮層自動往內對齊，不會被視窗邊切走。

**(b) 新檔 `src/app/coaches/coach-avatars.css`（由 `page.tsx` side-effect import）**

```css
.coach-stack { display: flex; align-items: flex-start; padding-left: 4px; }
.coach-item { position: relative; flex: none; width: 56px; height: 56px; }
.coach-item + .coach-item { margin-left: -14px; }          /* 重疊 14px；群寬 56+5×42 = 266px */

.coach-link { display: block; width: 56px; height: 56px; border-radius: 9999px; position: relative; z-index: 1; }

.coach-circle {
  position: relative; display: flex; align-items: center; justify-content: center;
  width: 56px; height: 56px; border-radius: 9999px; overflow: hidden;
  font-size: 19px; font-weight: 900; color: #fff;
  border: 2px solid var(--color-ink);                       /* 分隔圈 = 頁面底色，不用白色 */
  box-shadow: 0 6px 16px -8px rgb(0 0 0 / .9);
  transition: transform .38s var(--ease-msw), box-shadow .38s var(--ease-msw);
  will-change: transform;
}

/* 頭像照片（12-18）：同一個圓形框，照片填滿裁切。
   object-position 用預設 center——後台裁剪時已經對好 1:1 取景，前台唔好再加 50% 30% 之類魔法值。 */
.coach-circle.coach-photo { display: block; object-fit: cover; object-position: center; }

/* 目標：放大抬起 ＋ 2px 紅外圈 */
.coach-item[data-active] { z-index: 5; }
.coach-item[data-active] .coach-circle {
  transform: translateY(-12px) scale(1.22); z-index: 4;
  box-shadow: 0 16px 34px -12px rgb(0 0 0 / .95), 0 0 0 2px var(--color-ink),
              0 0 0 4px var(--color-vital-bright),
              0 18px 46px -18px color-mix(in srgb, var(--color-vital-bright) 65%, transparent);
}
/* 左右鄰居：微微抬起並向外讓開 */
.coach-item.is-prev .coach-circle { transform: translate(-8px, -7px) scale(1.08); z-index: 2; }
.coach-item.is-next .coach-circle { transform: translate(8px, -7px) scale(1.08); z-index: 2; }

/* 浮層 */
.coach-pop {
  position: absolute; top: calc(100% + 10px); left: 50%; width: 264px;
  max-width: calc(100vw - 32px); z-index: 20; padding: 12px 14px;
  border-radius: 14px; text-align: left;
  background: color-mix(in srgb, var(--color-ink-soft) 96%, transparent);
  border: 1px solid color-mix(in srgb, var(--color-white) 18%, transparent);
  box-shadow: 0 24px 60px -24px rgb(0 0 0 / .95), 0 0 0 1px rgb(0 0 0 / .6);
  opacity: 0; visibility: hidden; pointer-events: none;
  transform: translateX(calc(-50% + var(--shift, 0px))) translateY(8px);
  transition: opacity .24s var(--ease-msw), transform .3s var(--ease-msw), visibility 0s linear .24s;
}
.coach-pop::before { content: ""; position: absolute; left: 0; right: 0; top: -14px; height: 14px; } /* hover 橋 */
.coach-item[data-active] .coach-pop {
  opacity: 1; visibility: visible; pointer-events: auto;
  transform: translateX(calc(-50% + var(--shift, 0px))) translateY(0);
  transition: opacity .24s var(--ease-msw), transform .32s var(--ease-msw), visibility 0s;
}
.coach-pop-name { font-size: 14px; font-weight: 800; color: #fff; }
.coach-pop-spec { margin-top: 3px; font-size: 10.5px; font-weight: 800; letter-spacing: .16em;
  text-transform: uppercase; color: var(--color-vital-bright); }
.coach-pop-bio  { margin-top: 6px; font-size: 12px; line-height: 1.65;
  color: color-mix(in srgb, var(--color-white) 78%, transparent);
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; overflow: hidden; }
.coach-pop-cta  { display: inline-flex; align-items: center; gap: 4px; margin-top: 8px;
  font-size: 11.5px; font-weight: 700;
  color: color-mix(in srgb, var(--color-cobalt-bright) 68%, var(--color-white)); }

/* 觸控裝置：沒有 hover，直接關掉浮層（點擊＝錨點跳卡片） */
@media (hover: none) and (pointer: coarse) {
  .coach-pop { display: none; }
}

/* 減少動態：只切換顯示，不做位移放大 */
@media (prefers-reduced-motion: reduce) {
  .coach-circle { transition: none; }
  .coach-item[data-active] .coach-circle,
  .coach-item.is-prev .coach-circle,
  .coach-item.is-next .coach-circle { transform: none; }
}
```

- `--ease-msw` 已在 `globals.css:25` 的 `@theme` 定義並被 570–646 行多處使用，可以直接用（不想依賴可寫死 `cubic-bezier(.22,1,.36,1)`）。
- `line-clamp-4`：簡介超長時最多 4 行，不撐爆浮層。
- 焦點可見性：全域 `:focus-visible`（`globals.css:53–56`）是 2px 鈷藍外框；頭像有 `border-radius:9999px`，外框會是圓角矩形包住圓——**追加**：`.coach-link:focus-visible .coach-circle { box-shadow: 0 16px 34px -12px rgb(0 0 0/.95), 0 0 0 2px var(--color-ink), 0 0 0 4px var(--color-white), 0 0 0 7px color-mix(in srgb, var(--color-cobalt-bright) 75%, transparent); }`（鍵盤焦點專屬的白色＋鈷藍雙圈，與滑鼠 hover 的紅圈區分）。

**(c) `src/app/coaches/page.tsx` 改動**

| 行 | 現況 | 改動 |
| :--- | :--- | :--- |
| 7–10 | import `publicAssetUrl`、`../public-ui.css` | 加 `import { CoachAvatarGroup } from "@/components/coaches/CoachAvatarGroup";`、`import "./coach-avatars.css";` |
| 50–56 | hero：`<h1 className="display-xl">{t.page_title}</h1>` ＋ 空引言 | h1 之後加：`{coaches.length > 0 && (<div className="mt-7"><CoachAvatarGroup coaches={coaches.slice(0, 6).map((c, i) => ({ id: i + 1, name: c.name, specialty: c.specialty, bio: c.bio, avatarUrl: publicAssetUrl(c.avatar_path) }))} /></div>)}`（**12-18：`avatar_path` 而唔係 `photo_path`**） |
| 67–73 | `coaches.map((c) => { … <li key={c.id} className="fx-weight-card …">` | 改 `coaches.map((c, idx) => { …`；`<li id={`coach-${idx + 1}`} tabIndex={-1} className="coach-card fx-weight-card flex flex-col overflow-hidden border border-ink-line bg-ink-soft scroll-mt-24 md:scroll-mt-28">` |
| CSS | — | 追加 `#coach-N:target` 閃示（見下） |

錨點可視高度：Nav 手機 64px／桌面 80px（`page.tsx:48–49` 的註記）→ `scroll-mt-24`（96px）／`md:scroll-mt-28`（112px），卡片不會被 Nav 蓋住。

**(d) `coach-avatars.css` 追加（`:target` 閃示，免 JS）**

```css
@keyframes coach-target-flash {
  0%, 60% { box-shadow: 0 0 0 2px var(--color-vital-bright), 0 0 0 8px color-mix(in srgb, var(--color-vital-bright) 22%, transparent); }
  100%    { box-shadow: 0 0 0 0 transparent; }
}
.coach-card:target { animation: coach-target-flash 1.6s var(--ease-msw); }
```

（`globals.css:786–797` 的全域 reduced-motion 規則會把動畫壓到 0.01ms → 減少動態時等於不閃，正確。）

**(e) DB：新 migration `supabase/migration-20261218-coach-avatar.sql`（白客）**

只加一欄、唔改任何舊欄、唔回填。寫法沿用 `migration-20261128-mobile-variants.sql:84–99` 的 `do $$ … to_regclass … end $$;` 風格（表唔存在時 `raise notice` 而唔爆錯），全文如下（白客施工時直接搬出成檔）：

```sql
-- ============================================================================
-- migration-20261218-coach-avatar.sql
-- 教練頭像（1:1，前台圓形顯示）：coaches.avatar_path
--
-- 背景：2026-12-18 站主指示「頭像群懸停：頭像顯示圖片(教練的頭像)，後台上傳
--       教練圖片時要加入可裁剪頭像的尺寸」。教練卡照片（3:4）沿用 photo_path，
--       頭像（1:1，後台裁剪輸出 512×512）另存 avatar_path。
--
-- 特性：可重複執行（add column if not exists）；不回填（既有列一律 NULL）；
--       不動 photo_path／photo_mobile_path；不改 RLS／GRANT（coaches_select_public
--       與 coaches_admin_all 都是表層政策，新欄自動受管）。
-- 回滾：alter table public.coaches drop column if exists avatar_path;
--       （會連頭像路徑一併刪除；執行前先確認冇教練用緊頭像）
-- ============================================================================

do $$
begin
  if to_regclass('public.coaches') is null then
    raise notice '略過 public.coaches：資料表不存在（請先執行 migration-coaches.sql）';
  else
    alter table public.coaches
      add column if not exists avatar_path text;

    comment on column public.coaches.avatar_path is
      '教練頭像（1:1 正方形，前台 /coaches 頭像群以圓形顯示）在 site-assets bucket 內的相對路徑，如 coaches/1734500000000-k3f9a2.jpg；NULL＝無頭像（前台回退姓名首字）。教練卡照片（3:4）仍用 photo_path。';

    raise notice 'OK: public.coaches.avatar_path 已就緒';
  end if;
end $$;

-- 讓 PostgREST 重新載入 schema cache（未生效時 select／update 會回 42703）
notify pgrst, 'reload schema';
```

**驗證查詢（貼完即跑）**

```sql
-- V1 欄位存在、型別正確、可空
select column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public' and table_name = 'coaches' and column_name = 'avatar_path';
-- 預期：1 列 → avatar_path | text | YES

-- V2 冇回填（現有列全部 NULL）
select count(*) as total, count(avatar_path) as with_avatar from public.coaches;
-- 預期（12-18 線上實況）：total = 1、with_avatar = 0

-- V3 舊欄位原封不動
select id, name, photo_path, photo_mobile_path, avatar_path
from public.coaches order by sort_order, created_at;
-- 預期：FLY哥 → photo_path = null、photo_mobile_path = null、avatar_path = null

-- V4 重複執行（把上面 do 區塊再貼一次）
-- 預期：只有 NOTICE「OK: public.coaches.avatar_path 已就緒」，冇 ERROR

-- V5 PostgREST 已認得（跑完後 1–2 秒）
-- GET /rest/v1/coaches?select=id,name,avatar_path&limit=1 → 200
-- （未跑之前同一個 request 係 400 / code 42703）
```

**(f) API：`src/app/api/admin/coaches/route.ts`（白客）**

| 位置 | 改動 |
| :--- | :--- |
| import | 加 `import { hasColumn } from "@/lib/schema-probe";` |
| 79–93 之後 | 同 `photo_path` 一模一樣的驗證套在 `avatar_path`：`const rawAvatar = text(body.avatar_path); let avatarPath: string \| null = null;` 非空時若 `rawAvatar.length > 200 \|\| rawAvatar.includes("..") \|\| !/^coaches\/[\w.-]+\.(jpg\|jpeg\|png\|webp)$/i.test(rawAvatar)` → `jsonValidation({ avatar_path: "頭像路徑格式不正確，請重新上傳。" }, "頭像路徑格式不正確，請重新上傳。")`；否則 `avatarPath = rawAvatar`；空字串＝`null` |
| 95–102 payload | 先 `const withAvatar = await hasColumn("coaches", "avatar_path");`；payload 加 `...(withAvatar ? { avatar_path: avatarPath } : {})`——**先問後寫、缺欄就剝走 key**（抄 `api/admin/slides/route.ts:618–631`；否則未跑 migration 時整個 update／insert 會 42703 → 400，管理員連名都改唔到） |
| 120–122／132–134 成功訊息 | 若 `!withAvatar && avatarPath`（後台上傳咗頭像但 DB 未跑 migration）：**照樣儲存**（`photo_path` 等都寫入），但訊息尾加一句「（頭像欄位尚未啟用，今次未儲存頭像；請先執行 supabase/migration-20261218-coach-avatar.sql）」——唔好靜靜哋丢咗又唔講，亦唔好成筆儲存失敗。其餘情況訊息不變（「教練資料已更新。」「教練已新增。」） |
| 稽核／revalidate | 唔使改（`revalidateCoachPages()` 56–59 行已包 `/coaches`＋`/admin/coaches`；`writeAuditLog` 摘要用教練名） |

**(g) 查詢層：`src/lib/queries.ts` ＋ `src/app/admin/coaches/page.tsx`（白客）**

1. `Coach` interface（2242–2250 行）加一行 `avatar_path: string | null;`。
2. `getVisibleCoaches`（2257–2283 行）改成（形狀同 `hyroxEventColumns()` 1150–1159 行一致；`hasColumn` 已在 `queries.ts:8` import）：
   ```ts
   const hasAvatar = await hasColumn("coaches", "avatar_path");
   const cols = hasAvatar
     ? "id, name, specialty, bio, photo_path, avatar_path, sort_order, is_visible"
     : "id, name, specialty, bio, photo_path, sort_order, is_visible";
   const { data, error } = await supabase.from("coaches").select(cols)…
   return (data as Coach[]).map((c) => ({
     …,
     avatar_path: hasAvatar ? (c.avatar_path ?? null) : null,
   }));
   ```
   `hasColumn` 用 `anonClient` 問——`coaches_select_public` 本身准 anon 讀 visible 列，而且欄位存在性喺 PostgREST 解析階段（早過 RLS）就判斷，所以 anon 探測有效。**未跑 migration**：`hasColumn` 回 false → 用舊 select → `avatar_path: null` → 前台全部首字圓、後台表單空白；貼完 SQL 之後：負面快取 60 秒 ＋ `unstable_cache` 60 秒之內自動生效，**唔使重新部署**。
3. `src/app/admin/coaches/page.tsx:32`：同一招——頂部 `import { hasColumn } from "@/lib/schema-probe";`，`const withAvatar = await hasColumn("coaches", "avatar_path");`，select 字串二選一，map 時 `avatar_path: withAvatar ? (c.avatar_path ?? null) : null`。

**(h) 後台表單：`src/app/admin/coaches/CoachManager.tsx`（方硯）**

| 位置 | 現況 | 改動 |
| :--- | :--- | :--- |
| `EMPTY`（20–33 行） | 只有 `photo_path: ""` | 加 `avatar_path: ""`（`set<K extends keyof typeof EMPTY>` 自動支援） |
| `startEdit`（46–60 行） | `photo_path: c.photo_path ?? ""` | 加 `avatar_path: c.avatar_path ?? ""` |
| `save()` body（88–98 行） | `photo_path: form.photo_path \|\| null` | 加 `avatar_path: form.avatar_path \|\| null` |
| 表單 230–239 行 | `<AssetUploader kind="coach" aspect="1/1" value={form.photo_path \|\| null} onChange={(path) => set("photo_path", path ?? "")} hint="建議 900×1200 直式構圖（3:4），系統會自動壓縮。" />` | `<AssetUploader kind="coach" aspect="1/1" cropMode="coach" value={form.photo_path \|\| null} onChange={(path, avatar) => { set("photo_path", path ?? ""); set("avatar_path", avatar ?? ""); }} />`——**`hint` 交由 `KIND_HINTS.coach` 新文案**（唔再喺呼叫端寫死）；`aspect="1/1"` 保持唔改（`aspect` 只影響預覽縮圖框，同前台無關） |
| 表單相片區下方（新） | — | 圓形頭像預覽：`{form.avatar_path && (<div className="mt-2 flex items-center gap-2.5"><img src={publicAssetUrl(form.avatar_path) ?? undefined} alt="頭像預覽" className="h-11 w-11 shrink-0 rounded-full border border-ink-line object-cover" /><span className="text-xs text-white/55">頭像預覽（前台頭像群以 56px 圓形顯示）</span></div>)}`；`publicAssetUrl` 由 `@/lib/assets` import |
| 列表（293–297 行） | `{c.photo_path ? " · 有相片" : " · 無相片"}` | 後面加 `{c.avatar_path ? " · 有頭像" : " · 無頭像"}` |
| 「移除」語意 | `AssetUploader` 既有「移除」按鈕呼叫 `onChange(null)`（`AssetUploader.tsx:182`） | `onChange(null)` ⇒ 兩個路徑一齊清空（`photo_path = ""`、`avatar_path = ""`）；只想換頭像＝重新上傳一次（一次裁兩張）。**唔另加「只移除頭像」按鈕**（列 §8 範圍外、§10.2-3） |

**(i) `src/components/AssetUploader.tsx`（方硯）**

- `cropMode` 型別已係 `ImageCropMode | "none"`，`ImageCropMode` 加咗 `"coach"` 之後**呢個 prop 唔使改型別**（只改 47–51 行註解）。
- 39–43 行 `onChange` 註解改為：「第一個參數＝主圖（`dual`＝電腦版、`square`＝1:1、`coach`＝教練卡照片 3:4）；第二個參數只在 `cropMode !== "none"` 時可能出現（`dual`＝手機版路徑、`coach`＝頭像路徑；`square` 一律 null）。既有呼叫端只寫 `(p) => …` 不受影響。」
- `uploadCropped`（119–135 行）**唔使改**：`result.desktop` → `uploadImageFile(…, "coach")` → `coaches/<ts>-<rand>.jpg`；`result.mobile`（coach 模式下＝頭像）→ 第二次 `uploadImageFile` → 另一張 `coaches/<ts>-<rand>.jpg`；**兩張成功才一次 `onChange(desktopPath, mobilePath)`**——語意啱啱好，零改碼。
- `KIND_HINTS.coach`（60 行）改為：「選檔後裁剪：教練卡照片 3:4（輸出 900×1200）＋ 頭像 1:1（輸出 512×512）。」（`UPLOAD_LIMIT_HINT`、`HEIC_HINT` 照舊自動附在後面）
- `<ImageCropDialog … mode={cropMode} … />`（217–226 行）唔使改。

**(j) 頭像群顯示照片**：見上面 (a) 的 JSX、`<img>` 規格、`onError` 回退，同 (b) 的 `.coach-circle.coach-photo` CSS。`CoachAvatarGroup` 只加一個 `broken` state，其他狀態機／夾邊／浮層碼一行都唔改。

**(k) 後台裁剪對話框：`ImageCropDialog` 新增 `"coach"` 模式（方硯）**

**設計定案（一句）**：唔另開第二個對話框，直接延伸現有 `ImageCropDialog`——`ImageCropMode` 加 `"coach"`，兩個框（左：教練卡照片 3:4 → 900×1200；右：頭像 1:1 → 512×512），各自拖曳／縮放（沿用 ISSUE-28 每框獨立 `View` 機制，零新寫），**輸出物件唔加新欄位**（`desktop`＝教練卡照片、`mobile` 槽＝頭像），`dual`／`square` 呼叫端一行都唔使改。

**框定義（加在 `SQUARE_FRAMES` 之後，75–77 行下方）**

```ts
const COACH_FRAMES: readonly FrameSpec[] = [
  // 教練卡照片：對應 /coaches 卡片 aspect-[3/4]，輸出 900×1200
  { key: "photo", w: 900, h: 1200, label: "教練卡照片 3:4 選取範圍", short: "教練卡照片",
    caption: "教練卡照片 3:4 · 輸出 900×1200" },
  // 頭像：前台頭像群 56px 圓形，輸出 512×512（≈9× 餘裕，2× 屏都清晰）
  { key: "avatar", w: 512, h: 512, label: "頭像 1:1 選取範圍", short: "頭像",
    caption: "頭像 1:1 · 輸出 512×512", round: true },
];
```

- `key` 只係 `views` 狀態（`Record<string, View>`，`views[frame.key]`）同 React key 用，**唔係**輸出欄位名；輸出次序＝陣列次序：`handleConfirm`（437–473 行）的 `outputs[0]` → `desktop`、`outputs[1]` → `mobile`，**467 行原碼唔使改**。
- 輸出檔名沿用 `canvasToFile` 的 `${base}-${frame.w}x${frame.h}.${ext}` → `…-900x1200.jpg`、`…-512x512.jpg`；兩張最後都由 `uploadImageFile` 重新命名為 `coaches/<ts>-<rand>.jpg`（檔名唔影響前台）。

**`FrameSpec` 加兩個可選欄位（舊框唔填 → 外觀／行為零變化）**

```ts
interface FrameSpec {
  key: string; w: number; h: number; label: string; short: string;
  /** 可見框標題（只在 coach 模式填；dual／square 唔填 → 唔渲染，維持原凍結文案） */
  caption?: string;
  /** 圓形參考線（只有頭像框 true） */
  round?: boolean;
}
```

**mode → 差異對照（其他一律共用原碼）**

| 項目 | `dual`（不變） | `square`（不變） | `coach`（新） |
| :--- | :--- | :--- | :--- |
| `frames`（232 行） | `DUAL_FRAMES` | `SQUARE_FRAMES` | `COACH_FRAMES`（`mode === "coach" ? COACH_FRAMES : …`） |
| 標題（569 行） | 裁剪圖片 | 裁剪圖片 | 裁剪圖片（不變） |
| 描述（570 行） | 「拖曳選取範圍；系統會同時輸出電腦與手機兩個尺寸」 | 同左（現行原句，逐字不變） | **「拖曳選取範圍；系統會同時輸出教練卡照片與頭像兩個尺寸」** |
| `width`（575 行） | `max-w-2xl` | `max-w-md` | `max-w-2xl` |
| 版面（600–605 行） | `grid grid-cols-1 gap-3 sm:grid-cols-[3fr_2fr]` | `mx-auto w-full max-w-[240px]` | `grid grid-cols-1 gap-3 sm:grid-cols-[3fr_4fr]` |
| 框標題（新） | 無 | 無 | `caption` 一行，喺框上方：`text-[11px] font-bold leading-snug text-white/85`（同預覽 `.crop-cap` 一致） |
| 圓形參考線 | 無 | 無 | 只在 `round: true` 的頭像框 |
| 輸出 | 1680×720＋1200×900 | 1200×1200 | **900×1200（`desktop`）＋512×512（`mobile` 槽）** |
| 每框取景 | 各自獨立 | 單框 | 各自獨立（同一機制） |

- `sm:grid-cols-[3fr_4fr]` 係計過：3:4 框（寬 3 份）同 1:1 框（寬 4 份）**高度啱啱好一樣**（3 份 × 4/3 ＝ 4 份），兩框底部對齊、兩條縮放滑桿同一水平線（與預覽 `.crop-body` 的 `3fr 4fr` 一致）。`< sm` 時兩個框上下排（同 dual 現行做法）。
- 描述句按 mode 揀：`mode === "coach" ? "拖曳選取範圍；系統會同時輸出教練卡照片與頭像兩個尺寸" : "拖曳選取範圍；系統會同時輸出電腦與手機兩個尺寸"`——**dual／square 見到的字一個都唔改**，只係為新 mode 加一句；檔頭 7–8 行的「文案凍結」註記同步改成「dual／square 凍結不變；coach 新增描述 1 句＋框標題 2 句」。
- **框標題渲染位置**：`renderBox` 最外層 `<div key={frame.key} className="min-w-0">` 內、框 `div` 之前加 `{frame.caption && (<p className="mb-1 text-[11px] font-bold leading-snug text-white/85">{frame.caption}</p>)}`——唔係 aria-hidden，讀屏會讀到輸出尺寸；`role="group"` 的 `aria-label` 仍用 `frame.label` →「教練卡照片 3:4 選取範圍」／「頭像 1:1 選取範圍」；縮放滑桿 `aria-label={`${frame.short}縮放`}`（555 行）自動變「教練卡照片縮放」／「頭像縮放」。拖曳、鍵盤（425–435 行 `onKeyDown`）、縮放範圍 1–3× 全部沿用。
- 新 CSS 只有一條（圓形參考線；如果檔案慣用 inline style 亦可直接寫 `style`）：

```css
/* 圓形參考線：只喺頭像框（round: true）。框外圍（圓以外）壓暗，突顯真正會被圓形裁到的範圍 */
.crop-circle-guide {
  position: absolute; inset: 5%; border-radius: 9999px; pointer-events: none;
  border: 2px dashed color-mix(in srgb, var(--color-white) 82%, transparent);
  box-shadow: 0 0 0 999px rgb(0 0 0 / .46);
}
```

  在框 `div`（`overflow-hidden`）內、`<img>` 之後：`{frame.round && <i aria-hidden="true" className="crop-circle-guide" />}`。
- 實際裁出嚟係**正方形 512×512**（圓形由前台 CSS `border-radius: 9999px` 做出嚟）；參考線 `inset: 5%` 比真實內切圓細少少（保守方向），提示「主體收喺呢個虛線圓入面」，避免頭頂／下巴貼邊被裁。
- 預覽圖 `09-admin-coach-avatar-crop.png` 右框標題旁有個「圓框預覽」36px 小縮圖：**屬可選（P2），正式版唔做都唔影響任何驗收**（圓形效果喺前台先係最終形態）；要做就喺框標題列加一個 `h-9 w-9 shrink-0 overflow-hidden rounded-full` 的 `<img>`，用同一條百分比公式縮細畫。

**唔會壞嘅嘢（自檢）**：`SlidesManager`（`mode="dual"`）同 `AssetUploader` 內其他 `cropMode`（`"dual"`／`"square"`／`"none"`）都係傳既有值；`CropOutput`、`ImageCropDialogProps` 型別零改動；`mode === "square"` 的兩個分支（575、602 行）保持原樣，新分支只加 `mode === "coach"`。

### 6.4 驗收標準

| # | 步驟 | 預期 |
| :-: | :--- | :--- |
| 6.4.1 | `/coaches`，1280 寬 | h1「教練團隊」下方出現 6 個重疊圓頭像；量：每個 56×56、相鄰重疊 14px、整排寬 266px；區塊與 h1 間距 `mt-7`（28px） |
| 6.4.2 | 滑鼠移到第 3 個 | 第 3 個放大抬起（`transform: translateY(-12px) scale(1.22)`）＋紅外圈；第 2 個 `translate(-8px,-7px) scale(1.08)`、第 4 個 `translate(8px,-7px) scale(1.08)`；其他 3 個不動 |
| 6.4.3 | 繼續看浮層 | 第 3 個下方出現浮層：名字、專長（紅字大寫）、簡介（最多 4 行）、「前往教練介紹 →」 |
| 6.4.4 | 滑鼠移到第 1 個／第 6 個 | 浮層左右自動內縮，不超出視窗邊（左右各留 ≥16px） |
| 6.4.5 | 滑鼠由頭像移入浮層 | 浮層保持開啟（120ms 延遲＋14px hover 橋）；移開兩者後約 0.12s 關閉 |
| 6.4.6 | 點第 3 個頭像 | 平滑滾到第 3 張教練卡，卡片頂不被 Nav 蓋住（`scroll-mt`），卡片閃紅邊約 1.6 秒；URL 變 `/coaches#coach-3`；重新載入仍停在同一張 |
| 6.4.7 | 鍵盤：Tab 到第 2 個頭像 | 同樣抬起＋鄰居讓開＋浮層出現；焦點圈是白＋鈷藍雙圈；Enter 觸發跳轉 |
| 6.4.8 | Tab 走過 6 個 | 6 個都可聚焦、`aria-label` 讀出「名字，專長，查看教練介紹」；`aria-expanded` 正確切換 |
| 6.4.9 | 系統 reduced-motion | 不放大不位移，只有浮層內容切換＋淡入（過渡 0.01ms）；不閃紅邊 |
| 6.4.10 | 手機／觸控（`(hover: none)`） | 浮層不顯示；點頭像直接跳到卡片；6 個頭像仍完整可點（56px ≥ 44px） |
| 6.4.11 | 390 寬 | 一排 266px 不爆版（可用寬 350px）；浮層 `max-width: calc(100vw - 32px)`；無橫向滾動 |
| 6.4.12 | 後台把 6 位教練改成 2 位 | 只畫 2 個頭像，不補空位；撈不到第 3 個浮層 id 的 console error |
| 6.4.13 | 後台全部隱藏（`is_visible=false`） | `coaches.length === 0` → 頭像群不渲染、頁面只顯示 `empty_state` 卡（與現況一致） |
| 6.4.14 | 某位教練 `avatar_path` 為 null（或未跑 migration） | 顯示同名首字圓（漸層底），hover 效果一樣；無破圖 |
| 6.4.15 | 某位教練 `bio` 為 null | 浮層顯示「教練簡介即將更新。」（與卡片 98 行同一句） |
| 6.4.16 | 截圖比對 | `04-avatar-group.png`（第 3 個懸停；**12-18 更新版已改用示例頭像照片**）、`07-mobile-avatars.png`（更新版）、`09-admin-coach-avatar-crop.png`（後台裁剪對話框 mock：教練卡 3:4＋頭像 1:1） |
| 6.4.17 | 後台為教練上傳頭像後回前台 `/coaches` | 頭像群對應位置由首字圓變成**教練頭像照片**：56px 圓、`object-fit: cover`、無拉長變形、無白邊；hover 放大抬起／紅外圈／鄰居讓開／浮層一切同 6.4.2–6.4.5 |
| 6.4.18 | 檢查頭像 `<img>` 屬性（DevTools） | `src` ＝ `${SUPABASE_URL}/storage/v1/object/public/site-assets/coaches/…jpg`（`publicAssetUrl` 產出）；`alt="教練名"`；`loading="lazy"`、`decoding="async"`、`draggable="false"`；尺寸 56×56 |
| 6.4.19 | 圖片失效回退：把 `avatar_path` 改成一個 404 路徑（或暫時刪 storage 檔）再載入 | `onError` 觸發 → **即時回退姓氏首字圓**（唔會出現破圖 icon／空白圈），hover／浮層／錨點照常 |
| 6.4.20 | 後台 `/admin/coaches` → 編輯 FLY哥 → 按「上傳相片」→ 揀一張人像圖 | 開「裁剪圖片」對話框：**左框 3:4**（框題「教練卡照片 3:4 · 輸出 900×1200」）、**右框 1:1**（框題「頭像 1:1 · 輸出 512×512」，內有虛線圓形參考線、圓外壓暗）；對話框描述句係「拖曳選取範圍；系統會同時輸出教練卡照片與頭像兩個尺寸」；桌面兩框高度一樣（`sm:grid-cols-[3fr_4fr]`） |
| 6.4.21 | 喺對話框內：拖左框、郁左框滑桿；再拖右框、郁右框滑桿；再用鍵盤操作 | 兩個框各自獨立（拖左框唔影響右框，反之亦然）；滑桿 `aria-label` 分別係「教練卡照片縮放」／「頭像縮放」；方向鍵／縮放鍵盤操作照舊可用 |
| 6.4.22 | 按「完成裁剪」 | 先後上傳 2 張（Network 見兩個 `coaches/<ts>-<rand>.jpg` 上傳到 storage）→ 表單「相片」預覽換新圖＋相片區下方出現 44px 圓形「頭像預覽」→ 按「儲存」→ `POST /api/admin/coaches` body 有 `photo_path` 同 `avatar_path` 兩個 `coaches/…` 路徑 |
| 6.4.23 | 儲存後查 DB | `select name, photo_path, avatar_path from coaches;` → 兩欄都有值；`avatar_path` 對應檔案實際尺寸 512×512、`photo_path` 對應檔案 900×1200（Storage 或 `identify` 查） |
| 6.4.24 | 再開一次裁剪對話框、揀另一張圖，然後按「取消」（或右上 ×） | 對話框關閉、**冇上傳、冇改 `photo_path`／`avatar_path`**（表單值同按取消前一樣；Network 冇 storage POST） |
| 6.4.25 | API 驗證（curl／Postman 帶管理員 cookie 打 `POST /api/admin/coaches`） | `avatar_path: "https://evil.example/x.jpg"` → 400、錯誤指 `avatar_path`「頭像路徑格式不正確，請重新上傳。」；`avatar_path: "coaches/../x.jpg"` → 同樣 400；`avatar_path: "coaches/" + "a".repeat(200) + ".jpg"`（>200 字）→ 400；`avatar_path: ""` → 當 `null`；**唔帶 `avatar_path`** → 200、該欄變 `null`（同 `photo_path` 一樣係整筆覆寫語意） |
| 6.4.26 | 舊 DB 降級：喺**未跑** `migration-20261218-coach-avatar.sql` 的環境（或暫時未貼 SQL 的預覽環境） | `/coaches` 正常 200、頭像群顯示首字圓（唔爆錯、唔空白）；`/admin/coaches` 正常開、列表冇「有頭像」字樣；後台改教練名照樣儲存成功（payload 已剝走 `avatar_path`）；若今次有上傳頭像，成功訊息含「頭像欄位尚未啟用…」提示。貼完 SQL 後 **最多 120 秒內**（`hasColumn` 負面快取 60s ＋ 查詢快取 60s）前台／後台自動見到 `avatar_path`，唔使重啟、唔使重新部署 |

**已知限制**：浮層向下展開會暫時蓋住其下的內容（`z-index:20`，`pointer-events:auto` 只在顯示時）。若該頁下方剛好有可點元素且浮層 4 行簡介較高，滑鼠離開頭像前無法點到被蓋住的東西——120ms 後自動關閉即可，屬 tooltip 的正常行為。

---

## 7. 任務清單

| # | 任務 | 檔案（新增／修改） | 角色 | 依賴 | 驗收標準 | 預覽 |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- |
| T1 | 月榜 view 修復 migration | `supabase/migration-20261218-leaderboard-view-fix.sql`（＝`docs/preview-20261218/proposed-migration-fix-monthly-leaderboard.sql` 定稿搬入） | **白客** | — | §1.5 全過 | — |
| T2 | 跑 T1（站主在 SQL Editor 執行） | — | **站主** | T1 | SQL Editor 見 `B3 OK`；§1.5.5–1.5.7 | — |
| T3 | 文案 SQL（`site_pages.leaderboard.page_title`） | `supabase/migration-20261218-leaderboard-copy.sql` | **白客** | T2 後可並行 | §2.5.6／2.5.7 | — |
| T4 | 新增 `.run-mark`／`.hero-en` | `src/app/globals.css` | **方硯** | — | §2.5.2 顏色／背景為 token 衍生 | `01` |
| T5 | hero h1 改為 `splitTitle()` 兩行＋英文描邊行；導言改寫 | `src/app/leaderboard/page.tsx:78–94` | **方硯** | T4、T3（文案） | §2.5.1、2.5.3、2.5.8、2.5.9 | `01`、`05` |
| T6 | 月度榜 h2 改 eyebrow＋「每月累積跑步排行榜」 | `src/components/fx/LeaderboardSearch.tsx:194–201` | **方硯** | T4 | §2.5.4、2.5.5 | `01` |
| T7 | `DEFAULT_PAGES.leaderboard.page_title` 改新字 | `src/lib/content.ts:492` | **方硯** | — | `content.ts` 型別不變、lint 過 | — |
| T8 | （可選）首頁 ranking h2 同步 | `src/app/page.tsx:888–895` | **方硯** | T4 | 首頁 h2 與 `/leaderboard` 同口徑 | — |
| T9 | 刪「總完賽榜」pill ＋ 補回程提示 | `src/app/hyrox/results/page.tsx:305–328` | **方硯** | — | §3.4 全過 | `02` |
| T10 | 控制台兩組改 `.hyrox-grp`／`.hyrox-grp-title` 並加新 CSS | `src/app/hyrox/results/page.tsx:252–307`、`src/app/public-ui.css` | **方硯** | T9（同檔，一起改） | §4.4.2–4.4.4 | `02`、`06` |
| T11 | 11 處字級 +1px（共 12 行 class） | `src/app/hyrox/results/page.tsx:256、259、262、307、323、353、359、365、377、554、557、570` | **方硯** | T10 | §4.4.1 | `02` |
| T12 | （可選）divisions 格線 md 4→3 欄 | `src/components/hyrox/ChipScroller.tsx:65` | **方硯** | T11 | 768 寬「男子單人 Pro」不再截字 | — |
| T13 | 新增彩帶模組（96 片全部散開飛走／淡出，1.9 秒；**冇 `land`／停留邏輯**） | `src/components/fx/confetti.ts`（新） | **方硯** | — | §5.5.7、5.5.8、**5.5.12**（零停留；reduced-motion 直接不建畫布） | `03`、`03b`、`08` |
| T14 | 接入 A／B／C（三個即時按鈕成功點，需 ref；C 要先觸發後 setState） | `EventRegisterAction.tsx`、`SessionAction.tsx`、`training/[date]/_components/DateSessionList.tsx` | **方硯** | T13 | §5.5.1、5.5.2、5.5.5、5.5.6、5.5.12 | `03`、`03b`、`08` |
| T15 | 接入 D／E（成功卡模式，`useEffect` + `origin:"top"`） | `RegisterWizard.tsx`、`races/_components/RaceRegisterForm.tsx` | **方硯** | T13 | §5.5.3、5.5.4 | — |
| T16 | 新增頭像群元件＋CSS（**含頭像照片 `<img>`＋`onError` 回退首字**） | `src/components/coaches/CoachAvatarGroup.tsx`、`src/app/coaches/coach-avatars.css`（新） | **方硯** | — | §6.4.1–6.4.5、6.4.9–6.4.11、6.4.14–6.4.15、**6.4.17–6.4.19** | `04`、`07` |
| T17 | 教練頁接入（**`avatarUrl: publicAssetUrl(c.avatar_path)`**）、卡片加 `id`／`tabIndex`／`scroll-mt`、`:target` 閃示 | `src/app/coaches/page.tsx:50–56、67–73` | **方硯** | T16、T22（`Coach` 型別有 `avatar_path`） | §6.4.6–6.4.8、6.4.12–6.4.13、6.4.17 | `04` |
| T18 | E2E 驗收（含四檔寬度截圖、鍵盤、reduced-motion、失敗路徑、**後台裁剪兩尺寸／取消／API 驗證／舊 DB 降級**） | — | **秦戈** | T1–T17、T20–T25 | §1.5／§2.5／§3.4／§4.4／§5.5／§6.4 驗收矩陣全綠（含 §6.4.20–6.4.26）；`pnpm lint`／`pnpm build` 通過 | — |
| T19 | 部署：① 站主跑 T1（月榜 view，緊急）→ ② 跑 T20（`avatar_path`，純新增欄位）→ ③ 部署前端（T4–T17、T23–T25 同一版）→ ④ 跑 T3（文案 SQL）→ 硬刷新 | — | **白客／站主** | T18 | 線上 `/leaderboard` 有月度榜；`/` 首頁 ranking 恢復；`/coaches` 頭像群正常；後台可存頭像；文案已換 | — |
| T20 | migration：教練頭像欄位 `coaches.avatar_path` | `supabase/migration-20261218-coach-avatar.sql`（新；全文見 §6.3(e)） | **白客** | — | §6.3(e) V1–V5 全過；重複執行無 ERROR | — |
| T21 | `/api/admin/coaches` 加 `avatar_path` 驗證＋`hasColumn` 先問後寫＋未啟用提示 | `src/app/api/admin/coaches/route.ts:79–134` | **白客** | T20（可並行，自帶降級） | §6.4.22、6.4.25、6.4.26 | — |
| T22 | `Coach.avatar_path`＋`getVisibleCoaches`／後台頁 select 降級 | `src/lib/queries.ts:8、2242–2283`、`src/app/admin/coaches/page.tsx:29–45` | **白客** | T20（可並行，自帶降級） | §6.4.17、6.4.26 | — |
| T23 | `ImageCropDialog` 新增 `"coach"` 模式（`COACH_FRAMES`、描述句、`sm:grid-cols-[3fr_4fr]`、框標題、圓形參考線、`FrameSpec.caption/round`） | `src/components/admin/ImageCropDialog.tsx:46–77、232、476–563、569–575、600–605` | **方硯** | — | §6.4.20、6.4.21、6.4.24 | `09` |
| T24 | `AssetUploader` 支援 `"coach"`（`onChange` 註解、`KIND_HINTS.coach` 新文案；`uploadCropped` 零改） | `src/components/AssetUploader.tsx:39–43、47–51、60` | **方硯** | T23 | §6.4.22 | `09` |
| T25 | `CoachManager` 加 `avatar_path`（`EMPTY`／`startEdit`／`save`／`cropMode="coach"`＋兩個 `set`／圓形頭像預覽／列表「有頭像」） | `src/app/admin/coaches/CoachManager.tsx:20–33、46–60、88–98、230–239、293–297` | **方硯** | T24、T21（API 要收 `avatar_path`）、T22（`Coach` 型別） | §6.4.20–6.4.24 | `09` |

**互相依賴**：T4 被 T5／T6／T8 共用（先落 CSS 再改 JSX）；T9→T10→T11 同一個檔、同一次改完再交 QA；T13 先寫好再分兩批接入（T14 即時按鈕、T15 成功卡）；T16／T17 一組；**頭像鏈：T20 →（T21、T22 可並行）→ T25；T23 → T24 → T25；T25 → T17（`CoachPeek.avatarUrl` 要 `Coach.avatar_path` 型別）**。T1／T3／T20 三支 SQL 互不相干、可並行；前端對 T20 有降級（未跑 SQL 只係冇頭像、唔會爆），但建議 T20 先行，站主第一次上傳頭像就唔會見到「未啟用」提示。

---

## 8. 範圍外（本輪不做，避免後期扯皮）

1. **不動 `monthly_running_stats` 的權限與定義**、不動 `public_leaderboard`、不動 `site_stats`、不動任何 RLS、不改任何資料列（T1 只 `drop/create view`）。
2. 不新增任何 DB 欄位——**唯一例外**係需求 7 站主 12-18 新增的 `coaches.avatar_path`（§6.3(e)）；`SitePageLeaderboard` 仍只有 `page_title`／`empty_month`、不新增 `PAGE_KEYS`。
3. 不新增路由（不改動 `/coaches/[id]`、不新增 `/leaderboard/xxx`）；不改 `sitemap.ts`。
4. 不改 `public_leaderboard` 的 `runs` 口徑、不改月度榜 `points` 語意（現行取 `profiles.points` 總積分；與「月榜」語意不完全一致，屬既有設計，不動）。
5. `LeaderboardSearch.tsx:255–259` 的空狀態文案是硬寫的（未讀 `pages.leaderboard.empty_month`）——**既有不一致，不在本輪**。
6. HYROX 控制台其餘部分：12 組別順序、8 站順序、筆數口徑、`aria-current`、`hyrox-filter-pill` 底線、手機 `chip-rail` 橫滑與邊緣淡出、`ChipScroller` 捲動定位；完賽榜榜體、頒獎台、`StationBoard` 一律不動。
7. 第 3 項：**除了**刪 pill 與補一句提示，不改任何其他導航（主選單 5 項、Nav、頁內 CTA）。
8. 第 6 項：不加音效、不加 `react-confetti` 之類第三方依賴、不改 `package.json`；不把彩帶接到「提交跑步紀錄」「上傳截圖」「兌換獎賞」「簽到」等非報名成功事件；不改既有成功徽章／成功卡的文案與版面；不為按鈕加 `aria-live`（屬既有的 a11y 改善，另案）；**不保留「彩帶回落停在按鈕上」的任何參數／後備路徑（`land` 已移除，見 §5.2）**。
9. 第 7 項：不改教練頁其他排版（卡片網格、BrandIntro、hero 底色）；**不改卡片相片比例（維持 `photo_path` 3:4）**；**不動 `photo_mobile_path`（4:3 欄位維持未用，亦不回填）**；**不回填任何既有教練的 `avatar_path`**（`FLY哥` 上線初期仍係首字圓，等站主自己上傳）；不改 `AssetUploader` 的 `aspect` 聯集（維持冇 `3/4`，後台預覽縮圖框續用 `1/1`）；不另加「只移除頭像」按鈕；不為頭像群加分頁／輪播／自動播放；唔做 `ImageCropDialog` 的「圓框即時預覽」小縮圖（P2，見 §10.2-2）。
10. 不做「排行榜頁與首頁抽成共用元件」（現時兩處各自渲染，屬技術債，不動）。
11. 不改 `globals.css` 既有的 `@media (prefers-reduced-motion)` 全域規則、不改 z-index 層級表（彩帶 `z-index:60` 是唯一新增）。

---

## 9. 假設與風險

**假設**

- `site_pages.leaderboard.page_title` 在線上仍是「排行榜」（初始 seed，未被站主改過）。若已被改過，T3 的守衛會略過（並在 NOTICE 說明），站主需在後台自行把頁面標題改成「每月累積跑步排行榜」。
- 當月（2026-12）的 `run_submissions` 至少有一筆 `status='approved'` 的會員提交，所以修好後 `/leaderboard` 當月即有內容。若沒有，屬資料事實（見 §1.6-3）。
- 站上教練至少 1 位（12-18 實況：`coaches` 只有 `FLY哥` 1 位、`is_visible=true`）；若沒有，頭像群不顯示，驗收改以 seed 資料測。
- **上線初期全部頭像都係姓氏首字圓**（線上嗰位 `photo_path` 同 `avatar_path` 皆為 null，主理人已查）：要見到「頭像照片」必須站主先喺後台為教練上傳一次（裁剪一次出兩張）。呢個係資料事實，唔係 bug；驗收 §6.4.17 要先用後台上傳一次頭像。
- 站主會跑 `migration-20261218-coach-avatar.sql`；若暫時未跑，系統按 §6.3(f)(g) 降級（前台首字圓、後台照樣儲存，只係頭像存唔到並有提示），唔會爆。
- 現時 `--ease-msw` 由 Tailwind v4 `@theme`（`globals.css:25`）輸出成 CSS 變數供 `var()` 使用（已被 570–646 行多處 consumer 證明有效）。
- 站主接受的紅／藍對比：#ff2d2d 對 #0f0f0f ≈ 5.1:1（`globals.css:214` 同一數字）、對 #161616 ≈ 4.8:1，大字與小標題都過 AA（4.5:1）。

**風險**

| 風險 | 影響 | 緩解 |
| :--- | :--- | :--- |
| T1 `drop view` 取鎖排隊 | 極短暫阻塞 | 低流量時段；草稿 §A-A3 先確認無相依 |
| T1 回滾後仍壞 | 回到現狀 | 只有這一支會改；§A-A2 抄定義存檔 |
| 有人「順手」改回 `from monthly_running_stats` | 二次壞掉 | 草稿 comment 已寫明口徑；建議把 migration 檔名與 `monthly_running_stats` 的註解互相指路（T1 已附 comment） |
| T3 未跑，站主以為文案沒生效 | 客訴 | 部署單列明：**SQL 一定要跑**；且 T5 有 fallback（無「跑步」→ 單行顯示，不破版） |
| 「跑步」螢光底線在純黑 OLED 上偏「浮」 | 觀感 | 把 `60%` 調 `42%`（一行） |
| 語意（`<mark>`）在某些讀屏被唸成「highlight」 | 輕微 | 可接受；若要極致，改 `<span>` + 同 class（一行改動） |
| 彩帶在 A／B／C 觸發後按鈕立即 unmount | 看不到動畫 | 畫布掛 `document.body`（不進 React 樹）；先量 rect 再呼叫 |
| 彩帶 `z-index:60` 蓋過 Nav | 觀感 | 常數改 40 即可 |
| 彩帶在低階 Android／Canvas 節流下掉格 | 動效打折 | 96 片、**1.9 秒**自動停；reduced-motion 直接不建畫布 |
| 取消「停留」之後爆發感唔夠（全部飛走） | 觀感 | 96 片＋上拋扇形（−150°～−30°）＋初速最高 1020 px/s，頭 0.3 秒最密（睇 `03-confetti-burst.png`）；真係唔夠就把 `count` 加大（例如 128），一行 |
| 舊 DB 未跑 `avatar_path` migration | 後台揀完圖「好似冇存到頭像」 | 三處都自帶 `hasColumn` 降級：前台首字圓、後台 select 退回舊欄、API 剝走 key 並在成功訊息提示「頭像欄位尚未啟用…」；貼完 SQL 後 60–120 秒自動生效，唔使重啟 |
| `CropOutput.mobile` 喺 coach 模式裝住頭像（語意複用） | 日後有人睇型別誤會 | 型別註解（`ImageCropDialog.tsx:49–52`）、`AssetUploader` 嘅 `onChange` 註解、本文件 §6.3(k) 三處寫明「第二個輸出的意義隨 `cropMode` 而定」；真係覺得唔清楚，加 `avatar?: File` 屬純型別重構、唔影響對外行為（見 §10.1-N） |
| `ImageCropDialog` 文案凍結慣例被改 | 舊對話框文案被順手改埋 | 只加 `mode === "coach"` 的三句（1 描述＋2 框標題）；dual／square 兩句原句逐字保留；§6.4.20／6.4.24 有回歸檢查；PR diff 應只見新分支 |
| 頭像框虛線參考線 `inset: 5%` 同真實內切圓有 5% 差 | 站主跟虛線裁，出嚟圓形邊位多咗少少背景 | 虛線係安全區提示（比真實圓細 5%，保守方向），唔會裁到主體；前台 `object-fit: cover` 只係正方形→圓，唔會再放大 |
| 頭像 512×512 檔案偏大（jpeg q0.9 約 40–110 KB） | 頻寬 | 頭像群 `<img loading="lazy" width={112} height={112}>`，一次最多 6 張；`uploadImageFile` 既有壓縮照套；可接受 |
| 站主跟足步驟但「頭像」同「卡片相」掉轉咗上傳 | 前台圓形顯示咗一張全身相 | 對話框兩個框各有可見標題（「教練卡照片 3:4 · 輸出 900×1200」／「頭像 1:1 · 輸出 512×512」）＋頭像框有圓形參考線；後台列表即時顯示「有相片 · 有頭像」可對 |
| 頭像群 `:has`（CSS 方案已避免使用） | — | 本方案**不用 `:has`**，改用 React 狀態加 `is-prev`／`is-next`（與預覽一致），舊瀏覽器零風險 |
| 浮層被下方內容／瀏覽器邊切 | 看不清簡介 | 水平 clamp `--shift`；最多 4 行 `line-clamp` |
| 768–1023 的 chip 標題截字 | 既有現象 | §4.3 的 P2（md 改 3 欄）緩解 |

---

## 10. 決策與待確認（附我的建議）

### 10.1 已拍板（照做）

主理人 2026-12-18 第二輪回覆：站主睇過方案與預覽後**只提出兩項調整**（§5 彩帶取消停留、§6 頭像改照片＋後台裁剪），其餘無反對 → 以下列為已定案，施工照做：

| # | 題目 | 定案 |
| :-: | :--- | :--- |
| A | 第 3 項：刪 pill 後要唔要加「← 返回完賽榜」連結？ | **不加**，只補一句提示（§3.3）。回總榜靠既有「再點一次已選站別」 |
| B | 第 2 項：月度榜 h2 係咪寫死？ | **寫死**（唔跟 `page_title`），只把月份放 eyebrow 小字；hero 才跟 DB |
| C | 第 2 項：首頁 ranking h2 一齊改（T8）？ | **一齊改**（可選任務，唔影響其他項） |
| D | 第 4 項：+1px 範圍？ | **整個控制台 11 處**（§4.2） |
| E | 第 6 項：Canvas 2D 定 DOM 粒子？ | **Canvas 2D**（96 片、單一 rAF、掛 `document.body`、`pointer-events:none`） |
| F | 第 6 項：D／E 成功卡入口，爆發點喺邊？ | **成功卡標題列**（水平扇形 ±80°）；**卡片上冇任何停留彩帶**（12-18 調整後） |
| G | 第 7 項：點擊頭像＝？ | **錨點跳下方 `#coach-N` 卡片**，唔新增路由 |
| H | 第 7 項：浮層形式？ | **跟隨頭像的浮層卡**（264px、`--shift` 夾邊、120ms 延遲、14px hover 橋） |
| I | 第 4 項 P2：md 格線 4→3 欄（T12）？ | **做**（可選） |
| J | 三支 SQL 合唔合併？ | **分開三支**：T1 月榜 view／T3 文案／T20 `avatar_path`，互不相干、可獨立跑同回滾 |
| K | **12-18 調整 1**：彩帶「部分回落停在按鈕上」 | **取消**。96 片全部散開飛走／淡出、1.9 秒；`fireConfettiFrom` **直接移除 `land` 參數**（唔留 `land: 0`），理由見 §5.2 |
| L | **12-18 調整 2**：頭像係咪顯示真實照片？ | **係**：`<img src={publicAssetUrl(coach.avatar_path)}>`、56px 圓、`object-fit: cover`、`alt={name}`、`loading="lazy"`、`onError` 回退；`avatar_path` 為 null → 回退姓氏首字圓（原方案） |
| M | 後台裁剪：新開對話框定延伸 `ImageCropDialog`？ | **延伸**：`ImageCropMode` 加 `"coach"`，兩個框（3:4 900×1200＋1:1 512×512）各自拖曳縮放；唔另開元件 |
| N | `CropOutput` 要唔要加 `avatar` 欄位？ | **唔加**：coach 模式下 `desktop`＝教練卡照片、`mobile` 槽＝頭像（`handleConfirm` 467 行原碼零改）；`AssetUploader.onChange(path, avatarPath)` 簽名零改、舊呼叫端零影響。理由＝「少即是多」＋`uploadCropped`（119–135 行）零改動；代價＝`mobile` 語意隨 mode 變，已喺型別註解＋`AssetUploader` 註解＋本文件寫明 |
| O | 頭像存邊一欄？ | **新欄 `coaches.avatar_path`**（`migration-20261218-coach-avatar.sql`）；唔動 `photo_path`（3:4 卡片照）／`photo_mobile_path`（4:3，前台未用）；唔回填 |
| P | `avatar_path` API 驗證口徑？ | **同 `photo_path` 一模一樣**：`^coaches\/[\w.-]+\.(jpg|jpeg|png|webp)$`、≤200 字、禁 `..`；錯誤訊息「頭像路徑格式不正確，請重新上傳。」；未跑 migration 時用 `hasColumn` 剝走 key，唔讓整筆儲存 400 |
| Q | 舊 DB 未跑 migration 的降級？ | 用 `hasColumn("coaches", "avatar_path")`（**唔係** `isMissingColumn`——`queries.ts` 冇呢個函式，慣例係 `schema-probe.ts` 的 `hasColumn`）：前台 select／後台 page select／API 寫入三處都先問後用；負面快取 60 秒，貼完 SQL 最遲 120 秒自動生效 |
| R | 對話框文案（凍結慣例）？ | dual／square 兩句**逐字不變**；coach 模式新增 1 句描述（「拖曳選取範圍；系統會同時輸出教練卡照片與頭像兩個尺寸」）＋2 個框標題（「教練卡照片 3:4 · 輸出 900×1200」／「頭像 1:1 · 輸出 512×512」） |

### 10.2 仍待站主一句話確認（低風險；我已有建議，唔等都得，照建議做）

| # | 題目 | 我的建議 | 如果站主話唔好 |
| :-: | :--- | :--- | :--- |
| 1 | **冇頭像（`avatar_path` NULL）時，要唔要退而用 `photo_path`（3:4 卡片相）自動裁圓顯示？** | **唔好**。3:4 全身相直接裁圓，通常裁到身、裁走頭（除非相本身置中而且係半身）；而且「後台一上傳就一次裁兩張」，正常唔會再出現「有卡片相但冇頭像」。維持「冇頭像＝姓氏首字圓」最可預期 | 改一行：`publicAssetUrl(c.avatar_path) ?? publicAssetUrl(c.photo_path)`；CSS 加 `object-position: 50% 22%` 避免裁到頭 |
| 2 | 頭像裁剪框要唔要「圓框即時預覽」小縮圖（預覽圖右框標題旁個 36px 圓）？ | **唔要（P2）**。框內虛線圓形參考線已足夠；前台圓形係最終效果，喺後台再畫一次唔增加準確度，反而多一段要跟兩條公式嘅碼 | 加一個 36px `<img>` 用同一百分比公式縮小，約 15 行 |
| 3 | 後台撳「移除」而家會**一次清走相片＋頭像**（`onChange(null)`）；要唔要拆兩個掣？ | **唔拆**。現時絕大多數情況係「換相＝重新上傳一次裁兩張」；拆掣要改 `AssetUploader` 介面，唔符合本輪「範圍克制」 | 在 `CoachManager` 另加一粒細掣「只清除頭像」（`set("avatar_path", "")`，儲存後生效） |

---

**文件結束。** 施工順序建議：T20 →（T21／T22 並行）→ T4 → T5/T6/T7 → T13 → T14/T15 → T23 → T24 → T25 → T16/T17 → T9/T10/T11 →（白客／站主）T1／T3 → T18 → T19。
