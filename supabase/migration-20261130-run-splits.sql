-- 2026-11-30：8 段跑步 + 平均跑段（OCR 預填需要）
-- 站主需求：splits 頁要抽 Avg Run 與 Run 1–8；「8 個 Run 之中最快的一個」由程式即時計算，不另存。
-- 幂等：全部 if not exists / drop constraint if exists → add。

-- 1) 欄位
alter table public.hyrox_results
  add column if not exists avg_run_seconds integer;

alter table public.hyrox_results
  add column if not exists run_splits jsonb;

comment on column public.hyrox_results.avg_run_seconds is
  'splits 頁的 Avg Run（每段跑步平均秒數，例如 04:15 → 255）';
comment on column public.hyrox_results.run_splits is
  'splits 頁的 8 段跑步秒數：{"run1":193,...,"run8":353}；不填則為 NULL';

-- 2) 形狀檢查（值域交由觸發器，CHECK 不能含子查詢）
alter table public.hyrox_results
  drop constraint if exists hyrox_results_run_splits_shape;
alter table public.hyrox_results
  add constraint hyrox_results_run_splits_shape check (
    run_splits is null or jsonb_typeof(run_splits) = 'object'
  );

alter table public.hyrox_results
  drop constraint if exists hyrox_results_avg_run_range;
alter table public.hyrox_results
  add constraint hyrox_results_avg_run_range check (
    avg_run_seconds is null or (avg_run_seconds between 30 and 3600)
  );

-- 3) 觸發器：只接受 run1..run8、整數 30–3600、合計 < finish_seconds
create or replace function public.hyrox_results_run_splits_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  k text;
  v jsonb;
  total integer := 0;
  n integer := 0;
  allowed text[] := array['run1','run2','run3','run4','run5','run6','run7','run8'];
begin
  if new.run_splits is null then
    return new;
  end if;

  if jsonb_typeof(new.run_splits) <> 'object' then
    raise exception 'run_splits 必須是物件（run1…run8）';
  end if;

  -- {} 一律正規化成 NULL：空物件與「沒填」在資料層要是同一件事，
  -- 否則前端判斷「有沒有填」時會多一種形狀要處理。
  if new.run_splits = '{}'::jsonb then
    new.run_splits := null;
    return new;
  end if;

  for k, v in select key, value from jsonb_each(new.run_splits) loop
    if not (k = any(allowed)) then
      raise exception '不支援的跑步段別：%', k;
    end if;
    if jsonb_typeof(v) <> 'number' then
      raise exception '跑步段 % 必須是秒數（整數）', k;
    end if;
    if (v #>> '{}') !~ '^[0-9]{1,4}$' then
      raise exception '跑步段 % 必須是整數秒', k;
    end if;
    if (v #>> '{}')::int < 30 or (v #>> '{}')::int > 3600 then
      raise exception '跑步段 % 超出合理範圍（30–3600 秒）', k;
    end if;
    total := total + (v #>> '{}')::int;
    n := n + 1;
  end loop;

  if n > 0 and new.finish_seconds is not null and total >= new.finish_seconds then
    raise exception '8 段跑步合計不可大於或等於完賽時間';
  end if;

  return new;
end $$;

drop trigger if exists hyrox_results_run_splits_guard on public.hyrox_results;
create trigger hyrox_results_run_splits_guard
  before insert or update of run_splits, finish_seconds on public.hyrox_results
  for each row execute function public.hyrox_results_run_splits_guard();

-- 觸發器函式不對外開放直接呼叫（與 hyrox_results_station_splits_guard 同一個做法）
revoke all on function public.hyrox_results_run_splits_guard() from public, anon, authenticated;

-- 4) 不動任何既有檢視（8 段跑步與站榜無關，公開榜不需要它）
notify pgrst, 'reload schema';

-- 貼後驗證：
-- select column_name, data_type from information_schema.columns
--  where table_schema='public' and table_name='hyrox_results'
--    and column_name in ('avg_run_seconds','run_splits');
-- 應回 2 列。
