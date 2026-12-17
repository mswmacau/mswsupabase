-- =============================================================
--  migration-20261217-member-instagram.sql
--
--  站主要求（2026-12-17）：
--    「會員註冊取消輸入身份證後四位，改為輸入 Instagram 帳號（選填）」
--
--  內容（只加欄位＋更新一支 trigger 函式；唔改任何現有資料，可重複執行）：
--    §1  profiles 新增 instagram text（nullable）
--          · check：1–30 字，只准 A–Z a–z 0–9 . _
--    §2  handle_new_user()：註冊時由 raw_user_meta_data.instagram
--          清洗（去掉開頭 @）後寫入 profiles；非法值降級成 null（唔擋註冊）。
--          其餘 full_name / gender / phone / id_last4 / is_test 邏輯不變
--          （id_last4 保留係向後相容：新前端唔再送，舊資料唔郁）。
--
--  前置：無（可單獨執行；建議喺前端部署之前先跑）。
--  驗證：
--    select column_name from information_schema.columns
--     where table_schema='public' and table_name='profiles' and column_name='instagram';
--    → 應回 1 行
--
--    select prosrc like '%instagram%' as has_instagram
--      from pg_proc where proname='handle_new_user';
--    → 應回 true
-- =============================================================

-- ------------------------------------------------------------
-- §1  profiles.instagram
-- ------------------------------------------------------------
alter table public.profiles
  add column if not exists instagram text;

comment on column public.profiles.instagram is
  'Instagram 帳號（選填；2026-12-17 取代原「身份證後四位」收集）。格式：去掉開頭 @ 之後 1–30 字，只准 A–Z a–z 0–9 . _';

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'profiles_instagram_check'
       and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_instagram_check
      check (
        instagram is null
        or (
          char_length(instagram) between 1 and 30
          and instagram ~ '^[A-Za-z0-9._]+$'
        )
      );
  end if;
end $$;

-- ------------------------------------------------------------
-- §2  handle_new_user()：註冊 metadata → profiles（加 instagram）
--     以 migration-profile-auto-test-email.sql 的版本為基準，
--     只加 v_instagram 一段，其餘一字不改。
-- ------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_display   text;
  v_full_name text;
  v_gender    text;
  v_phone     text;
  v_id_last4  text;
  v_instagram text;
begin
  -- 顯示名稱：display_name → full_name → 電郵 @ 前綴
  v_display := nullif(btrim(coalesce(new.raw_user_meta_data ->> 'display_name', '')), '');

  v_full_name := nullif(btrim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), '');
  if v_full_name is not null
     and (char_length(v_full_name) < 2 or char_length(v_full_name) > 40) then
    v_full_name := null;
  end if;

  v_gender := lower(btrim(coalesce(new.raw_user_meta_data ->> 'gender', '')));
  if v_gender is null or v_gender not in ('male', 'female', 'undisclosed') then
    v_gender := null;
  end if;

  v_id_last4 := regexp_replace(
                  coalesce(new.raw_user_meta_data ->> 'id_last4', ''), '\D', '', 'g');
  if v_id_last4 !~ '^[0-9]{4}$' then
    v_id_last4 := null;
  end if;

  -- Instagram（選填）：去頭尾空白、去開頭 @；只收 1–30 字 A–Z a–z 0–9 . _，否則 null
  v_instagram := btrim(coalesce(new.raw_user_meta_data ->> 'instagram', ''));
  v_instagram := ltrim(v_instagram, '@');
  if v_instagram !~ '^[A-Za-z0-9._]{1,30}$' then
    v_instagram := null;
  end if;

  v_phone := regexp_replace(
               coalesce(new.raw_user_meta_data ->> 'phone', ''), '[\s\-()]', '', 'g');
  -- 國碼只在後面剛好還有 8 位數字時才剝掉（lookahead），
  -- 避免把剛好以 853 開頭的 8 位本地號碼誤切成 5 位。
  v_phone := regexp_replace(v_phone, '^\+?853(?=[0-9]{8}$)', '');
  if v_phone !~ '^[0-9]{8}$' then
    v_phone := null;
  end if;

  insert into public.profiles (
    id, display_name, avatar_url, role, full_name, gender, phone, id_last4, instagram, is_test
  )
  values (
    new.id,
    coalesce(v_display, v_full_name, split_part(coalesce(new.email, ''), '@', 1)),
    new.raw_user_meta_data ->> 'avatar_url',
    'member',
    v_full_name,
    v_gender,
    v_phone,
    v_id_last4,
    v_instagram,
    -- 本專案的測試帳號一律用 @nokiatest.com；用網域後綴比對，
    -- 不用 ilike '%nokiatest%'（避免有人用 nokiatest@evil.com 冒充）。
    lower(split_part(coalesce(new.email, ''), '@', 2)) = 'nokiatest.com'
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

comment on function public.handle_new_user() is
  '註冊時建立 profiles 列（實名／性別／電話／證後四碼／Instagram 正規化）。2026-11-22 起：@nokiatest.com 帳號自動標記 is_test=true；2026-12-17 起寫 instagram（選填）。';

-- 通知 PostgREST 重新載入 schema（新欄位即時可見）
notify pgrst, 'reload schema';
