-- ============================================================
-- 20261202 跑步提交去重（ISSUE-20 / ISSUE-21 的資料層防線）
--
-- 問題：
--   · 同一張截圖可以重複提交，每筆獲批准各得里程與積分（ISSUE-20）
--   · 併發雙擊時，程式層「先查再寫」仍有時間差
--
-- 做法：對 (user_id, image_path) 建部分唯一索引，只約束 pending / approved。
--       被駁回（rejected）的紀錄不佔用唯一性 → 會員可以換一張圖重試。
--
-- 注意：若線上已存在重複資料，建索引會失敗。先跑檢查查詢（見檔尾 ①），
--       有重複就先人工處理再建索引。
-- ============================================================

-- ① 建索引前先查重複（預期 0 列；有列就先處理，不要硬建）
--    select user_id, image_path, count(*)
--      from public.run_submissions
--     where status in ('pending','approved')
--     group by 1,2 having count(*) > 1;

create unique index if not exists uq_run_submissions_user_image_active
  on public.run_submissions (user_id, image_path)
  where status in ('pending', 'approved');

comment on index public.uq_run_submissions_user_image_active is
  '同一會員的同一張截圖，只能有一筆 pending/approved（ISSUE-20，20261202）';

notify pgrst, 'reload schema';

-- ------------------------------------------------------------
-- 驗證
-- ① 索引存在：
--    select indexname from pg_indexes
--     where tablename = 'run_submissions' and indexname like 'uq_run_submissions%';
-- ② 行為（貼完後用會員帳號測）：
--    同一 image_path 連送兩次 → 第二次應回 400「這張截圖已經提交過了」，
--    或（併發情況）DB 回 23505，API 顯示同一句提示。
-- ------------------------------------------------------------
