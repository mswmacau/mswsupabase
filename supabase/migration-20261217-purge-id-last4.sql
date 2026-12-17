-- =============================================================
-- migration-20261217-purge-id-last4.sql
--
-- 站主要求（2026-12-17）：
--   「註冊已經取消填寫身份證後四位；請將之前註冊會員所填寫的身份證後四位資料拆除，
--     並在網站內通知舊會員資料已拆除，讓他們可選擇補填 Instagram 帳號（選填）。」
--
-- 本檔做四件事（全部在一個交易內；可重複執行）：
--   §0 前置守衛：profiles 必須已有 full_name / gender / phone / instagram
--      （即已執行 migration-paid-events-1.sql 與 migration-20261217-member-instagram.sql）
--   §1 報告表（temp，只存在於本交易）＋ profiles 新增兩個 nullable 通知欄：
--        id_last4_purged_at            timestamptz  — 清理當刻仍有身份證資料嘅會員標記
--        id_last4_notice_dismissed_at  timestamptz  — 會員關閉通知（或補填 IG）嘅時間
--   §2 清理：先報數 → 標記受影響會員 → 清空 profiles.id_last4 → 清 auth metadata
--   §3 拆除：drop constraint profiles_id_last4_check、drop column profiles.id_last4
--   §4 重寫 handle_new_user()：以 migration-20261217-member-instagram.sql 版本為基準，
--      只刪走 id_last4 相關行（宣告／清洗／insert 欄位與值），其餘逐字保留
--   §5 notify pgrst reload schema，最後 select 報告表（結果格 8 行）
--
-- 前置：
--   · migration-paid-events-1.sql、migration-20261217-member-instagram.sql 已執行
--   · 前後端已部署「唔再 select profiles.id_last4」嘅版本（部署次序見規格書 §3.8）
-- 執行身份：Supabase SQL Editor（postgres），需要 UPDATE auth.users / auth.identities 權限。
-- 備份：本檔唔保留任何備份表。執行前請跑規格書 §3.3 記低受影響列數；
--       要留底請站主自行在執行前離線匯出（本檔唔會做）。
-- 回滾：結構可還原（規格書 §3.10），已刪除嘅 id_last4 資料無法由 DB 還原。
-- 驗證：執行後跑規格書 §3.6；重跑本檔：報告 1–6 行變 0、7–8 行維持 1、無錯誤。
-- =============================================================

begin;

-- ------------------------------------------------------------
-- §0 前置守衛（唔滿足即整段 rollback，唔會改到一半）
-- ------------------------------------------------------------
do $$
declare
  v_missing text;
begin
  select string_agg(req.col, ', ' order by req.col)
    into v_missing
    from (values ('full_name'), ('gender'), ('phone'), ('instagram')) as req(col)
   where not exists (
     select 1 from information_schema.columns c
      where c.table_schema = 'public'
        and c.table_name   = 'profiles'
        and c.column_name  = req.col
   );

  if v_missing is not null then
    raise exception '缺少 profiles 欄位：%。請先執行 supabase/migration-paid-events-1.sql 及 supabase/migration-20261217-member-instagram.sql，再重跑本檔。', v_missing;
  end if;
end $$;

-- ------------------------------------------------------------
-- §1 報告表（temp；commit 時自動消失）＋ 兩個通知用欄位
-- ------------------------------------------------------------
create temp table _purge_report (
  ord  smallint,
  step text,
  n    bigint
) on commit drop;

alter table public.profiles
  add column if not exists id_last4_purged_at           timestamptz,
  add column if not exists id_last4_notice_dismissed_at timestamptz;

comment on column public.profiles.id_last4_purged_at is
  '2026-12-17 身份證後四位清理：非 null＝此會員清理當刻仍有 id_last4 資料（profiles 或 auth metadata），該資料已拆除。只用於判斷是否顯示站內通知，唔含任何證件資料。';
comment on column public.profiles.id_last4_notice_dismissed_at is
  '2026-12-17 清理通知：會員關閉 /dashboard 提示（或補填 Instagram）嘅時間；非 null＝唔再顯示。唔含任何證件資料。';

-- ------------------------------------------------------------
-- §2 清理資料（先報數、標記，後清空；若 id_last4 欄已唔存在就略過該部分）
-- ------------------------------------------------------------
do $$
declare
  v_has_id_last4       boolean;
  v_profiles_before    bigint := 0;
  v_meta_before        bigint := 0;
  v_marked             bigint := 0;
  v_profiles_cleared   bigint := 0;
  v_meta_cleared       bigint := 0;
  v_identities_cleared bigint := 0;
begin
  select exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'profiles' and column_name = 'id_last4'
  ) into v_has_id_last4;

  select count(*) into v_meta_before
    from auth.users
   where raw_user_meta_data ? 'id_last4';

  if v_has_id_last4 then
    select count(*) into v_profiles_before
      from public.profiles
     where id_last4 is not null;

    -- 標記「清理當刻仍有身份證資料」嘅會員（＝站內通知對象）
    update public.profiles p
       set id_last4_purged_at = now()
      from auth.users u
     where u.id = p.id
       and p.id_last4_purged_at is null
       and (p.id_last4 is not null or (u.raw_user_meta_data ? 'id_last4'));
    get diagnostics v_marked = row_count;

    -- 清空舊值（欄位在 §3 才 drop）
    update public.profiles
       set id_last4 = null
     where id_last4 is not null;
    get diagnostics v_profiles_cleared = row_count;
  end if;

  -- auth.users metadata 內嘅 id_last4（任何時候都跑；重跑應為 0 列）
  update auth.users
     set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) - 'id_last4'
   where raw_user_meta_data ? 'id_last4';
  get diagnostics v_meta_cleared = row_count;

  -- auth.identities（GoTrue 一般唔會寫 id_last4 落呢度；有就一併清，通常 0 列）
  update auth.identities
     set identity_data = identity_data - 'id_last4'
   where identity_data ? 'id_last4';
  get diagnostics v_identities_cleared = row_count;

  insert into pg_temp._purge_report (ord, step, n) values
    (1, '清理前：profiles.id_last4 有值（欄已唔存在時為 0）', v_profiles_before),
    (2, '清理前：auth.users metadata 有 id_last4', v_meta_before),
    (3, '已標記受影響會員（profiles.id_last4_purged_at）', v_marked),
    (4, '已清空 profiles.id_last4 嘅列數', v_profiles_cleared),
    (5, '已由 auth.users metadata 移除 id_last4 嘅列數', v_meta_cleared),
    (6, '已由 auth.identities 移除 id_last4 嘅列數', v_identities_cleared);

  raise notice 'id_last4 清理：profiles 前 %/後 %、metadata 前 %/後 %、標記 %、identities %',
    v_profiles_before, v_profiles_cleared, v_meta_before, v_meta_cleared,
    v_marked, v_identities_cleared;
end $$;

-- ------------------------------------------------------------
-- §3 拆除欄位與約束（先約束、後欄位；if exists 可重跑）
-- ------------------------------------------------------------
alter table public.profiles drop constraint if exists profiles_id_last4_check;
alter table public.profiles drop column if exists id_last4;

insert into pg_temp._purge_report (ord, step, n)
select 7, 'profiles.id_last4 欄位已唔存在（1＝已拆除）',
       case when not exists (
         select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'profiles'
            and column_name = 'id_last4'
       ) then 1 else 0 end;

-- ------------------------------------------------------------
-- §4 handle_new_user()：唔再讀／寫 id_last4，保留 instagram（選填）等其餘行為
--    基準：supabase/migration-20261217-member-instagram.sql:59-130
--    只刪走 id_last4 相關行（宣告 v_id_last4、清洗 block、insert 欄位與值）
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
  '註冊時建立 profiles 列（實名／性別／電話／Instagram 選填正規化）。2026-11-22 起：@nokiatest.com 帳號自動標記 is_test=true；2026-12-17 起停收並拆除證件後四位欄位，只寫 instagram（選填）。';

insert into pg_temp._purge_report (ord, step, n)
select 8, 'handle_new_user() 已更新（唔含 id_last4、含 instagram）',
       case when exists (
         select 1 from pg_proc
          where proname = 'handle_new_user'
            and pronamespace = 'public'::regnamespace
            and prosrc like '%instagram%'
            and prosrc not like '%id_last4%'
       ) then 1 else 0 end;

-- ------------------------------------------------------------
-- §5 通知 PostgREST 重新載入 schema cache，並輸出報告（結果格 8 行）
-- ------------------------------------------------------------
notify pgrst, 'reload schema';

select ord, step, n from pg_temp._purge_report order by ord;

commit;
