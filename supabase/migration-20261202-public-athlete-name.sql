-- ============================================================
-- 20261202 完賽榜顯示「運動員姓名」與「年齡組別」
--
-- 背景：ISSUE-85 要求公開榜顯示真實運動員姓名，但公開檢視
--       hyrox_results_public 之前沒有 athlete_name，榜單只能顯示
--       會員帳號的 display_name（代人提交時會顯示提交者，不是運動員）。
--       ISSUE-88 一併把 age_group 放進公開資料（榜單可顯示組別）。
--
-- 做法：create or replace view，**只在最後追加兩欄**（Postgres 允許
--       追加欄位、不允許在中間插入或改順序）。
-- 安全：仍然只出 approved、p.is_test = false、只出白名單欄位；
--       不含 user_id／電話／email／截圖路徑。
-- ============================================================

create or replace view public.hyrox_results_public as
select
  r.id,
  d.code         as division_code,
  d.label        as division_label,
  d.team_size,
  r.race_name,
  r.race_date,
  r.finish_seconds,
  r.team_name,
  r.teammates,
  p.display_name,
  substr(md5(p.id::text), 1, 8) as public_code,
  r.station_splits,
  r.athlete_name,
  r.age_group
from public.hyrox_results r
join public.profiles p        on p.id = r.user_id
join public.hyrox_divisions d on d.code = r.division_code
where r.status = 'approved'
  and p.is_test = false
  and d.is_active = true;

comment on view public.hyrox_results_public is
  'HYROX 完賽排行榜公開榜：只出必要欄位，不含 user_id／電話／email／截圖路徑；只出 approved 且排除測試帳號（20261202 追加 athlete_name、age_group）';

-- create or replace 會保留既有 grant 與 reloption；保險起見再下一次（可重跑）
do $$
begin
  begin
    execute 'alter view public.hyrox_results_public set (security_invoker = false, security_barrier = true)';
  exception when others then
    raise notice '略過 reloption 設定：%', sqlerrm;
  end;
end $$;

-- ------------------------------------------------------------
-- 驗證
-- ① 欄位已追加（期望看到 athlete_name、age_group）
--    select column_name from information_schema.columns
--     where table_schema='public' and table_name='hyrox_results_public'
--     order by ordinal_position;
--
-- ② 資料可讀（期望不報錯）
--    select public_code, athlete_name, age_group, division_label
--      from public.hyrox_results_public limit 5;
--
-- ③ 列數不應改變（貼前貼後應相同）
--    select count(*) from public.hyrox_results_public;
-- ------------------------------------------------------------

-- ============================================================
-- 站榜（hyrox_station_leaderboard）同樣追加 athlete_name
-- 它 select 自 hyrox_results_public，所以必須在①之後執行。
-- 只在最後追加一欄，不改排名邏輯。
-- ============================================================
create or replace view public.hyrox_station_leaderboard
with (security_invoker = true)
as
select
  v.id                          as result_id,
  e.key                         as station_code,
  s.label                       as station_label,
  s.ord                         as station_order,
  v.division_code,
  v.division_label,
  v.race_name,
  v.race_date,
  (e.value #>> '{}')::int       as seconds,
  dense_rank() over (
    partition by e.key, v.division_code
    order by (e.value #>> '{}')::int
  )                             as rank,
  v.display_name,
  v.public_code,
  v.athlete_name
from public.hyrox_results_public v
cross join lateral jsonb_each(v.station_splits) as e
join (
  values
    ('skierg',            'SkiErg',             1),
    ('sled_push',         'Sled Push',          2),
    ('sled_pull',         'Sled Pull',          3),
    ('burpee_broad_jump', 'Burpee Broad Jumps', 4),
    ('rowing',            'Rowing',             5),
    ('farmers_carry',     'Farmers Carry',      6),
    ('sandbag_lunge',     'Sandbag Lunges',     7),
    ('wall_ball',         'Wall Balls',         8)
) as s(code, label, ord) on s.code = e.key
where v.station_splits is not null
  and jsonb_typeof(v.station_splits) = 'object'
  and jsonb_typeof(e.value) = 'number'
  and (e.value #>> '{}') ~ '^[0-9]{1,5}$';

comment on view public.hyrox_station_leaderboard is
  'HYROX 站榜：8 站分段攤平後的排名（dense_rank 分區 station_code + division_code）。security_invoker=true，權限沿用 hyrox_results_public（20261202 追加 athlete_name）';

revoke all on public.hyrox_station_leaderboard from anon, authenticated;
grant select on public.hyrox_station_leaderboard to anon, authenticated;

notify pgrst, 'reload schema';
