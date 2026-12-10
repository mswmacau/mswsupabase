-- =============================================================
--  data-20261211-cleanup.sql
--
--  ⚠️ 本檔不是 migration，不會自動執行。全部語句預設註解，
--     請先在 Supabase SQL Editor 逐段「只跑 SELECT」確認結果，
--     再自行解除註解執行。動的是真實資料，沒有 undo。
--
--  對應 24 項清單：
--    H-02  完賽榜分段與總時間矛盾（資料層）
--    M-07  同一人兩個帳號
--    L-03  後台殘留測試／種子活動
-- =============================================================


-- -------------------------------------------------------------
-- H-02 診斷：哪些成績的分段加起來對不上總時間
--   （前端已於 2026-12-11 起不再顯示對不上的分段；
--     這條查詢用來決定是否要清掉那幾個欄位）
-- -------------------------------------------------------------
select
  id,
  athlete_name,
  team_name,
  division_code,
  finish_seconds,
  (coalesce((extra_metrics->>'running_seconds')::int, 0)
   + coalesce((extra_metrics->>'functional_seconds')::int, 0)
   + coalesce((extra_metrics->>'roxzone_seconds')::int, 0)) as segment_sum,
  finish_seconds
    - (coalesce((extra_metrics->>'running_seconds')::int, 0)
       + coalesce((extra_metrics->>'functional_seconds')::int, 0)
       + coalesce((extra_metrics->>'roxzone_seconds')::int, 0)) as diff_seconds
from public.hyrox_results
where extra_metrics is not null
  and (extra_metrics ? 'running_seconds'
       or extra_metrics ? 'functional_seconds'
       or extra_metrics ? 'roxzone_seconds')
order by abs(
  finish_seconds
  - (coalesce((extra_metrics->>'running_seconds')::int, 0)
     + coalesce((extra_metrics->>'functional_seconds')::int, 0)
     + coalesce((extra_metrics->>'roxzone_seconds')::int, 0))
) desc;

-- 確認上面只有「真的填錯」的那幾列之後，才執行下面這句。
-- 做法：只移除三個分段數字，保留總排名／組別排名／配速（那三個與總時間一致）。
-- 不改 finish_seconds —— 總時間與配速互相吻合，錯的是分段。
--
-- update public.hyrox_results
--    set extra_metrics = extra_metrics
--        - 'running_seconds' - 'functional_seconds' - 'roxzone_seconds'
--  where id in (
--    '在此貼上要修的 id'
--  );


-- -------------------------------------------------------------
-- M-07 診斷：同名（忽略大小寫／空白）但不同帳號
-- -------------------------------------------------------------
select
  lower(btrim(display_name)) as normalized_name,
  count(*) as accounts,
  array_agg(id order by created_at) as profile_ids,
  array_agg(display_name order by created_at) as names,
  sum(total_km) as total_km_all
from public.profiles
where role = 'member'
group by 1
having count(*) > 1
order by accounts desc;

-- 合併帳號屬不可逆操作（要搬 run_submissions、training_checkins、
-- point_transactions、event_registrations、coupons…），
-- 本檔刻意不提供自動合併語句。確認要合併時，請先備份該兩列的資料，
-- 再由管理員在後台決定保留哪一個帳號。


-- -------------------------------------------------------------
-- L-03 診斷：後台殘留的測試／種子活動
-- -------------------------------------------------------------
select id, title, series, status, event_date, created_at
from public.events
where title ilike '%QA-%'
   or title ilike '%test%'
   or title ilike '%測試%'
   or title ilike '%長長長%'
   or title ilike '%種子%'
order by created_at desc;

-- 測試場次不建議硬刪（event_registrations／event_photos 有外鍵）。
-- 正確做法：保持 archived（現狀），前台已由 M-01 的「空殼過濾」擋掉。
-- 如確定要清：
--
-- update public.events set status = 'archived' where id in ('…');
-- delete from public.event_photos where event_id in ('…');  -- 先刪相片
-- delete from public.events where id in ('…');             -- 再刪場次
