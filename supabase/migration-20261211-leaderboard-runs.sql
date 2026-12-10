-- =============================================================
--  migration-20261211-leaderboard-runs.sql
--
--  M-06（2026-12-11）：累積總榜每一列都寫「0 次提交」。
--
--  原因：public_leaderboard 這張 view 從來沒有 runs 欄位
--        （只有 monthly_leaderboard 有），前端 `Number(d.runs ?? 0)`
--        永遠拿到 0。
--
--  本檔只做一件事：重建兩張榜的 view，public_leaderboard 補上 runs。
--  runs 口徑與 monthly_running_stats 完全一致：status='approved' 的提交筆數
--  （不是「總提交次數」——被退回的不算，與里程榜同一個定義）。
--
--  刻意不動：profiles / run_submissions / monthly_running_stats / 任何 RLS。
--  view 仍只暴露 public_code（md5 前 8 碼），不暴露 user id。
--
--  注意：monthly_leaderboard 相依 public_leaderboard 的欄位，必須先 drop。
--        這裡不用 cascade（cascade 會靜默砍掉沒預期到的相依物件）。
-- =============================================================

drop view if exists public.monthly_leaderboard;
drop view if exists public.public_leaderboard;

-- ------------------------------------------------------------
-- 1. 累積總榜（public_code + runs）
-- ------------------------------------------------------------
create view public.public_leaderboard
with (security_invoker = false) as
select
  substr(md5(p.id::text), 1, 8) as public_code,
  p.display_name,
  p.avatar_url,
  p.points,
  p.total_km,
  coalesce(r.runs, 0)::integer as runs
from public.profiles p
left join (
  select user_id, count(*)::integer as runs
    from public.run_submissions
   where status = 'approved'
   group by user_id
) r on r.user_id = p.id
where p.role = 'member'
  and coalesce(p.is_test, false) = false;

comment on view public.public_leaderboard is
  '對外累積總榜：只含 role=member。public_code = substr(md5(profiles.id::text),1,8)，'
  'runs = approved 提交筆數（與 monthly_running_stats 同口徑）。本 view 不暴露 id。';

grant select on public.public_leaderboard to anon, authenticated;

-- ------------------------------------------------------------
-- 2. 月度里程榜（定義與 migration-leaderboard-no-id.sql 完全一致）
-- ------------------------------------------------------------
create view public.monthly_leaderboard
with (security_invoker = false) as
select
  substr(md5(s.user_id::text), 1, 8) as public_code,
  s.period_month,
  s.total_km,
  s.runs,
  p.display_name,
  p.avatar_url,
  p.points
from public.monthly_running_stats s
join public.profiles p on p.id = s.user_id
where p.role = 'member'
  and coalesce(p.is_test, false) = false;

comment on view public.monthly_leaderboard is
  '對外月度里程榜：只含 role=member。public_code 與 public_leaderboard 同一個算法，'
  '所以同一會員在兩張榜上的代號一致。刻意不暴露 user_id。';

grant select on public.monthly_leaderboard to anon, authenticated;

notify pgrst, 'reload schema';

do $$
begin
  raise notice '=== migration-20261211-leaderboard-runs.sql 完成 ===';
  raise notice '驗證：select display_name, total_km, runs from public.public_leaderboard order by total_km desc limit 5;';
end $$;
