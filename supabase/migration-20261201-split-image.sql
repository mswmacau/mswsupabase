-- =============================================================
-- 第二張截圖：hyrox_results.split_image_path（項目時間證明）
-- 檔名：supabase/migration-20261201-split-image.sql
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行
--
-- 背景：站主 2026-11-27 原話「上傳圖片中，可上載多於一張：
--       一張是完賽時間、一張是項目時間」。過去只建了 image_path（完賽），
--       第二張一直沒有欄位，會員只能把項目時間截圖丟掉或塞在備註。
--
-- 幂等：add column if not exists／drop constraint if exists → add；可重複執行。
--
-- -------------------------------------------------------------
-- 【貼之前】
--   select column_name from information_schema.columns
--    where table_schema='public' and table_name='hyrox_results'
--      and column_name='split_image_path';          -- 期望 0 列
--
-- 【貼之後】
--   select column_name, data_type, is_nullable
--     from information_schema.columns
--    where table_schema='public' and table_name='hyrox_results'
--      and column_name='split_image_path';          -- text / YES
--
--   -- 約束在
--   select conname from pg_constraint
--    where conrelid='public.hyrox_results'::regclass
--      and conname='hyrox_results_split_image_path_fmt';
--
--   -- 匿名仍然讀不到底表（只會走公開檢視）
--   curl -s -o /dev/null -w '%{http_code}\n' \
--     "$SUPABASE_URL/rest/v1/hyrox_results?select=split_image_path&limit=0" \
--     -H "apikey: $ANON_KEY"                         # 期望 401/400（不是 200）
-- -------------------------------------------------------------

-- ------------------------------------------------------------
-- 1. 欄位（可空：這張圖是「建議」不是「必填」）
-- ------------------------------------------------------------
alter table public.hyrox_results
  add column if not exists split_image_path text;

comment on column public.hyrox_results.split_image_path is
  '項目時間證明截圖（選填）。路徑規則與 image_path 相同：{auth.uid()}/{檔名}，存於 run-screenshots 私有桶；空值＝沒有這張圖';

-- ------------------------------------------------------------
-- 2. 形狀檢查：與 image_path 同一套（只驗形狀，不驗「第一段是不是本人」）
--    為什麼不驗本人：DB 不該依賴 auth.uid() 的語意判斷列內容（管理員代改、
--    匯入資料都可能不是本人目錄）；那是 API 的責任，DB 只擋明顯壞路徑。
-- ------------------------------------------------------------
alter table public.hyrox_results drop constraint if exists hyrox_results_split_image_path_fmt;
alter table public.hyrox_results add constraint hyrox_results_split_image_path_fmt check (
  split_image_path is null or (
    length(split_image_path) between 1 and 500
    and position('..' in split_image_path) = 0
    and position(chr(92) in split_image_path) = 0     -- 反斜線（Windows 路徑／跳脫）
    and split_image_path !~ '^/'                       -- 不可絕對路徑
    and split_image_path ~ '/'                         -- 必須有目錄段（{uid}/檔名）
  )
);

-- ------------------------------------------------------------
-- 3. 讓 PostgREST 立刻認得新欄位（否則 select 會繼續回 42703）
-- ------------------------------------------------------------
notify pgrst, 'reload schema';


-- =============================================================
-- 回滾（本檔不執行）
-- -- alter table public.hyrox_results drop constraint if exists hyrox_results_split_image_path_fmt;
-- -- alter table public.hyrox_results drop column if exists split_image_path;
-- -- notify pgrst, 'reload schema';
-- =============================================================
