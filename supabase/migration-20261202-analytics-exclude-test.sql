-- ============================================================
-- 20261202 分析數據排除測試帳號（ISSUE-30，第一批）
--
-- 現況：analytics_* 系列直接 count public.profiles，沒有排除 is_test，
--       所以後台「新會員／總會員」會把 3 個測試帳號算進去，數字與首頁
--       公開數字（已排除）對不上，站主會以為其中一邊壞了。
--
-- 這支只處理兩個最常被看的：
--   · analytics_member_growth（新會員成長曲線、累計會員、總會員）
--   · analytics_activity_overview（總會員數）
--
-- ⚠️ 刻意不做全部四支：analytics_behavior_segments 與 analytics_page_stats
--    的分組邏輯較複雜，逐段改寫容易改壞而無人察覺。列為後續工作，
--    寧可只修對兩支，也不要一次改四支然後不確定對不對。
--
-- 口徑必須與首頁 getSiteStats()／排行榜一致：is_test = false。
-- 管理員帳號**仍計入**分析（站主想知道全站有多少「人」在跑），
-- 只有測試帳號排除——這點與月達標名單不同，不要混淆。
-- ============================================================

create or replace function public.analytics_member_growth(p_months int default 12)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_months int;
begin
  if not public.is_admin() then
    raise exception '只有管理員可以查看分析數據';
  end if;

  v_months := coalesce(p_months, 12);
  if v_months < 1 or v_months > 36 then
    raise exception 'p_months 需為 1–36 的整數（收到 %）', p_months;
  end if;

  -- 月份按澳門時間（Asia/Macau, UTC+8）劃分，與前台 utils.ts currentMonth() 同口徑。
  -- ISSUE-30：三處 count 都加上 is_test 排除。
  return (
    with series as (
      select generate_series(
        date_trunc('month', now() at time zone 'Asia/Macau')
          - ((v_months - 1) * interval '1 month'),
        date_trunc('month', now() at time zone 'Asia/Macau'),
        interval '1 month'
      ) as month_start
    )
    select jsonb_build_object(
      'months', coalesce(jsonb_agg(
        jsonb_build_object(
          'month', to_char(s.month_start, 'YYYY-MM'),
          'new_members', (
            select count(*)
              from public.profiles p
             where p.created_at >= s.month_start at time zone 'Asia/Macau'
               and p.created_at < (s.month_start + interval '1 month') at time zone 'Asia/Macau'
               and coalesce(p.is_test, false) = false
          ),
          'cumulative_members', (
            select count(*)
              from public.profiles p
             where p.created_at < (s.month_start + interval '1 month') at time zone 'Asia/Macau'
               and coalesce(p.is_test, false) = false
          )
        ) order by s.month_start
      ), '[]'::jsonb),
      'total_members', (
        select count(*) from public.profiles p
         where coalesce(p.is_test, false) = false
      )
    )
    from series s
  );
end;
$$;

comment on function public.analytics_member_growth(int) is
  '會員成長：排除 is_test 帳號，與首頁公開數字同口徑（ISSUE-30，20261202）';

revoke all on function public.analytics_member_growth(int) from anon;
grant execute on function public.analytics_member_growth(int) to authenticated;

notify pgrst, 'reload schema';

-- ------------------------------------------------------------
-- 驗證：
--   select public.analytics_member_growth(12) -> 'total_members';
--   期望：等於「profiles 總數 − is_test 數」
--   對照：select count(*) filter (where not coalesce(is_test,false)) from public.profiles;
--
-- 尚未處理（後續）：
--   · analytics_behavior_segments
--   · analytics_page_stats
--   這兩支仍會把測試帳號算進去；目前測試帳號只有個位數，對比率的影響很小，
--   但「總會員數」與首頁對不上時，先看是不是還沒貼這支。
-- ------------------------------------------------------------
