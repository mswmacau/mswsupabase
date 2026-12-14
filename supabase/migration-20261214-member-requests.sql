-- =============================================================
--  migration-20261214-member-requests.sql
--
--  站主要求（2026-12-14，店主批准）：
--    1. 個人頁永久顯示全部報名／過往紀錄／上載數據（前端分頁，不截筆數）
--    2. 班表活動（Metal 固定班＋戶外 HYROX）可提早一日在個人頁申請取消，
--       管理員後台核實批准後才釋放名額；紀錄保留、不刪列
--    3. HYROX 成績可在個人頁編輯，編輯後管理員核對才生效；
--       上傳成績必須附圖片供管理員核對
--    4. 所有會員編輯／取消經管理員後台核實
--
--  本檔只新增結構與函式，**不改任何已執行 migration**，也不刪任何既有資料列。
--  全部語句可重複執行（drop … if exists / add column if not exists /
--  create or replace），第二次跑不會報錯。
--
--  【設計要點】
--   · 取消＝狀態機，不是刪除：
--       training_checkins     pending|approved → cancel_requested → cancelled
--       event_registrations   registered       → cancel_requested → cancelled
--     被駁回時還原 status_before_cancel；列一直保留。
--   · 名額只在「管理員批准」後釋放：
--       cancel_requested 仍佔位（避免會員自行取消即超賣）；
--       cancelled 才不計入容量。
--       因此本檔同步更新 event_registration_count / event_capacity_left /
--       trg_event_reg_guard_capacity 的口徑。
--   · 成績編輯：approved 列不直接改，先存 pending_edit（jsonb），
--     公開榜繼續用舊值；管理員批准才套用，駁回則保留舊值並寫原因。
--   · 所有會員動作走 SECURITY DEFINER RPC，不為會員放寬任何 RLS UPDATE 政策
--     （會員不能改 admin_note／status 等其他欄位）。
--   · 所有函式 set search_path = public；觸發器／RPC 的 EXECUTE 收回再授權。
--
--  執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行
-- =============================================================


-- -------------------------------------------------------------
-- §0  前置檢查（缺表就即刻停，不要半套結構）
-- -------------------------------------------------------------
do $$
begin
  if to_regclass('public.training_checkins') is null then
    raise exception '找不到 public.training_checkins，請先確認 schema 已建立';
  end if;
  if to_regclass('public.event_registrations') is null then
    raise exception '找不到 public.event_registrations，請先執行 migration-event-registrations.sql';
  end if;
  if to_regclass('public.hyrox_results') is null then
    raise exception '找不到 public.hyrox_results，請先執行 migration-hyrox-results.sql';
  end if;
end $$;


-- =============================================================
-- §1  training_checkins — 班表（Metal 固定班等）取消申請
-- =============================================================

-- 1.1 狀態白名單：加入 cancel_requested / cancelled
--     先按「約束定義含 status」逐個 drop，避免舊約束名稱不同而殘留、
--     令新狀態照樣被舊 CHECK 擋住。
do $$
declare c record;
begin
  for c in
    select conname
      from pg_constraint
     where conrelid = 'public.training_checkins'::regclass
       and contype = 'c'
       -- 只配「status 欄位」的 CHECK，不能誤刪 payment_status 等其他約束
       and pg_get_constraintdef(oid) ~ '^CHECK \(\(?status '
  loop
    execute format('alter table public.training_checkins drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.training_checkins
  add constraint training_checkins_status_check
  check (status in ('pending', 'approved', 'rejected', 'cancel_requested', 'cancelled'));

-- 1.2 取消申請／核實欄位（全部可為 null，既有列零影響）
alter table public.training_checkins
  add column if not exists status_before_cancel text,
  add column if not exists cancel_requested_at  timestamptz,
  add column if not exists cancel_reason        text,
  add column if not exists cancel_decided_at    timestamptz,
  add column if not exists cancel_decided_by    uuid references public.profiles(id) on delete set null,
  add column if not exists cancel_admin_note    text;

alter table public.training_checkins drop constraint if exists training_checkins_cancel_reason_len;
alter table public.training_checkins add constraint training_checkins_cancel_reason_len
  check (cancel_reason is null or length(cancel_reason) <= 200);

alter table public.training_checkins drop constraint if exists training_checkins_cancel_admin_note_len;
alter table public.training_checkins add constraint training_checkins_cancel_admin_note_len
  check (cancel_admin_note is null or length(cancel_admin_note) <= 500);

create index if not exists idx_checkins_cancel_requests
  on public.training_checkins (cancel_requested_at)
  where status = 'cancel_requested';

-- 1.3 會員申請取消（本人、提早一日、名額未釋放）
create or replace function public.request_training_cancellation(
  p_checkin_id uuid,
  p_reason text default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row            public.training_checkins%rowtype;
  v_session_date   date;
  v_session_status text;
  v_session_event  uuid;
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

  -- 重複按：當作成功（冪等），不要報錯
  if v_row.status = 'cancel_requested' then
    return 'requested';
  end if;

  if v_row.status not in ('pending', 'approved') then
    raise exception 'NOT_CANCELLABLE' using errcode = 'P0001';
  end if;

  select s.session_date, s.status, s.event_id
    into v_session_date, v_session_status, v_session_event
    from public.training_sessions s
   where s.id = v_row.session_id;

  if v_session_status = 'cancelled' then
    raise exception 'NOT_CANCELLABLE' using errcode = 'P0001';
  end if;

  /*
   * 收費活動（戶外 HYROX 等）的班次：報名本體在 event_registrations，
   * 要在「HYROX 報名」那筆申請取消，否則只取消了班表列、活動報名與名額仍在，
   * 兩邊會對不上。這裡擋下並叫會員去正確位置。
   */
  if v_session_event is not null then
    raise exception 'USE_EVENT_CANCEL' using errcode = 'P0001';
  end if;

  -- 「提早一日」：場次日期必須晚於今日（澳門時區），當日及過去不可申請
  if v_session_date is null
     or v_session_date <= (now() at time zone 'Asia/Macau')::date then
    raise exception 'TOO_LATE' using errcode = 'P0001';
  end if;

  update public.training_checkins
     set status               = 'cancel_requested',
         status_before_cancel = v_row.status,
         cancel_requested_at  = now(),
         cancel_reason        = nullif(left(btrim(coalesce(p_reason, '')), 200), ''),
         cancel_decided_at    = null,
         cancel_decided_by    = null,
         cancel_admin_note    = null
   where id = v_row.id;

  return 'requested';
end $$;

comment on function public.request_training_cancellation(uuid, text) is
  '會員申請取消班表報名（本人、場次日期晚於今日）；只改狀態與取消欄位，不刪列、不即時釋放名額';

-- 1.4 管理員核實（批准 → cancelled 釋放名額；駁回 → 還原原狀態）
create or replace function public.review_training_cancellation(
  p_checkin_id uuid,
  p_approve boolean,
  p_note text default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.training_checkins%rowtype;
begin
  if auth.uid() is null then
    raise exception 'UNAUTHENTICATED' using errcode = 'P0001';
  end if;
  if not public.is_admin() then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  select * into v_row
    from public.training_checkins
   where id = p_checkin_id
   for update;

  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_row.status <> 'cancel_requested' then
    raise exception 'NOT_PENDING' using errcode = 'P0001';
  end if;

  if p_approve then
    update public.training_checkins
       set status            = 'cancelled',
           cancel_decided_at = now(),
           cancel_decided_by = auth.uid(),
           cancel_admin_note = nullif(left(btrim(coalesce(p_note, '')), 500), '')
     where id = v_row.id;
    return 'approved';
  end if;

  update public.training_checkins
     set status               = coalesce(nullif(v_row.status_before_cancel, ''), 'pending'),
         status_before_cancel = null,
         cancel_requested_at  = null,
         cancel_reason        = null,
         cancel_decided_at    = now(),
         cancel_decided_by    = auth.uid(),
         cancel_admin_note    = nullif(left(btrim(coalesce(p_note, '')), 500), '')
   where id = v_row.id;

  return 'rejected';
end $$;

comment on function public.review_training_cancellation(uuid, boolean, text) is
  '管理員核實班表取消申請；批准後 status=cancelled（名額釋放），駁回則還原原狀態，紀錄保留';


-- =============================================================
-- §2  event_registrations — 戶外 HYROX 場次取消申請
-- =============================================================

-- 2.1 狀態白名單
do $$
declare c record;
begin
  for c in
    select conname
      from pg_constraint
     where conrelid = 'public.event_registrations'::regclass
       and contype = 'c'
       -- 只配「status 欄位」的 CHECK，不能誤刪 payment_status 等其他約束
       and pg_get_constraintdef(oid) ~ '^CHECK \(\(?status '
  loop
    execute format('alter table public.event_registrations drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.event_registrations
  add constraint event_registrations_status_check
  check (status in ('registered', 'cancel_requested', 'cancelled'));

-- 2.2 欄位
alter table public.event_registrations
  add column if not exists status_before_cancel text,
  add column if not exists cancel_requested_at  timestamptz,
  add column if not exists cancel_reason        text,
  add column if not exists cancel_decided_at    timestamptz,
  add column if not exists cancel_decided_by    uuid references public.profiles(id) on delete set null,
  add column if not exists cancel_admin_note    text;

alter table public.event_registrations drop constraint if exists event_registrations_cancel_reason_len;
alter table public.event_registrations add constraint event_registrations_cancel_reason_len
  check (cancel_reason is null or length(cancel_reason) <= 200);

alter table public.event_registrations drop constraint if exists event_registrations_cancel_admin_note_len;
alter table public.event_registrations add constraint event_registrations_cancel_admin_note_len
  check (cancel_admin_note is null or length(cancel_admin_note) <= 500);

create index if not exists idx_event_reg_cancel_requests
  on public.event_registrations (cancel_requested_at)
  where status = 'cancel_requested';

-- 2.3 容量口徑：cancel_requested 仍佔位（未批准不放位），cancelled 不計
create or replace function public.event_registration_count(p_event_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer
    from public.event_registrations r
   where r.event_id = p_event_id
     and r.status in ('registered', 'cancel_requested');
$$;

create or replace function public.event_capacity_left(p_event_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select case
           when e.capacity is null then null
           else greatest(
                  e.capacity - (
                    select count(*)::integer
                      from public.event_registrations r
                     where r.event_id = e.id
                       and r.status in ('registered', 'cancel_requested')
                  ),
                  0
                )
         end
    from public.events e
   where e.id = p_event_id;
$$;

create or replace function public.trg_event_reg_guard_capacity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_capacity integer;
  v_taken    integer;
begin
  if public.is_admin() then
    return new;
  end if;

  select e.capacity into v_capacity from public.events e where e.id = new.event_id;
  if v_capacity is null then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtext(new.event_id::text));

  select count(*)::integer into v_taken
    from public.event_registrations r
   where r.event_id = new.event_id
     and r.status in ('registered', 'cancel_requested')
     and r.user_id <> new.user_id;

  if v_taken >= v_capacity then
    raise exception 'EVENT_FULL' using errcode = '23514',
      hint = '這場活動名額已滿。';
  end if;

  return new;
end;
$$;

-- 2.4 會員申請取消（本人、HYROX 系列、活動日期晚於今日）
create or replace function public.request_event_cancellation(
  p_registration_id uuid,
  p_reason text default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row          public.event_registrations%rowtype;
  v_event_date   date;
  v_event_series text;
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

  if v_row.status = 'cancel_requested' then
    return 'requested';
  end if;
  if v_row.status <> 'registered' then
    raise exception 'NOT_CANCELLABLE' using errcode = 'P0001';
  end if;

  select e.event_date, e.series
    into v_event_date, v_event_series
    from public.events e
   where e.id = v_row.event_id;

  if v_event_series is distinct from 'hyrox' then
    raise exception 'NOT_CANCELLABLE' using errcode = 'P0001';
  end if;
  if v_event_date is null
     or v_event_date <= (now() at time zone 'Asia/Macau')::date then
    raise exception 'TOO_LATE' using errcode = 'P0001';
  end if;

  update public.event_registrations
     set status               = 'cancel_requested',
         status_before_cancel = v_row.status,
         cancel_requested_at  = now(),
         cancel_reason        = nullif(left(btrim(coalesce(p_reason, '')), 200), ''),
         cancel_decided_at    = null,
         cancel_decided_by    = null,
         cancel_admin_note    = null
   where id = v_row.id;

  return 'requested';
end $$;

comment on function public.request_event_cancellation(uuid, text) is
  '會員申請取消戶外 HYROX 報名（本人、活動日期晚於今日）；名額待管理員批准後才釋放';

-- 2.5 管理員核實（批准 → cancelled 並同步取消關聯班次報名）
create or replace function public.review_event_cancellation(
  p_registration_id uuid,
  p_approve boolean,
  p_note text default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.event_registrations%rowtype;
begin
  if auth.uid() is null then
    raise exception 'UNAUTHENTICATED' using errcode = 'P0001';
  end if;
  if not public.is_admin() then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  select * into v_row
    from public.event_registrations
   where id = p_registration_id
   for update;

  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_row.status <> 'cancel_requested' then
    raise exception 'NOT_PENDING' using errcode = 'P0001';
  end if;

  if p_approve then
    update public.event_registrations
       set status            = 'cancelled',
           cancel_decided_at = now(),
           cancel_decided_by = auth.uid(),
           cancel_admin_note = nullif(left(btrim(coalesce(p_note, '')), 500), '')
     where id = v_row.id;

    -- 報名時曾同步建立的班表報名（同會員、同活動的班次）一併取消，
    -- 否則那筆 pending 仍會佔用班表名額。只動取消相關欄位，不刪列。
    update public.training_checkins c
       set status               = 'cancelled',
           status_before_cancel = c.status,
           cancel_decided_at    = now(),
           cancel_decided_by    = auth.uid(),
           cancel_admin_note    = '隨 HYROX 報名取消（管理員批准）'
      from public.training_sessions s
     where s.id = c.session_id
       and s.event_id = v_row.event_id
       and c.user_id = v_row.user_id
       and c.status in ('pending', 'approved', 'cancel_requested');

    return 'approved';
  end if;

  update public.event_registrations
     set status               = coalesce(nullif(v_row.status_before_cancel, ''), 'registered'),
         status_before_cancel = null,
         cancel_requested_at  = null,
         cancel_reason        = null,
         cancel_decided_at    = now(),
         cancel_decided_by    = auth.uid(),
         cancel_admin_note    = nullif(left(btrim(coalesce(p_note, '')), 500), '')
   where id = v_row.id;

  return 'rejected';
end $$;

comment on function public.review_event_cancellation(uuid, boolean, text) is
  '管理員核實 HYROX 取消申請；批准後 status=cancelled（名額釋放）並同步取消關聯班次報名';


-- =============================================================
-- §3  hyrox_results — 成績編輯（管理員核對先生效）
-- =============================================================
alter table public.hyrox_results
  add column if not exists pending_edit      jsonb,
  add column if not exists edit_requested_at timestamptz,
  add column if not exists edit_reviewed_at  timestamptz,
  add column if not exists edit_reviewed_by  uuid references public.profiles(id) on delete set null,
  add column if not exists edit_admin_note   text;

alter table public.hyrox_results drop constraint if exists hyrox_results_pending_edit_shape;
alter table public.hyrox_results add constraint hyrox_results_pending_edit_shape
  check (pending_edit is null or jsonb_typeof(pending_edit) = 'object');

alter table public.hyrox_results drop constraint if exists hyrox_results_edit_admin_note_len;
alter table public.hyrox_results add constraint hyrox_results_edit_admin_note_len
  check (edit_admin_note is null or length(edit_admin_note) <= 500);

create index if not exists idx_hyrox_results_edit_requests
  on public.hyrox_results (edit_requested_at)
  where pending_edit is not null;

-- 3.1 會員申請修改已核可成績
--     payload 白名單：finish_seconds / race_name / race_date /
--                     team_name / teammates / note / image_path
--     （不改 division_code：改組別等於另一筆成績，且會撞 unique 鍵；
--       管理員仍可在後台直接修正組別。）
create or replace function public.request_hyrox_result_edit(
  p_id uuid,
  p_payload jsonb
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row       public.hyrox_results%rowtype;
  v_team_size integer;
  v_finish    integer;
  v_date      date;
  v_image     text;
begin
  if auth.uid() is null then
    raise exception 'UNAUTHENTICATED' using errcode = 'P0001';
  end if;

  select * into v_row
    from public.hyrox_results
   where id = p_id
     and user_id = auth.uid()
   for update;

  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  /*
   * 只有「已核可」的成績需要走待核流程（公開榜正在用它的值）。
   * pending／rejected 尚未生效，會員改正後直接回 pending 等管理員審核即可。
   */
  if v_row.status not in ('approved', 'pending', 'rejected') then
    raise exception 'NOT_EDITABLE' using errcode = 'P0001';
  end if;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'BAD_PAYLOAD' using errcode = 'P0001';
  end if;

  -- 必須附圖（每次修改都要重新上傳證明截圖，管理員才有東西可核）
  v_image := nullif(btrim(coalesce(p_payload ->> 'image_path', '')), '');
  if v_image is null then
    raise exception 'IMAGE_REQUIRED' using errcode = 'P0001';
  end if;
  if v_image like '/%'
     or position('..' in v_image) > 0
     or v_image not like (auth.uid()::text || '/%') then
    raise exception 'BAD_IMAGE' using errcode = 'P0001';
  end if;

  if p_payload ? 'finish_seconds' then
    if (p_payload ->> 'finish_seconds') !~ '^[0-9]{1,5}$' then
      raise exception 'BAD_PAYLOAD' using errcode = 'P0001';
    end if;
    v_finish := (p_payload ->> 'finish_seconds')::integer;
    if v_finish < 60 or v_finish > 86399 then
      raise exception 'BAD_PAYLOAD' using errcode = 'P0001';
    end if;
  end if;

  if p_payload ? 'race_name' then
    if length(btrim(coalesce(p_payload ->> 'race_name', ''))) not between 1 and 80 then
      raise exception 'BAD_PAYLOAD' using errcode = 'P0001';
    end if;
  end if;

  if p_payload ? 'race_date' then
    if (p_payload ->> 'race_date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'BAD_PAYLOAD' using errcode = 'P0001';
    end if;
    v_date := (p_payload ->> 'race_date')::date;
    if v_date > (now() at time zone 'Asia/Macau')::date then
      raise exception 'BAD_PAYLOAD' using errcode = 'P0001';
    end if;
    -- 同日同類別只可以有一筆（排除已拒絕；與提交判重同口徑）
    if exists (
      select 1 from public.hyrox_results r
       where r.user_id = v_row.user_id
         and r.division_code = v_row.division_code
         and r.race_date = v_date
         and r.id <> v_row.id
         and r.status <> 'rejected'
    ) then
      raise exception 'DUPLICATE' using errcode = 'P0001';
    end if;
  end if;

  if p_payload ? 'team_name'
     and length(btrim(coalesce(p_payload ->> 'team_name', ''))) > 60 then
    raise exception 'BAD_PAYLOAD' using errcode = 'P0001';
  end if;

  if p_payload ? 'teammates' then
    if jsonb_typeof(p_payload -> 'teammates') <> 'array' then
      raise exception 'BAD_PAYLOAD' using errcode = 'P0001';
    end if;
    select d.team_size into v_team_size
      from public.hyrox_divisions d
     where d.code = v_row.division_code;
    if v_team_size is null then
      raise exception 'BAD_PAYLOAD' using errcode = 'P0001';
    end if;
    if jsonb_array_length(p_payload -> 'teammates') <> greatest(v_team_size - 1, 0) then
      raise exception 'BAD_PAYLOAD' using errcode = 'P0001';
    end if;
    if exists (
      select 1 from jsonb_array_elements(p_payload -> 'teammates') el
       where jsonb_typeof(el) <> 'string'
          or btrim(el #>> '{}') = ''
          or char_length(el #>> '{}') > 40
    ) then
      raise exception 'BAD_PAYLOAD' using errcode = 'P0001';
    end if;
  end if;

  if p_payload ? 'note'
     and length(coalesce(p_payload ->> 'note', '')) > 200 then
    raise exception 'BAD_PAYLOAD' using errcode = 'P0001';
  end if;

  -- 已核可：只存待核內容，公開榜繼續用舊值（管理員批准才套用）
  if v_row.status = 'approved' then
    update public.hyrox_results
       set pending_edit      = p_payload,
           edit_requested_at = now(),
           edit_admin_note   = null
     where id = v_row.id;
    return 'requested';
  end if;

  -- 待審／已拒絕：直接更新並回到 pending（未生效前修改，管理員審核時一併核對）
  update public.hyrox_results
     set finish_seconds = case when p_payload ? 'finish_seconds'
                               then (p_payload ->> 'finish_seconds')::integer
                               else finish_seconds end,
         race_name      = case when p_payload ? 'race_name'
                               then btrim(p_payload ->> 'race_name')
                               else race_name end,
         race_date      = case when p_payload ? 'race_date'
                               then (p_payload ->> 'race_date')::date
                               else race_date end,
         team_name      = case when p_payload ? 'team_name'
                               then nullif(btrim(p_payload ->> 'team_name'), '')
                               else team_name end,
         teammates      = case when p_payload ? 'teammates'
                               then p_payload -> 'teammates'
                               else teammates end,
         note           = case when p_payload ? 'note'
                               then nullif(btrim(p_payload ->> 'note'), '')
                               else note end,
         image_path     = case when p_payload ? 'image_path'
                               then p_payload ->> 'image_path'
                               else image_path end,
         status         = 'pending',
         admin_note     = null,
         reviewed_by    = null,
         reviewed_at    = null,
         pending_edit   = null,
         edit_requested_at = null
   where id = v_row.id;

  return 'updated';
end $$;

comment on function public.request_hyrox_result_edit(uuid, jsonb) is
  '會員修改 HYROX 成績（必須附新截圖）：已核可 → 只寫 pending_edit 待管理員核對，公開榜仍用舊值；待審／已拒絕 → 直接更新並回到 pending';

-- 3.2 管理員核實（批准 → 套用 pending_edit；駁回 → 清空並寫原因）
create or replace function public.review_hyrox_result_edit(
  p_id uuid,
  p_approve boolean,
  p_note text default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row     public.hyrox_results%rowtype;
  v_payload jsonb;
begin
  if auth.uid() is null then
    raise exception 'UNAUTHENTICATED' using errcode = 'P0001';
  end if;
  if not public.is_admin() then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  select * into v_row
    from public.hyrox_results
   where id = p_id
   for update;

  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_row.pending_edit is null then
    raise exception 'NO_EDIT' using errcode = 'P0001';
  end if;

  if p_approve then
    v_payload := v_row.pending_edit;

    -- 批准前再驗一次日期唯一性（申請後可能有新提交）
    if v_payload ? 'race_date' and exists (
      select 1 from public.hyrox_results r
       where r.user_id = v_row.user_id
         and r.division_code = v_row.division_code
         and r.race_date = (v_payload ->> 'race_date')::date
         and r.id <> v_row.id
         and r.status <> 'rejected'
    ) then
      raise exception 'DUPLICATE' using errcode = 'P0001';
    end if;

    update public.hyrox_results
       set finish_seconds   = case when v_payload ? 'finish_seconds'
                                   then (v_payload ->> 'finish_seconds')::integer
                                   else finish_seconds end,
           race_name        = case when v_payload ? 'race_name'
                                   then btrim(v_payload ->> 'race_name')
                                   else race_name end,
           race_date        = case when v_payload ? 'race_date'
                                   then (v_payload ->> 'race_date')::date
                                   else race_date end,
           team_name        = case when v_payload ? 'team_name'
                                   then nullif(btrim(v_payload ->> 'team_name'), '')
                                   else team_name end,
           teammates        = case when v_payload ? 'teammates'
                                   then v_payload -> 'teammates'
                                   else teammates end,
           note             = case when v_payload ? 'note'
                                   then nullif(btrim(v_payload ->> 'note'), '')
                                   else note end,
           image_path       = case when v_payload ? 'image_path'
                                   then v_payload ->> 'image_path'
                                   else image_path end,
           pending_edit     = null,
           edit_requested_at = null,
           edit_reviewed_at = now(),
           edit_reviewed_by = auth.uid(),
           edit_admin_note  = null
     where id = v_row.id;

    return 'approved';
  end if;

  update public.hyrox_results
     set pending_edit      = null,
         edit_requested_at = null,
         edit_reviewed_at  = now(),
         edit_reviewed_by  = auth.uid(),
         edit_admin_note   = nullif(left(btrim(coalesce(p_note, '')), 500), '')
   where id = v_row.id;

  return 'rejected';
end $$;

comment on function public.review_hyrox_result_edit(uuid, boolean, text) is
  '管理員核實成績修改申請；批准才套用 pending_edit，駁回保留原成績並記錄原因';


-- =============================================================
-- §3.5  封鎖會員直刪（2026-12-14 交叉驗證 FAIL）
-- ------------------------------------------------------------
-- 取消只可經會員個人頁申請；API 的 DELETE 已改成回 409。
-- 這裡再把 DB 的 member DELETE 政策收回，避免有人繞過 API 直打 PostgREST：
--   · training_checkins：刪 checkins_delete_own_pending（管理員走 delete_checkin RPC）
--   · event_registrations：改成只准管理員（會員不可直刪，包括 HYROX 列）
--   · hyrox_results：刪 results_delete_own_pending（管理員另有 results_admin_delete）
-- 全部 idempotent，可重複執行。
-- =============================================================

drop policy if exists "checkins_delete_own_pending" on public.training_checkins;

drop policy if exists "event_reg_delete_own_or_admin" on public.event_registrations;
create policy "event_reg_delete_own_or_admin" on public.event_registrations
  for delete using (public.is_admin());

drop policy if exists "results_delete_own_pending" on public.hyrox_results;

-- 座位用量檢視改用新口徑：cancel_requested 仍佔位，cancelled 不再計入。
-- 舊版 filter 只排除 rejected，批准取消後名額不會釋放（交叉驗證 FAIL）。
create or replace view public.session_seats as
select
  s.id                                as session_id,
  s.capacity                          as capacity,
  count(c.id) filter (
    where c.status in ('pending', 'approved', 'cancel_requested')
  ) as taken
from public.training_sessions s
left join public.training_checkins c on c.session_id = s.id
group by s.id, s.capacity;

comment on view public.session_seats is
  '場次報名彙總（前台日期頁顯示剩餘名額用）：只輸出 session_id/capacity/taken，不含任何會員資料。cancel_requested 仍佔位，rejected／cancelled 不計。';

grant select on public.session_seats to anon, authenticated;


-- =============================================================
-- §4  權限（RPC 只給已登入會員／管理員；函式內部再驗本人或 is_admin）
-- =============================================================
revoke all on function public.request_training_cancellation(uuid, text) from public, anon;
revoke all on function public.review_training_cancellation(uuid, boolean, text) from public, anon;
revoke all on function public.request_event_cancellation(uuid, text) from public, anon;
revoke all on function public.review_event_cancellation(uuid, boolean, text) from public, anon;
revoke all on function public.request_hyrox_result_edit(uuid, jsonb) from public, anon;
revoke all on function public.review_hyrox_result_edit(uuid, boolean, text) from public, anon;

grant execute on function public.request_training_cancellation(uuid, text) to authenticated;
grant execute on function public.review_training_cancellation(uuid, boolean, text) to authenticated;
grant execute on function public.request_event_cancellation(uuid, text) to authenticated;
grant execute on function public.review_event_cancellation(uuid, boolean, text) to authenticated;
grant execute on function public.request_hyrox_result_edit(uuid, jsonb) to authenticated;
grant execute on function public.review_hyrox_result_edit(uuid, boolean, text) to authenticated;

notify pgrst, 'reload schema';


-- =============================================================
-- §5  執行後驗證（貼進 SQL Editor 逐條跑）
-- =============================================================
-- 5.1 新欄位都在
--   select table_name, column_name from information_schema.columns
--    where table_schema='public'
--      and table_name in ('training_checkins','event_registrations','hyrox_results')
--      and column_name in ('cancel_requested_at','cancel_reason','status_before_cancel',
--                          'cancel_decided_at','cancel_decided_by','cancel_admin_note',
--                          'pending_edit','edit_requested_at','edit_reviewed_at',
--                          'edit_reviewed_by','edit_admin_note')
--    order by table_name, column_name;
--
-- 5.2 狀態白名單已放寬
--   select conname, pg_get_constraintdef(oid)
--     from pg_constraint
--    where conrelid in ('public.training_checkins'::regclass,
--                       'public.event_registrations'::regclass)
--      and contype='c';
--
-- 5.3 六支 RPC 都在
--   select proname, pg_get_function_arguments(oid)
--     from pg_proc p join pg_namespace n on n.oid=p.pronamespace
--    where n.nspname='public'
--      and proname in ('request_training_cancellation','review_training_cancellation',
--                      'request_event_cancellation','review_event_cancellation',
--                      'request_hyrox_result_edit','review_hyrox_result_edit');
--
-- 5.4 容量函式已用新口徑（cancel_requested 仍佔位）
--   select public.event_registration_count('<event-uuid>'),
--          public.event_capacity_left('<event-uuid>');
--
-- 5.5 名額未提早釋放（會員申請後數字不變，管理員批准後才減）
--   select id, status, cancel_requested_at from public.event_registrations
--    where status in ('cancel_requested','cancelled') limit 10;
--
-- 【回滾段（需要時才解開；會刪掉本檔新增的欄位與函式）】
--   drop function if exists public.review_hyrox_result_edit(uuid, boolean, text);
--   drop function if exists public.request_hyrox_result_edit(uuid, jsonb);
--   drop function if exists public.review_event_cancellation(uuid, boolean, text);
--   drop function if exists public.request_event_cancellation(uuid, text);
--   drop function if exists public.review_training_cancellation(uuid, boolean, text);
--   drop function if exists public.request_training_cancellation(uuid, text);
--   -- 欄位與狀態列不建議回滾（會令既有取消紀錄變成非法狀態）
-- =============================================================
