-- =============================================================
-- migration-20261211-roster-edit.sql
--
-- 班表報名名單「可編輯」——給 /admin/schedule/roster 用
--
-- 站主要求（2026-12-11）：
--   「表格中，除了會員姓名電郵那一項，其他都要能夠編輯。」
--   即：確認／駁回、撤銷已確認、刪除報名、現場手動補登。
--
-- 為什麼要新增 RPC 而不是在 API 直接 update：
--   1. 撤銷與刪除都要「同時」沖銷 point_transactions。
--      目前一次確認會寫兩筆帳（checkin + event_participation，實測 +10/+50），
--      兩張表必須在同一個交易內完成，API 端分兩次呼叫一定會出現
--      「狀態改了、分沒退」或「分退了、狀態沒改」的半套狀態。
--   2. review_checkin 明確擋掉非 pending（'該簽到已確認過'），
--      撤銷不能重用，必須另開一支，否則只能改 DB 繞過業務規則。
--
-- 本檔三支函式：
--   revoke_checkin      approved → rejected，按帳本實查金額沖銷
--   delete_checkin      刪除報名（approved 先沖銷再刪）
--   admin_add_checkin   後台補登（含名額、重複、未舉行場次三道檢查）
--
-- 可重複執行：全部 create or replace，不 drop 任何表、不動資料。
-- =============================================================

-- -------------------------------------------------------------
-- §0 前置檢查：缺少 add_points 時立即終止，不要把錯誤延後到第一筆操作
-- -------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.add_points(uuid,integer,text,text,uuid)') is null then
    raise exception '缺少 public.add_points(...)，請先執行 schema.sql 再跑本檔。';
  end if;
  if to_regprocedure('public.is_admin()') is null then
    raise exception '缺少 public.is_admin()，請先執行 schema.sql 再跑本檔。';
  end if;
end
$$;

-- -------------------------------------------------------------
-- §1 內部：沖銷某筆簽到的積分（保留原始正向帳，另寫一筆負向沖銷）
--
-- 為什麼「只補負帳、不刪原始帳」：
--   ① 會員的積分明細要看得懂。留著 +10 / +50 再一筆 -60，
--      會員看到的是「拿過又被退回」，而不是一筆莫名的 -60。
--   ② point_transactions 的 sum(delta) 必須永遠等於 profiles.points。
--      一旦刪掉原始列，帳本總和就與點數脫節，日後對帳一定對不上。
--   ③ 唯一索引 uq_point_tx_per_ref 只涵蓋 checkin / event_participation；
--      沖銷用 ref_type='checkin_revoke' 另立一列，不會撞索引。
--
-- 重新確認（撤銷後再補登）由 admin_add_checkin 的「補到應發」分支處理，
-- 不會重插同 ref 的正向帳。
-- -------------------------------------------------------------
create or replace function public.reverse_checkin_points(
  p_checkin_id uuid,
  p_user_id    uuid,
  p_reason     text
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_net integer := 0;
begin
  select coalesce(sum(delta), 0)
    into v_net
    from public.point_transactions
   where ref_id = p_checkin_id
     and ref_type in ('checkin', 'event_participation');

  if v_net = 0 then
    return 0;
  end if;

  perform public.add_points(
    p_user_id,
    -v_net,
    coalesce(nullif(btrim(coalesce(p_reason, '')), ''), '撤銷簽到（退回已發積分）'),
    'checkin_revoke',
    p_checkin_id
  );

  return v_net;
end;
$$;

comment on function public.reverse_checkin_points(uuid, uuid, text) is
  '內部用：沖銷某筆簽到的積分（刪除 checkin/event_participation 正向帳，補一筆 checkin_revoke 負帳），回傳被沖銷的淨額。';

-- -------------------------------------------------------------
-- §2 撤銷已確認（approved → rejected，並退回已發積分）
--
-- 積分「按帳本實查」而不是寫死 60：
--   · 舊資料可能只有 checkin 一筆（event_participation 是後加的）
--   · points_per_checkin 是後台可調的設定值，日後改成 15 分也不會算錯
--   · 已經被人工調整過的帳，退回的永遠是「當初實際寫入的淨額」
-- -------------------------------------------------------------
create or replace function public.revoke_checkin(
  p_checkin_id uuid,
  p_reason     text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c    public.training_checkins%rowtype;
  v_net  integer := 0;
  v_note text;
begin
  if not public.is_admin() then
    raise exception 'ONLY_ADMIN' using errcode = '42501';
  end if;

  select * into v_c
    from public.training_checkins
   where id = p_checkin_id
   for update;

  if not found then
    raise exception 'CHECKIN_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_c.status = 'pending' then
    raise exception 'CHECKIN_PENDING' using errcode = 'P0001',
      hint = '這筆還沒確認，請用「駁回」而不是「撤銷」。';
  end if;

  if v_c.status <> 'approved' then
    raise exception 'CHECKIN_NOT_APPROVED' using errcode = 'P0001',
      hint = '只有已確認的報名可以撤銷。';
  end if;

  v_net := public.reverse_checkin_points(
    v_c.id, v_c.user_id, '撤銷簽到（退回已發積分）'
  );

  v_note := nullif(btrim(coalesce(p_reason, '')), '');

  update public.training_checkins
     set status       = 'rejected',
         confirmed_by = auth.uid(),
         admin_note   = coalesce(v_note, admin_note)
   where id = v_c.id;

  return jsonb_build_object(
    'ok', true,
    'checkin_id', v_c.id,
    'user_id', v_c.user_id,
    'reversed_points', v_net,
    'previous_status', v_c.status
  );
end;
$$;

comment on function public.revoke_checkin(uuid, text) is
  '撤銷已確認的班表報名：status approved → rejected，並按 point_transactions 實查金額寫入負分沖銷（ref_type=checkin_revoke）。僅管理員。';

-- -------------------------------------------------------------
-- §3 刪除報名紀錄（approved 先沖銷積分再刪列）
--
-- point_transactions.ref_id 沒有外鍵，刪 checkin 不會帶走帳本；
-- 我們刻意「保留」原本兩筆正向帳 + 一筆負向沖銷，稽核才追得回來。
-- -------------------------------------------------------------
create or replace function public.delete_checkin(
  p_checkin_id uuid,
  p_reason     text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c        public.training_checkins%rowtype;
  v_net      integer := 0;
  v_reversed integer := 0;
begin
  if not public.is_admin() then
    raise exception 'ONLY_ADMIN' using errcode = '42501';
  end if;

  select * into v_c
    from public.training_checkins
   where id = p_checkin_id
   for update;

  if not found then
    raise exception 'CHECKIN_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_c.status = 'approved' then
    v_reversed := public.reverse_checkin_points(
      v_c.id, v_c.user_id, '刪除報名（退回已發積分）'
    );
    v_net := v_reversed;
  end if;

  delete from public.training_checkins where id = v_c.id;

  return jsonb_build_object(
    'ok', true,
    'checkin_id', v_c.id,
    'user_id', v_c.user_id,
    'previous_status', v_c.status,
    'reversed_points', v_reversed
  );
end;
$$;

comment on function public.delete_checkin(uuid, text) is
  '刪除班表報名紀錄（管理員）：已確認者先按帳本沖銷積分再刪列，帳本保留正負兩筆可追溯。';

-- -------------------------------------------------------------
-- §4 後台手動補登（現場 walk-in／電話報名）
--
-- 三道檢查與會員自助報名（/api/training/checkins）對齊：
--   ① 場次存在、未取消
--   ② 名額未滿（taken = pending + approved，同一口徑）
--   ③ 不可重複：已存在 pending/approved 直接拒絕；曾被駁回則復活同一列
--
-- 另外沿用 ISSUE-70：未舉行的場次不可先確認為 approved（避免沒上課先拿分），
-- 這種情況請補成 pending，等當日再確認。
-- -------------------------------------------------------------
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
  /* 注意：PL/pgSQL 的 FOUND 會被「之後每一個」select 覆寫。
     這裡一旦查完 v_ex 就立刻存成 v_exists，後面算名額的 count(*) 才不會
     把「查無此人」誤判成「已存在」（那會導致 update 0 列、仍照發積分）。 */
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

  if v_exists and v_ex.status in ('pending', 'approved') then
    raise exception 'ALREADY_REGISTERED' using errcode = '23505',
      hint = '這位會員在這場已經有報名紀錄。';
  end if;

  select count(*) into v_taken
    from public.training_checkins
   where session_id = p_session_id
     and status in ('pending', 'approved')
     and (v_ex.id is null or id <> v_ex.id);

  if coalesce(v_s.capacity, 0) > 0 and v_taken >= v_s.capacity then
    raise exception 'SESSION_FULL' using errcode = '23514',
      hint = '這場名額已滿，請先加大名額或改補其他場次。';
  end if;

  if v_exists then
    -- 曾被駁回：復活同一列（unique(session_id,user_id) 不允許重插）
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
      -- 首次發分：與 review_checkin 完全相同的兩筆
      perform public.add_points(
        p_user_id,
        public.setting_num('points_per_checkin', 10)::int,
        '定期訓練簽到',
        'checkin',
        v_id
      );
      -- 活動出席獎由 migration-points-r1-2-earn.sql 提供；未跑過該檔時跳過，
      -- 不要因為一支可選 migration 讓整個補登失敗。
      if to_regprocedure('public.award_event_participation(uuid,uuid)') is not null then
        perform public.award_event_participation(p_user_id, v_id);
      end if;
    else
      /*
       * 這筆以前發過分（可能被撤銷過）：補到「應發」為止。
       *   expected = 簽到分 + （帳本裡有活動出席獎 ? 出席獎 : 0）
       *   net      = 該筆報名在帳本上的實際餘額（含 checkin_revoke 負數）
       * 必須把 checkin_revoke 計入，否則「撤銷後再補登」會誤判餘額仍是 60、
       * 不做補發，結果狀態變已確認但分數停在 0（本機測試就是這個情況）。
       * 只補差額而不重插同 ref 的正向帳，才不會撞 uq_point_tx_per_ref。
       */
      /*
       * 應發額必須取「這筆報名當初實際發出的正向帳總和」，不能用
       * app_settings 的當前值重算：
       *   · 站主日後把 event_bonus 由 50 改成 80，對舊簽到做
       *     「撤銷 → 補登」就會變成撤銷 -60、補登 +90，會員平白多 30 分。
       *   · 反向調低也一樣會少給。
       * 只加總 checkin / event_participation 兩種原始正向帳，剛好等於
       * 當初實發金額，與設定值漂移完全解耦。
       */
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

comment on function public.admin_add_checkin(uuid, uuid, text, text) is
  '後台手動補登班表報名（管理員）：檢查場次狀態、名額、重複；approved 時同步發簽到分與活動出席分（後者若函式存在）。';

-- -------------------------------------------------------------
-- §5 權限：只給已登入管理員（函式內部另有 is_admin() 檢查）
-- -------------------------------------------------------------
revoke all on function public.reverse_checkin_points(uuid, uuid, text) from public;
revoke all on function public.revoke_checkin(uuid, text)          from public;
revoke all on function public.delete_checkin(uuid, text)          from public;
revoke all on function public.admin_add_checkin(uuid, uuid, text, text) from public;

grant execute on function public.revoke_checkin(uuid, text)          to authenticated;
grant execute on function public.delete_checkin(uuid, text)          to authenticated;
grant execute on function public.admin_add_checkin(uuid, uuid, text, text) to authenticated;

-- PostgREST 快取 schema，補一句讓新函式即時可見
notify pgrst, 'reload schema';

-- =============================================================
-- 回滾（逐段執行，只在真的要撤回時用）
-- -------------------------------------------------------------
-- drop function if exists public.revoke_checkin(uuid, text);
-- drop function if exists public.delete_checkin(uuid, text);
-- drop function if exists public.admin_add_checkin(uuid, uuid, text, text);
--
-- 註：回滾只移除「入口」，不會自動退還已被撤銷的分數；
--     若要還原某筆，請在後台用「補登 → 已確認」重建該筆報名，
--     系統會重新寫入一筆正向帳，與原本的負向帳相抵。
-- =============================================================
