-- =============================================================
-- migration-20261221-hk-race-categories-seed.sql
-- AIA HYROX Hong Kong（2027-01-07 ～ 2027-01-10）官方 Start Wave Schedule
--   → 22 個 race_categories 列（12 個固定組別，同一組別跨多日＝多列）
-- 來源：https://hyrox.com/event/hyrox-hong-kong/（2026-12-21 21:55 HKT 抓取；頁面標示 *subject to change）
-- 性質：只係資料，唔係 schema 變更（可以隨時重貼；唔會覆蓋站主已改的列）
-- 依賴：migration-20261221a-race-extras.sql（race_categories.division_code）
-- 幂等：on conflict (event_id, day, name) do nothing（靠既有 unique(event_id, day, name)）
-- 注意：fee_cents 一律 0。價錢／日期由站主在後台逐個改（後台 RaceForm → 組別 → 編輯）
-- 回滾：見檔尾
-- =============================================================

-- 只認「後台已建立、series='race'、標題完全等於下面 v_title」的那一場。
-- 站主改咗標題 → 改 v_title 再貼一次。賽事未建立 → 只出 NOTICE，唔會出錯。
do $$
declare
  v_title constant text := 'AIA HYROX Hong Kong';
  v_event uuid;
  v_rows  integer;
begin
  select e.id into v_event
    from public.events e
   where e.series = 'race'
     and btrim(e.title) = v_title
   order by e.created_at asc
   limit 1;

  if v_event is null then
    raise notice '找不到賽事「%」（series=race）：請先在後台建立賽事，再貼一次本檔。', v_title;
    return;
  end if;

  insert into public.race_categories (event_id, day, name, division_code, team_size, fee_cents, sort_order)
  select v_event, v.day, v.name, v.division_code, v.team_size, 0, v.sort_order
    from (values
      ('2027-01-07'::date, '男子單人',     'men_open',          1,  10),
      ('2027-01-07'::date, '男子雙人',     'men_double',        2,  20),
      ('2027-01-07'::date, '女子雙人',     'women_double',      2,  30),
      ('2027-01-07'::date, '女子單人',     'women_open',        1,  40),
      ('2027-01-07'::date, '混合雙人',     'mixed_double',      2,  50),
      ('2027-01-08'::date, '男子單人',     'men_open',          1,  60),
      ('2027-01-08'::date, '男子單人 Pro', 'men_open_pro',      1,  70),
      ('2027-01-08'::date, '女子單人 Pro', 'women_open_pro',    1,  80),
      ('2027-01-08'::date, '男子雙人',     'men_double',        2,  90),
      ('2027-01-08'::date, '混合雙人',     'mixed_double',      2, 100),
      ('2027-01-08'::date, '女子雙人',     'women_double',      2, 110),
      ('2027-01-08'::date, '女子單人',     'women_open',        1, 120),
      ('2027-01-09'::date, '男子單人',     'men_open',          1, 130),
      ('2027-01-09'::date, '混合雙人',     'mixed_double',      2, 140),
      ('2027-01-09'::date, '女子雙人 Pro', 'women_double_pro',  2, 150),
      ('2027-01-09'::date, '男子雙人 Pro', 'men_double_pro',    2, 160),
      ('2027-01-09'::date, '男子接力',     'men_relay',         4, 170),
      ('2027-01-09'::date, '女子接力',     'women_relay',       4, 180),
      ('2027-01-10'::date, '女子雙人',     'women_double',      2, 190),
      ('2027-01-10'::date, '女子單人',     'women_open',        1, 200),
      ('2027-01-10'::date, '男子雙人',     'men_double',        2, 210),
      ('2027-01-10'::date, '混合四人',     'mixed_relay',       4, 220)
    ) as v(day, name, division_code, team_size, sort_order)
  on conflict (event_id, day, name) do nothing;

  get diagnostics v_rows = row_count;
  raise notice '已插入 % 列（目標 22 列；少於 22 表示部分已存在）。賽事 id = %', v_rows, v_event;
end $$;

notify pgrst, 'reload schema';

-- =============================================================
-- 回滾（只留註解，唔執行）
-- -------------------------------------------------------------
-- 只刪「有 division_code、冇任何報名（race_entries）」的列 → 唔會連累已報名資料
-- （race_entries.category_id 係 on delete cascade，所以一定要先擋）
-- delete from public.race_categories c
--  using public.events e
--  where c.event_id = e.id
--    and e.series = 'race'
--    and btrim(e.title) = 'AIA HYROX Hong Kong'
--    and c.day between '2027-01-07' and '2027-01-10'
--    and c.division_code is not null
--    and not exists (select 1 from public.race_entries en where en.category_id = c.id);
-- notify pgrst, 'reload schema';
-- =============================================================
