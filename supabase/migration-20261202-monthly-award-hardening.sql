-- ============================================================
-- 20261202 月達標發獎加固（ISSUE-19 / 21 / 22 / 92）
--
-- 一次處理四件事，全部在函式層，不改表結構：
--   ① ISSUE-22：測試帳號與管理員帳號不列入月達標發獎
--   ② ISSUE-92：月達標獎的積分帳本改帶「確定性 ref_id」
--              （user＋月份推導出的 uuid），帳本本身可自證不重複
--   ③ ISSUE-19：併發下重複發放 → 靠 coupons 唯一鍵＋unique_violation 攔截
--   ④ ISSUE-21：只允許「當月或上月」補發，杜絕回溯已結算月份刷獎
--
-- 授權寫法保留原本的「無 JWT（cron／service_role）放行」，否則月結會失效。
-- ============================================================

-- ① ③ coupons 冪等鍵：同一會員、同一月份只允許一張月達標券
--    先查重複（見檔尾 ①），有重複先人工處理
create unique index if not exists uq_coupons_user_month
  on public.coupons (user_id, month_awarded)
  where month_awarded is not null;

comment on index public.uq_coupons_user_month is
  '同一會員同一月份只發一張月達標券（ISSUE-19，20261202）';

-- ② ④ 改寫發獎函式
create or replace function public.award_monthly_if_qualified(p_user_id uuid, p_month text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total   numeric(10, 2);
  v_goal    numeric := public.setting_num('monthly_goal_km', 300);
  v_bonus   integer := public.setting_num('monthly_points_bonus', 1000)::int;
  v_role    text;
  v_is_test boolean;
  v_ref     uuid;
  v_this    text := to_char(now() at time zone 'Asia/Macau', 'YYYY-MM');
  v_prev    text := to_char((now() at time zone 'Asia/Macau') - interval '1 month', 'YYYY-MM');
begin
  -- 授權：已登入但非管理員 → 拒絕；無 JWT（cron／service_role）放行
  if auth.uid() is not null
     and not public.is_admin()
     and coalesce(auth.role(), '') <> 'service_role' then
    return false;
  end if;

  /* ISSUE-21：只接受當月或上月。原本 period_month 由呼叫端決定，
     可以對已結算的舊月份補發，等於可以刷歷史獎勵。 */
  if p_month not in (v_this, v_prev) then
    return false;
  end if;

  /* ISSUE-22：測試帳號與管理員帳號不發月達標獎 */
  select p.role, p.is_test into v_role, v_is_test
    from public.profiles p
   where p.id = p_user_id;

  if v_role is null then
    return false;                       -- 找不到會員
  end if;
  if coalesce(v_is_test, false) then
    return false;
  end if;
  if v_role = 'admin' then
    return false;
  end if;

  select coalesce(sum(km), 0) into v_total
    from public.run_submissions
   where user_id = p_user_id and period_month = p_month and status = 'approved';

  if v_total < v_goal then
    return false;
  end if;

  -- 該月已發過就不再發（coupons 冪等鍵；① 的唯一索引是併發下的最終防線）
  if exists (
    select 1 from public.coupons
     where user_id = p_user_id and month_awarded = p_month
  ) then
    return false;
  end if;

  /* ISSUE-92：確定性 ref_id = md5(user_id + 月份) → 同一人同一月永遠同一個值，
     帳本層（uq_point_tx_per_ref）本身就能擋重複，不必只靠 coupons 對帳。 */
  v_ref := md5(p_user_id::text || ':monthly:' || p_month)::uuid;

  begin
    perform public.credit_points(
      p_user_id,
      v_bonus,
      '月度任務達成獎勵（' || p_month || ' 滿 ' || v_goal || 'km）',
      'monthly_bonus',
      v_ref
    );
  exception when unique_violation then
    return false;                       -- 已發過（帳本層攔下）
  end;

  begin
    insert into public.coupons (code, user_id, title, description, month_awarded, expires_at)
    values (
      public.gen_coupon_code(p_month),
      p_user_id,
      '月度 ' || v_goal || 'km 達成優惠券',
      '恭喜完成 ' || p_month || ' 月度 ' || v_goal
        || ' 公里挑戰，可於 MSW 街健館兌換指定優惠。',
      p_month,
      (date_trunc('month', (p_month || '-01')::date) + interval '3 months')::date
    );
  exception when unique_violation then
    -- 券已存在（併發）：積分已寫入，這裡吞掉即可，回 false 由呼叫端視為「已處理」
    return false;
  end;

  return true;
end;
$$;

comment on function public.award_monthly_if_qualified(uuid, text) is
  '月達標發獎：排除測試／管理員、只接受當月或上月、ref_id 以 user+月份確定化、coupons 唯一鍵擋併發（20261202）';

revoke all on function public.award_monthly_if_qualified(uuid, text) from public, anon, authenticated;

notify pgrst, 'reload schema';

-- ------------------------------------------------------------
-- 驗證
-- ① 貼之前先查重複（預期 0 列；有列就先處理）：
--    select user_id, month_awarded, count(*) from public.coupons
--     where month_awarded is not null group by 1,2 having count(*) > 1;
-- ② 函式已更新：
--    select public.award_monthly_if_qualified('<某會員 uuid>', '2026-11');
--    期望：回 false（非當月/上月）
-- ③ 管理員／測試帳號：
--    select public.award_monthly_if_qualified('<管理員 uuid>', to_char(now() at time zone 'Asia/Macau','YYYY-MM'));
--    期望：回 false
-- ------------------------------------------------------------
