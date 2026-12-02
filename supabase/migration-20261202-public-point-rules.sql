-- ============================================================
-- 20261202 對外公開的積分規則（ISSUE-16 後半）
--
-- 問題：app_settings 的 RLS 只讓「匿名」讀 8 個內容鍵、
--       讓「已登入」且 is_admin() 的人讀全部。
--       結果是會員中心／公開頁**根本讀不到**積分規則，
--       只能顯示 src/lib/config.ts 裡寫死的副本 → 後台改了前台不變。
--
-- 做法：加一支 SECURITY DEFINER 的唯讀函式，只回傳「對外該公開的四個數字」，
--       不暴露 points、coupons 等其他設定。任何人（anon／authenticated）都可呼叫。
--
-- 不改任何既有表、不改 RLS、不改既有函式。
-- ============================================================

create or replace function public.public_point_rules()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_out jsonb;
begin
  select jsonb_build_object(
    'checkin_points',  public.setting_num('points_per_checkin', 10)::int,
    'points_per_km',   public.setting_num('points_per_km', 1)::int,
    'monthly_goal_km', public.setting_num('monthly_goal_km', 300)::int,
    'monthly_bonus',   public.setting_num('monthly_points_bonus', 200)::int,
    'event_bonus',     public.setting_num('event_bonus', 50)::int,
    'paid_event_bonus', public.setting_num('paid_event_bonus', 30)::int,
    'daily_login',     public.setting_num('daily_login_points', 10)::int
  )
  into v_out;

  return v_out;
end;
$$;

comment on function public.public_point_rules() is
  '對外公開的積分規則（簽到分／每公里／月目標／月達標獎／活動出席獎）；唯讀，不含任何後台專屬設定（20261202）';

-- 任何人可執行；不要 revoke，這支就是給前台讀的
revoke all on function public.public_point_rules() from public;
grant execute on function public.public_point_rules() to anon, authenticated;

notify pgrst, 'reload schema';

-- ------------------------------------------------------------
-- 驗證
--   select public.public_point_rules();
--   期望：{"checkin_points":10,"points_per_km":1,"monthly_goal_km":300,
--          "monthly_bonus":200,"event_bonus":50}
--
-- 匿名可呼叫（在 SQL Editor 用 anon 角色測不到，改用：
--   curl "$SUPABASE_URL/rest/v1/rpc/public_point_rules" -X POST \
--        -H "apikey: $ANON_KEY" -H "Content-Type: application/json" -d '{}'
--   期望 200 並回上面那個 JSON）
-- ------------------------------------------------------------
