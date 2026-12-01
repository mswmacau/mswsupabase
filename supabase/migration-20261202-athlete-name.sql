-- =============================================================
-- 運動員姓名：hyrox_results.athlete_name
-- 檔名：supabase/migration-20261202-athlete-name.sql
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行
--
-- 背景（ISSUE-85）：成績截圖上是「官方成績頁的運動員姓名」，與會員帳號的
--   display_name 不一定相同（例如代家人登記、英文名 vs 中文名）。
--   過去只能塞進 note，榜單顯示的一直是帳號暱稱，對不上官方成績。
--
-- 幂等：add column if not exists／drop constraint if exists → add；可重複執行。
--
-- -------------------------------------------------------------
-- 【貼之前】
--   select column_name from information_schema.columns
--    where table_schema='public' and table_name='hyrox_results'
--      and column_name='athlete_name';              -- 期望 0 列
--
-- 【貼之後】
--   select column_name, data_type, is_nullable
--     from information_schema.columns
--    where table_schema='public' and table_name='hyrox_results'
--      and column_name='athlete_name';              -- text / YES
--
--   select conname from pg_constraint
--    where conrelid='public.hyrox_results'::regclass
--      and conname='hyrox_results_athlete_name_len';  -- 1 列
--
--   -- 空白字串要被擋（btrim 後長度 0）
--   select (length(btrim('   ')) between 1 and 40);  -- false
-- -------------------------------------------------------------

-- ------------------------------------------------------------
-- 1. 欄位（可空：舊資料沒有這個值；新提交由前端要求單人填）
-- ------------------------------------------------------------
alter table public.hyrox_results
  add column if not exists athlete_name text;

comment on column public.hyrox_results.athlete_name is
  '成績截圖上的運動員姓名（選填，1–40 字，已 trim）。與會員 display_name 不同：可能是英文名或代家人登記；空值＝未提供，榜單回退顯示帳號暱稱';

-- ------------------------------------------------------------
-- 2. 長度護欄（與 API 的 normalizeAthleteName 同口徑）
-- ------------------------------------------------------------
alter table public.hyrox_results drop constraint if exists hyrox_results_athlete_name_len;
alter table public.hyrox_results add constraint hyrox_results_athlete_name_len check (
  athlete_name is null or length(btrim(athlete_name)) between 1 and 40
);

-- ------------------------------------------------------------
-- 3. 讓 PostgREST 立刻認得新欄位
-- ------------------------------------------------------------
notify pgrst, 'reload schema';


-- =============================================================
-- 回滾（本檔不執行）
-- -- alter table public.hyrox_results drop constraint if exists hyrox_results_athlete_name_len;
-- -- alter table public.hyrox_results drop column if exists athlete_name;
-- -- notify pgrst, 'reload schema';
-- =============================================================
