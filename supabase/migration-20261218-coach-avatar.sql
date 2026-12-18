-- ============================================================================
-- migration-20261218-coach-avatar.sql
-- 教練頭像（1:1，前台圓形顯示）：coaches.avatar_path
--
-- 狀態：定稿（2026-12-18，T20）；由站主在 Supabase SQL Editor 執行。
-- 方案出處：docs/plan-20261218-leaderboard-hyrox-ui.md §6.3(e)（全文照搬）。
--
-- 背景：2026-12-18 站主指示「頭像群懸停：頭像顯示圖片(教練的頭像)，後台上傳
--       教練圖片時要加入可裁剪頭像的尺寸」。教練卡照片（3:4）沿用 photo_path，
--       頭像（1:1，後台裁剪輸出 512×512）另存 avatar_path。
--
-- 特性：可重複執行（add column if not exists）；不回填（既有列一律 NULL）；
--       不動 photo_path／photo_mobile_path；不改 RLS／GRANT（coaches_select_public
--       與 coaches_admin_all 都是表層政策，新欄自動受管）。
-- 回滾：alter table public.coaches drop column if exists avatar_path;
--       （會連頭像路徑一併刪除；執行前先確認冇教練用緊頭像）
-- ============================================================================

do $$
begin
  if to_regclass('public.coaches') is null then
    raise notice '略過 public.coaches：資料表不存在（請先執行 migration-coaches.sql）';
  else
    alter table public.coaches
      add column if not exists avatar_path text;

    comment on column public.coaches.avatar_path is
      '教練頭像（1:1 正方形，前台 /coaches 頭像群以圓形顯示）在 site-assets bucket 內的相對路徑，如 coaches/1734500000000-k3f9a2.jpg；NULL＝無頭像（前台回退姓名首字）。教練卡照片（3:4）仍用 photo_path。';

    raise notice 'OK: public.coaches.avatar_path 已就緒';
  end if;
end $$;

-- 讓 PostgREST 重新載入 schema cache（未生效時 select／update 會回 42703）
notify pgrst, 'reload schema';


-- ============================================================================
-- 執行後驗證（貼完即跑；唯讀，逐條把結果貼給驗收）
-- ============================================================================
--
-- -- V1 欄位存在、型別正確、可空
-- select column_name, data_type, is_nullable
--   from information_schema.columns
--  where table_schema = 'public' and table_name = 'coaches' and column_name = 'avatar_path';
-- -- 預期：1 列 → avatar_path | text | YES
--
-- -- V2 冇回填（現有列全部 NULL）
-- select count(*) as total, count(avatar_path) as with_avatar from public.coaches;
-- -- 預期（12-18 線上實況）：total = 1、with_avatar = 0
--
-- -- V3 舊欄位原封不動
-- select id, name, photo_path, photo_mobile_path, avatar_path
--   from public.coaches order by sort_order, created_at;
-- -- 預期：FLY哥 → photo_path = null、photo_mobile_path = null、avatar_path = null
--
-- -- V4 重複執行（把上面 do 區塊再貼一次）
-- -- 預期：只有 NOTICE「OK: public.coaches.avatar_path 已就緒」，冇 ERROR
--
-- -- V5 PostgREST 已認得（跑完後 1–2 秒）
-- -- GET /rest/v1/coaches?select=id,name,avatar_path&limit=1 → 200
-- -- （未跑之前同一個 request 係 400 / code 42703）
-- ============================================================================
