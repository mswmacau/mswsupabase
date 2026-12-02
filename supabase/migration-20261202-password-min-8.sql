-- ============================================================
-- 20261202 註冊密碼長度統一為 8 位（ISSUE-31）
--
-- 現況：前端 signup 要求 8、重設頁要求 8、後台建會員要求 8，
--       但 /api/auth/signup **只擋 6**，而且公開文案寫「至少 6 個字元」。
--       結果：直接打 API 可以建立 6 位密碼；而該會員日後想重設，
--       重設頁要求 8 位 → 使用者被鎖在「改不了密碼」的狀態。
--
-- 程式碼已改（API 6→8、config.ts 預設文案 6→8）。
-- 這支只同步「資料庫裡的文案」，因為公開頁文字實際讀 site_pages。
-- 只改仍是舊字串的情況，站主自己改過就尊重。
-- ============================================================

do $$
declare
  v_pages jsonb;
  v_label text;
  v_error text;
  v_new   jsonb;
  v_changed boolean := false;
begin
  select value into v_pages from public.app_settings where key = 'site_pages';
  if v_pages is null then
    raise notice 'site_pages 不存在，略過。';
    return;
  end if;

  v_label := v_pages #>> '{signup,password_label}';
  v_error := v_pages #>> '{signup,error_password}';
  v_new   := v_pages;

  if v_label = '密碼（至少 6 個字元）' then
    v_new := jsonb_set(v_new, '{signup,password_label}'::text[], to_jsonb('密碼（至少 8 個字元）'::text), false);
    v_changed := true;
  end if;

  if v_error = '密碼至少需要 6 個字元。' then
    v_new := jsonb_set(v_new, '{signup,error_password}'::text[], to_jsonb('密碼至少需要 8 個字元。'::text), false);
    v_changed := true;
  end if;

  if v_changed then
    update public.app_settings
       set value = v_new, updated_at = now()
     where key = 'site_pages';
    raise notice '註冊頁密碼文案已改為 8 位。';
  else
    raise notice '文案已被自訂或已是 8 位，未改動。';
  end if;
end $$;

notify pgrst, 'reload schema';

-- ------------------------------------------------------------
-- 驗證
--   select value #>> '{signup,password_label}' as label,
--          value #>> '{signup,error_password}' as err
--     from public.app_settings where key = 'site_pages';
--   期望：密碼（至少 8 個字元） / 密碼至少需要 8 個字元。
--
-- 行為驗證（貼完後跑）：
--   curl -X POST https://www.mswmacau.com/api/auth/signup \
--        -H "Content-Type: application/json" \
--        -d '{"email":"pw6-<ts>@nokiatest.com","password":"123456","display_name":"t"}'
--   期望 400「密碼至少需要 8 個字元。」（改前會成功建立帳號）
-- ------------------------------------------------------------
