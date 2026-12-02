-- ============================================================
-- 20261202 月達標「名單」排除管理員與測試帳號（ISSUE-22 後半）
--
-- 現況：發獎端（award_monthly_if_qualified）已排除管理員與 is_test，
--       但**名單端** monthly_qualified_list 沒有——後台看到的達標名單
--       仍會列出管理員／測試帳號，站主照名單發券就會發錯人。
--
-- 做法：重建函式，加 role = 'member' and is_test = false 兩個條件。
--       另外補一段「為什麼」的註解，避免下次有人以為可以拿掉。
-- ============================================================

create or replace function public.monthly_qualified_list(p_month text)
returns table (
  user_id    uuid,
  name       text,
  email      text,
  total_km   numeric,
  runs       bigint,
  has_coupon boolean
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  -- 安全：達標名單含會員電郵，只有管理員可查閱
  if not public.is_admin() then
    raise exception '只有管理員可以查閱達標名單';
  end if;

  /*
   * ISSUE-22：名單要與「實際會拿到獎的人」一致——
   *   · 排除管理員（role <> 'member'）：站主自己跑 300km 不該出現在發券名單
   *   · 排除測試帳號（is_test）：測試資料混進名單會讓站主以為真的有這個人達標
   * 這兩個條件與 award_monthly_if_qualified 的判斷逐條對應，改一邊就要改另一邊。
   */
  return query
  select s.user_id,
         p.display_name,
         u.email::text,
         s.total_km,
         s.runs,
         exists (select 1 from public.coupons c
                  where c.user_id = s.user_id and c.month_awarded = p_month) as has_coupon
    from public.monthly_running_stats s
    join public.profiles p on p.id = s.user_id
    left join auth.users u on u.id = s.user_id
   where s.period_month = p_month
     and s.total_km >= public.setting_num('monthly_goal_km', 300)
     and p.role = 'member'
     and coalesce(p.is_test, false) = false
   order by s.total_km desc;
end;
$$;

comment on function public.monthly_qualified_list(text) is
  '月達標名單（含電郵，僅管理員）：排除管理員與 is_test 帳號，與發獎端同口徑（ISSUE-22，20261202）';

revoke all on function public.monthly_qualified_list(text) from anon;
grant execute on function public.monthly_qualified_list(text) to authenticated;

notify pgrst, 'reload schema';

-- ------------------------------------------------------------
-- 驗證：以管理員身分呼叫，看名單是否還有管理員／測試帳號
--   select * from public.monthly_qualified_list('2026-11');
--   期望：只出現 role='member' 且 is_test=false 的會員
-- ------------------------------------------------------------
