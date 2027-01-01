# HYROX Outdoor 上架流程統一 ＋ 月曆同步 ＋ 一鍵複製上一場（方案）

- 撰寫：任析－定案（product-architect）
- 日期：2027-01-01
- 狀態：**方案（未實作）**。本檔係唯一新增檔；**冇改任何 `src/`、`supabase/`、`package.json`，冇跑 build，冇 commit。**
- 站主原話（逐字）：

  > 「另外我發現月曆表中就算我新增了Hyrox (Outdoor)，在 https://www.mswmacau.com/hyrox 也沒有顯示開放，在後台看，發現月曆表的Hyrox (Outdoor)和 https://www.mswmacau.com/hyrox 中的HYROX戶外活動是分隔開的，我要另外到 https://www.mswmacau.com/admin/events?tab=hyrox 這裡編輯上架，我想你幫我改到只有 https://www.mswmacau.com/admin/events?tab=hyrox 可以上編號，取消後台月曆表中的Hyrox (Outdoor)選項
  >
  > 另外，當完成HYROX戶外活動上架時，應該在 https://www.mswmacau.com/hyrox 顯示已開放，並且在月曆表對應日期出現Hyrox (Outdoor)字樣，字樣可沿用。
  >
  > 以及，後台的HYROX戶外活動編輯，加入可一鍵COPY上一次的HYROX戶外活動資料，」

---

## 0. 一頁結論（TL;DR）

**站主嘅診斷 100% 正確**（我實讀確認）：

| 站主講 | 實況 | 證據 |
|---|---|---|
| 「月曆表新增 Hyrox (Outdoor)，/hyrox 冇顯示」 | **係兩張唔同表**：月曆表（`/admin/schedule`）新增嘅係 `training_sessions`；`/hyrox` 讀嘅係 `events`（`series='hyrox'`） | §1.3、§1.4 |
| 「兩邊係分隔開」 | 正確。`Hyrox (Outdoor)` 本身就係 `training_classes` 一列（**DB 資料**，唔係代碼字串） | §1.2 |
| 「要到 `/admin/events?tab=hyrox` 另外編輯上架」 | 正確，而且係**唯一正確嗰條路**（`events` 表 → `/hyrox` ＋活動月曆） | §1.4、§1.6 |
| 「取消後台月曆表的 Hyrox (Outdoor) 選項」 | 要改 2 個下拉（新增場次 / 批量生成）＋建議停用該課程＋清理既有場次 | §2.2 |
| 「上架後 /hyrox 顯示已開放」 | 上架（`published`）之後 `/hyrox` 下一場**已經會顯示**；要加嘅係一個明確嘅「已開放報名」徽章 | §2.5 |
| 「月曆表出現 Hyrox (Outdoor) 字樣」 | 活動月曆 `/events` **已經會顯示**該場（用賽事標題），要加嘅係固定徽章 `Hyrox (Outdoor)` | §2.4 |
| 「一鍵 COPY 上一次」 | 現時只有表單編輯器有「從其他場次複製設定」；基本資料彈窗冇 → 要加 | §1.7、§2.6 |

**四個改動（全部細）**
1. `SessionFormDialog` ＋ `BatchGenerateDialog` 嘅課程下拉**過濾走 `hyrox-outdoor`**（2 個檔、各 1 行）。
2. `training_classes` 將 `hyrox-outdoor` **設 `is_active=false`**（1 句 SQL）＋ 清理已建立嘅場次（站主自己後台刪，或附 SQL）。
3. 活動月曆 `ScheduleSessionView` 加 `tag` 欄（hyrox 場次＝`Hyrox (Outdoor)`），3 個渲染位加徽章；`/hyrox` 下一場卡片加「已開放報名」徽章。
4. `HyroxEventForm` 新增模式加「**複製上一場資料**」掣（由 `HyroxAdmin` 傳上一場），copy 白名單 10 欄（＋可選 `registration_config`）。

**唔使改 DB schema、唔使改 API 契約、唔使新表、唔使新 migration（除咗 1 句 `update` 停用課程）**。

---

## 1. 現況核實（全部實讀／`grep -n`）

### 1.1 站主講嘅「月曆表」＝ 兩塊都叫唔同名字，冇一個叫「月曆表」

| 位置 | 檔案 | 側欄／導航叫法 |
|---|---|---|
| 前台日曆 | `src/app/events/page.tsx` | 底部導航 `活動班表`（`src/components/MobileBottomNav.tsx:38-41`） |
| 後台日曆 | `src/app/admin/schedule/page.tsx` | 側欄 `班表`（`src/components/AdminNav.tsx:119`；`src/components/adminModules.ts:26` `MODULE_LABELS.schedule = "班表"`） |

→ 「月曆表」係站主口語。由佢上下文（「我要**另外**到 `/admin/events?tab=hyrox` 編輯上架」＋「取消**後台**月曆表中的選項」）判斷：**佢講嘅係後台 `/admin/schedule`（新增場次個課程下拉）**；而「月曆表對應日期出現字樣」講嘅係**前台 `/events` 日曆**（會員／公眾睇嗰塊）。兩塊本方案都會處理。

### 1.2 `Hyrox (Outdoor)` 個字唔係代碼硬寫，係 **DB 一列**

- `grep -rn "Hyrox (Outdoor)" src/` → **0 命中**（代碼內完全冇呢個字串）。
- 來源：`supabase/migration-training-schedule.sql:353`：

  ```sql
  ('hyrox-outdoor', 'Hyrox (Outdoor)', 'outdoor', 'orange', 60, 40, '教練團隊', '觀音像海濱休憩區', '每月一次戶外付費活動（走 events 表，不建週期規則）。', 80)
  ```
  → `training_classes` 一列（`slug='hyrox-outdoor'`、`category='outdoor'`、`color_key='orange'`、`sort_order=80`）。
- 同一檔 `:356` 個註釋已經寫得好白：
  `-- E-2 八條週期規則（Hyrox (Outdoor) 刻意不建規則：它是每月一次的付費活動）`
  → **原設計就係「唔應該用班表開」**，但後台冇封住個下拉，所以站主照樣揀到（呢個就係今次問題嘅根）。

### 1.3 兩條路、兩張表 —— 「分隔開」嘅根因

| 路 | 後台入口 | 寫入表 | 前台邊個睇得到 |
|---|---|---|---|
| **A（錯路）** | `/admin/schedule` → 新增場次（`SessionFormDialog`）／批量生成（`BatchGenerateDialog`）→ 課程揀 `Hyrox (Outdoor)` | **`training_sessions`**（`migration-training-schedule.sql`） | 前台 `/events` 月曆（班表場次）；**`/hyrox` 完全唔會知** |
| **B（正路）** | `/admin/events?tab=hyrox` → `HyroxAdmin`（＋ `HyroxEventForm` 彈窗） | **`events`**（`series='hyrox'`） | `/hyrox`（下一場／活動資訊／往期）＋ 前台 `/events` 月曆（`hyroxToView`） |

- 兩者**冇任何外鍵／同步關係**（`training_sessions.class_id` → `training_classes.id`；`events` 獨立表）→ 所以「分隔開」係結構性，唔係 bug。
- 後台 `/admin/schedule` 亦**完全唔顯示 `events`**（`ScheduleManager` 只 fetch `/api/admin/training/*`，見 `src/app/admin/schedule/ScheduleManager.tsx:126-147`、`:172-190`）→ 所以上架咗嘅 HYROX 場次喺後台月曆係「隱形」，更加令站主覺得兩邊唔相干。

### 1.4 `/hyrox` 嘅資料來源同「上架／開放」定義

| 項目 | 實況 | 行號 |
|---|---|---|
| 資料來源 | `getHyroxEvents()` →（快取）`getCachedHyroxEvents()`：`.from("events").eq("series","hyrox").eq("status","published")`、`limit(50)`、60 秒 revalidate | `src/app/hyrox/page.tsx:88`；`src/lib/queries.ts:1196-1214`（`getCachedHyroxEvents` `:1169-1190`） |
| 「下一場」怎揀 | `pickNextEvent(events, today)`：**只揀 `status === 'published'` 且有 `event_date >= today`**，最早一場；若全部有日期但都過咗期 → 退而揀「published 但 `event_date` 為 null（日期待定）」 | `src/components/hyrox/shared.ts:128-139` |
| 「上架」＝邊個動作 | `HyroxAdmin` 每張卡「上架／下架」掣：`published ↔ archived`；另有「儲存」時 `status` 由 `draft` 改 `published` | `src/app/admin/hyrox/HyroxAdmin.tsx:169-170`（`toggleStatus`）、`:430-446`（上架／下架掣）；`HyroxEventForm.tsx:44-48`（`STATUS_OPTIONS`） |
| 上架後前台幾時生效 | `POST /api/admin/hyrox/events` 成功即 `revalidateHyrox()`：`revalidateTag(HYROX_EVENTS_TAG, {expire:0})` ＋ `revalidatePath("/")／"/events"／"/hyrox"／…` | `src/app/api/admin/hyrox/events/route.ts:421-430`（create 呼叫 `:542`） |
| **即係話** | 只要**真係喺 `/admin/events?tab=hyrox` 上架咗一場 `events`**，`/hyrox` 下一場會**即時**見到；站主今次見唔到＝佢嗰場根本唔係 `events`（係 A 路嘅 `training_sessions`） | — |
| 另一種「見唔到」嘅可能 | ① 仍係 `draft`；② `event_date` 已過期（`pickNextEvent` 會 skip，只會跌落往期） | `shared.ts:133` |

### 1.5 前台 `/events` 日曆**已經**會顯示 `events` 嘅 HYROX 場次（只係字樣係賽事標題）

- `getHyroxEvents({ includeArchived: true })`（`src/app/events/page.tsx:357`）→ 排除 `draft` → 當月過濾 `hyroxInMonth`（`:461-470`）→ `hyroxToView()`（`:479-481`，函式 `:218-282`）→ 混入 `allViews`。
- 亦即：**上架咗嘅 HYROX 場次喺活動月曆已經出現**（橙色、帶「付費」小標），只係標題係 `event.title`（例「MSW 戶外 HYROX 1 月場」），**冇「Hyrox (Outdoor)」呢個固定字樣**。
- 前台有兩處渲染同一個 `ScheduleSessionView`：
  - 月曆格（`src/components/schedule/ScheduleCalendar.tsx`，桌面 list `:398-450`、格仔 `:700-787`）
  - 詳情面板 `src/components/schedule/SessionDetailPanel.tsx`（`:137-170`、`:300-320`）
  - 另：日期頁清單 `src/app/training/[date]/_components/DateSessionList.tsx`（`:288-336`；hyrox 徽章現時寫 `付費場次`，`:335`）
- 現成嘅「徽章」樣式可以照抄：賽事有 `RACE_LABEL = "比賽"`（`src/components/schedule/schedule-utils.ts:216`），月曆 list `:415-424`、格仔 `:726-736`／`:762-768`、面板 `:304`／`:370`。

### 1.6 後台第二條路（`/admin/events?tab=hyrox`）現有咩

- `src/app/admin/events/page.tsx:46` `tab === "hyrox"`；`:63-70` 渲染 `<HyroxAdmin initialEvents={events} />`。
- `HyroxAdmin` 已有：列表（含 draft／archived）、每張卡「編輯／上架／下架／刪除」、`新增場次`（`:307-313`、`:342-348`）、`HyroxEventForm` 彈窗（`：476-488`）、付款審核 tab（`PaymentReview`）。
- **冇**任何「複製上一場」／「複製」字樣（`grep -rn "複製" src/app/admin/hyrox/` → 只有表單編輯器嗰個 copy **設定**，見 §1.7）。

### 1.7 現有「複製」能力：只有表單設定，冇基本資料

- `src/app/admin/hyrox/[id]/form/HyroxFormBuilder.tsx:946-980`「**從其他場次複製設定**」（下拉揀場次 → `copyFromOtherEvent()` `:805-830`）。頁面 `src/app/admin/hyrox/[id]/form/page.tsx:101-118` 提供 `otherEvents`。
- 佢**只複製 `registration_config`**（文案／方案／題目），**唔複製**日期／地點／費用／收款（`:977` 自己寫明）。
- 基本資料彈窗 `HyroxEventForm` 完全冇 copy 功能 → 站主要求嘅就係呢塊。

### 1.8 同 slug 工程（`docs/plan-20270101-slug-urls.md`）嘅關係

- slug 工程**進行中**（`git status` 見到 `supabase/migration-20270101-events-slug.sql` 已建，`src/proxy.ts`／`src/lib/races.ts`／`src/lib/queries.ts`／`src/app/races/_data.ts`／`RaceForm.tsx` 等已改；`src/lib/types.ts` 已加 `slug?: string | null`）。
- 重疊面只有一個檔：**`src/lib/queries.ts`**（slug 改 `getHyroxEventById`；本方案**唔改** queries，只改 `events/page.tsx`／`ScheduleCalendar`）。
- **冇衝突**：slug 只改「用咩字串入 URL」；本方案改「邊個後台入口可以建立／邊個字樣顯示」。`hyroxToView()` 用 `event.id` 砌 CTA（`:228`），slug 落地後仍然 work（`getHyroxEventById` 兩者都收）。
- **唯一要留神**：`hyroxToView` 個 `cta.href` 之後可改用 `event.slug ?? event.id`（由 slug 工程決定）；本方案嘅徽章唔受影響。**建議本方案唔改 href**，避免兩邊同時改同一個檔。

### 1.9 附帶：`copy_month_sessions` 會唔會把舊場次帶落下一月？

- 會。`supabase/migration-training-months.sql:272-281` 個 `for v_src in select … where … and s.status <> 'cancelled'`，**冇過濾課程**。
- 若站主之前真係建過 `Hyrox (Outdoor)` 場次（他講「新增了」），下個月一按「複製上月」就會再生成一次 → 所以要清理（見 §2.2 第 4 步）。

---

## 2. 拍板設計（唔係選擇題）

### 2.1 一句話

**只保留一條路：一切 HYROX 戶外活動都喺 `/admin/events?tab=hyrox` 建場＋上架；後台班表（月曆）永久唔再提供 `Hyrox (Outdoor)` 課程選項；上架＝`status: published`（既有），上架後 `/hyrox` 出「已開放報名」徽章、活動月曆出 `Hyrox (Outdoor)` 徽章；`HyroxEventForm` 新增模式加「複製上一場資料」。**

### 2.2 取消後台班表嘅 `Hyrox (Outdoor)` 選項（4 步）

**第 1 步（必要）｜兩個下拉過濾走**

| 檔案 | 位置 | 改動 |
|---|---|---|
| `src/app/admin/schedule/SessionFormDialog.tsx` | `:340-354`（`classes.map((klass) => (<option …`） | 先過濾：`{classes.filter(isCalendarClass).map(…)}` |
| `src/app/admin/schedule/BatchGenerateDialog.tsx` | `:427-445`（`classes.map` 在 `:436`） | 同上 |
| `src/app/admin/schedule/api.ts`（或新 `src/app/admin/schedule/class-filter.ts`） | 新 helper | `export function isCalendarClass(c: TrainingClass): boolean { return c.slug !== "hyrox-outdoor"; }`（**用 slug，唔用 `category='outdoor'`**：保留日後真係想再開「戶外專場」嘅彈性；要全類封就改 `c.category !== "outdoor"`，一句話） |

- **唔好**喺 `ScheduleManager` `setClasses` 一次過濾（`ScheduleManager.tsx:133`）——`classes` 同時餵 `ClassManager`（課程項目管理，`:438-443`）同 `LegendEditor` 邏輯；喺嗰度過濾會令站主喺「課程項目管理」見唔到一列（無從知道／無從改回）。**只喺兩個「揀課程開場次」嘅下拉過濾**。
- 額外防呆（可選、1 行）：`SessionFormDialog:82-84` `firstActiveClass(classes)` 亦要過濾（`BatchGenerateDialog:85-87` 同），否則預設揀中嗰個 class 可能就係 `Hyrox (Outdoor)`。

**第 2 步（建議）｜DB 停用該課程**

```sql
-- 一句；幂等；可隨時 update 返 true 還原
update public.training_classes
   set is_active = false
 where slug = 'hyrox-outdoor';
```

效果（實讀確認）：
- 前台圖例用嘅「色票鍵 → 課程名」查詢只收 `is_active = true`（`src/lib/queries.ts:654-690`，`.eq("is_active", true)`）→ `Hyrox (Outdoor)` 唔會再出現喺圖例；
- 課程管理（`ClassManager.tsx:567` 有 `is_active` checkbox）會見「已停用」（劃線），站主仍然可以自己開返；
- **注意**：停用**唔會**令兩個下拉自動消失（`SessionFormDialog:343` 仍然會列，只是加「（已停用）」）→ 所以**第 1 步係必要，唔可以靠 DB**。
- ⚠️ `schedule_legend`（前台圖例文字）係另一張表（`lib/queries.ts:486-508`），橙色圖例「戶外付費」**唔受影響**（橙色仍然係 `paid` 場次嘅顏色，`schedule-utils.ts:225-239` `PAID_HEX`）→ 唔好去改圖例。

**第 3 步（必要，但零代碼）｜既有場次清理**

- 站主之前已經建過至少一場 → 佢會繼續出現喺前台 `/events`（班表場次）、後台 `/admin/schedule` 同（如果係當月）`複製上月` 嘅來源。
- **做法（推薦）：站主喺 `/admin/schedule` 自己刪**（`api.ts:303` `deleteTrainingSession`；有確認對話框）。
- 診斷 SQL（睇下有几多）：

  ```sql
  select s.id, s.session_date, s.start_time, s.status,
         (select count(*) from public.training_checkins k where k.session_id = s.id) as checkins
    from public.training_sessions s
    join public.training_classes c on c.id = s.class_id
   where c.slug = 'hyrox-outdoor'
   order by s.session_date;
  ```
- 若有場次已經有人簽到（`checkins > 0`）→ **唔好刪**，改用 `status='cancelled'`（前台唔顯示、報表保留）：

  ```sql
  update public.training_sessions s
     set status = 'cancelled'
    from public.training_classes c
   where c.id = s.class_id and c.slug = 'hyrox-outdoor'
     and exists (select 1 from public.training_checkins k where k.session_id = s.id);
  ```
  註：`training_checkins.session_id` 係 `on delete cascade`（`supabase/schema.sql:238`）→ 直接刪場次會連簽到紀錄一齊冇，所以有簽到就**唔好刪**。

**第 4 步（可選加固）｜`copy_month_sessions` 之後唔會再帶到（清乾淨就唔需要）**

- 清乾淨之後，來源月已經冇 `hyrox-outdoor` 場次 → 「複製上月」自然唔會複製到。
- 如果站主唔想清舊場次，就要改 RPC（`create or replace function`，全文抄 `supabase/migration-training-months.sql:202-355`，只加一行）：
  在 `:272-281` 嘅 `where` 條件加
  ```sql
  and (s.class_id is null
       or not exists (select 1 from public.training_classes c
                       where c.id = s.class_id and c.slug = 'hyrox-outdoor'))
  ```
- **建議：先做第 3 步就算，唔改 RPC**（少一個風險點；RPC 係 `security definer`，改錯影響全站排課）。

### 2.3 上架後嘅完整流程（一條路，逐步）

```
/admin/events?tab=hyrox
   ├─「新增場次」→ HyroxEventForm（可撳「複製上一場資料」）→ 儲存（status 預設 draft）
   ├─「編輯」→ 改日期／時間／地點／名額／費用／收款 QR／收款電話／收款說明
   ├─（可選）「編輯報名表單」→ /admin/hyrox/<id>/form（方案／題目／文案；可「從其他場次複製設定」）
   └─「上架」→ status = published
                    │
                    ├─▶ /hyrox 下一場卡片：出現（＋新「已開放報名」徽章，§2.5）
                    ├─▶ /events 活動月曆：對應日期出現（＋新「Hyrox (Outdoor)」徽章，§2.4）
                    └─▶ /admin/events?tab=hyrox 列表：狀態變「已上架」
```

- 「上架」沿用既有掣，**唔改 API、唔改狀態機**（`draft / published / archived`）。
- 上架後即時生效（`revalidateHyrox()`，`api/admin/hyrox/events/route.ts:421-430`）→ **冇快取延遲**。
- **唔會再加任何「班表場次」**（`training_sessions`）對應 HYROX 戶外活動 → 兩邊唔會再重複／打架。

### 2.4 活動月曆嘅 `Hyrox (Outdoor)` 字樣（新徽章）

| 項目 | 定案 |
|---|---|
| 字樣 | **`Hyrox (Outdoor)`**（逐字，同 `training_classes.name` 一致；站主話「字樣可沿用」） |
| 資料來源 | 新常數 `HYROX_OUTDOOR_LABEL = "Hyrox (Outdoor)"`（放 `src/components/schedule/schedule-utils.ts`，貼住 `RACE_LABEL` `:216`） |
| 邊個見得到 | 所有 `kind === "hyrox"` 嘅 `ScheduleSessionView`（＝ `events` `series='hyrox'` 嘅 published／archived；**draft 照舊唔會出現**，`events/page.tsx:461-469` 已擋） |
| 渲染位（4 個） | ① 月曆桌面 list（`ScheduleCalendar.tsx:414-434`，`RACE_LABEL` 隔離加一個 `Hyrox (Outdoor)` 徽章）；② 月曆格仔（`:726-736` expanded、`:762-768` 收合 → 收合用短版 `HYROX`）；③ 詳情面板（`SessionDetailPanel.tsx:298-320`＋`:365-372`）；④ 日期頁清單（`DateSessionList.tsx:326-338`，字在 `:334`：把現時 `付費場次` 改為 `Hyrox (Outdoor)`） |
| 顏色 | 沿用 `paid` 橙（`PAID_HEX`）；**唔另開顏色**（`schedule-utils.ts:225-239` 已寫明「顏色唔係唯一區分」） |
| 「付費」小標 | **保留**（兩個並存：`Hyrox (Outdoor)` ＋ `付費`）；`/training/[date]` 就只出 `Hyrox (Outdoor)`（取代原「付費場次」字） |
| 幾時**唔**出 | `draft`（根本上唔到月曆）；已取消（`cancelled`，只有班表場次才會 cancelled，hyrox 場次唔會有）；`race`（賽事，唔關事） |
| 日期待定 | `event_date = null` 嘅 hyrox 場次唔會出現喺月曆（`events/page.tsx:465` 已過濾）→ 想月曆見到就**一定要填日期**（見 §2.7 提示） |

**實作方式（建議）**：`ScheduleSessionView` 唔加欄位，直接由 `kind` 判斷即可（`kind === "hyrox"` → 出 `HYROX_OUTDOOR_LABEL`），**減少一個要同步嘅欄**（`ScheduleSessionView` 有 3 個建構點：`events/page.tsx` `sessionToView`／`hyroxToView`／`raceToViews`、`training/[date]/page.tsx`）。
→ 4 個渲染位各自加一句 `{session.kind === "hyrox" && !cancelled && (<span …>{HYROX_OUTDOOR_LABEL}</span>)}`（照抄 `RACE_LABEL` 嗰段）。

### 2.5 `/hyrox` 嘅「已開放報名」徽章

- 位置：`src/app/hyrox/page.tsx:187-197` 兩個 pill（日期 pill ＋ `HYROX 系列`）之後，加第三個 pill。
- 條件：`next` 存在（＝ `published` 且（`event_date >= today` 或 無日期））**而且** `next.event_date !== null` **而且** `!isEventStarted(...)`（`page.tsx:114-116` 已有 `nextStarted` 變數）→ 顯示「**已開放報名**」。
- 唔符合（日期待定）→ 唔顯示呢個 pill（該卡已有「日期待定」pill ＋ 按鈕文字「開放報名後通知我」，`page.tsx:377-391`，唔重複講）。
- 文案：`已開放報名`（逐字）。與 `/races` 的 `報名中`（`RaceStatusPill.tsx:10-14`）唔同字，因為站主原話用「已開放」；如要統一，一句話改 `報名中`。
- 顏色：`border-vital/50 bg-vital/15 text-vital-bright`（同 `RaceStatusPill` open 態一樣，唔另創新色）。
- **唔改**：`pickNextEvent` 邏輯、`getHyroxEvents`、API。呢個只係一個顯示用 pill。

### 2.6 「一鍵複製上一場」（`HyroxEventForm` 新增模式）

**按鈕位**

| 位置 | 內容 |
|---|---|
| `src/app/admin/hyrox/HyroxEventForm.tsx` 內容最頂（`:272` `<div className="space-y-4">` 之後、`:273` `{error && …}` 前後） | 一個 `<button data-act="copy-last">複製上一場資料</button>`（`btn-base btn-ghost`、`min-h-11`）＋旁邊一行細字（見文案） |
| 只喺 `!isEdit` 顯示 | 編輯模式唔出（避免誤覆蓋現有場次） |
| 冇可複製來源時 | 按鈕 `disabled` ＋ 細字 `暫時冇上一場可以複製` |

**「上一場」定義（喺 `HyroxAdmin` 計好传入 prop）**

```
candidates = events.filter(e => e.id !== editing?.id && (e.status === "published" || e.status === "archived"))
sort: (b.event_date ?? "").localeCompare(a.event_date ?? "") || (b.created_at).localeCompare(a.created_at)
last = candidates[0] ?? null
```

- **只揀 `published` / `archived`**（即已對外辦過／辦緊嘅場）→ **唔揀 `draft`**（避免複製一份未完成嘅草稿）。
- 排序用 `event_date` 由大至小；同日 tie-break `created_at` 由新至舊。
- `event_date = null`（日期待定）嘅場排最後（`""` 最細）。
- **唔加 API**：`HyroxAdmin` 個 `events` state 已經有全部欄位（GET `/api/admin/hyrox/events` 回 `EVENT_COLUMNS`：`api/admin/hyrox/events/route.ts:55-71`，含 `registration_config`、`album_url`、`payment_*`）。

**Copy 白名單（10 欄）／黑名單**

| 欄位 | Copy？ | 理由 |
|---|---|---|
| `title` | ✅ | 站主再改月份（例「MSW 戶外 HYROX 12 月場」）；複製後提示要改 |
| `start_time`、`end_time` | ✅ | 每月同一時段（`HyroxEventForm:67-70`） |
| `location` | ✅ | 同一地點（觀音像海濱休憩區） |
| `capacity` | ✅ | 同一名額（40） |
| `fee_cents` | ✅ | 同一費用（`feeYuan` state，`：68-70`） |
| `payment_qr_path` | ✅ | 同一個收款 QR（路徑共用，唔複製檔案） |
| `payment_phone` | ✅ | 同一收款電話 |
| `payment_note` | ✅ | 同一收款說明 |
| `registration_config`（可選） | ⚠️ **建議一併 copy** | 報名表方案／題目／文案（最花工夫嗰塊）；API create 已支援（`route.ts:489-520`） |
| `event_date`、`end_date` | ❌ **唔覆蓋** | 新場要自己填日期；留空＝「日期待定」（既有語義） |
| `album_url`、`album_label` | ❌ | 上一場相簿；新場未有 |
| `status` | ❌（永遠 `draft`） | 防誤上架；`HyroxEventForm:71` 本身 default `draft` |
| `id`、`series`、`created_by`、`created_at`、`updated_at` | ❌ | 系統欄 |
| `subtitle`、`body`、`sort_order`、`cover_path` | ❌（唔 copy，modal 本身亦冇呢幾欄） | 要 copy 就要 modal 加欄（唔建議本期） |

**行為細節**

- 撳一下 → 即時 `setState` 填 10 欄（唔開 confirm；改用一行提示「會覆蓋你而家填嘅內容（日期除外）」）。
- **唔覆蓋 `eventDate`**：如果站主已經填咗日期，保留佢填嘅。
- 撳完之後，`status` 保持 `draft`；錯誤狀態（`fieldErrors`／`error`）清空（`setFieldErrors({})`、`setError(null)`）。
- 撳完一次之後按鈕文字變 `再複製一次`（可選；唔做都得）。
- **`registration_config` copy 注意**：API 收到 `registration_config` 會把 `fee_cents` 同步成「最低啟用方案價」（`route.ts:496-506`）；因為上一場本來就一致，所以數值唔會變。若站主複製後手改費用 → 會被方案價蓋回（**既有行為**，唔係本方案新增）；文案唔提，或提一句（見 §4）。
- **邊個做狀態**：`HyroxEventForm` 加 prop `previousEvent: HyroxEvent | null`（由 `HyroxAdmin:476-488` 傳 `lastEvent`），內部用一個 `applyPrevious()` 函式。

**Edge cases**

| 情況 | 行為 |
|---|---|
| 第一次用（得 1 場 draft，或者 0 場） | 按鈕 `disabled` ＋ `暫時冇上一場可以複製` |
| 全部場次都係 draft | 同上（唔揀 draft） |
| 編輯模式 | 按鈕唔顯示 |
| 上一場 `registration_config` 為 `null` | 唔送 `registration_config`（＝沿用系統預設） |
| 上一場 `payment_qr_path` 為 `null` | 複製後 `qrPath = null`（唔會清走站主已經揀咗嘅圖？→ 設計：**若來源為 null 就唔覆蓋現值**） |
| 上一場冇 `location` / `capacity` | 同上：`null` 唔覆蓋現值 |
| 同時有兩場同日 | `created_at` 新嘅贏 |
| 上一場已 `archived` | **可以**做來源（通常就係佢） |
| 上一場已被刪 | 唔喺 `events` list，自然唔會被揀 |

### 2.7 防呆（可選，但 1 行都值得加）

站主今次撞到嘅三個坑，其中兩個可以一條細字避免：

| 坑 | 最小改動 | 位置 |
|---|---|---|
| 上架咗但日期已過 → 永遠唔會係「下一場」 | 列表卡加 warning badge `日期已過，上架只會列入往期`（條件：`status === 'published' && event_date && event_date < today`） | `HyroxAdmin.tsx:352-380` 卡片 |
| 上架咗但 `event_date` 為空 → 月曆唔會出現 | 上架成功 notice 後面加一句 `（未填日期，月曆唔會顯示）` | `HyroxAdmin.tsx:169-200` `toggleStatus` 成功訊息 |
| （已由 §2.2 解決）班表開唔到 Hyrox (Outdoor) | — | — |

> 三項都係**可選**；唔做嘅話，本方案其餘部分一樣成立。

---

## 3. 影響檔案清單（行號）

### 3.1 必要改

| 檔案 | 行號 | 改動 |
|---|---|---|
| `src/app/admin/schedule/api.ts`（或新 `class-filter.ts`） | 檔尾 | 加 `isCalendarClass(c)`：`c.slug !== "hyrox-outdoor"` |
| `src/app/admin/schedule/SessionFormDialog.tsx` | `:340-354`、`:82-84` | `classes.filter(isCalendarClass)`（下拉 + `firstActiveClass`） |
| `src/app/admin/schedule/BatchGenerateDialog.tsx` | `:427-445`、`:85-87` | 同上（下拉 + `firstActiveClass`） |
| `src/app/admin/hyrox/HyroxAdmin.tsx` | `:77`（`events` state）、`~:466-475`（計 `lastEvent`，`useMemo`）、`:476-488`（`<HyroxEventForm …/>`） | 傳 `previousEvent={lastEvent}` 落彈窗（`useMemo` 計） |
| `src/app/admin/hyrox/HyroxEventForm.tsx` | 新 prop（`:53-68` 簽名）、state 區（`:70-89`）、`submit()` payload（`:180-222`）、JSX 頂（`:272-273` 之後） | 加「複製上一場資料」按鈕、`applyPrevious()`、state 填值、（可選）`registration_config` 進 payload |
| `src/components/schedule/schedule-utils.ts` | `:216` 旁 | 加 `export const HYROX_OUTDOOR_LABEL = "Hyrox (Outdoor)";` ＋（可選）`HYROX_OUTDOOR_LABEL_SHORT = "HYROX";` |
| `src/components/schedule/ScheduleCalendar.tsx` | `:12`（import）、`:414-434`（list）、`:726-736`、`:762-768`（格仔） | 加 `kind === "hyrox"` 徽章（照 `RACE_LABEL` 嗰段） |
| `src/components/schedule/SessionDetailPanel.tsx` | `:21`、`:300-320`（`RACE_LABEL` 在 `:304`）、`:360-375`（`:370`） | 同上（面板） |
| `src/app/training/[date]/_components/DateSessionList.tsx` | `:326-338`（字在 `:334`） | `付費場次` → `Hyrox (Outdoor)`（或兩個都出；建議取代） |
| `src/app/hyrox/page.tsx` | `:187-197` | 加「已開放報名」pill（條件見 §2.5） |

### 3.2 可選（§2.6 可選 config、§2.7 防呆）

| 檔案 | 行號 | 改動 |
|---|---|---|
| `src/app/admin/hyrox/HyroxEventForm.tsx` | `:180-222` | payload 加 `...(copiedConfig ? { registration_config: copiedConfig } : {})` |
| `src/app/admin/hyrox/HyroxAdmin.tsx` | `:352-400`、`:160-215`（成功訊息在 `:215`） | （可選）已過期 / 無日期提示 |

### 3.3 SQL（1 句必需、2 句視乎情況）

| # | 內容 | 幾時跑 |
|---|---|---|
| S-1 | `update training_classes set is_active=false where slug='hyrox-outdoor';` | Phase A（建議） |
| S-2 | 診斷 `select … from training_sessions …`（§2.2 第 3 步） | 睇有冇舊場次 |
| S-3 | 有簽到 → `update … set status='cancelled'`（禁止 delete） | 視 S-2 結果 |
| S-4（可選） | `create or replace function copy_month_sessions`（加一行過濾） | 只在唔清舊場次時需要 |

### 3.4 明確唔改

- `events` 表 schema、`training_sessions` / `training_classes` schema、API 契約（`/api/admin/hyrox/events`、`/api/admin/training/*`）、`pickNextEvent`、`getHyroxEvents`、`getHyroxEventById`、`HyroxFormBuilder`（已有複製設定）、`schedule_legend`、`PAID_HEX`／`RACE_HEX` 顏色、`src/lib/queries.ts`（避免同 slug 工程撞）、RLS／policy。

---

## 4. 新文案（逐字，繁體／澳門用語）

| # | 位置 | 文案 |
|---|---|---|
| H-1 | 月曆／面板／日期頁徽章 | `Hyrox (Outdoor)` |
| H-2 | 月曆格仔（窄，收合态） | `HYROX`（短版，只為唔爆格；如站主想一字不漏就照用 H-1） |
| H-3 | `/hyrox` 下一場 pill | `已開放報名` |
| H-4 | `HyroxEventForm` 按鈕 | `複製上一場資料` |
| H-5 | 按鈕旁細字（可複製時） | `會覆蓋你而家填嘅內容（日期除外）。` |
| H-6 | 按鈕旁細字（冇來源） | `暫時冇上一場可以複製` |
| H-7 | 複製成功一行提示 | `已複製「{上一場標題}」（{日期}）的資料，記得改標題與日期。`（日期空 → `日期待定`） |
| H-8 | （可選）上架成功追加細字 | `（未填日期，月曆唔會顯示）` |
| H-9 | （可選）列表 warning | `日期已過，上架只會列入往期` |
| H-10 | （可選）`ClassManager` 對 `Hyrox (Outdoor)` 嘅備註 | `HYROX 戶外活動請到「活動 → HYROX」上架` |

**保留唔改嘅既有字**：`開放報名後通知我`、`日期待定`、`下一場正在安排`、`HYROX 系列`、`付費`、`付費場次`（`DateSessionList` 以外唔動）、`從其他場次複製設定`、`草稿（前台看不到）`／`已上架`／`已下架（列入往期場次）`（`HyroxEventForm.tsx:44-48`）、`已儲存「…」（狀態：已上架）`。

---

## 5. 分期任務＋驗收標準

> 全部要 `390×844` 與 `1440×900` 兩個闊度實測、console 0 error。

### Phase A — 封住錯路（1 個 commit，30 分鐘）

| # | 任務 | 驗收標準 |
|---|---|---|
| A-1 | `isCalendarClass` ＋ 兩個下拉過濾 | ① `/admin/schedule` 按「新增場次」→ 課程下拉**冇** `Hyrox (Outdoor)`（數一數剩下 7 個選項）；② 按「批量生成」→ 同樣冇；③ 下拉預設值唔會係 `Hyrox (Outdoor)`；④ 其他 7 門課照常可選、可儲存；⑤ `/admin/schedule` 的「課程項目管理」**仍然見到** `Hyrox (Outdoor)`（管理員要見到才能改回） |
| A-2 | S-1 停用課程 | ① 跑 SQL → `select is_active from training_classes where slug='hyrox-outdoor'` = `false`；② 前台 `/events` 圖例唔再出 `Hyrox (Outdoor)`；③ `ClassManager` 見該課劃線＋「已停用」；④ 重跑 SQL → 仍然 `0 rows`／無錯誤（冪等） |
| A-3 | S-2／S-3 清理 | ① 診斷 SQL 列出所有 `hyrox-outdoor` 場次；② 冇簽到嘅 → 站主喺後台刪（`/admin/schedule` 該場有刪除鍵）；③ 有簽到嘅 → `status='cancelled'`（**唔可以** `delete`，`training_checkins` 會 cascade）；④ 清完之後診斷 SQL 回 0 列 |

### Phase B — 顯示（1 個 commit）

| # | 任務 | 驗收標準 |
|---|---|---|
| B-1 | 月曆 4 個渲染位加 `Hyrox (Outdoor)` 徽章 | ① 有一場 `published` HYROX 場次（例 1 月 15 日）→ `/events` 該月 15 號格仔見到 `HYROX`（收合）／展開見到 `Hyrox (Outdoor)`；② 桌面 list 見到 `Hyrox (Outdoor)` 徽章 ＋ `付費`；③ 點開詳情面板見到同一字樣；④ `/training/<該日>` 見 `Hyrox (Outdoor)`（唔再見「付費場次」）；⑤ `draft` 場次：四個位都唔會出現；⑥ `series='race'` 賽事照舊顯示「比賽」，唔會變型 |
| B-2 | `/hyrox` 「已開放報名」pill | ① 一場 `published`、日期未到 → 下一場卡片見到 `已開放報名`；② 日期為空（日期待定）→ **唔見** pill，只見 `日期待定` 同 `開放報名後通知我`；③ `archived`/已過期 → 該場唔會做「下一場」（既有行為）；④ 上架後 reload（唔使等 60 秒）即見（`revalidateHyrox` 既有） |
| B-3 | 全流程對接 | ① `/admin/events?tab=hyrox` 新增 → 上架 → `/hyrox` 見到（下一場＋已開放報名）→ `/events` 對應日期見到 `Hyrox (Outdoor)`；② 同一場唔會再出現喺 `/admin/schedule`（因為 `training_sessions` 冇佢）；③ `/hyrox/<id>` 詳情頁正常 |

### Phase C — 一鍵複製上一場（1 個 commit）

| # | 任務 | 驗收標準 |
|---|---|---|
| C-1 | `HyroxAdmin` 傳 `previousEvent` | ① 有 3 場（1 場 published 1 月、1 場 archived 12 月、1 場 draft）→ 新增模式撳「複製上一場資料」→ 來源係 **1 月** 嗰場；② 只有 draft → 按鈕 disabled（文案 H-6）；③ 0 場（`events` 空）→ disabled、唔會 throw |
| C-2 | `applyPrevious()` 填 10 欄 | ① 撳完 → 標題／時間／地點／名額／費用／收款 QR／收款電話／收款說明 = 上一場；② `event_date` 保持空白（或保留站主已填值）；③ `status` 仍然 `draft`；④ `album_url`／`album_label` 空白；⑤ 改完標題＋日期 → 儲存成功 → 新場出現喺列表（狀態：草稿）；⑥ 儲存後再入 `/admin/hyrox/<newId>/form` → 見「從其他場次複製設定」仍然可用 |
| C-3 | （可選）一併 copy `registration_config` | ① 上一場有 3 個方案 → 新場建立後 `resolveRegistrationConfig` 見到同樣 3 個方案；② 上一場冇 config → payload 唔帶該欄，新場沿用系統預設；③ `fee_cents` 同方案一致（API 會 sync 成最低方案價） |
| C-4 | 邊界 | ① 編輯模式唔見按鈕；② 上一場 `payment_qr_path=null` → 複製後唔會清走已上傳 QR；③ 上一場 `location=null` → 唔覆蓋；④ 快速連撳兩下唔會出錯（純 state） |
| C-5 | 唔回歸 | ① 「上架／下架」掣仍然 work（`toggleStatus` 唔受影響）；② `HyroxEventForm` 其他驗證（D-07 共用規則）唔變；③ 「日期待定」場仍然存得入 |

### Phase D（可選）

| # | 任務 | 驗收標準 |
|---|---|---|
| D-1 | §2.7 防呆 badge ＋ 上架 notice 細字 | ① 過期場次卡見到 `日期已過，上架只會列入往期`；② 冇日期上架 → notice 有 `（未填日期，月曆唔會顯示）` |
| D-2 | S-4 改 `copy_month_sessions` | 來源月有一場 `hyrox-outdoor` → 複製去目標月，目標月**冇**嗰場（`created` 數唔計佢）；其他課程照樣複製 |

---

## 6. 風險與對策

| # | 風險 | 影響 | 對策 |
|---|---|---|---|
| 1 | 只做前端過濾、冇清舊場次 | 舊場次繼續喺前台／後台月曆出現（站主以為「取消咗仲見到」） | Phase A-3 一定要做；先跑診斷 SQL |
| 2 | 直接 `delete` 有簽到嘅 `training_sessions` | `training_checkins.session_id on delete cascade`（`schema.sql:238`）→ 簽到紀錄一齊冇 | 有簽到就 `status='cancelled'`（§2.2）；站主用後台 UI 刪（有確認） |
| 3 | `is_active=false` 以為就夠 | 兩個下拉仍然會列出（帶「（已停用）」字）→ 站主仍然揀得到 | **前端過濾係必要（A-1）**；SQL 只係加固 |
| 4 | 過度封鎖：日後真係想再開「戶外專場」班堂 | — | 過濾用 `slug === 'hyrox-outdoor'`，唔用 `category === 'outdoor'`；SQL 可以 `set is_active = true` 還原 |
| 5 | 複製 `registration_config` 後 `fee_cents` 被覆蓋 | 站主改完費用會「彈返」最低方案價 | 屬既有行為（`route.ts:496-506`）；在 C-3 文案／驗收寫明；唔想煩就 skip C-3 |
| 6 | 「上一場」定義同站主心目中唔同（佢可能想複製最近**建立**嗰場，唔係最近**日期**） | 複製錯來源 | 定案＝最近 `event_date`（對應「上一次活動」）；同日 tie-break `created_at`；如站主要「最近建立」→ 一句話改排序 |
| 7 | 上架後 `/hyrox` 仍然唔見 | 站主再投訴 | 其實只要係 `events`＋`published`＋日期 ≥ 今日（或無日期）就一定見到（`shared.ts:128-139`）；Phase B-2 驗收要逐個情況測（含「日期已過」） |
| 8 | 同 slug 工程撞檔 | merge conflict | 本方案**唔改** `src/lib/queries.ts`／`src/lib/races.ts`／`src/proxy.ts`；改動集中 `admin/schedule/**`、`admin/hyrox/**`、`components/schedule/**`、`events/page.tsx`、`hyrox/page.tsx`、`training/[date]/_components/**` |
| 9 | 徽章令月曆爆格（手機窄） | 版面 | 格仔收合態用短版 `HYROX`（H-2）；390 實測；`RACE_LABEL` 已有先例（`賽` vs `比賽`，`ScheduleCalendar.tsx:769`） |
| 10 | `Hyrox (Outdoor)` 字樣同 event 標題語意重複 | 視覺 | 徽章係細字（10px）＋標題係粗體；同「比賽」徽章一樣做法 |
| 11 | 中途改動 `training_classes` 資料 | 站主手動改返 | 改動係一句 `update`；回滾＝`set is_active = true` |
| 12 | 站主日後想「一鍵複製」連 `subtitle`/`body`/`cover_path` | 未覆蓋 | 呢三個 modal 本身冇欄位；要做就係另一個改動（加 3 個 input）→ 列為日後可選 |

---

## 7. 附錄 A：SQL 草稿（唔執行）

```sql
-- =============================================================
-- 【草稿 1：停用 Hyrox (Outdoor) 課程】幂等，一句
-- 目標：唔可以再喺後台班表用呢個課程開場次（HYROX 戶外活動一律去 events）
-- 回滾：update public.training_classes set is_active = true where slug = 'hyrox-outdoor';
-- =============================================================
update public.training_classes
   set is_active = false
 where slug = 'hyrox-outdoor';

-- （之後）
select slug, name, category, is_active
  from public.training_classes
 where slug = 'hyrox-outdoor';       -- 預期：is_active = false


-- =============================================================
-- 【草稿 2：診斷 —— 過往有幾多場「用班表開」嘅 Hyrox (Outdoor)】
-- =============================================================
select s.id, s.session_date, s.start_time, s.status,
       (select count(*) from public.training_checkins k where k.session_id = s.id) as checkins
  from public.training_sessions s
  join public.training_classes c on c.id = s.class_id
 where c.slug = 'hyrox-outdoor'
 order by s.session_date;

-- 【草稿 3：有簽到嘅唔可以 delete（training_checkins.session_id ON DELETE CASCADE）
--            → 只可以改 cancelled】
update public.training_sessions s
   set status = 'cancelled'
  from public.training_classes c
 where c.id = s.class_id
   and c.slug = 'hyrox-outdoor'
   and exists (select 1 from public.training_checkins k where k.session_id = s.id);

-- 【草稿 4（可選，只在唔清舊場次時才需要）：
--   改 copy_month_sessions —— 全文抄 supabase/migration-training-months.sql:202-355，
--   只在 :272-281 嘅 for v_src 查詢 where 加下面一行，然後 create or replace。】

--       and (s.class_id is null
--            or not exists (select 1 from public.training_classes c
--                            where c.id = s.class_id and c.slug = 'hyrox-outdoor'))
```

---

## 8. 附錄 B：行號覆核表（俾實作同事核對）

| 事實 | 位置 |
|---|---|
| 後台側欄「班表」 | `src/components/AdminNav.tsx:119`；`src/components/adminModules.ts:26` |
| 前台「活動班表」 | `src/components/MobileBottomNav.tsx:38-41` |
| `Hyrox (Outdoor)` 種子列 | `supabase/migration-training-schedule.sql:353`；註釋 `:356` |
| `training_classes` 欄位（含 `is_active`） | `supabase/migration-training-schedule.sql:36-50` |
| 新增場次課程下拉 | `src/app/admin/schedule/SessionFormDialog.tsx:340-354` |
| 批量生成課程下拉 | `src/app/admin/schedule/BatchGenerateDialog.tsx:427-445` |
| 預設課程 | `SessionFormDialog.tsx:82-84`、`BatchGenerateDialog.tsx:85-87`（`firstActiveClass`） |
| 課程資料來源（唯一） | `ScheduleManager.tsx:126-147`（`fetchTrainingClasses` → `setClasses`） |
| 課程管理（要繼續見到） | `ScheduleManager.tsx:438-443`；`ClassManager.tsx:567`（`is_active` checkbox） |
| 刪除場次 API | `src/app/admin/schedule/api.ts:303`（`deleteTrainingSession`） |
| `copy_month_sessions` 來源查詢 | `supabase/migration-training-months.sql:272-281`（函式 `:202-355`） |
| `training_checkins` 外鍵（cascade） | `supabase/schema.sql:238` |
| `/hyrox` 資料 | `src/app/hyrox/page.tsx:88`；`src/lib/queries.ts:1196-1214`（快取版 `:1169-1190`） |
| `pickNextEvent` | `src/components/hyrox/shared.ts:128-139` |
| `revalidateHyrox` | `src/app/api/admin/hyrox/events/route.ts:421-430` |
| 上架／下架掣 | `src/app/admin/hyrox/HyroxAdmin.tsx:169-170`、`:430-446`（成功訊息 `:215`） |
| `HyroxEventForm` 欄位／payload | `HyroxEventForm.tsx:70-89`（state）、`:180-222`（payload）、`:235-236`（modal 開頭）、`:272-273`（children 起點） |
| `/admin/events?tab=hyrox` | `src/app/admin/events/page.tsx:46`、`:63-70` |
| 後台 GET 欄位（含 config／album） | `src/app/api/admin/hyrox/events/route.ts:55-71` |
| API create 處理 `registration_config` | 同上 `:489-520`（`minEnabledPriceCents` 同步 fee） |
| 表單編輯器「從其他場次複製設定」 | `src/app/admin/hyrox/[id]/form/HyroxFormBuilder.tsx:946-980`（`copyFromOtherEvent` `:805-830`）；頁面 `src/app/admin/hyrox/[id]/form/page.tsx:101-118` |
| `/events` 已包含 hyrox 場次 | `src/app/events/page.tsx:357`、`:461-470`、`:479-481`、`hyroxToView` `:218-282` |
| 月曆徽章渲染位 | `ScheduleCalendar.tsx:415-424`、`:726-736`、`:762-768`；`SessionDetailPanel.tsx:300-320`（`:304`）／`:360-375`（`:370`）；`DateSessionList.tsx:326-338`（`:334`） |
| `RACE_LABEL`／顏色 | `src/components/schedule/schedule-utils.ts:216`（`RACE_LABEL`）、`:225-239`（`PAID_HEX`／`sessionAccentHex`） |
| 圖例（`schedule_legend` 獨立表） | `src/lib/queries.ts:486-508`；課程名圖例 `:654-690`（只收 `is_active`） |
| 狀態選項文案 | `HyroxEventForm.tsx:44-48` |
| `slug` 工程現況（重疊面） | `src/lib/types.ts`（`slug?: string \| null`）、`supabase/migration-20270101-events-slug.sql`（已建）、`git status` 見 `queries.ts`／`proxy.ts`／`races.ts` 等已改 |
