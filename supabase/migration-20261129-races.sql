-- =============================================================
-- 賽事主檔（hyrox_races）＋ 完賽成績掛 race_id
-- 檔名：supabase/migration-20261129-races.sql
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行（一次跑完）
-- 設計依據：docs/plan-20261127/HYROX資料模型與API方案.md §9
--
-- 幂等：create table if not exists／add column if not exists／drop constraint if exists → add
--       ／create or replace function／drop trigger if exists／on conflict do nothing
--       本檔從頭到尾可重複執行；第二次跑不會報錯，也不會改動既有資料
--       （backfill 只補 race_id is null 的列，已關聯的不會被覆寫）。
--
-- -------------------------------------------------------------
-- 【貼之前先檢查這三句】
--
--   -- ① 前置表在不在（兩個都應回非 null）
--   select to_regclass('public.hyrox_results') as results,
--          to_regclass('public.profiles')      as profiles;
--
--   -- ② 本檔還沒跑過（應回 0）
--   select count(*) from information_schema.tables
--    where table_schema='public' and table_name='hyrox_races';
--
--   -- ③ 目前有幾種「賽事名＋日期」組合（＝backfill 會建幾筆賽事，先有個底）
--   select count(distinct (btrim(race_name), race_date))
--     from public.hyrox_results;
-- -------------------------------------------------------------
--
-- 【貼完之後驗證】
--
--   -- ① 表與欄位都在
--   select to_regclass('public.hyrox_races');                    -- 期望 hyrox_races
--   select column_name, data_type, is_nullable
--     from information_schema.columns
--    where table_schema='public' and table_name='hyrox_results'
--      and column_name='race_id';                                -- 期望 uuid / YES
--
--   -- ② 約束（unique(name, held_on)、FK on delete set null）
--   select conname, contype from pg_constraint
--    where conrelid in ('public.hyrox_races'::regclass,
--                       'public.hyrox_results'::regclass)
--      and (conname like 'hyrox_races_%' or conname = 'hyrox_results_race_id_fkey')
--    order by conname;
--
--   -- ③ 政策（2 條）與觸發器（1 支）
--   select policyname, cmd, roles from pg_policies
--    where schemaname='public' and tablename='hyrox_races' order by policyname;
--   select tgname from pg_trigger
--    where tgrelid='public.hyrox_races'::regclass and not tgisinternal;
--
--   -- ④ 匿名可讀、只看到 active（用 anon key 直打 PostgREST）
--   curl -s "$NEXT_PUBLIC_SUPABASE_URL/rest/v1/hyrox_races?select=id,name,held_on" \
--        -H "apikey: $NEXT_PUBLIC_SUPABASE_ANON_KEY"                # 期望 200
--
--   -- ⑤ 匿名不可寫（期望 401/403）
--   curl -s -o /dev/null -w '%{http_code}\n' -X POST \
--        "$NEXT_PUBLIC_SUPABASE_URL/rest/v1/hyrox_races" \
--        -H "apikey: $NEXT_PUBLIC_SUPABASE_ANON_KEY" \
--        -H "content-type: application/json" \
--        -d '{"name":"測試","held_on":"2026-01-01"}'
--
--   -- ⑥ 回填結果：race_id 非空的比例（多日賽 Day2 會留 null，屬預期）
--   select count(*) filter (where race_id is not null) as linked,
--          count(*)                                  as total
--     from public.hyrox_results;
-- -------------------------------------------------------------
--
-- 【設計取捨 1：為什麼另建 hyrox_races，不重用 events】
--   events 是「本站主辦的活動」（有報名、付款、名額、QR）。完賽榜上的賽事是
--   HYROX 官方在各地辦的比賽，會員只是拿官方成績來登記，兩者語意不同。
--   重用 events 要放寬它的讀取政策給 anon（現在只放 published/archived），
--   等於為了一個下拉改動整站活動的可見性。
--
-- 【設計取捨 2：race_id 永遠可空】
--   舊資料與匯入資料可能對不上（多日賽 Day2 的成績、官方改過名的賽事），
--   收緊成 NOT NULL 等於逼人工補齊才能跑 migration。顯示一律以
--   hyrox_results.race_name 這個「快照」為準，race_id 只作分組／統計。
--   新提交由 API 要求必填（見 /api/hyrox/results）。
--
-- 【設計取捨 3：updated_at 用本檔自建的 set_updated_at()】
--   專案已有 public.touch_updated_at()（schema-r6.sql:48），但它被
--   events／race_registrations 等多張表共用。用 create or replace 覆寫
--   一個共用函式，等於在別人的功能上加風險；本檔改用同義的新函式，
--   不碰既有物件。（若專案日後統一，把 trigger 改指 touch_updated_at 即可。）
-- =============================================================


-- ------------------------------------------------------------
-- §0  前置檢查：hyrox_results 必須存在（race_id 要掛在它上面）
-- ------------------------------------------------------------
do $$
begin
  if to_regclass('public.hyrox_results') is null then
    raise exception '找不到 public.hyrox_results，請先執行 supabase/migration-hyrox-results.sql';
  end if;
  if to_regclass('public.profiles') is null then
    raise exception '找不到 public.profiles，請先執行 supabase/schema.sql';
  end if;
end $$;


-- ------------------------------------------------------------
-- §1  賽事主檔
-- ------------------------------------------------------------
create table if not exists public.hyrox_races (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  city       text,
  held_on    date not null,
  held_until date,
  season     text,
  status     text not null default 'active',
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.hyrox_races is
  'HYROX 官方賽事主檔（完賽表單的賽事下拉來源）。與 events 無關：官方賽事沒有本站報名／付款／名額';
comment on column public.hyrox_races.name is
  '賽事名稱（1–80 字）。與 held_on 組成唯一鍵，同名不同年可以並存';
comment on column public.hyrox_races.city is
  '城市（澳門／香港／廣州…），選填，1–40 字；舊資料回填時留空';
comment on column public.hyrox_races.held_on is
  '賽事首日。下拉的預設日期；實際比賽日以 hyrox_results.race_date 為準（多日賽）';
comment on column public.hyrox_races.held_until is
  '多日賽的末日，選填；單日賽留空。必須 >= held_on';
comment on column public.hyrox_races.season is
  '賽季標籤，選填，4–20 字（2026／2026-27）';
comment on column public.hyrox_races.status is
  'active＝出現在下拉；archived＝封存（下拉看不到，既有成績不受影響）。本表不提供刪除';

-- 護欄（先 drop 再 add，與 /api/admin/hyrox/races 的驗證同口徑）
alter table public.hyrox_races drop constraint if exists hyrox_races_name_len;
alter table public.hyrox_races add constraint hyrox_races_name_len
  check (length(btrim(name)) between 1 and 80);

alter table public.hyrox_races drop constraint if exists hyrox_races_city_len;
alter table public.hyrox_races add constraint hyrox_races_city_len
  check (city is null or length(btrim(city)) between 1 and 40);

alter table public.hyrox_races drop constraint if exists hyrox_races_season_len;
alter table public.hyrox_races add constraint hyrox_races_season_len
  check (season is null or length(btrim(season)) between 4 and 20);

alter table public.hyrox_races drop constraint if exists hyrox_races_status_enum;
alter table public.hyrox_races add constraint hyrox_races_status_enum
  check (status in ('active','archived'));

alter table public.hyrox_races drop constraint if exists hyrox_races_date_order;
alter table public.hyrox_races add constraint hyrox_races_date_order
  check (held_until is null or held_until >= held_on);

alter table public.hyrox_races drop constraint if exists hyrox_races_name_held_on_key;
alter table public.hyrox_races add constraint hyrox_races_name_held_on_key
  unique (name, held_on);

-- 下拉查詢：只取 active、依日期新到舊
create index if not exists idx_hyrox_races_dropdown
  on public.hyrox_races (status, held_on desc, name);


-- ------------------------------------------------------------
-- §2  updated_at 自動維護
-- ------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

comment on function public.set_updated_at() is
  '把 updated_at 設成 now()。與 public.touch_updated_at() 同義；本檔刻意不覆寫那個共用函式。';

drop trigger if exists hyrox_races_set_updated_at on public.hyrox_races;
create trigger hyrox_races_set_updated_at
  before update on public.hyrox_races
  for each row execute function public.set_updated_at();


-- ------------------------------------------------------------
-- §3  hyrox_results.race_id（永遠可空）
-- ------------------------------------------------------------
alter table public.hyrox_results
  add column if not exists race_id uuid;

comment on column public.hyrox_results.race_id is
  '賽事主檔參照（可空）。NULL＝舊資料或匯入資料對不上；顯示一律以 race_name 快照為準';

-- FK 另外加（幂等；add column 時不帶 references，重跑才不會撞名）
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'hyrox_results_race_id_fkey'
       and conrelid = 'public.hyrox_results'::regclass
  ) then
    alter table public.hyrox_results
      add constraint hyrox_results_race_id_fkey
      foreign key (race_id) references public.hyrox_races(id) on delete set null;
  end if;
end $$;

create index if not exists idx_hyrox_results_race
  on public.hyrox_results (race_id);


-- ------------------------------------------------------------
-- §4  回填（幂等：只碰 race_id is null 的列）
--     口徑：同一「賽事名 + 比賽日」視為同一場賽事
-- ------------------------------------------------------------
insert into public.hyrox_races (name, held_on, status)
select distinct btrim(r.race_name), r.race_date, 'active'
  from public.hyrox_results r
 where r.race_id is null
   and btrim(r.race_name) <> ''
   and length(btrim(r.race_name)) between 1 and 80
on conflict (name, held_on) do nothing;

update public.hyrox_results r
   set race_id = c.id
  from public.hyrox_races c
 where r.race_id is null
   and btrim(r.race_name) = c.name
   and r.race_date       = c.held_on;


-- ------------------------------------------------------------
-- §5  RLS：匿名只讀 active；寫入只給管理員
--
--      寫入政策沿用本專案既有口徑 public.is_admin()（與 hyrox_results、
--      home_slides 一致）。模組級（events=full）的收緊見 migration-admin-levels-rls.sql
--      的既有討論；本檔不擴大改動面。
-- ------------------------------------------------------------
alter table public.hyrox_races enable row level security;

revoke all on public.hyrox_races from anon;
grant select on public.hyrox_races to anon, authenticated;
grant insert, update, delete on public.hyrox_races to authenticated;

drop policy if exists "hyrox_races_select_active" on public.hyrox_races;
create policy "hyrox_races_select_active" on public.hyrox_races
  for select to anon, authenticated
  using (status = 'active' or public.is_admin());

drop policy if exists "hyrox_races_admin_write" on public.hyrox_races;
create policy "hyrox_races_admin_write" on public.hyrox_races
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());


-- ------------------------------------------------------------
-- §6  讓 PostgREST 立刻看到新表／新欄（本專案踩過 PGRST202/205 的坑）
-- ------------------------------------------------------------
notify pgrst, 'reload schema';


-- =============================================================
-- §7  執行後快速自我檢查（可選；結果應全為預期值）
-- =============================================================
-- select count(*) as races from public.hyrox_races;                       -- > 0（若有舊成績）
-- select count(*) filter (where race_id is null) as unlinked
--   from public.hyrox_results;                                            -- Day2／名稱異常者
-- select name, held_on, status from public.hyrox_races
--  order by held_on desc limit 10;


-- =============================================================
-- §8  回滾段（本檔不執行；要回滾時把註解解開、逐段跑）
--
--     ⚠️ 回滾會刪掉賽事主檔。hyrox_results 的 race_id 因 on delete set null
--        會變成 null，成績本身不會消失。
--
-- -- drop policy if exists "hyrox_races_admin_write" on public.hyrox_races;
-- -- drop policy if exists "hyrox_races_select_active" on public.hyrox_races;
-- -- drop trigger if exists hyrox_races_set_updated_at on public.hyrox_races;
-- -- alter table public.hyrox_results drop constraint if exists hyrox_results_race_id_fkey;
-- -- alter table public.hyrox_results drop column if exists race_id;
-- -- drop index if exists idx_hyrox_results_race;
-- -- drop function if exists public.set_updated_at();
-- -- drop table if exists public.hyrox_races;
-- -- notify pgrst, 'reload schema';
-- =============================================================
