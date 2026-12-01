-- =============================================================
-- A1 / ISSUE-02：月達標獎勵改為 200 分
-- 檔名：supabase/migration-20261202-monthly-bonus-200.sql
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行
--
-- 背景：站主拍板「月達標 = 200 分」，但 DB 種子仍是 1000
--      （supabase/migration-points-r1-1-schema.sql:318）。
--      發放函式 award_monthly_if_qualified() 讀的是這個 key
--      （setting_num('monthly_points_bonus', 1000)），
--      所以不改 DB，實際發出去的仍是 1000，與公開頁寫的 200 不一致。
--
-- 幂等：
--   ① 先 UPDATE（若 key 已存在，改值並更新時間）
--   ② 只有在「key 不存在」時才 INSERT（不會產生重複列）
--   重跑第二次時 UPDATE 會把值再設成 200（本來就是 200，等於無變化）。
--
-- 注意：後台「積分與發券 → 規則」頁（src/app/admin/point-rules/load.ts）是直接讀
--      app_settings，所以貼完這支，後台顯示就會變 200，不需要改程式。
--      本檔只動 app_settings 一列，不動任何既有的積分流水／會員點數。
-- =============================================================

-- ① 己存在 → 改值
update public.app_settings
   set value = '200'::jsonb,
       updated_at = now()
 where key = 'monthly_points_bonus';

-- ② 不存在（極端情況：新環境漏了種子）→ 補一列，但絕不重複
insert into public.app_settings (key, value, updated_at)
select 'monthly_points_bonus', '200'::jsonb, now()
 where not exists (
   select 1 from public.app_settings where key = 'monthly_points_bonus'
 );

notify pgrst, 'reload schema';


-- =============================================================
-- 驗證
-- 貼前：
--   select key, value from public.app_settings where key = 'monthly_points_bonus';
--   → 1000
--
-- 貼後：
--   select key, value from public.app_settings where key = 'monthly_points_bonus';
--   → 200
--
--   -- 發放函式讀到的值（應為 200）
--   select public.setting_num('monthly_points_bonus', 1000)::int;
--
--   -- 確認沒有重複列（應為 1）
--   select count(*) from public.app_settings where key = 'monthly_points_bonus';
-- =============================================================


-- =============================================================
-- 回滾（本檔不執行）
-- -- update public.app_settings set value='1000'::jsonb, updated_at=now()
-- --  where key='monthly_points_bonus';
-- =============================================================
