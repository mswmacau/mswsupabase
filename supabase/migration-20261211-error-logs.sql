-- ============================================================
-- 20261211 自家錯誤記錄（error_logs）
--
-- 背景（站主 2026-12-11 的需求收斂）：
--   目前 src/app/error.tsx / global-error.tsx 只把錯誤畫面畫給訪客看，
--   **不記錄任何東西** → 網站出錯時站主完全不知道，只能等會員回報。
--   要做一個「零第三方 SDK」的輕量錯誤收集：
--     · 前端（error boundary／window error）與伺服器都能寫
--     · 管理員能在後台查到、標記已處理
--     · 不引入 Sentry 之類的第三方服務（站主指定：全部用現有 Supabase）
--
-- 這支建的東西：
--   §1  public.error_logs            錯誤記錄表（含上限檢查與兩個索引）
--   §2  RLS 與 policy                匿名可寫（insert only）、管理員可讀可改
--   §3  public.prune_error_logs()    清理舊資料（只刪 resolved，僅管理員可呼叫）
--   §4  後台模組 'errors'            第二級管理員預設唯讀（寫入仍只給第一級）
--   §5  重載 PostgREST schema
--   §6  執行後驗證（可重跑）
--
-- 【安全前提（很重要，改這支前先讀）】
--   這張表刻意允許 **匿名（anon）寫入**：未登入訪客的錯誤也要收得到，
--   否則「首頁炸掉」這種最有價值的錯誤永遠收不到。
--   代價是任何人都能往這裡塞字串，所以：
--     · API 端（src/app/api/log/error/route.ts）必須限流（同 IP 每分鐘 20 筆）
--       並在寫入前截斷長度、剝掉 query string、把 email 換成 <email>
--     · **不得寫入任何個資**：不寫 email／姓名／電話／IP／完整 User-Agent 以外的
--       可識別資訊；user_id 只在「已登入會員」時由伺服器 session 取得，
--       絕不信任前端傳來的 user id
--     · anon **沒有任何 select 權限**：寫進去的東西只有管理員看得到
--   若日後拿掉限流，這張表就會變成免費的公開儲存空間（可被塞爆）。
--
-- 【可重跑】
--   全部使用 if not exists / drop ... if exists / create or replace，
--   重跑不會報錯、也不會清掉既有資料。
-- ============================================================


-- ------------------------------------------------------------
-- §1  表 public.error_logs
-- ------------------------------------------------------------
create table if not exists public.error_logs (
  id          bigserial primary key,
  created_at  timestamptz not null default now(),
  -- 錯誤來源：client=瀏覽器端、server=伺服器端、boundary=Next error boundary
  source      text not null check (source in ('client', 'server', 'boundary')),
  message     text not null,
  stack       text,
  -- 發生時的頁面路徑（**不含 query 值**，由前端／API 負責剝掉）
  path        text,
  -- Next 的 error digest（server component 錯誤才有，前端只能拿到這個）
  digest      text,
  user_agent  text,
  -- 已登入會員才填；匿名錯誤一律 null
  user_id     uuid,
  resolved    boolean not null default false,
  resolved_at timestamptz,
  resolved_by uuid
);

-- 長度上限：API 端已截斷，這裡是第二道防線（DB 是唯一不能繞過的關卡）。
-- 用 drop + add 而非寫在 create table 內，讓「表已存在」時也補得上約束。
alter table public.error_logs drop constraint if exists error_logs_message_len_chk;
alter table public.error_logs add constraint error_logs_message_len_chk
  check (char_length(message) <= 1200);

alter table public.error_logs drop constraint if exists error_logs_stack_len_chk;
alter table public.error_logs add constraint error_logs_stack_len_chk
  check (stack is null or char_length(stack) <= 6000);

alter table public.error_logs drop constraint if exists error_logs_path_len_chk;
alter table public.error_logs add constraint error_logs_path_len_chk
  check (path is null or char_length(path) <= 300);

alter table public.error_logs drop constraint if exists error_logs_ua_len_chk;
alter table public.error_logs add constraint error_logs_ua_len_chk
  check (user_agent is null or char_length(user_agent) <= 300);

alter table public.error_logs drop constraint if exists error_logs_resolved_chk;
alter table public.error_logs add constraint error_logs_resolved_chk
  check (
    (resolved = false and resolved_at is null)
    or (resolved = true and resolved_at is not null)
  );

-- 列表查詢（最新在前）；大表時 before=<id> 分頁也吃這個索引
create index if not exists error_logs_created_at_idx
  on public.error_logs (created_at desc);

-- 未處理數量／只看未處理的篩選
create index if not exists error_logs_unresolved_idx
  on public.error_logs (resolved, created_at desc);

comment on table public.error_logs is
  '自家錯誤記錄（client/server/boundary）。⚠️ 此表可被匿名寫入（讓未登入訪客的錯誤也收得到），'
  '故 API 端必須限流與截斷，且不得寫入任何個資；user_id 只由伺服器 session 取得。'
  'anon 無 select 權限，只有管理員（is_admin()）看得到。';

comment on column public.error_logs.path is '發生時的頁面路徑，不含 query string（避免 token/email 落在 query 裡）';
comment on column public.error_logs.digest is 'Next.js error digest（server component 錯誤時前端只能拿到這個）';
comment on column public.error_logs.user_id is '已登入會員才填；匿名錯誤為 null。絕不信任前端傳來的 id';


-- ------------------------------------------------------------
-- §2  RLS：匿名只能 insert，讀／改只給管理員
-- ------------------------------------------------------------
alter table public.error_logs enable row level security;

-- 先收回預設的全部權限，再逐一授權。
-- （Supabase 對 public schema 的新表預設會給 anon/authenticated 整包權限，
--   若不一開始收回，「不要給 anon select」就只是口號。）
revoke all on public.error_logs from anon, authenticated;
grant insert on public.error_logs to anon, authenticated;   -- 實際範圍由 policy 再收斂
grant select, update on public.error_logs to authenticated; -- 實際範圍由 policy 收斂到 is_admin()

-- bigserial 的序列需要另外授權，否則 anon 的 insert 會撞 permission denied for sequence。
-- 包一層存在性檢查：若此表先前是用 identity 建的（沒有 *_id_seq），重跑不會因此中斷。
do $seq$
begin
  if to_regclass('public.error_logs_id_seq') is not null then
    execute 'grant usage, select on sequence public.error_logs_id_seq to anon, authenticated';
  end if;
end $seq$;

-- 寫入：任何人都可以（含未登入訪客）。with check (true) 是刻意的——
-- 表上沒有任何需要保護的「既有資料」，匿名只會新增、碰不到別人的紀錄。
-- 真正的防護在 API 端（限流＋截斷＋脫敏）與 §1 的長度約束。
drop policy if exists error_logs_anon_insert on public.error_logs;
create policy error_logs_anon_insert on public.error_logs
  for insert
  to anon, authenticated
  with check (true);

-- 讀取：只有管理員（anon 沒有任何 select policy → 一律讀不到）
drop policy if exists error_logs_admin_select on public.error_logs;
create policy error_logs_admin_select on public.error_logs
  for select
  to authenticated
  using (public.is_admin());

-- 更新（標記已處理／取消）：只有管理員
drop policy if exists error_logs_admin_update on public.error_logs;
create policy error_logs_admin_update on public.error_logs
  for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- 刪除：只透過 §3 的 security definer 函式（不開放 delete policy）


-- ------------------------------------------------------------
-- §3  prune_error_logs(p_days) — 清理已處理的舊資料
--
--     為什麼只刪 resolved = true：
--       未處理的錯誤是「還沒有人看過的問題」，自動刪掉等於把證據滅掉。
--       清理只能刪「已經有人確認處理完」的。
--
--     為什麼必須檢查 is_admin()：
--       security definer 的函式會繞過 RLS。若不檢查，任何已登入會員
--       （甚至 anon，如果 grant 沒收乾淨）都能呼叫它把整張表清空。
-- ------------------------------------------------------------
create or replace function public.prune_error_logs(p_days integer default 90)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_days    integer := coalesce(p_days, 90);
  v_deleted integer;
begin
  if not public.is_admin() then
    raise exception '只有管理員可以清理錯誤記錄';
  end if;

  -- 下限 1 天：避免誤傳 0 或負數時變成「把今天以前全部刪掉」
  if v_days < 1 then
    v_days := 1;
  end if;

  delete from public.error_logs
   where created_at < now() - make_interval(days => v_days)
     and resolved = true;

  get diagnostics v_deleted = row_count;
  return v_deleted;
end $$;

comment on function public.prune_error_logs(integer) is
  '刪除 p_days 天以前、且已標記 resolved 的錯誤記錄，回傳刪除筆數。'
  'security definer，只允許管理員（is_admin()）呼叫；未處理的紀錄永不自動刪除。';

revoke all on function public.prune_error_logs(integer) from public, anon;
grant execute on function public.prune_error_logs(integer) to authenticated;


-- ------------------------------------------------------------
-- §4  後台模組 'errors'
--
--     契約：src/lib/admin-guard.ts 的 AdminModule 新增 "errors"，
--     authorizeModule("errors", { write: false }) 預設可讀。
--     第二級管理員：讀 yes、寫 no（寫入＝標記已處理，屬「改資料」，
--     只給第一級；要放寬就改下面 case 的 'read' → 'full'）。
--
--     這裡重寫 admin_module_access / admin_my_access 是為了把 'errors'
--     接進既有的分級系統；兩個函式的其餘分支與 migration-admin-levels.sql
--     **逐字相同**，只有多了 errors 這一行。改動前請對照原檔。
--
--     若 profiles.admin_level 不存在（migration-admin-levels.sql 尚未跑），
--     整段跳過：那種情況下 API 端的 admin_module_access 本來就不存在，
--     authorizeModule() 會 fallback 成「admin 全開」，行為一致。
-- ------------------------------------------------------------
do $do$
begin
  if exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name   = 'profiles'
       and column_name  = 'admin_level'
  ) then
    execute $fn$
      create or replace function public.admin_module_access(p_module text)
      returns text
      language plpgsql
      stable
      security definer
      set search_path = public
      as $body$
      declare
        v_level  smallint;
        v_module text := lower(btrim(coalesce(p_module, '')));
      begin
        select p.admin_level
          into v_level
          from public.profiles p
         where p.id = auth.uid()
           and p.role = 'admin';

        if v_level is null then
          return 'none';
        end if;

        if v_level = 1 then
          return 'full';
        end if;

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
          when 'errors'   then 'read'   -- 20261211：錯誤記錄，第二級唯讀
          else 'none'
        end;
      end $body$;
    $fn$;

    execute $fn$
      create or replace function public.admin_my_access()
      returns jsonb
      language sql
      stable
      security definer
      set search_path = public
      as $body$
        select jsonb_object_agg(m, public.admin_module_access(m))
          from unnest(
            array[
              'analytics', 'schedule', 'events', 'members', 'review', 'points',
              'rewards', 'commerce', 'content', 'slides', 'coaches', 'theme', 'audit',
              'errors'
            ]
          ) as m;
      $body$;
    $fn$;

    execute 'revoke all on function public.admin_module_access(text) from public, anon';
    execute 'grant execute on function public.admin_module_access(text) to authenticated';
    execute 'revoke all on function public.admin_my_access() from public, anon';
    execute 'grant execute on function public.admin_my_access() to authenticated';
  end if;
end $do$;


-- ------------------------------------------------------------
-- §5  讓 PostgREST 立刻看到新表（否則 API 會短暫 404 / PGRST205）
-- ------------------------------------------------------------
notify pgrst, 'reload schema';


-- ------------------------------------------------------------
-- §6  執行後驗證（整段可重跑，純查詢）
-- ------------------------------------------------------------
-- 6-1 表與索引都在
--   select table_name from information_schema.tables
--    where table_schema='public' and table_name='error_logs';
--   select indexname from pg_indexes
--    where schemaname='public' and tablename='error_logs' order by 1;
--
-- 6-2 RLS 已開、policy 三條齊全（anon_insert / admin_select / admin_update）
--   select relrowsecurity from pg_class where oid='public.error_logs'::regclass;
--   select policyname, cmd, roles from pg_policies
--    where schemaname='public' and tablename='error_logs' order by 1;
--
-- 6-3 權限：anon 只有 INSERT（不可有 SELECT），authenticated 有 INSERT/SELECT/UPDATE
--   select grantee, privilege_type from information_schema.role_table_grants
--    where table_schema='public' and table_name='error_logs' order by 1,2;
--
-- 6-4 清理函式存在且限制在第一級
--   select proname, prosecdef from pg_proc
--    where pronamespace='public'::regnamespace and proname='prune_error_logs';
--   -- 以非管理員身分執行應報錯：
--   -- select public.prune_error_logs(90);
--
-- 6-5 後台模組已含 errors（第二級應為 read）
--   select public.admin_my_access() -> 'errors';
--
-- 6-6 實測（服務角色／SQL Editor 皆可，之後記得刪掉）
--   insert into public.error_logs (source, message, path)
--   values ('client', '驗證用：請忽略', '/verify');
--   select id, source, message, resolved from public.error_logs order by id desc limit 1;
--   delete from public.error_logs where message = '驗證用：請忽略';


-- ------------------------------------------------------------
-- §7  回滾（註解形式，確認要全部移除時再逐段解開）
-- ------------------------------------------------------------
-- drop policy if exists error_logs_admin_update on public.error_logs;
-- drop policy if exists error_logs_admin_select on public.error_logs;
-- drop policy if exists error_logs_anon_insert   on public.error_logs;
-- drop function if exists public.prune_error_logs(integer);
-- drop table if exists public.error_logs;   -- 連同索引與序列
-- -- §4 的兩個函式請重跑 migration-admin-levels.sql §4 / §5.5 還原（不含 errors 分支）
-- notify pgrst, 'reload schema';
