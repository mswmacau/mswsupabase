-- =============================================================
-- migration-20270102-active-status-rls.sql
--
-- 安全加固（P1）：停權／停用（profiles.status <> 'active'）的管理員帳號
-- 即使持有尚未過期的 JWT，在資料庫層亦不得通過 is_admin()、
-- is_super_admin() 或 admin_module_access() 存取任何後台資料或 RPC。
--
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行
-- 冪等：CREATE OR REPLACE FUNCTION，可重複執行，結果一致
-- 依賴：supabase/schema.sql、supabase/migration-admin-members-v2.sql（profiles.status）、
--       supabase/migration-admin-levels.sql（profiles.admin_level）、
--       supabase/migration-20261211-error-logs.sql（errors 模組對照）
-- =============================================================

-- §0 前置檢查（fail-fast）
do $$
begin
  if to_regclass('public.profiles') is null then
    raise exception '找不到 public.profiles：請先執行 supabase/schema.sql';
  end if;

  if not exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'profiles'
       and column_name = 'status'
  ) then
    raise exception '找不到 public.profiles.status：請先執行 supabase/migration-admin-members-v2.sql';
  end if;

  if not exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'profiles'
       and column_name = 'admin_level'
  ) then
    raise exception '找不到 public.profiles.admin_level：請先執行 supabase/migration-admin-levels.sql';
  end if;
end $$;

-- ------------------------------------------------------------
-- §1 public.is_admin() — 管理員判斷（加入 p.status = 'active'）
--    簽名與回傳型別維持與 supabase/schema.sql:71-82 一致；
--    保留預設 EXECUTE 權限供 anon/authenticated 評估 RLS 政策。
-- ------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.profiles p
     where p.id = auth.uid()
       and p.role = 'admin'
       and p.status = 'active'
  );
$$;

-- ------------------------------------------------------------
-- §2 public.is_super_admin() — 第一級管理員判斷（加入 p.status = 'active'）
--    簽名、回傳型別與權限維持與 supabase/migration-admin-levels.sql:92-112 一致。
-- ------------------------------------------------------------
create or replace function public.is_super_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.profiles p
     where p.id = auth.uid()
       and p.role = 'admin'
       and p.admin_level = 1
       and p.status = 'active'
  );
$$;

comment on function public.is_super_admin() is
  '是否為第一級啟用中管理員（role=admin、admin_level=1 且 status=active）。';

revoke all on function public.is_super_admin() from public, anon;
grant execute on function public.is_super_admin() to authenticated;

-- ------------------------------------------------------------
-- §3 public.admin_module_access(p_module) — 模組權限（加入 p.status = 'active'）
--    完整保留 supabase/migration-20261211-error-logs.sql:223-261 的全模組對照（含 errors）。
-- ------------------------------------------------------------
create or replace function public.admin_module_access(p_module text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_level  smallint;
  v_module text := lower(btrim(coalesce(p_module, '')));
begin
  select p.admin_level
    into v_level
    from public.profiles p
   where p.id = auth.uid()
     and p.role = 'admin'
     and p.status = 'active';

  -- 非管理員、非 active 狀態，或管理員但沒有級別（fail closed）→ 全無權
  if v_level is null then
    return 'none';
  end if;

  -- 第一級：全部模組可讀可寫
  if v_level = 1 then
    return 'full';
  end if;

  -- 第二級：逐模組對照（含 20261211 新增的 errors）
  return case v_module
    when 'schedule' then 'full'
    when 'events'   then 'full'
    when 'review'   then 'full'
    when 'points'   then 'full'
    when 'commerce' then 'full'
    when 'slides'   then 'full'
    when 'coaches'  then 'full'
    when 'members'  then 'read'
    when 'rewards'  then 'read'
    when 'errors'   then 'read'
    else 'none'   -- analytics / content / theme / audit / 其他（含未知）
  end;
end $$;

comment on function public.admin_module_access(text) is
  '模組權限查詢：非管理員、非 active 狀態或無級別 → none；第一級 → full；'
  '第二級按對照表（analytics/content/theme/audit → none；members/rewards/errors → read；其餘白名單 → full）；'
  '未知模組一律 none（fail closed）。';

revoke all on function public.admin_module_access(text) from public, anon;
grant execute on function public.admin_module_access(text) to authenticated;

-- §4 通知 PostgREST 重載 schema
notify pgrst, 'reload schema';
