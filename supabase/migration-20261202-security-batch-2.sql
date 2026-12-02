-- ============================================================
-- 20261202 權限收緊第二批（ISSUE-56 / ISSUE-96）
--
-- 兩件都是「低」嚴重性，但都屬縱深防禦：
--   ① ISSUE-56：後台手動建帳號會自動拿到 +200 註冊獎，
--      連測試帳號與二級管理員帳號都會先領一次（role 在發分後才更新）。
--      → award_signup_bonus 加 is_test 排除。
--   ② ISSUE-96：add_points / monthly_qualified_list 沒有 revoke public，
--      Postgres 預設 public 有 EXECUTE，anon 可直呼（靠函式內閘門攔）。
--      → 補 revoke all ... from public，與 credit_points 一致做雙層防禦。
--
-- 不改任何資料、不改回傳格式；可重複執行。
-- ============================================================

-- ------------------------------------------------------------
-- ① award_signup_bonus：測試帳號不發註冊獎
--    其餘行為與原函式逐字相同（先查重、unique_violation 視為已發）
-- ------------------------------------------------------------
create or replace function public.award_signup_bonus(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_points integer := public.setting_num('signup_bonus', 200)::int;
begin
  if p_user_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ARGUMENT');
  end if;

  /*
   * ISSUE-56：測試／示範帳號不該拿到註冊獎。
   * profiles insert trigger 會在建立當下呼叫本函式，那時 role 還是預設值，
   * 但 is_test 可以在 insert 時就設好，所以用它當唯一可靠的判斷。
   */
  if exists (
    select 1 from public.profiles p
     where p.id = p_user_id and p.is_test = true
  ) then
    return jsonb_build_object('ok', true, 'skipped', true, 'reason', 'TEST_ACCOUNT');
  end if;

  if exists (
    select 1 from public.point_transactions t
     where t.user_id = p_user_id and t.ref_type = 'signup_bonus'
  ) then
    return jsonb_build_object('ok', true, 'skipped', true, 'reason', 'ALREADY_AWARDED');
  end if;

  begin
    perform public.credit_points(
      p_user_id, v_points, '註冊開戶獎勵', 'signup_bonus', p_user_id
    );
  exception when unique_violation then
    return jsonb_build_object('ok', true, 'skipped', true, 'reason', 'ALREADY_AWARDED');
  end;

  return jsonb_build_object('ok', true, 'points', v_points);
end;
$$;

comment on function public.award_signup_bonus(uuid) is
  '註冊開戶獎：is_test 帳號不發（ISSUE-56）；其餘邏輯不變';

-- ------------------------------------------------------------
-- ② 補 revoke public（雙層防禦）
--    monthly_qualified_list 的 authenticated grant 是刻意保留，不能一起 revoke
-- ------------------------------------------------------------
revoke all on function public.add_points(uuid, integer, text, text, uuid) from public;
revoke all on function public.monthly_qualified_list(text) from public;
grant execute on function public.monthly_qualified_list(text) to authenticated;

notify pgrst, 'reload schema';

-- ------------------------------------------------------------
-- 驗證
-- ① 兩個函式的 ACL 不應再對 PUBLIC 開放：
--    select p.proname, p.proacl
--      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--     where n.nspname = 'public'
--       and p.proname in ('add_points','monthly_qualified_list');
--    期望：proacl 內看不到 "=X/" 這種「給 PUBLIC」的條目
--
-- ② 測試帳號不再拿註冊獎（貼完後由後台建一個 is_test 帳號驗證）：
--    select count(*) from public.point_transactions
--     where ref_type='signup_bonus' and user_id = '<新測試帳號 id>';
--    期望：0
-- ------------------------------------------------------------
