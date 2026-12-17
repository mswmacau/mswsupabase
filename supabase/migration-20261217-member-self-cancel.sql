-- =============================================================
--  migration-20261217-member-self-cancel.sql
--
--  站主要求（2026-12-17）：
--    「所有班表活動加設可以取消的功能，放在會員的個人資料內，
--      當他們報完名但之後不去的時候可以到自己的會員資料內進行取消，
--      但是在活動開始前的一小時內不能取消（只能聯絡教練）」
--
--  與 2026-12-14 版本的差異：
--    舊：會員按「申請取消」→ status=cancel_requested → 管理員批准才 cancelled；
--        截止線是「場次／活動日期晚於今日（提早一日）」。
--    新：會員自行取消，即時變 cancelled（名額即時釋放、紀錄保留）；
--        截止線改為「開始時間前 1 小時」，過了就 TOO_LATE（只能聯絡教練）。
--
--  本檔只新增兩支 SECURITY DEFINER RPC，不改既有 request_* / review_* 函式，
--  也不改任何資料列：
--    §1  member_cancel_training_checkin(p_checkin_id uuid, p_reason text)
--          班表報名（training_checkins）本人自行取消
--    §2  member_cancel_event_registration(p_registration_id uuid, p_reason text)
--          戶外 HYROX 報名（event_registrations）本人自行取消
--          （同時把同會員、同活動的班表報名列一併取消）
--
--  【規則】
--    · 只准本人（auth.uid() = user_id），他人 → NOT_FOUND
--    · 已是 cancelled → 回 'cancelled'（冪等，不報錯）
--    · 只有 pending / approved / cancel_requested（班表）或
--      registered / cancel_requested（HYROX）可以取消，其餘 NOT_CANCELLABLE
--    · 截止線：now() >= 開始時間 − 1 小時 → raise TOO_LATE
--        班表：session_date + start_time（Asia/Macau），無 start_time 用 starts_at，
--              兩者皆無 → 當日完結（session_date + 1 日）為界
--        HYROX：event_date + start_time（text，只認 HH:MM / HH:MM:SS，其他格式
--              或日期待定 → 當日完結為界）
--    · 名額：cancelled 不計入已報名（既有 20261214 口徑），所以取消即釋放
--    · 積分：若該班表報名已被確認（approved）並發過分（簽到分 + 出席獎），
--            取消時寫一筆 checkin_revoke 負帳沖銷（與後台撤銷同一口徑：
--            net = sum(checkin, event_participation, checkin_restore, checkin_revoke)），
--            並同步 profiles.points，維持 sum(delta) = points。
--            （不經 add_points：add_points 有 is_admin() 守衛，會員身分呼叫會失敗；
--             直接 update profiles.points 又會被 profiles_guard_sensitive 觸發器還原，
--             所以寫帳那段用 set_config('app.points_rpc','on',true) 開窗，與
--             credit_points 內部做法一致，寫完即刻關回 'off'）
--    · 為什麼是 SECURITY DEFINER：不放寬任何 RLS UPDATE 政策，
--      會員只能透過這兩支 RPC 改自己的列與指定欄位。
--
--  執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行（可重複執行）
-- =============================================================


-- -------------------------------------------------------------
-- §0 前置檢查（缺表／缺欄就即刻停，不要半套）
-- -------------------------------------------------------------
do $$
begin
  if to_regclass('public.training_checkins') is null then
    raise exception '找不到 public.training_checkins，請先確認 schema 已建立';
  end if;
  if to_regclass('public.event_registrations') is null then
    raise exception '找不到 public.event_registrations，請先執行 migration-event-registrations.sql';
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public'
       and table_name = 'training_checkins'
       and column_name = 'cancel_requested_at'
  ) then
    raise exception '缺少 training_checkins.cancel_* 欄位，請先執行 migration-20261214-member-requests.sql';
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public'
       and table_name = 'event_registrations'
       and column_name = 'cancel_requested_at'
  ) then
    raise exception '缺少 event_registrations.cancel_* 欄位，請先執行 migration-20261214-member-requests.sql';
  end if;
end $$;


-- =============================================================
-- §1  班表報名：會員自行取消（開始前 1 小時截止）
-- =============================================================
create or replace function public.member_cancel_training_checkin(
  p_checkin_id uuid,
  p_reason     text default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row          public.training_checkins%rowtype;
  v_session_date date;
  v_start_time   time;
  v_starts_at    timestamptz;
  v_sess_status  text;
  v_event_id     uuid;
  v_start        timestamptz;
  v_net          integer := 0;
begin
  if auth.uid() is null then
    raise exception 'UNAUTHENTICATED' using errcode = 'P0001';
  end if;

  select * into v_row
    from public.training_checkins
   where id = p_checkin_id
     and user_id = auth.uid()
   for update;

  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;

  -- 已取消：冪等成功
  if v_row.status = 'cancelled' then
    return 'cancelled';
  end if;

  if v_row.status not in ('pending', 'approved', 'cancel_requested') then
    raise exception 'NOT_CANCELLABLE' using errcode = 'P0001';
  end if;

  select s.session_date, s.start_time, s.starts_at, s.status, s.event_id
    into v_session_date, v_start_time, v_starts_at, v_sess_status, v_event_id
    from public.training_sessions s
   where s.id = v_row.session_id;

  if v_sess_status = 'cancelled' then
    raise exception 'NOT_CANCELLABLE' using errcode = 'P0001';
  end if;

  -- 屬活動報名的班次：報名本體在 event_registrations，要在 HYROX 那筆取消
  if v_event_id is not null then
    raise exception 'USE_EVENT_CANCEL' using errcode = 'P0001';
  end if;

  -- 開始時間（澳門時區）
  if v_session_date is not null and v_start_time is not null then
    v_start := (v_session_date + v_start_time) at time zone 'Asia/Macau';
  elsif v_starts_at is not null then
    v_start := v_starts_at;
  elsif v_session_date is not null then
    -- 沒有時間：以當日完結為界
    v_start := (v_session_date::timestamp + interval '1 day') at time zone 'Asia/Macau';
  else
    raise exception 'NOT_CANCELLABLE' using errcode = 'P0001';
  end if;

  -- 開始前 1 小時內（含剛好 1 小時）不可自行取消
  if now() >= v_start - interval '1 hour' then
    raise exception 'TOO_LATE' using errcode = 'P0001';
  end if;

  /* 已確認（approved）且發過分 → 沖銷（與後台撤銷同一口徑） */
  if v_row.status = 'approved' then
    select coalesce(sum(delta), 0)
      into v_net
      from public.point_transactions
     where ref_id = v_row.id
       and ref_type in (
         'checkin', 'event_participation', 'checkin_restore', 'checkin_revoke'
       );

    if v_net > 0 then
      /* profiles_guard_sensitive 觸發器：非 admin 一律把 new.points 還原，
         只有 app.points_rpc = 'on' 的語句窗口才放行（與 credit_points 同一做法） */
      perform set_config('app.points_rpc', 'on', true);
      insert into public.point_transactions (user_id, delta, reason, ref_type, ref_id)
      values (
        v_row.user_id,
        -v_net,
        '取消班表報名（退回已發積分）',
        'checkin_revoke',
        v_row.id
      );
      update public.profiles
         set points = greatest(points - v_net, 0)
       where id = v_row.user_id;
      perform set_config('app.points_rpc', 'off', true);
    end if;
  end if;

  update public.training_checkins
     set status               = 'cancelled',
         status_before_cancel = v_row.status,
         cancel_requested_at  = coalesce(v_row.cancel_requested_at, now()),
         cancel_reason        = nullif(left(btrim(coalesce(p_reason, '')), 200), ''),
         cancel_decided_at    = now(),
         cancel_decided_by    = null,
         cancel_admin_note    = null
   where id = v_row.id;

  return 'cancelled';
end $$;

comment on function public.member_cancel_training_checkin(uuid, text) is
  '會員自行取消班表報名（本人；開始前 1 小時截止；即時釋放名額；已發積分寫 checkin_revoke 負帳沖銷）；紀錄保留';

revoke all on function public.member_cancel_training_checkin(uuid, text) from public, anon;
grant execute on function public.member_cancel_training_checkin(uuid, text) to authenticated;


-- =============================================================
-- §2  戶外 HYROX 報名：會員自行取消（開始前 1 小時截止）
-- =============================================================
create or replace function public.member_cancel_event_registration(
  p_registration_id uuid,
  p_reason          text default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row        public.event_registrations%rowtype;
  v_event_date date;
  v_event_time text;
  v_series     text;
  v_start      timestamptz;
  v_start_time time;
  v_link       record;
  v_net        integer := 0;
begin
  if auth.uid() is null then
    raise exception 'UNAUTHENTICATED' using errcode = 'P0001';
  end if;

  select * into v_row
    from public.event_registrations
   where id = p_registration_id
     and user_id = auth.uid()
   for update;

  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;

  if v_row.status = 'cancelled' then
    return 'cancelled';
  end if;

  if v_row.status not in ('registered', 'cancel_requested') then
    raise exception 'NOT_CANCELLABLE' using errcode = 'P0001';
  end if;

  select e.event_date, e.start_time, e.series
    into v_event_date, v_event_time, v_series
    from public.events e
   where e.id = v_row.event_id;

  if v_series is distinct from 'hyrox' then
    raise exception 'NOT_CANCELLABLE' using errcode = 'P0001';
  end if;

  /* 截止線：event_date + start_time（text，只認 HH:MM / HH:MM:SS）− 1 小時 */
  if v_event_date is not null then
    if coalesce(btrim(v_event_time), '') ~ '^\d{1,2}:\d{2}(:\d{2})?$' then
      begin
        v_start_time := btrim(v_event_time)::time;
        v_start := (v_event_date + v_start_time) at time zone 'Asia/Macau';
      exception when others then
        v_start := (v_event_date::timestamp + interval '1 day') at time zone 'Asia/Macau';
      end;
    else
      -- 沒時間或自由文字（例：晚上七時）→ 以當日完結為界，不誤擋
      v_start := (v_event_date::timestamp + interval '1 day') at time zone 'Asia/Macau';
    end if;

    if now() >= v_start - interval '1 hour' then
      raise exception 'TOO_LATE' using errcode = 'P0001';
    end if;
  end if;

  /*
   * 報名時同步建立的班表列（同會員、同活動的場次）一併取消；
   * 已 approved 且發過分的那幾筆，逐筆寫 checkin_revoke 負帳沖銷。
   */
  for v_link in
    select c.id, c.status
      from public.training_checkins c
      join public.training_sessions s on s.id = c.session_id
     where s.event_id = v_row.event_id
       and c.user_id = v_row.user_id
       and c.status in ('pending', 'approved', 'cancel_requested')
       for update of c
  loop
    if v_link.status = 'approved' then
      select coalesce(sum(delta), 0)
        into v_net
        from public.point_transactions
       where ref_id = v_link.id
         and ref_type in (
           'checkin', 'event_participation', 'checkin_restore', 'checkin_revoke'
         );

      if v_net > 0 then
        perform set_config('app.points_rpc', 'on', true);
        insert into public.point_transactions (user_id, delta, reason, ref_type, ref_id)
        values (
          v_row.user_id,
          -v_net,
          '取消 HYROX 報名（退回已發積分）',
          'checkin_revoke',
          v_link.id
        );
        update public.profiles
           set points = greatest(points - v_net, 0)
         where id = v_row.user_id;
        perform set_config('app.points_rpc', 'off', true);
      end if;
    end if;

    update public.training_checkins
       set status               = 'cancelled',
           status_before_cancel = v_link.status,
           cancel_requested_at  = coalesce(cancel_requested_at, now()),
           cancel_decided_at    = now(),
           cancel_decided_by    = null,
           cancel_admin_note    = '隨 HYROX 報名取消（會員自行取消）'
     where id = v_link.id;
  end loop;

  update public.event_registrations
     set status               = 'cancelled',
         status_before_cancel = v_row.status,
         cancel_requested_at  = coalesce(v_row.cancel_requested_at, now()),
         cancel_reason        = nullif(left(btrim(coalesce(p_reason, '')), 200), ''),
         cancel_decided_at    = now(),
         cancel_decided_by    = null,
         cancel_admin_note    = null
   where id = v_row.id;

  return 'cancelled';
end $$;

comment on function public.member_cancel_event_registration(uuid, text) is
  '會員自行取消戶外 HYROX 報名（本人；開始前 1 小時截止；即時釋放名額；同步取消關聯班表列並沖銷已發積分）；紀錄保留';

revoke all on function public.member_cancel_event_registration(uuid, text) from public, anon;
grant execute on function public.member_cancel_event_registration(uuid, text) to authenticated;


-- -------------------------------------------------------------
-- 驗證（貼完可揀行跑）
-- -------------------------------------------------------------
-- select p.proname, p.prosecdef, has_function_privilege('authenticated', p.oid, 'execute') as authed, has_function_privilege('anon', p.oid, 'execute') as anon
--   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--  where n.nspname = 'public' and p.proname in ('member_cancel_training_checkin','member_cancel_event_registration');
-- 期望：兩行、prosecdef = true、authed = true、anon = false
