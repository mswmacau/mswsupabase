-- =============================================================
--  migration-20261211-registration-guards.sql
--
--  2026-12-11 站主指示「24 項按判斷標準全部執行」的資料庫部分。
--  一次補齊四個伺服器端護欄（全部 idempotent，可重複執行）：
--
--    §1  event_registration_count(uuid)／event_capacity_left(uuid)
--        SECURITY DEFINER 計數函式。會員端 RLS 只讀得到自己那一列，
--        前端／API 無法自行 count，這兩個函式只回「數字」不回人名。
--    §2  報名容量守衛 trigger（L-02）
--        名額已滿 → 拒絕 insert（EVENT_FULL），不再只靠前台文案。
--    §3  報名開放時間守衛 trigger（H-01／L-02）
--        活動已下架、日期已過、或「活動日已到開始時間」→ 拒絕 insert。
--    §4  付款狀態強制 trigger（L-01，交接文件標示的 P0）
--        原 trigger 遇到呼叫端自帶 payment_status 就尊重不覆蓋，
--        會員可用 REST 直接寫 confirmed 繞過人工核對。
--        本段在非管理員寫入時重算金額並強制狀態，管理員不受影響。
--
--  依賴：public.is_admin()（schema.sql 已存在）、events.capacity /
--        events.start_time / events.registration_config（後者可能未貼，
--        本檔以 information_schema 判斷後動態處理）。
--
--  安全：所有函式 set search_path = public；計數函式只回整數；
--        觸發器函式撤銷 PUBLIC/anon/authenticated 的 EXECUTE。
-- =============================================================

-- -------------------------------------------------------------
-- §0 前置檢查（fail-fast）
--
-- plpgsql 函式本體在建立時不驗證欄位，缺欄位會在「第一次有人報名」時
-- 才爆 42703，等於把錯誤延後到上線後。這裡先檢查，缺就立刻擋下。
-- -------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'events'
       and column_name = 'registration_config'
  ) then
    raise exception '缺少 events.registration_config。請先執行 supabase/migration-20261208-hyrox-form-builder.sql';
  end if;

  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'event_registrations'
       and column_name = 'payment_amount_cents'
  ) then
    raise exception '缺少 event_registrations.payment_amount_cents。請先執行 supabase/migration-paid-events-1.sql';
  end if;
end $$;

-- -------------------------------------------------------------
-- §1 計數函式（唯讀）
-- -------------------------------------------------------------

/** 某活動「已報名」人數（不含已取消） */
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
     and r.status = 'registered';
$$;

comment on function public.event_registration_count(uuid) is
  '活動已報名人數（SECURITY DEFINER，只回數字；會員端 RLS 數不到別人的列）';

/**
 * 剩餘名額：null = 不限／未設定（不要當成 0）。
 * 回傳值已夾在 0 以上，前後台可以直接顯示「剩 N 位」。
 */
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
                       and r.status = 'registered'
                  ),
                  0
                )
         end
    from public.events e
   where e.id = p_event_id;
$$;

comment on function public.event_capacity_left(uuid) is
  '活動剩餘名額；null 代表不限／未設定（不是 0）';

revoke all on function public.event_registration_count(uuid) from public, anon;
revoke all on function public.event_capacity_left(uuid) from public, anon;
grant execute on function public.event_registration_count(uuid) to authenticated;
grant execute on function public.event_capacity_left(uuid) to authenticated;

-- -------------------------------------------------------------
-- §2 容量守衛（L-02）
-- -------------------------------------------------------------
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
  -- 管理員（後台補登、搬名單）不受限
  if public.is_admin() then
    return new;
  end if;

  select e.capacity into v_capacity from public.events e where e.id = new.event_id;
  if v_capacity is null then
    return new;                       -- 名額不限
  end if;

  -- 同一場活動的報名序列化，避免兩人同時送出時都讀到「還有一位」
  -- （單純 count 後 insert 在高併發下會超賣；本鎖在交易結束自動釋放）
  perform pg_advisory_xact_lock(hashtext(new.event_id::text));

  -- 排除自己那一列：重送／冪等寫入不應把自己算成第二位
  select count(*)::integer into v_taken
    from public.event_registrations r
   where r.event_id = new.event_id
     and r.status = 'registered'
     and r.user_id <> new.user_id;

  if v_taken >= v_capacity then
    raise exception 'EVENT_FULL' using errcode = '23514',
      hint = '這場活動名額已滿。';
  end if;

  return new;
end;
$$;

revoke all on function public.trg_event_reg_guard_capacity()
  from public, anon, authenticated;

drop trigger if exists event_reg_guard_capacity on public.event_registrations;
create trigger event_reg_guard_capacity
  before insert on public.event_registrations
  for each row execute function public.trg_event_reg_guard_capacity();

-- -------------------------------------------------------------
-- §3 開放時間守衛（H-01：活動日開始後不再收報名）
-- -------------------------------------------------------------
create or replace function public.trg_event_reg_guard_open()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status  text;
  v_date    date;
  v_start   text;   -- events.start_time 是 text（00:00~20 字元），不是 time
  v_hhmm    text;
  v_now     timestamp := (now() at time zone 'Asia/Macau');
begin
  if public.is_admin() then
    return new;
  end if;

  select e.status, e.event_date, e.start_time
    into v_status, v_date, v_start
    from public.events e
   where e.id = new.event_id;

  if v_status is distinct from 'published' then
    raise exception 'EVENT_CLOSED' using errcode = '23514',
      hint = '這個活動目前未開放報名。';
  end if;

  if v_date is not null then
    if v_date < v_now::date then
      raise exception 'EVENT_CLOSED' using errcode = '23514',
        hint = '這個活動已經結束。';
    /* 只認 HH:MM 或 HH:MM:SS 這兩種寫法（與前端 shortTime 的 slice(0,5) 同口徑）。
       其他格式（例如「上午 9 時」）一律不判斷，寧可放行也不誤擋——
       直接 cast 成 time 會在第一次報名時拋 22007，令整場活動無法報名。 */
    elsif v_date = v_now::date
          and v_start ~ '^[0-9]{2}:[0-9]{2}'
          and substring(v_start from 1 for 5) <= to_char(v_now, 'HH24:MI') then
      raise exception 'EVENT_CLOSED' using errcode = '23514',
        hint = '這個活動已經開始，報名已截止。';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.trg_event_reg_guard_open()
  from public, anon, authenticated;

drop trigger if exists event_reg_guard_open on public.event_registrations;
create trigger event_reg_guard_open
  before insert on public.event_registrations
  for each row execute function public.trg_event_reg_guard_open();

-- -------------------------------------------------------------
-- §4 付款狀態強制（L-01）
--
-- 規則（只針對非管理員）：
--   1. 有 selected_tier_id（HYROX 方案報名）→ 以該方案在
--      registration_config.pricing_options 內的 price_cents 為準，
--      呼叫端送來的金額一律覆蓋。方案不存在／未啟用 → 退回 events.fee_cents。
--   2. 沒有 selected_tier_id（通用活動）→ 一律以 events.fee_cents 為準。
--      **不再**接受「剛好等於某個方案價」的呼叫端金額——否則同一場同時有
--      免費方案與付費方案時，會員可用 REST 送 0 元混進付費場。
--   3. payment_status 由最終金額決定：> 0 → pending_review，= 0 → not_required。
--      呼叫端送 confirmed / rejected 一律被覆蓋。
--
-- 註：selected_tier_id 用 to_jsonb(new) 讀，欄位不存在（migration-20261208
--     未貼）時只會得到 null，不會讓整個 trigger 編譯失敗。
--
-- 觸發器命名刻意排在其餘 event_reg_* 之後（Postgres 依名稱字母序觸發），
-- 確保它是最後一個改寫 payment_status 的人。
-- -------------------------------------------------------------
create or replace function public.trg_event_reg_force_payment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_fee        integer;
  v_config     jsonb;
  v_amount     integer;
  v_tier_id    text;
  v_tier_price integer;
begin
  if public.is_admin() then
    return new;
  end if;

  /*
   * UPDATE 分支的保護（2026-12-11 補）：
   * 這支 trigger 原本只掛 INSERT，於是會員用 submit_event_payment_proof
   * 重交付款截圖時可以把 payment_amount_cents 改成任意值
   * （本機實測 6000 → 0，審核清單上就出現一張 0 元待審單）。
   *
   * 掛上 UPDATE 後要避免另一個方向的破壞：會員對「已由管理員審核」的列
   * 做任何 UPDATE（例如改備註）時，金額與狀態不得被降級回 pending_review。
   * 因此已審核狀態一律凍結原值。
   */
  if tg_op = 'UPDATE' and old.payment_status in ('confirmed', 'rejected') then
    new.payment_amount_cents := old.payment_amount_cents;
    new.payment_status := old.payment_status;
    return new;
  end if;

  select coalesce(e.fee_cents, 0),
         case when e.registration_config is not null
                   and jsonb_typeof(e.registration_config) = 'object'
              then e.registration_config else null end
    into v_fee, v_config
    from public.events e
   where e.id = new.event_id;

  v_fee := coalesce(v_fee, 0);
  v_tier_id := nullif(to_jsonb(new) ->> 'selected_tier_id', '');

  -- 只認「該方案」的價，不是任意方案價
  if v_tier_id is not null
     and v_config is not null
     and jsonb_typeof(v_config -> 'pricing_options') = 'array' then
    select (opt ->> 'price_cents')::integer
      into v_tier_price
      from jsonb_array_elements(v_config -> 'pricing_options') opt
     where opt ->> 'id' = v_tier_id
       and coalesce(opt ->> 'enabled', 'true') <> 'false'
       and (opt ->> 'price_cents') ~ '^[0-9]+$'
     limit 1;
  end if;

  v_amount := coalesce(v_tier_price, v_fee, 0);

  new.payment_amount_cents := v_amount;
  new.payment_status := case when v_amount > 0 then 'pending_review' else 'not_required' end;

  return new;
end;
$$;

revoke all on function public.trg_event_reg_force_payment()
  from public, anon, authenticated;

drop trigger if exists event_reg_z_force_payment on public.event_registrations;
create trigger event_reg_z_force_payment
  before insert on public.event_registrations
  for each row execute function public.trg_event_reg_force_payment();

-- 同一支函式再掛 UPDATE：堵住 submit_event_payment_proof 的自填金額缺口
-- （該 RPC 是 SECURITY DEFINER 的 UPDATE，原 trigger 只掛 INSERT 攔不到）
drop trigger if exists event_reg_z_force_payment_upd on public.event_registrations;
create trigger event_reg_z_force_payment_upd
  before update on public.event_registrations
  for each row execute function public.trg_event_reg_force_payment();

-- 讓 PostgREST 立刻看到新函式
notify pgrst, 'reload schema';

do $$
begin
  raise notice '=== migration-20261211-registration-guards.sql 完成（§1–§4）===';
  raise notice '驗證：select public.event_capacity_left(''<event-uuid>'');';
  raise notice '驗證：以會員 JWT 直接 insert payment_status=confirmed → 應被改回 pending_review。';
end $$;

-- =============================================================
-- 執行後驗證（貼進 SQL Editor 逐條跑）
-- =============================================================
-- -- 1) 函式存在且是 SECURITY DEFINER
-- select p.proname, p.prosecdef, pg_get_function_arguments(p.oid)
--   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--  where n.nspname = 'public'
--    and p.proname in ('event_registration_count','event_capacity_left');
--
-- -- 2) 四個觸發器都在
-- select tgname from pg_trigger t join pg_class c on c.oid = t.tgrelid
--  where c.relname = 'event_registrations' and not t.tgisinternal
--  order by tgname;
--
-- -- 3) 容量（12/16 場次）
-- select capacity, public.event_registration_count(id), public.event_capacity_left(id)
--   from public.events where id = '52c193c4-a82e-480d-bea3-8d8aead3457d';
