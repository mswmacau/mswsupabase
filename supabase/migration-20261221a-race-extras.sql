-- =============================================================
-- migration-20261221a-race-extras.sql  【v2，2026-12-21 21:55】
-- 賽事模組擴充（Phase 0）：官方來源欄、攝影師需求、攝影師服務說明、組別固定代碼
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上
-- v2 相對 v1（§9.5 版）的差異：
--   ＋ events.photographer_note（攝影師服務說明）
--   ＋ race_categories division_code 的 partial unique（建議）
--   － 移除「race_categories.day 改 nullable」「拆 unique(event_id, day, name)」「3 條 partial unique index」
--     （官方賽程已到手；同一組別跨多日要保留原本的 (event_id, day, name) 唯一鍵）
-- 幂等：add column if not exists／drop … if exists／create … if not exists／create or replace
-- 依賴：schema-r6.sql、migration-races.sql、migration-20261219-storage-retention.sql、
--       migration-hyrox-results.sql（hyrox_divisions）、migration-20261201-divisions-4.sql
-- 不改任何既有資料列；放寬／新增欄位一律 nullable 或有預設值
-- 回滾：見檔尾註解
-- =============================================================

-- §0 前置檢查（fail-fast）
do $$
begin
  if to_regclass('public.events') is null then
    raise exception '找不到 public.events：請先執行 supabase/schema-r6.sql';
  end if;
  if to_regclass('public.race_registrations') is null
     or to_regclass('public.race_categories') is null
     or to_regclass('public.race_entries') is null then
    raise exception '找不到賽事表：請先執行 supabase/migration-races.sql';
  end if;
  if to_regclass('public.hyrox_divisions') is null then
    raise exception '找不到 public.hyrox_divisions：請先執行 supabase/migration-hyrox-results.sql';
  end if;
  if to_regprocedure('public.race_event_is_public(uuid)') is null
     or to_regprocedure('public.race_event_accepting(uuid)') is null then
    raise exception '缺少賽事閘門函式：請先執行 supabase/migration-races.sql';
  end if;
  if to_regprocedure('public.touch_updated_at()') is null then
    raise exception '缺少 public.touch_updated_at()：請先執行 supabase/schema-r6.sql';
  end if;
  -- 2026-12-21 v2：舊唯一鍵必須仍在（香港站 22 列靠它做 on conflict）
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.race_categories'::regclass
       and conname = 'race_categories_event_day_name_key'
  ) then
    raise exception 'race_categories_event_day_name_key 唔存在（unique(event_id, day, name)）；本檔唔可以繼續，請先查線上 schema';
  end if;
end $$;

-- -------------------------------------------------------------
-- §1 events：官方來源欄 ＋ 攝影師服務說明（純新增，全部 nullable）
-- -------------------------------------------------------------
alter table public.events
  add column if not exists source_url        text,
  add column if not exists source_name       text,
  add column if not exists photographer_note text;

comment on column public.events.source_url is
  '官方賽事資料來源連結（https，≤500）；前台以「資料來源：{source_name}」標註';
comment on column public.events.source_name is
  '來源名稱（≤40，例：HYROX 官方網站／HYROX 中國）';
comment on column public.events.photographer_note is
  '攝影師服務說明（後台可編輯，≤1000 字）；有值才在賽事頁與報名表第 3 步顯示，NULL＝唔顯示';

alter table public.events drop constraint if exists events_race_source_url_fmt;
alter table public.events add constraint events_race_source_url_fmt
  check (source_url is null or (length(source_url) <= 500 and source_url ~* '^https://'));

alter table public.events drop constraint if exists events_race_source_name_len;
alter table public.events add constraint events_race_source_name_len
  check (source_name is null or length(btrim(source_name)) between 1 and 40);

alter table public.events drop constraint if exists events_race_photographer_note_len;
alter table public.events add constraint events_race_photographer_note_len
  check (photographer_note is null or length(photographer_note) <= 1000);

-- -------------------------------------------------------------
-- §2 race_registrations：攝影師需求（會員可改，截止前）
--    ※ race_registrations_guard 唔使改（needs_photographer 屬會員可寫欄位；由 API 白名單控制）
-- -------------------------------------------------------------
alter table public.race_registrations
  add column if not exists needs_photographer boolean not null default false;

comment on column public.race_registrations.needs_photographer is
  '是否需要攝影師跟拍（只統計，不影響費用；cancelled 不計入彙總）';

-- -------------------------------------------------------------
-- §3 race_categories：組別固定（來源＝完賽榜 hyrox_divisions）
--    ※ day 維持 date NOT NULL、unique(event_id, day, name) 維持原樣
--      （香港站同一個組別跨多日＝多列；例：男子單人 1/7、1/8、1/9 各一列）
-- -------------------------------------------------------------
alter table public.race_categories
  add column if not exists division_code text;

comment on column public.race_categories.division_code is
  '完賽榜組別代碼（hyrox_divisions.code）；NULL＝自訂名稱（相容廣州場既有 11 筆英文名）';

alter table public.race_categories drop constraint if exists race_categories_division_code_fkey;
alter table public.race_categories add constraint race_categories_division_code_fkey
  foreign key (division_code) references public.hyrox_divisions(code)
  on update cascade on delete restrict;

-- 同一場、同一日、同一個完賽榜組別唔可以重複（唔限制「同一組別跨日多列」）
create unique index if not exists race_categories_event_day_division_uniq
  on public.race_categories (event_id, day, division_code)
  where division_code is not null;

-- -------------------------------------------------------------
-- §4 race_summary：尾加 photographer_people
--    ※ create or replace view 只可以「尾加」欄位（前 6 欄與 migration-races.sql 完全一致）
-- -------------------------------------------------------------
create or replace view public.race_summary as
select
  e.id                                                   as event_id,
  coalesce(r.registrations, 0)::int                       as registrations,
  coalesce(t.entries, 0)::int                             as entries,
  coalesce(r.bus_seats, 0)::int                           as bus_seats,
  coalesce(r.lodging_people, 0)::int                      as lodging_people,
  coalesce(r.lodging_nights, 0)::int                      as lodging_nights,
  coalesce(r.photographer_people, 0)::int                 as photographer_people
from public.events e
left join (
  select
    rr.event_id,
    count(*)                                                          as registrations,
    sum(case when rr.needs_bus then rr.bus_seats else 0 end)          as bus_seats,
    sum(case when rr.needs_lodging then rr.lodging_people else 0 end) as lodging_people,
    sum(case when rr.needs_lodging then rr.lodging_nights else 0 end) as lodging_nights,
    count(*) filter (where rr.needs_photographer)                     as photographer_people
  from public.race_registrations rr
  where rr.status <> 'cancelled'
  group by rr.event_id
) r on r.event_id = e.id
left join (
  select rr.event_id, count(*) as entries
  from public.race_entries en
  join public.race_registrations rr on rr.id = en.registration_id
  where rr.status <> 'cancelled'
  group by rr.event_id
) t on t.event_id = e.id
where e.series = 'race';

comment on view public.race_summary is
  '賽事彙總（只出數字）：人數、人次、巴士座位、住宿人數、住宿晚數、需要攝影師人數';

alter view public.race_summary set (security_invoker = false, security_barrier = true);
revoke all on public.race_summary from anon, authenticated;
grant select on public.race_summary to anon, authenticated;

-- -------------------------------------------------------------
-- §5 PostgREST 重載 schema
-- -------------------------------------------------------------
notify pgrst, 'reload schema';

-- =============================================================
-- 回滾（只留註解，唔執行）
-- -------------------------------------------------------------
-- notify pgrst, 'reload schema';
-- -- §4：race_summary 還原 6 欄版本（見 migration-races.sql §4.1，逐字貼回）
-- -- §3：drop index if exists race_categories_event_day_division_uniq;
-- --     alter table public.race_categories drop constraint if exists race_categories_division_code_fkey;
-- --     alter table public.race_categories drop column if exists division_code;
-- -- §2：alter table public.race_registrations drop column if exists needs_photographer;
-- -- §1：alter table public.events drop constraint if exists events_race_photographer_note_len;
-- --     alter table public.events drop column if exists photographer_note;
-- --     alter table public.events drop constraint if exists events_race_source_name_len;
-- --     alter table public.events drop constraint if exists events_race_source_url_fmt;
-- --     alter table public.events drop column if exists source_name;
-- --     alter table public.events drop column if exists source_url;
-- 注意：day 由頭到尾都係 NOT NULL，回滾唔需要處理「day is null 的資料列」
-- =============================================================
