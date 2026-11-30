-- =============================================================
-- 管理員刪除完賽成績：補一條 DELETE 政策
-- 檔名：supabase/migration-20261201-admin-delete-results.sql
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行
-- 需求：docs/…（2026-12-01 工單：管理員刪除成績）
--
-- 幂等：drop policy if exists → create policy；可重複執行，不改任何資料。
--
-- -------------------------------------------------------------
-- 【為什麼需要這一支】
--   hyrox_results 目前只有兩條與刪除有關的政策：
--     · results_delete_own_pending：本人刪自己的「待審」列
--     · results_admin_update：管理員可以「改」，但沒有「刪」
--   Postgres 的 DELETE 只認 for delete 的政策。管理員刪別人的列時，
--   0 條政策放行 → 被 RLS 濾成 0 列 → API 只能回 404「找不到這筆成績」。
--   這就是「後台能審核、不能刪」的根因（也是這幾天只能跑 SQL 刪測試資料的原因）。
--
--   本檔只加一條管理員 DELETE 政策，與 results_select_own_or_admin／
--   results_admin_update 同一個口徑（public.is_admin()），不擴大其他權限。
--
-- -------------------------------------------------------------
-- 【貼之前先檢查】
--   select policyname, cmd from pg_policies
--    where schemaname='public' and tablename='hyrox_results' order by policyname;
--   → 現在應有 4 條，且沒有 results_admin_delete
--
-- 【貼完之後驗證】
--   select policyname, cmd, roles from pg_policies
--    where schemaname='public' and tablename='hyrox_results' order by policyname;
--   → 應多一條：results_admin_delete | DELETE | {authenticated}
-- -------------------------------------------------------------

drop policy if exists "results_admin_delete" on public.hyrox_results;
create policy "results_admin_delete" on public.hyrox_results
  for delete to authenticated
  using (public.is_admin());

comment on policy "results_admin_delete" on public.hyrox_results is
  '管理員可刪除任何一筆完賽成績（後台誤提交／測試資料）。刪除邏輯在 API：先刪列、再判斷截圖是否仍被其他列引用，才決定刪不刪檔。';

notify pgrst, 'reload schema';


-- =============================================================
-- 回滾（本檔不執行）
-- -- drop policy if exists "results_admin_delete" on public.hyrox_results;
-- =============================================================
