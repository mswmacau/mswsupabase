-- ============================================================
-- 20261202 積分一致性（ISSUE-13／15／16／17）
--
-- 站主 2026-12-02 確認：打卡獎以 **20** 為準（線上現值也是 20）。
--
-- 這支處理三件事，全部可重複執行、不覆寫後台調過的值：
--   ① 補齊缺的積分 key（缺才寫，已存在不動）
--   ② 收斂月達標獎的兩個 key：monthly_bonus_points 對齊 monthly_points_bonus
--      （舊 key 仍保留，但值永遠跟新 key 一樣，避免兩個數字）
--   ③ 一次性核對：打卡獎若不是 20，記錄一則 notice（不改值，值由後台決定）
--
-- 為什麼不改值：後台就是站主調分數的地方，migration 不應該蓋掉人的決定。
-- ============================================================

-- ① 缺的才補（與 migration-points-r1-1-schema.sql 同一組預設）
insert into public.app_settings (key, value, updated_at) values
  ('signup_bonus',         '200'::jsonb, now()),
  ('daily_login_points',   '10'::jsonb,  now()),
  ('event_bonus',          '50'::jsonb,  now()),
  ('referral_bonus',       '50'::jsonb,  now()),
  ('referral_monthly_cap', '5'::jsonb,   now()),
  ('birthday_bonus',       '100'::jsonb, now()),
  ('streak_bonus',         '30'::jsonb,  now()),
  ('streak_days',          '7'::jsonb,   now()),
  ('checkin_bonus',        '20'::jsonb,  now()),
  ('checkin_weekly_cap',   '5'::jsonb,   now()),
  ('points_per_checkin',   '10'::jsonb,  now()),
  ('points_per_km',        '1'::jsonb,   now()),
  ('monthly_points_bonus', '200'::jsonb, now()),
  ('monthly_goal_km',      '300'::jsonb, now())
on conflict (key) do nothing;

-- ② 舊 key 對齊新 key（若舊 key 不存在就建；存在就同步成新 key 的值）
do $$
declare
  v_canonical jsonb;
begin
  select value into v_canonical
    from public.app_settings
   where key = 'monthly_points_bonus';

  if v_canonical is null then
    return;
  end if;

  insert into public.app_settings (key, value, updated_at)
  values ('monthly_bonus_points', v_canonical, now())
  on conflict (key) do update
    set value = excluded.value,
        updated_at = now()
    where public.app_settings.value is distinct from excluded.value;
end $$;

-- ③ 核對打卡獎（只提示，不改值）
do $$
declare
  v_bonus jsonb;
begin
  select value into v_bonus from public.app_settings where key = 'checkin_bonus';
  if v_bonus is null then
    raise notice '打卡獎未設定，已補預設 20。';
  elsif (v_bonus #>> '{}')::int <> 20 then
    raise notice '打卡獎目前是 %（站主 2026-12-02 確認應為 20）——如需調整請到後台「積分規則」。',
      v_bonus #>> '{}';
  else
    raise notice '打卡獎 = 20，與站主確認值一致。';
  end if;
end $$;


-- ④ ISSUE-17：一次簽到實際發 10（簽到）＋ 50（活動出席）＝ 60 分，
--    但公開頁只寫「後台確認即入帳積分」，會員算不出 60。
--    這裡只改「仍是原始文案」的情況，站主自己改過就尊重他的版本。
do $$
declare
  v_pages jsonb;
  v_old   text := '報名後於現場簽到，後台確認即入帳積分。適合任何程度，教練會依程度分組調整強度。';
  v_new   text := '報名後於現場簽到，後台確認後入帳：簽到 10 分，出席活動另加 50 分（合共 60 分）。適合任何程度，教練會依程度分組調整強度。';
begin
  select value into v_pages from public.app_settings where key = 'site_pages';
  if v_pages is null then
    return;
  end if;

  if (v_pages #>> '{training,intro}') = v_old then
    update public.app_settings
       set value = jsonb_set(v_pages, '{training,intro}', to_jsonb(v_new), false),
           updated_at = now()
     where key = 'site_pages';
    raise notice 'ISSUE-17：training 頁文案已補上「簽到 10 ＋ 活動出席 50」。';
  else
    raise notice 'ISSUE-17：training 頁文案已被自訂，未覆寫（請確認是否寫明 10＋50）。';
  end if;
end $$;

comment on column public.app_settings.value is
  '積分規則值。canonical key = monthly_points_bonus；monthly_bonus_points 為舊 key，已對齊，勿單獨修改。';

notify pgrst, 'reload schema';

-- ------------------------------------------------------------
-- 驗證
--   select key, value from public.app_settings
--    where key in ('checkin_bonus','points_per_checkin','points_per_km',
--                  'event_bonus','monthly_points_bonus','monthly_bonus_points','monthly_goal_km')
--    order by key;
--   期望：checkin_bonus=20、points_per_checkin=10、points_per_km=1、
--         event_bonus=50、兩個 monthly key 同值、monthly_goal_km=300
-- ------------------------------------------------------------
