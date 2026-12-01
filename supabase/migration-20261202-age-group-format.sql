-- =============================================================
-- 年齡組別放寬格式：支援 U40 / 40+（ISSUE-83）
-- 檔名：supabase/migration-20261202-age-group-format.sql
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行
--
-- 背景：原本只收 `NN-NN`（35-39），但接力與部分賽事用 `U40`（40 歲以下）、
--       `40+`（40 歲以上）。舊 CHECK 讓這些成績根本存不進去。
--
-- 新格式（三選一）：
--   :::regex
--   ^([0-9]{2}-[0-9]{2}|U[0-9]{2}|[0-9]{2}\+)$
--   :::
--
-- 大小寫：API（src/lib/hyrox-age-group.ts）會把 `u40` 轉成 `U40` 再寫入，
--   所以 DB 只認大寫；直接寫 DB 的小寫會被 CHECK 擋下（預期行為）。
--
-- 幂等：drop constraint if exists → add；可重複執行。
-- 不動任何既有列（既有值都是 NN-NN，新 regex 照樣接受）。
-- =============================================================

alter table public.hyrox_results drop constraint if exists hyrox_results_age_group_fmt;
alter table public.hyrox_results add constraint hyrox_results_age_group_fmt check (
  age_group is null or (
    age_group ~ '^([0-9]{2}-[0-9]{2}|U[0-9]{2}|[0-9]{2}\+)$'
    and length(age_group) <= 9
  )
);

notify pgrst, 'reload schema';


-- =============================================================
-- 驗證
-- 貼前（期望 1 條，定義含舊 regex）
--   select pg_get_constraintdef(oid) from pg_constraint
--    where conrelid='public.hyrox_results'::regclass
--      and conname='hyrox_results_age_group_fmt';
--
-- 貼後（期望 1 條，定義含 U[0-9]{2} 與 [0-9]{2}\+）
--   同上查詢
--
-- 形狀自查（期望 t / t / t / f）
--   select '35-39' ~ '^([0-9]{2}-[0-9]{2}|U[0-9]{2}|[0-9]{2}\+)$',
--          'U40'   ~ '^([0-9]{2}-[0-9]{2}|U[0-9]{2}|[0-9]{2}\+)$',
--          '40+'   ~ '^([0-9]{2}-[0-9]{2}|U[0-9]{2}|[0-9]{2}\+)$',
--          'u40'   ~ '^([0-9]{2}-[0-9]{2}|U[0-9]{2}|[0-9]{2}\+)$';
-- =============================================================


-- =============================================================
-- 回滾（本檔不執行）
-- -- alter table public.hyrox_results drop constraint if exists hyrox_results_age_group_fmt;
-- -- alter table public.hyrox_results add constraint hyrox_results_age_group_fmt check (
-- --   age_group is null or (age_group ~ '^[0-9]{2}-[0-9]{2}$' and length(age_group) <= 9));
-- =============================================================
