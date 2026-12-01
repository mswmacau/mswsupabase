-- =============================================================
-- 完賽數據：hyrox_results.extra_metrics（名次／分段構成／配速）
-- 檔名：supabase/migration-20261202-extra-metrics.sql
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行
--
-- 背景（ISSUE-86）：官方成績頁有「總排名、年齡組排名、RUNNING／FUNCTIONAL／
--   ROXZONE 秒數、平均配速」，但目前一個都存不了，審核只能看截圖。
--
-- 為什麼用一個 jsonb 而不是 6 個欄位：
--   ① 這 6 個值同進同出（同一張成績頁），沒有單獨查詢／索引的需求
--   ② 日後官方改版（例如加 Sled 段或 penalty）只需改觸發器白名單，
--      不必再 ALTER TABLE 一次（這個專案沒有 service_role，每次 DDL 都要站主手動貼）
--   ③ 榜單與 CSV 都不需要對 individual key 做 SQL 聚合
--
-- 幂等：add column if not exists／drop constraint if exists → add／
--       create or replace function／drop trigger if exists → create
--
-- -------------------------------------------------------------
-- 【貼之前】
--   select column_name from information_schema.columns
--    where table_schema='public' and table_name='hyrox_results'
--      and column_name='extra_metrics';          -- 期望 0 列
--
-- 【貼之後】
--   select column_name, data_type from information_schema.columns
--    where table_schema='public' and table_name='hyrox_results'
--      and column_name='extra_metrics';          -- jsonb / YES
--
--   select tgname from pg_trigger
--    where tgrelid='public.hyrox_results'::regclass
--      and tgname='hyrox_results_extra_metrics_guard';   -- 1 列
--
--   -- 形狀自查（前者 true、後者 false）
--   select '{"ov_rank":94}'::jsonb ? 'ov_rank';
--   select '{"ov_rank":94}'::jsonb ? 'unknown_key';
-- -------------------------------------------------------------

-- ------------------------------------------------------------
-- 1. 欄位
-- ------------------------------------------------------------
alter table public.hyrox_results
  add column if not exists extra_metrics jsonb;

comment on column public.hyrox_results.extra_metrics is
  '完賽數據（可空）：{ov_rank, ag_rank, running_seconds, functional_seconds, roxzone_seconds, avg_pace_seconds_per_km}；全部可選，缺的 key 不要放';

-- ------------------------------------------------------------
-- 2. 形狀檢查（值域交由觸發器；CHECK 不能含 jsonb_each）
-- ------------------------------------------------------------
alter table public.hyrox_results drop constraint if exists hyrox_results_extra_metrics_shape;
alter table public.hyrox_results add constraint hyrox_results_extra_metrics_shape check (
  extra_metrics is null or jsonb_typeof(extra_metrics) = 'object'
);

-- ------------------------------------------------------------
-- 3. 觸發器：只收 6 個 key、值為正整數
--    rank ≥ 1（排名不會是 0）；秒數／配速 ≥ 1
--    {} 正規化成 NULL（空物件與「沒填」在資料層要是同一件事）
-- ------------------------------------------------------------
create or replace function public.hyrox_results_extra_metrics_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  k text;
  v jsonb;
  allowed text[] := array[
    'ov_rank',
    'ag_rank',
    'running_seconds',
    'functional_seconds',
    'roxzone_seconds',
    'avg_pace_seconds_per_km'
  ];
begin
  if new.extra_metrics is null then
    return new;
  end if;

  if jsonb_typeof(new.extra_metrics) <> 'object' then
    raise exception 'extra_metrics 必須是物件';
  end if;

  if new.extra_metrics = '{}'::jsonb then
    new.extra_metrics := null;
    return new;
  end if;

  for k, v in select key, value from jsonb_each(new.extra_metrics) loop
    if not (k = any(allowed)) then
      raise exception '不支援的完賽數據欄位：%', k;
    end if;
    if jsonb_typeof(v) <> 'number' then
      raise exception '完賽數據 % 必須是整數', k;
    end if;
    -- 只接受純整數字面（擋 94.5、-3、1e3）
    if (v #>> '{}') !~ '^[0-9]{1,6}$' then
      raise exception '完賽數據 % 必須是正整數', k;
    end if;
    if (v #>> '{}')::int < 1 then
      raise exception '完賽數據 % 必須大於 0（沒有值就不要放這個 key）', k;
    end if;
  end loop;

  return new;
end $$;

drop trigger if exists hyrox_results_extra_metrics_guard on public.hyrox_results;
create trigger hyrox_results_extra_metrics_guard
  before insert or update of extra_metrics on public.hyrox_results
  for each row execute function public.hyrox_results_extra_metrics_guard();

revoke all on function public.hyrox_results_extra_metrics_guard() from public, anon, authenticated;

notify pgrst, 'reload schema';


-- =============================================================
-- 回滾（本檔不執行）
-- -- drop trigger if exists hyrox_results_extra_metrics_guard on public.hyrox_results;
-- -- drop function if exists public.hyrox_results_extra_metrics_guard();
-- -- alter table public.hyrox_results drop constraint if exists hyrox_results_extra_metrics_shape;
-- -- alter table public.hyrox_results drop column if exists extra_metrics;
-- -- notify pgrst, 'reload schema';
-- =============================================================
