-- =============================================================
--  migration-20261218-registration-fields.sql
--
--  站主要求（2026-12-18，會員註冊）：
--    1. 電話號碼改為只收後 4 位數字
--    2. 姓名（真實姓名）改為「姓名（中英均可）」
--    3. 取消「顯示名稱（排行榜上顯示）」輸入框
--
--  內容（只更新一支 trigger 函式；唔改任何現有資料，可重複執行）：
--    §1  handle_new_user()（基準：migration-20261217-purge-id-last4.sql §4）
--        電話清洗改為「後 4 位」口徑：
--          · 4 位數字 → 照收（例 5678 → 5678）
--          · 完整澳門 8 位號碼（可帶 +853／853，容許空格、連字號、括號）
--            → 自動取後 4 位（例 +853 6612 3456 → 3456）
--          · 其他長度／含非數字 → null（前端／API 已先擋，DB 只作降級護欄）
--        其餘不變：display_name（前端唔再送 → 用 full_name → 電郵前綴補上，
--          full_name 2–40 字含中英）、gender、instagram（選填）、is_test。
--        仍唔會寫 id_last4（該欄已拆除）。
--    §2  comment on function + notify pgrst（PostgREST 重新載入 schema）
--
--  前置：migration-20261217-purge-id-last4.sql 已執行（handle_new_user 唔含 id_last4）。
--  建議次序：先跑本 SQL，再部署前端／API（API 已用 phoneRule:"last4"，新舊電話格式都接受）。
--  驗證（執行後應回 4 個 true）：
--    select prosrc like '%[0-9]{4}%'  as phone_rule_last4,
--           prosrc like '%instagram%' as keeps_instagram,
--           prosrc not like '%id_last4%' as no_id_last4,
--           prosrc like '%display_name%' as keeps_display_fallback
--      from pg_proc
--     where proname = 'handle_new_user'
--       and pronamespace = 'public'::regnamespace;
-- =============================================================

begin;

-- ------------------------------------------------------------
-- §1  handle_new_user()：註冊 metadata → profiles（電話只留後 4 位）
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
  v_instagram text;
begin
  -- 顯示名稱：display_name → full_name → 電郵 @ 前綴
  -- （2026-12-18 起註冊頁取消顯示名稱輸入框，唔會送 display_name，直接用姓名／電郵前綴）
  v_display := nullif(btrim(coalesce(new.raw_user_meta_data ->> 'display_name', '')), '');

  -- 姓名（中英均可）：只檢長度 2–40 字，唔限制字形
  v_full_name := nullif(btrim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), '');
  if v_full_name is not null
     and (char_length(v_full_name) < 2 or char_length(v_full_name) > 40) then
    v_full_name := null;
  end if;

  v_gender := lower(btrim(coalesce(new.raw_user_meta_data ->> 'gender', '')));
  if v_gender is null or v_gender not in ('male', 'female', 'undisclosed') then
    v_gender := null;
  end if;

  -- Instagram（選填）：去頭尾空白、去開頭 @；只收 1–30 字 A–Z a–z 0–9 . _，否則 null
  v_instagram := btrim(coalesce(new.raw_user_meta_data ->> 'instagram', ''));
  v_instagram := ltrim(v_instagram, '@');
  if v_instagram !~ '^[A-Za-z0-9._]{1,30}$' then
    v_instagram := null;
  end if;

  -- 電話（2026-12-18 起只收後 4 位數字）：
  --   去掉空格、連字號、括號 → 完整澳門 8 位（可帶 +853／853）取後 4 位 →
  --   最後必須剛好 4 位數字，否則 null。
  v_phone := regexp_replace(
               coalesce(new.raw_user_meta_data ->> 'phone', ''), '[\s\-()]', '', 'g');
  if v_phone ~ '^[0-9]{8}$' or v_phone ~ '^\+?853[0-9]{8}$' then
    v_phone := right(v_phone, 4);
  end if;
  if v_phone !~ '^[0-9]{4}$' then
    v_phone := null;
  end if;

  insert into public.profiles (
    id, display_name, avatar_url, role, full_name, gender, phone, instagram, is_test
  )
  values (
    new.id,
    coalesce(v_display, v_full_name, split_part(coalesce(new.email, ''), '@', 1)),
    new.raw_user_meta_data ->> 'avatar_url',
    'member',
    v_full_name,
    v_gender,
    v_phone,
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
  '註冊時建立 profiles 列（實名／性別／電話／Instagram 選填正規化）。2026-11-22 起：@nokiatest.com 帳號自動標記 is_test=true；2026-12-17 起停收並拆除證件後四位欄位，只寫 instagram（選填）；2026-12-18 起電話只存後 4 位數字（完整 8 位號碼自動取後 4 位）。';

notify pgrst, 'reload schema';

commit;

-- ------------------------------------------------------------
-- §2  驗證（應回 4 個 true）
-- ------------------------------------------------------------
select
  prosrc like '%[0-9]{4}%'      as phone_rule_last4,
  prosrc like '%instagram%'     as keeps_instagram,
  prosrc not like '%id_last4%'  as no_id_last4,
  prosrc like '%display_name%'  as keeps_display_fallback
from pg_proc
where proname = 'handle_new_user'
  and pronamespace = 'public'::regnamespace;
