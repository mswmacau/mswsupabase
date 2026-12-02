-- ============================================================
-- 20261202 積分帳本：簽到／跑步兩類補唯一索引背書（ISSUE-55）
--
-- 現況：uq_point_tx_per_ref 的 where 條件只涵蓋
--   signup_bonus / event_participation / referral / checkin_bonus / reward / refund
-- 但 add_points 實際寫入的兩類是 **'checkin'**（簽到 10 分）與 **'run'**（里程分），
-- 兩個都不在名單內 → 這兩類帳本沒有唯一性背書，只有應用層「先查再寫」擋重複。
--
-- 併發下（管理員連點兩次核准、或兩個分頁同時按）就可能重複發分，
-- 而且帳本本身無法自證。
--
-- 做法：重建同名索引，where 加上 'checkin'、'run'。
-- 建索引前先查重複（見檔尾 ①）；有重複要先人工處理。
-- ============================================================

drop index if exists public.uq_point_tx_per_ref;

create unique index uq_point_tx_per_ref
  on public.point_transactions (user_id, ref_type, ref_id)
  where ref_type in (
    'signup_bonus',
    'event_participation',
    'referral',
    'checkin_bonus',
    'checkin',      -- ISSUE-55：簽到分（add_points）
    'run',          -- ISSUE-55：跑步里程分（add_points）
    'reward',
    'refund'
  );

comment on index public.uq_point_tx_per_ref is
  '同一會員、同一 ref_type、同一 ref_id 只能發一次；含簽到與跑步里程（ISSUE-55，20261202）';

notify pgrst, 'reload schema';

-- ------------------------------------------------------------
-- ① 貼之前先查重複（預期 0 列）
--    select user_id, ref_type, ref_id, count(*)
--      from public.point_transactions
--     where ref_type in ('checkin','run') and ref_id is not null
--     group by 1,2,3 having count(*) > 1;
--
-- ② 貼完驗證索引條件：
--    select indexdef from pg_indexes
--     where indexname = 'uq_point_tx_per_ref';
--    期望 where 內含 'checkin' 與 'run'
--
-- ③ 行為：同一筆簽到重複核准 → 第二次應被 unique_violation 擋下（API 回「已發放」）
-- ------------------------------------------------------------
