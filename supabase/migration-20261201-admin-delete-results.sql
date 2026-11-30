-- =============================================================
-- 管理員刪除完賽成績：補一條 DELETE 政策
-- 檔名：supabase/migration-20261201-admin-delete-results.sql
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行
-- 需求：2026-12-01 工單（管理員刪除成績）
--
-- 幂等：drop policy if exists → create policy；可重複執行，不改任何資料。
--
-- -------------------------------------------------------------
-- 【為什麼需要這一支】
--   hyrox_results 目前只有兩條與刪除有關的政策：
--     · results_delete_own_pending：本人刪自己的「待審」列
--     · results_admin_update：管理員可以「改」，但沒有「刪」
--   Postgres 的 DELETE 只認 for delete 的政策。管理員刪別人的列時，
--   沒有任何政策放行 → 被 RLS 濾成 0 列 → API 只能回 404「找不到這筆成績」。
--   這就是「後台能審核、不能刪」的根因（也是這幾天只能跑 SQL 刪測試資料的原因）。
--
-- -------------------------------------------------------------
-- 【⚠️ 為什麼用 admin_module_access('review')，不是 is_admin()】
--
--   is_admin() 只回答「是不是管理員」，不回答「有沒有 review 模組的寫入權」。
--   這個專案已知的 G8 缺口就是這件事：API 用 authorizeModule("review", {write:true})
--   擋，但 RLS 只認 is_admin()，於是「沒有 review 寫入權的管理員」可以繞過 API
--   直接打 PostgREST。若這條新政策也寫 is_admin()，等於把那個繞過口徑
--   從 UPDATE 擴大到了 DELETE——API 擋住、資料庫沒擋，刪除又是不可逆的。
--
--   admin_module_access(p_module)（migration-admin-levels.sql §4）是
--   SECURITY DEFINER + stable，grant 給 authenticated，回傳 'full' | 'read' | 'none'；
--   非管理員或 admin_level is null 一律 'none'（fail closed）。
--   用它當政策條件，就與 authorizeModule("review", {write:true}) 同一個判斷：
--     review='full'  → 放行
--     review='read'  → 擋（只讀不能刪）
--     review='none'  → 擋
--
--   ※ 現況對照表把 review 給第二級設為 'full'（migration-admin-levels.sql:157），
--     所以「目前」第二級刪得動——這與 API 的 authorizeModule 行為一致（同口徑）。
--     一旦站主日後把 review 降成 read，這條政策會**自動**跟著收緊，不必再改 SQL。
--     驗收時請用「review 不是 full」的帳號驗（見下方 §驗證）。
--
-- -------------------------------------------------------------
-- 【貼之前先檢查】
--   select policyname, cmd from pg_policies
--    where schemaname='public' and tablename='hyrox_results' order by policyname;
--   → 現在應有 4 條，且沒有 results_admin_delete
--
--   select public.admin_module_access('review');          -- 用當前登入者測
--   → 'full' / 'read' / 'none'；非管理員應為 'none'
--
-- 【貼完之後驗證】
--   ① 政策在、且條件是模組權限（不是 is_admin）：
--      select policyname, cmd, qual from pg_policies
--       where schemaname='public' and tablename='hyrox_results'
--         and policyname='results_admin_delete';
--      → qual 應含 admin_module_access('review')，且**不含** is_admin()
--
--   ② API 行為（DELETE /api/admin/hyrox/results?id=<uuid>）：
--      貼前：第一級跨會員刪 → 404（RLS 0 列）        ← 已實測
--      貼後：第一級跨會員刪 → 200
--      貼後：review='read' 或 'none' 的帳號跨會員刪 → 仍 404（0 列）
--            （現況對照表 review='full' 給第二級，所以要用「admin_level is null
--              但 role='admin'」的帳號模擬 'none'；這種帳號 is_admin() 仍為 true，
--              舊的 is_admin() 版本會放行 → 正好用來分辨兩種政策口徑）
--      貼後：會員刪自己的待審列 → 仍 200（results_delete_own_pending 不受影響）
-- -------------------------------------------------------------

drop policy if exists "results_admin_delete" on public.hyrox_results;
create policy "results_admin_delete" on public.hyrox_results
  for delete to authenticated
  using (public.admin_module_access('review') = 'full');

comment on policy "results_admin_delete" on public.hyrox_results is
  'HYROX 成績可被刪除：review 模組 = full（與 API 的 authorizeModule 同口徑，不用 is_admin()，避免重犯 G8）。刪除流程在 API：先刪列、再判斷截圖是否仍被其他列引用，才決定刪不刪檔。';

notify pgrst, 'reload schema';


-- =============================================================
-- 回滾（本檔不執行）
-- -- drop policy if exists "results_admin_delete" on public.hyrox_results;
-- -- notify pgrst, 'reload schema';
-- =============================================================
