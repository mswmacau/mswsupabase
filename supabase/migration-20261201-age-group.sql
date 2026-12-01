-- =============================================================
-- 年齡組別：hyrox_results.age_group
-- 檔名：supabase/migration-20261201-age-group.sql
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行
--
-- 背景：OCR 會從成績頁抽到年齡組別（例：35-39），但目前沒有欄位可存。
--       不做成自由文字的理由：日後要拿它分榜／篩選，`35–39`（全形）、
--       `35 - 39`（空白）、`M35-39` 混在一起就等於不能用。
--
-- 幂等：add column if not exists／drop constraint if exists → add；可重複執行。
--
-- -------------------------------------------------------------
-- 【貼之前】
--   select column_name from information_schema.columns
--    where table_schema='public' and table_name='hyrox_results'
--      and column_name='age_group';                 -- 期望 0 列
--
-- 【貼之後】
--   select column_name, data_type, is_nullable
--     from information_schema.columns
--    where table_schema='public' and table_name='hyrox_results'
--      and column_name='age_group';                 -- text / YES
--
--   select conname from pg_constraint
--    where conrelid='public.hyrox_results'::regclass
--      and conname='hyrox_results_age_group_fmt';   -- 1 列
--
--   -- 形狀真的擋得住（三個都應 ERROR）
--   -- insert 由管理員在 SQL Editor 測時記得 rollback，或改用 transaction 包起來
--   -- update public.hyrox_results set age_group='35–39' where false;  -- 全形，仍會過 CHECK 嗎？
--   --   注意：WHERE false 不會觸發 CHECK（沒有列被更新），要測請用真的一列。
--   建議用：select '35–39' ~ '^[0-9]{2}-[0-9]{2}$';   -- 期望 false
--          select '35-39' ~ '^[0-9]{2}-[0-9]{2}$';    -- 期望 true
-- -------------------------------------------------------------

-- ------------------------------------------------------------
-- 1. 欄位（可空：不是每張成績頁都有年齡組別）
-- ------------------------------------------------------------
alter table public.hyrox_results
  add column if not exists age_group text;

comment on column public.hyrox_results.age_group is
  '年齡組別（選填），格式固定 NN-NN（例：35-39）。由會員填寫或 OCR 預填後確認；管理員可補填';

-- ------------------------------------------------------------
-- 2. 形狀檢查
--    只驗「兩位數-兩位數」；不做「下限 < 上限」的跨欄比較——
--    那條在 API（src/lib/hyrox-age-group.ts）驗，DB 這層只擋明顯壞字串。
--    length <= 9 是工單要求的備援上限（regex 本身已限制成 5 個字元）。
-- ------------------------------------------------------------
alter table public.hyrox_results drop constraint if exists hyrox_results_age_group_fmt;
alter table public.hyrox_results add constraint hyrox_results_age_group_fmt check (
  age_group is null or (
    age_group ~ '^[0-9]{2}-[0-9]{2}$'
    and length(age_group) <= 9
  )
);

-- ------------------------------------------------------------
-- 3. 讓 PostgREST 立刻認得新欄位
-- ------------------------------------------------------------
notify pgrst, 'reload schema';


-- =============================================================
-- 回滾（本檔不執行）
-- -- alter table public.hyrox_results drop constraint if exists hyrox_results_age_group_fmt;
-- -- alter table public.hyrox_results drop column if exists age_group;
-- -- notify pgrst, 'reload schema';
-- =============================================================
