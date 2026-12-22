-- =============================================================
-- migration-20261222-post-update-fixes.sql
--
-- 2026-12-22 獨立 10 人驗收修補（冪等，可重複執行）
--
-- 涵蓋：
--   §1  MSW09-1  新增 public.replace_race_entries() 交易式原子替換 RPC
--   §2  MSW09-2  public.race_event_accepting() 補上完賽日檢查（Asia/Macau）
--   §3  notify pgrst, 'reload schema'
--
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行
-- =============================================================


-- =============================================================
-- §1  MSW09-1：原子替換單筆報名的 race_entries（避免先刪後插併發遺失）
-- =============================================================

create or replace function public.replace_race_entries(
  p_registration_id uuid,
  p_entries         jsonb
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_reg_id   uuid;
  v_event_id uuid;
begin
  if auth.uid() is null then
    raise exception 'UNAUTHENTICATED' using errcode = '42501';
  end if;

  if p_entries is null or jsonb_typeof(p_entries) <> 'array' or jsonb_array_length(p_entries) < 1 then
    raise exception 'ENTRIES_REQUIRED' using errcode = '22023';
  end if;

  -- 鎖定該筆報名，確保同筆報名併發 PATCH 序列化，並受 RLS 限制為本人且尚未取消
  select r.id, r.event_id
    into v_reg_id, v_event_id
    from public.race_registrations r
   where r.id = p_registration_id
     and r.user_id = auth.uid()
     and r.status <> 'cancelled'
   for update;

  if v_reg_id is null then
    raise exception 'REGISTRATION_NOT_EDITABLE' using errcode = '42501';
  end if;

  if not public.race_event_accepting(v_event_id) then
    raise exception 'RACE_CLOSED' using errcode = '42501';
  end if;

  delete from public.race_entries
   where registration_id = v_reg_id;

  insert into public.race_entries (registration_id, category_id, teammate_names)
  select
    v_reg_id,
    (elem->>'category_id')::uuid,
    coalesce(elem->>'teammate_names', '')
  from jsonb_array_elements(p_entries) as elem;
end;
$$;

revoke all on function public.replace_race_entries(uuid, jsonb) from public, anon;
grant execute on function public.replace_race_entries(uuid, jsonb) to authenticated;


-- =============================================================
-- §2  MSW09-2：race_event_accepting() 補齊完賽日檢查（對齊 API）
-- =============================================================

create or replace function public.race_event_accepting(p_event_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.events e
     where e.id = p_event_id
       and e.series = 'race'
       and e.status = 'open'
       and coalesce(e.end_date, e.event_date) >= (now() at time zone 'Asia/Macau')::date
       and (e.registration_deadline is null or now() <= e.registration_deadline)
  );
$$;

grant execute on function public.race_event_accepting(uuid) to anon, authenticated;


-- =============================================================
-- §3  讓 PostgREST 立刻重載 schema 與函式簽名
-- =============================================================

notify pgrst, 'reload schema';
