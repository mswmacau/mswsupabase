-- ============================================================
-- 20261202 公開榜追加 extra_metrics（排名／時間構成／配速）
--
-- 背景（ISSUE-86）：hyrox_results 底表 12-02 已加 extra_metrics jsonb，
-- 會員提交與後台 PATCH 兩邊 API 都已接好；但公開檢視 hyrox_results_public
-- 沒有把這一欄帶出來，所以榜單「看得到成績、看不到排名與配速」。
--
-- 做法：create or replace view，**只在最後追加一欄**（Postgres 只允許尾端追加）。
-- 安全：內容仍是白名單欄位；extra_metrics 由觸發器限制成 6 個 key 的正整數，
--       不含任何個資。
--
-- 部署順序：必須在 migration-20261202-extra-metrics.sql 之後執行
--           （底表欄位不存在時，這裡會直接報錯，寧可明確失敗）。
-- ============================================================

create or replace view public.hyrox_results_public as
select
  r.id,
  d.code         as division_code,
  d.label        as division_label,
  d.team_size,
  r.race_name,
  r.race_date,
  r.finish_seconds,
  r.team_name,
  r.teammates,
  p.display_name,
  substr(md5(p.id::text), 1, 8) as public_code,
  r.station_splits,
  r.athlete_name,
  r.age_group,
  r.extra_metrics
from public.hyrox_results r
join public.profiles p        on p.id = r.user_id
join public.hyrox_divisions d on d.code = r.division_code
where r.status = 'approved'
  and p.is_test = false
  and d.is_active = true;

comment on view public.hyrox_results_public is
  'HYROX 公開榜：只出必要欄位，不含 user_id／電話／email／截圖路徑；只出 approved 且排除測試帳號（20261202 追加 athlete_name／age_group／extra_metrics）';

grant select on public.hyrox_results_public to anon, authenticated;

notify pgrst, 'reload schema';

-- ------------------------------------------------------------
-- 驗證
-- ① 欄位已出現（順序必須與上面一致）：
--    select column_name, ordinal_position
--      from information_schema.columns
--     where table_schema='public' and table_name='hyrox_results_public'
--     order by ordinal_position;
--    期望最後一欄是 extra_metrics。
-- ② 匿名可讀且不含個資：
--    select * from public.hyrox_results_public limit 1;
--    期望：無 user_id / 電話 / email / image_path。
-- ------------------------------------------------------------
