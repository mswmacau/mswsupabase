-- =============================================================
-- migration-20261128-mobile-variants.sql
-- 需求 2：上傳裁剪雙尺寸（手機版 4:3／Logo 1:1）的資料層補欄
--
-- 本檔由 2026-11-28 交付產生，尚未執行。請站主在 Supabase Dashboard → SQL Editor 貼上執行。不執行也不會壞：前台一律回退桌面版。
--
-- -------------------------------------------------------------
-- 一、欄位名事實查核（以下欄位名取自實際 DDL，不是猜的）
--   · 首頁輪播  home_slides.path   ← supabase/migration-home-slides.sql:53
--   · 教練相片  coaches.photo_path ← supabase/migration-coaches.sql:26
--   · 禮品圖片  rewards.image_path ← supabase/migration-points-r1-1-schema.sql:110
--   · 活動封面  events.cover_path  ← supabase/schema-r6.sql:29
--   · 站台主題  app_settings.site_theme（key）是 jsonb，
--               內容見 supabase/migration-site-content.sql 的 DEFAULT_THEME 種子；
--               logo / hero 存在 JSON 內（logo_path / hero_bg_path），本檔不動它。
--
--   命名規則：<既有圖片欄位的全名> + _mobile_path
--     home_slides.path       → path_mobile_path
--     coaches.photo_path     → photo_mobile_path
--     rewards.image_path     → image_mobile_path
--     events.cover_path      → cover_mobile_path
--     app_settings.site_theme 內的 logo_path    → logo_mobile_path    （JSON key，無 DDL）
--     app_settings.site_theme 內的 hero_bg_path → hero_bg_mobile_path （JSON key，無 DDL）
--   一致的規則：看欄位名就知道它對應哪一個桌面版欄位。
--
-- -------------------------------------------------------------
-- 二、安全性
--   · 全部 IF NOT EXISTS，可重複執行（idempotent）。
--   · 只新增欄位、加欄位註解；不改既有欄位、不動 RLS、不 DROP 任何東西。
--   · 新欄位一律 nullable 且不給 default → 對既有列的寫入成本為 0，
--     也不會讓現有 insert（沒帶這一欄）失敗。
--   · 刻意不加 CHECK 約束：既有 events.cover_path 有 regex 約束，
--     但本輪新欄位由 API 端驗證（src/app/api/admin/slides/route.ts 的 pathError），
--     DB 再掛一條不同口徑的約束只會在參數邊界上製造 500。
--   · 用 DO 區塊 + to_regclass 逐一守衛：客戶端若尚未安裝某個功能模組
--     （例如還沒跑積分系統、沒有 rewards 表），本檔不會整段中斷，
--     首頁輪播那一欄照樣會加上去。
--
-- -------------------------------------------------------------
-- 三、app_settings.site_theme 新增 JSON key（不需要 DDL）
--   以下兩個 key 只是 JSON 內的欄位，不是資料表欄位，所以沒有 ALTER：
--     logo_mobile_path     text | null   —— Logo 手機版（1:1），null/缺省 = 回退 logo_path
--     hero_bg_mobile_path  text | null   —— Hero 背景手機版（4:3），null/缺省 = 回退 hero_bg_path
--
--   -- JSON key 示意（執行後的 site_theme.value 大概長這樣，其餘欄位照舊）：
--   -- {
--   --   "brand_name": "…",
--   --   "logo_path": "logo/1730000000000-ab12cd.png",
--   --   "logo_mobile_path": "logo/1730000000000-ab12cd-mobile.png",
--   --   "hero_bg_path": "hero/1730000000000-ab12cd.jpg",
--   --   "hero_bg_mobile_path": "hero/1730000000000-ab12cd-mobile.jpg",
--   --   "color_ink": "#0F0F0F", … 其餘 19 個欄位不變
--   -- }
--
--   讀寫端：src/lib/theme.ts（SiteTheme 兩個 optional 欄位 + normalizeTheme 的 coerce）
--           src/app/api/admin/site-settings/route.ts（缺 key 時保留舊值，不覆寫）
--   ※ 少了這兩個 key 不會壞：讀取端 coerceTheme 會補 null，前台回退桌面版。
-- =============================================================


-- ------------------------------------------------------------
-- 0. 前置：確保 PostgREST 之後會認得新欄位
--    （欄位加好但 schema cache 還是舊的，select 會繼續回 42703；
--      本檔最後會再 notify 一次，這裡先記著原因）
-- ------------------------------------------------------------


-- ------------------------------------------------------------
-- 1. 首頁輪播：home_slides.path → path_mobile_path（手機版 4:3）
-- ------------------------------------------------------------
do $$
begin
  if to_regclass('public.home_slides') is null then
    raise notice '略過 public.home_slides：資料表不存在（請先執行 migration-home-slides.sql）';
  else
    alter table public.home_slides
      add column if not exists path_mobile_path text;

    comment on column public.home_slides.path_mobile_path is
      '手機版輪播圖（4:3）在 site-assets bucket 內的相對路徑，如 home/1730000000000-ab12cd-mobile.jpg；留空（NULL）則前台回退桌面版 path。格式口徑與 path 相同。';
  end if;
end $$;


-- ------------------------------------------------------------
-- 2. 教練相片：coaches.photo_path → photo_mobile_path（4:3）
-- ------------------------------------------------------------
do $$
begin
  if to_regclass('public.coaches') is null then
    raise notice '略過 public.coaches：資料表不存在（請先執行 migration-coaches.sql）';
  else
    alter table public.coaches
      add column if not exists photo_mobile_path text;

    comment on column public.coaches.photo_mobile_path is
      '手機版教練相片（4:3）在 site-assets bucket 內的相對路徑；留空（NULL）則前台回退桌面版 photo_path。';
  end if;
end $$;


-- ------------------------------------------------------------
-- 3. 禮品圖片：rewards.image_path → image_mobile_path（4:3）
-- ------------------------------------------------------------
do $$
begin
  if to_regclass('public.rewards') is null then
    raise notice '略過 public.rewards：資料表不存在（請先執行 migration-points-r1-1-schema.sql）';
  else
    alter table public.rewards
      add column if not exists image_mobile_path text;

    comment on column public.rewards.image_mobile_path is
      '手機版禮品圖（4:3）在 site-assets bucket 內的相對路徑；留空（NULL）則前台回退桌面版 image_path。';
  end if;
end $$;


-- ------------------------------------------------------------
-- 4. 活動封面：events.cover_path → cover_mobile_path（4:3）
-- ------------------------------------------------------------
do $$
begin
  if to_regclass('public.events') is null then
    raise notice '略過 public.events：資料表不存在（請先執行 schema-r6.sql）';
  else
    alter table public.events
      add column if not exists cover_mobile_path text;

    comment on column public.events.cover_mobile_path is
      '手機版活動封面（4:3）在 site-assets bucket 內的相對路徑；留空（NULL）則前台回退桌面版 cover_path。';
  end if;
end $$;


-- ------------------------------------------------------------
-- 5. 讓 PostgREST 立刻重載 schema cache
--    沒有這一行，API 端 select("path_mobile_path") 可能還會拿到
--    42703 column does not exist，前端就會一直「存不進去」。
-- ------------------------------------------------------------
notify pgrst, 'reload schema';


-- =============================================================
-- 驗證（選擇性；貼在執行後的 SQL Editor 可確認結果）
-- 期望：每個欄位一列，data_type = text，is_nullable = YES
-- =============================================================
-- select table_name, column_name, data_type, is_nullable
--   from information_schema.columns
--  where table_schema = 'public'
--    and ((table_name = 'home_slides' and column_name = 'path_mobile_path')
--      or (table_name = 'coaches'     and column_name = 'photo_mobile_path')
--      or (table_name = 'rewards'     and column_name = 'image_mobile_path')
--      or (table_name = 'events'      and column_name = 'cover_mobile_path'))
--  order by table_name;
