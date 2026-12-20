-- =============================================================
-- migration-20261220-audit-fixes.sql
--
-- 2026-12-20 稽核安全修補（冪等，可重複執行；不改既有舊 migration）
--
-- 本檔涵蓋 5 項：
--   §1  P1-01 + QA23-2  訓練名額容量守衛 trigger + admin_add_checkin 補鎖與狀態對齊
--   §2  P1-02           error_logs L2 越權修補（RLS + prune_error_logs）
--   §3  P1-03 + P1-04   超管防自降 / 防移除最後活躍 L1 / 降級同步清 admin_level + 一次性清洗
--   §4  QA10-2          page_views RLS 收緊與 revoke select/update/delete
--   §5  QA23-4          training_checkins (session_id, status) 複合索引
--   §6  notify pgrst, 'reload schema'
--
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行
-- =============================================================


-- =============================================================
-- §1  P1-01 + QA23-2：訓練名額容量守衛 + admin_add_checkin 補鎖
-- =============================================================

create or replace function public.trg_training_checkins_guard_capacity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_capacity integer;
  v_taken    integer;
begin
  -- 僅對佔用名額的狀態檢查（cancelled / rejected 不佔名額）
  if new.status not in ('pending', 'approved', 'cancel_requested') then
    return new;
  end if;

  select s.capacity
    into v_capacity
    from public.training_sessions s
   where s.id = new.session_id;

  -- 無上限或未設定名額時放行
  if coalesce(v_capacity, 0) <= 0 then
    return new;
  end if;

  -- 與 admin_add_checkin 共用同一把交易級諮詢鎖，防止高併發超賣
  perform pg_advisory_xact_lock(hashtext('training_session:' || new.session_id::text));

  -- 排除本人既有列（user_id <> new.user_id），避免擋住本人 upsert(ignoreDuplicates:true) 冪等重送；
  -- 刻意不對 is_admin() 無條件放行，後台補登與更新亦受容量上限約束。
  select count(*)::integer
    into v_taken
    from public.training_checkins c
   where c.session_id = new.session_id
     and c.status in ('pending', 'approved', 'cancel_requested')
     and c.user_id <> new.user_id;

  if v_taken >= v_capacity then
    raise exception 'SESSION_FULL' using errcode = '23514',
      hint = '這場名額已滿。';
  end if;

  return new;
end;
$$;

comment on function public.trg_training_checkins_guard_capacity() is
  '訓練班表名額容量守衛（BEFORE INSERT OR UPDATE）：對 pending/approved/cancel_requested 加交易鎖並檢查上限；'
  '排除 user_id = new.user_id 以保留冪等重送；不對 is_admin() 無條件放行。';

revoke all on function public.trg_training_checkins_guard_capacity()
  from public, anon, authenticated;

drop trigger if exists training_checkins_guard_capacity on public.training_checkins;
create trigger training_checkins_guard_capacity
  before insert or update on public.training_checkins
  for each row execute function public.trg_training_checkins_guard_capacity();


create or replace function public.admin_add_checkin(
  p_session_id uuid,
  p_user_id    uuid,
  p_status     text default 'approved',
  p_note       text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_s        public.training_sessions%rowtype;
  v_ex       public.training_checkins%rowtype;
  v_taken    integer := 0;
  v_id       uuid;
  v_revived  boolean := false;
  v_exists   boolean := false;
  v_expected integer := 0;
  v_net      integer := 0;
  v_today    date := (now() at time zone 'Asia/Macau')::date;
  v_note     text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not public.is_admin() then
    raise exception 'ONLY_ADMIN' using errcode = '42501';
  end if;

  if p_status not in ('pending', 'approved') then
    raise exception 'BAD_STATUS' using errcode = '22023',
      hint = '狀態只能是 pending 或 approved。';
  end if;

  -- 與 trg_training_checkins_guard_capacity 使用同一把交易鎖，序列化同場次名額檢查
  perform pg_advisory_xact_lock(hashtext('training_session:' || p_session_id::text));

  select * into v_s from public.training_sessions where id = p_session_id;
  if not found then
    raise exception 'SESSION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_s.status = 'cancelled' then
    raise exception 'SESSION_CANCELLED' using errcode = '23514',
      hint = '這場已經取消，不能補登。';
  end if;

  if not exists (select 1 from public.profiles where id = p_user_id) then
    raise exception 'MEMBER_NOT_FOUND' using errcode = 'P0002';
  end if;

  if p_status = 'approved' and v_s.session_date > v_today then
    raise exception 'SESSION_NOT_STARTED' using errcode = '23514',
      hint = '場次還沒到，不能先標成已確認。請先補成「待確認」，當日再確認。';
  end if;

  select * into v_ex
    from public.training_checkins
   where session_id = p_session_id and user_id = p_user_id
   for update;

  v_exists := found;

  if v_exists and v_ex.status in ('pending', 'approved', 'cancel_requested') then
    raise exception 'ALREADY_REGISTERED' using errcode = '23505',
      hint = '這位會員在這場已經有報名紀錄。';
  end if;

  select count(*) into v_taken
    from public.training_checkins
   where session_id = p_session_id
     and status in ('pending', 'approved', 'cancel_requested')
     and (v_ex.id is null or id <> v_ex.id);

  if coalesce(v_s.capacity, 0) > 0 and v_taken >= v_s.capacity then
    raise exception 'SESSION_FULL' using errcode = '23514',
      hint = '這場名額已滿，請先加大名額或改補其他場次。';
  end if;

  if v_exists then
    update public.training_checkins
       set status       = p_status,
           admin_note   = v_note,
           confirmed_by = auth.uid(),
           created_at   = now()
     where id = v_ex.id
     returning id into v_id;
    v_revived := true;
  else
    insert into public.training_checkins (session_id, user_id, status, admin_note, confirmed_by)
    values (p_session_id, p_user_id, p_status, v_note, auth.uid())
    returning id into v_id;
  end if;

  if p_status = 'approved' then
    if not exists (
      select 1 from public.point_transactions
       where ref_id = v_id and ref_type = 'checkin'
    ) then
      perform public.add_points(
        p_user_id,
        public.setting_num('points_per_checkin', 10)::int,
        '定期訓練簽到',
        'checkin',
        v_id
      );
      if to_regprocedure('public.award_event_participation(uuid,uuid)') is not null then
        perform public.award_event_participation(p_user_id, v_id);
      end if;
    else
      select coalesce(sum(delta), 0)::integer
        into v_expected
        from public.point_transactions
       where ref_id = v_id
         and ref_type in ('checkin', 'event_participation');

      select coalesce(sum(delta), 0)
        into v_net
        from public.point_transactions
       where ref_id = v_id
         and ref_type in (
           'checkin', 'event_participation', 'checkin_restore', 'checkin_revoke'
         );

      if v_net < v_expected then
        perform public.add_points(
          p_user_id,
          v_expected - v_net,
          '恢復簽到（補回積分）',
          'checkin_restore',
          v_id
        );
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'checkin_id', v_id,
    'user_id', p_user_id,
    'status', p_status,
    'revived', v_revived,
    'taken', v_taken + 1,
    'capacity', coalesce(v_s.capacity, 0)
  );
end;
$$;

revoke all on function public.admin_add_checkin(uuid, uuid, text, text) from public, anon;
grant execute on function public.admin_add_checkin(uuid, uuid, text, text) to authenticated;


-- =============================================================
-- §2  P1-02：error_logs L2 越權修補
-- =============================================================

drop policy if exists error_logs_admin_update on public.error_logs;
create policy error_logs_admin_update on public.error_logs
  for update
  to authenticated
  using (public.is_admin() and public.admin_module_access('errors') = 'full')
  with check (public.is_admin() and public.admin_module_access('errors') = 'full');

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
  if coalesce(auth.role(), '') <> 'service_role' then
    perform public.require_module('errors', true);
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
end;
$$;

comment on function public.prune_error_logs(integer) is
  '刪除 p_days 天以前、且已標記 resolved 的錯誤記錄，回傳刪除筆數。'
  'security definer，僅允許 service_role 或具備 errors 模組 full 權限的管理員呼叫；未處理紀錄永不自動刪除。';

revoke all on function public.prune_error_logs(integer) from public, anon;
grant execute on function public.prune_error_logs(integer) to authenticated, service_role;


-- =============================================================
-- §3  P1-03 + P1-04：超管防自降 / 防移除最後活躍 L1 / 降級清 admin_level
-- =============================================================

create or replace function public.admin_set_member_admin_level(
  p_id    uuid,
  p_level integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name     text;
  v_role     text;
  v_before   smallint;
  v_other_l1 integer;
begin
  if not public.is_super_admin() then
    raise exception '只有最高級管理員可以調整管理員級別';
  end if;

  if p_level is null or p_level not in (0, 2) then
    raise exception '級別只接受 0（取消管理員）或 2（設為第二級）';
  end if;

  -- 防止第一級管理員自行降級或移除自己權限
  if p_id = auth.uid() then
    raise exception '不可調整自己的管理員級別';
  end if;

  select coalesce(nullif(btrim(p.display_name), ''), '未命名會員'), p.role, p.admin_level
    into v_name, v_role, v_before
    from public.profiles p
   where p.id = p_id
     for update;

  if not found then
    raise exception '找不到這位會員';
  end if;

  -- 目標原為 L1 且新級別不為 1（0 或 2）時，確保系統內仍有其他活躍 L1
  if v_role = 'admin' and v_before = 1 and p_level <> 1 then
    select count(*)
      into v_other_l1
      from public.profiles p
     where p.role = 'admin'
       and p.admin_level = 1
       and p.status = 'active'
       and p.id <> p_id;

    if v_other_l1 < 1 then
      raise exception '至少要保留一位活躍的最高級管理員';
    end if;
  end if;

  if p_level = 0 then
    update public.profiles
       set role = 'member', admin_level = null
     where id = p_id;
  else
    update public.profiles
       set role = 'admin', admin_level = 2
     where id = p_id;
  end if;

  insert into public.admin_audit_log (actor_id, module, action, summary)
  values (
    auth.uid(),
    'members',
    'set-admin-level',
    format(
      '調整管理員級別：%s（%s → %s）',
      v_name,
      coalesce((v_before)::text, '非管理員'),
      case when p_level = 0 then '非管理員' else '第二級' end
    )
  );

  return jsonb_build_object(
    'ok', true,
    'level', case when p_level = 0 then null else 2 end,
    'display_name', v_name
  );
end;
$$;

revoke all on function public.admin_set_member_admin_level(uuid, integer) from public, anon;
grant execute on function public.admin_set_member_admin_level(uuid, integer) to authenticated;


create or replace function public.admin_update_member(
  p_id            uuid,
  p_display_name  text,
  p_phone         text,
  p_role          text,
  p_status        text,
  p_status_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role        text := lower(nullif(btrim(coalesce(p_role, '')), ''));
  v_status      text := lower(nullif(btrim(coalesce(p_status, '')), ''));
  v_row         public.profiles;
  v_admin_count integer;
  v_l1_count    integer;
begin
  perform public.require_module('members', true);
  if not public.is_admin() then
    raise exception '只有管理員可以管理會員';
  end if;

  if v_role is not null and v_role not in ('member', 'admin') then
    raise exception '角色只能是 member 或 admin';
  end if;

  if v_status is not null and v_status not in ('active', 'suspended', 'disabled') then
    raise exception '狀態只能是 active、suspended 或 disabled';
  end if;

  select * into v_row from public.profiles p where p.id = p_id for update;
  if v_row.id is null then
    raise exception '找不到這位會員';
  end if;

  -- 保護：不可把自己降級 / 停權 / 停用（避免管理員把自己鎖在門外）
  if p_id = auth.uid() then
    if v_role = 'member' then
      raise exception '不可移除自己的管理員權限';
    end if;
    if v_status in ('suspended', 'disabled') then
      raise exception '不可停權或停用自己的帳號';
    end if;
  end if;

  -- 保護：目標是目前唯一的管理員時，不可降級或改成非 active
  if v_row.role = 'admin'
     and (v_role = 'member' or (v_status is not null and v_status <> 'active')) then
    select count(*) into v_admin_count
    from public.profiles p
    where p.role = 'admin';

    if v_admin_count <= 1 then
      raise exception '至少要保留一位管理員';
    end if;
  end if;

  -- 保護：目標為活躍 L1 時，不可降級或改成非 active 而導致無其他活躍 L1
  if v_row.role = 'admin'
     and v_row.admin_level = 1
     and (v_role = 'member' or (v_status is not null and v_status <> 'active')) then
    select count(*) into v_l1_count
      from public.profiles p
     where p.role = 'admin'
       and p.admin_level = 1
       and p.status = 'active'
       and p.id <> p_id;

    if v_l1_count < 1 then
      raise exception '至少要保留一位活躍的最高級管理員';
    end if;
  end if;

  update public.profiles p
     set display_name = case
                          when p_display_name is null then p.display_name
                          else nullif(btrim(p_display_name), '')
                        end,
         phone = case
                   when p_phone is null then p.phone
                   else nullif(btrim(p_phone), '')
                 end,
         role = coalesce(v_role, p.role),
         admin_level = case
                         when v_role = 'member' then null
                         else p.admin_level
                       end,
         status = coalesce(v_status, p.status),
         status_updated_at = case
                               when v_status is null then p.status_updated_at
                               else now()
                             end,
         status_reason = case
                           when v_status is null then p.status_reason
                           when v_status = 'active' then null
                           else nullif(btrim(coalesce(p_status_reason, '')), '')
                         end
   where p.id = p_id
  returning * into v_row;

  return to_jsonb(v_row);
end;
$$;

revoke all on function public.admin_update_member(uuid, text, text, text, text, text) from public, anon;
grant execute on function public.admin_update_member(uuid, text, text, text, text, text) to authenticated;


create or replace function public.admin_set_member_role(
  p_user_id uuid,
  p_role    text
)
returns public.profiles
language plpgsql
security definer
set search_path = public
as $$
declare
  v_target   public.profiles;
  v_row      public.profiles;
  v_l1_count integer;
begin
  perform public.require_module('members', true);
  if not public.is_admin() then
    raise exception '只有管理員可以管理會員';
  end if;

  if p_role is null or p_role not in ('member', 'admin') then
    raise exception '角色只能是 member 或 admin';
  end if;

  -- 防止管理員把自己鎖在門外
  if p_user_id = auth.uid() and p_role <> 'admin' then
    raise exception '不能移除自己的管理員權限';
  end if;

  select * into v_target
    from public.profiles p
   where p.id = p_user_id
     for update;

  if v_target.id is null then
    raise exception '找不到該會員';
  end if;

  -- 防止站上最後一位管理員 / 最後一位活躍 L1 被降級
  if p_role = 'member' and v_target.role = 'admin' then
    if (select count(*) from public.profiles where role = 'admin') <= 1 then
      raise exception '至少要保留一位管理員';
    end if;

    if v_target.admin_level = 1 then
      select count(*) into v_l1_count
        from public.profiles p
       where p.role = 'admin'
         and p.admin_level = 1
         and p.status = 'active'
         and p.id <> p_user_id;

      if v_l1_count < 1 then
        raise exception '至少要保留一位活躍的最高級管理員';
      end if;
    end if;
  end if;

  update public.profiles p
     set role        = p_role,
         admin_level = case
                         when p_role = 'member' then null
                         else p.admin_level
                       end
   where p.id = p_user_id
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.admin_set_member_role(uuid, text) from public, anon;
grant execute on function public.admin_set_member_role(uuid, text) to authenticated;

-- 一次性資料清洗：清除非管理員殘留的 admin_level
update public.profiles
   set admin_level = null
 where role <> 'admin'
   and admin_level is not null;


-- =============================================================
-- §4  QA10-2：page_views RLS 收緊
--     不影響既有 INSERT policy（page_views_insert_public）與
--     SECURITY DEFINER analytics RPC。
-- =============================================================

drop policy if exists "page_views_admin_select" on public.page_views;
create policy "page_views_admin_select" on public.page_views
  for select
  to authenticated
  using (public.is_admin() and public.admin_module_access('analytics') = 'full');

revoke select, update, delete on public.page_views from public, anon, authenticated;


-- =============================================================
-- §5  QA23-4：training_checkins 複合索引
-- =============================================================

create index if not exists idx_checkins_session_status
  on public.training_checkins (session_id, status);


-- =============================================================
-- §6  讓 PostgREST 立刻重載 schema 與權限
-- =============================================================

notify pgrst, 'reload schema';
