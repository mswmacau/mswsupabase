-- =============================================================
-- MSW 2026-12-03 第三方稽核修復資料庫腳本（冪等，可重複執行）
-- 檔名：supabase/migration-20261203-audit-fixes.sql
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行
--
-- 包含三項資料庫層補強：
--   1. B-09：收緊 event_registrations 刪除 RLS，禁止會員自刪
--            已確認付款（payment_status = 'confirmed'）的報名列
--   2. B-10：重建 hyrox_results 判重唯一索引，加上 WHERE status <> 'rejected'，
--            讓被駁回的成績能更正後重新提交
--   3. B-18：更新 hyrox_results_guard() 觸發器，讓雙人／接力組的
--            team_name 改為選填（仍維持單人不可填 team_name／teammates，
--            以及隊伍組 teammates 人數與格式校驗）
-- =============================================================

-- -------------------------------------------------------------
-- 1. B-09：收緊 event_registrations 刪除 RLS
-- -------------------------------------------------------------
drop policy if exists "event_reg_delete_own_or_admin" on public.event_registrations;
create policy "event_reg_delete_own_or_admin" on public.event_registrations
  for delete using (
    public.is_admin()
    or (auth.uid() = user_id and coalesce(payment_status, '') <> 'confirmed')
  );

-- -------------------------------------------------------------
-- 2. B-10：hyrox_results 部分唯一索引（排除 rejected）
-- -------------------------------------------------------------
alter table public.hyrox_results
  drop constraint if exists hyrox_results_user_division_date_key;

drop index if exists public.hyrox_results_user_division_date_race_key;

create unique index if not exists hyrox_results_user_division_date_race_key
  on public.hyrox_results (
    user_id,
    division_code,
    race_date,
    coalesce(race_id::text, lower(btrim(race_name)))
  )
  where status <> 'rejected';

-- -------------------------------------------------------------
-- 3. B-18：hyrox_results_guard() 隊伍組 team_name 改為選填
-- -------------------------------------------------------------
create or replace function public.hyrox_results_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_size integer;
begin
  select d.team_size into v_size
    from public.hyrox_divisions d
   where d.code = new.division_code;

  if v_size is null then
    raise exception '找不到這個比賽類別。' using errcode = 'P0001';
  end if;

  if v_size = 1 then
    if new.team_name is not null then
      raise exception '單人類別不可以填隊伍名稱。' using errcode = 'P0001';
    end if;
    if new.teammates is distinct from '[]'::jsonb then
      raise exception '單人類別不可以填隊友。' using errcode = 'P0001';
    end if;
  else
    -- B-18（2026-12-03 站主拍板）：隊伍名稱改為選填；若有填則不允許純空白
    if new.team_name is not null and btrim(new.team_name) = '' then
      new.team_name := null;
    end if;

    if jsonb_array_length(new.teammates) <> v_size - 1 then
      raise exception '隊友人數與所選類別不符，請檢查。' using errcode = 'P0001';
    end if;

    if exists (
      select 1
        from jsonb_array_elements(new.teammates) el
       where jsonb_typeof(el) <> 'string'
          or btrim(el #>> '{}') = ''
          or char_length(el #>> '{}') > 40
    ) then
      raise exception '隊友姓名格式錯誤。' using errcode = 'P0001';
    end if;
  end if;

  return new;
end $$;

revoke all on function public.hyrox_results_guard() from public, anon, authenticated;

notify pgrst, 'reload schema';

-- =============================================================
-- 驗證查詢（貼完後可執行確認）：
-- 1) select policyname, qual from pg_policies
--     where tablename = 'event_registrations' and policyname = 'event_reg_delete_own_or_admin';
-- 2) select indexname, indexdef from pg_indexes
--     where tablename = 'hyrox_results' and indexname = 'hyrox_results_user_division_date_race_key';
--    -- indexdef 應包含 WHERE (status <> 'rejected'::text)
-- 3) select pg_get_functiondef('public.hyrox_results_guard()'::regprocedure);
-- =============================================================
