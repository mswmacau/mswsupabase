-- =============================================================
-- migration-20261211-analytics-acl-fix.sql
--
-- 【選配 / M 級，非 P0】收緊 8 支 analytics 函式對 anon 的執行權
--
-- 嚴重性：M（中）。貼與不貼由站主決定；貼了不影響任何前台功能。
--   洩漏內容僅為「彙總數字」——會員總數、月成長、活躍率、沉默數、
--   優惠券核銷統計、頁面瀏覽數、賽事報名數。
--   不含姓名／電郵／電話／任何個資，故不是 P0，也不是資料外洩事件。
--   風險在於：競爭對手或任何人可用 anon key 直接取得營運指標。
--
-- 問題成因（與 20261211 的 P0 同源，但方向相反）：
--   這 8 支當初寫成
--     revoke all on function public.analytics_xxx(int) from anon;
--   只撤了 anon 的「顯式」授權，**沒撤 public**。
--   而 PostgreSQL 對新建函式預設就把 EXECUTE 給 PUBLIC，
--   anon 是透過 PUBLIC 這個隱含授權取得執行權的，
--   所以 revoke anon 對 anon 幾乎沒有作用 —— 它還是能呼叫。
--
--   正確寫法是同時撤 public 與 anon，再單獨把 authenticated 加回來：
--     revoke all on function ... from public, anon;
--     grant execute on function ... to authenticated;
--
-- 本檔只動「授權」，一個字都不改函式本體（不動邏輯、不動簽名、
-- 不動 security definer、不動 search_path）。
--
-- 可重複執行：revoke / grant 皆為冪等操作，不 drop、不改資料。
--
-- ⚠ 執行順序注意：
--   必須在「所有會建立這 8 支函式的 migration」之後執行。
--   若日後又有 migration 用 create or replace 重建這 8 支，
--   Supabase 的 default privileges 會重新把 anon 的 EXECUTE 寫回去，
--   屆時請把本檔再跑一次（本檔可重跑，不會有副作用）。
--
-- 簽名來源對照（逐字抄自原檔，非憑記憶）：
--   analytics_member_growth        migration-analytics.sql:222        (p_months int default 12)
--   analytics_activity_overview    migration-analytics.sql:280        (無參數)
--   analytics_behavior_segments    migration-analytics.sql:336        (無參數)
--   analytics_session_attendance   migration-analytics.sql:434        (p_limit  int default 20)
--   analytics_run_monthly          migration-analytics.sql:508        (p_months int default 12)
--   analytics_coupon_summary       migration-analytics.sql:586        (無參數)
--   analytics_page_stats           migration-analytics.sql:649        (p_days   int default 30)
--   analytics_event_registrations  migration-event-registrations.sql:125 (p_limit int default 20)
--   註：migration-admin-levels-rpc.sql 與 migration-20261202-analytics-exclude-test.sql
--       有 create or replace 重建其中數支，但參數名與型別完全一致，無多載。
--       revoke / grant 以「型別」識別函式，default 值不參與識別。
-- =============================================================

-- -------------------------------------------------------------
-- §0 前置檢查：8 支都要存在，且每個名字只能有「一個」簽名（防多載）
--    若偵測到多載，代表有人在別處加了不同參數的版本，
--    本檔的 revoke 只會命中所列的那一個，另一個仍會漏 → 直接中止。
-- -------------------------------------------------------------
do $$
declare
  v_name  text;
  v_count integer;
  v_names text[] := array[
    'analytics_member_growth',
    'analytics_activity_overview',
    'analytics_behavior_segments',
    'analytics_session_attendance',
    'analytics_run_monthly',
    'analytics_coupon_summary',
    'analytics_page_stats',
    'analytics_event_registrations'
  ];
begin
  foreach v_name in array v_names loop
    select count(*) into v_count
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname = v_name;

    if v_count = 0 then
      raise exception '缺少 public.%(...)，請先執行對應的 migration 再跑本檔。', v_name;
    elsif v_count > 1 then
      raise exception 'public.% 存在 % 個多載，請人工確認後再收緊授權。', v_name, v_count;
    end if;
  end loop;
end
$$;

-- -------------------------------------------------------------
-- §1 撤銷：public（隱含 EXECUTE）與 anon（Supabase 顯式授權）
-- -------------------------------------------------------------
revoke all on function public.analytics_member_growth(int)        from public, anon;
revoke all on function public.analytics_activity_overview()       from public, anon;
revoke all on function public.analytics_behavior_segments()       from public, anon;
revoke all on function public.analytics_session_attendance(int)   from public, anon;
revoke all on function public.analytics_run_monthly(int)          from public, anon;
revoke all on function public.analytics_coupon_summary()          from public, anon;
revoke all on function public.analytics_page_stats(int)           from public, anon;
revoke all on function public.analytics_event_registrations(int)  from public, anon;

-- -------------------------------------------------------------
-- §2 只把 authenticated 加回來
--    後台 /admin/analytics 是用「使用者 session」呼叫這些 RPC
--    （src/app/admin/analytics/page.tsx:130/136），不是 service_role。
--    撤掉 authenticated 會讓分析頁整頁空白，所以這 8 行必須留著。
--    （service_role 的 EXECUTE 是 Supabase 預設，不動，也不需要動。）
-- -------------------------------------------------------------
grant execute on function public.analytics_member_growth(int)       to authenticated;
grant execute on function public.analytics_activity_overview()      to authenticated;
grant execute on function public.analytics_behavior_segments()      to authenticated;
grant execute on function public.analytics_session_attendance(int)  to authenticated;
grant execute on function public.analytics_run_monthly(int)         to authenticated;
grant execute on function public.analytics_coupon_summary()         to authenticated;
grant execute on function public.analytics_page_stats(int)          to authenticated;
grant execute on function public.analytics_event_registrations(int) to authenticated;

-- -------------------------------------------------------------
-- §3 PostgREST 快取：讓權限即時生效
-- -------------------------------------------------------------
notify pgrst, 'reload schema';

-- =============================================================
-- §4 驗證（貼上後執行，不需改任何字）
-- =============================================================
--
-- 【驗證 1】斷言版：anon 必須全部 false、authenticated 必須全部 true
--   select p.proname,
--          has_function_privilege('anon',          p.oid, 'execute') as anon_can_execute,
--          has_function_privilege('authenticated', p.oid, 'execute') as auth_can_execute
--     from pg_proc p
--    where p.pronamespace = 'public'::regnamespace
--      and p.proname in ('analytics_member_growth','analytics_activity_overview',
--                        'analytics_behavior_segments','analytics_session_attendance',
--                        'analytics_run_monthly','analytics_coupon_summary',
--                        'analytics_page_stats','analytics_event_registrations')
--    order by 1;
--   期望：8 列，anon_can_execute 全為 false，auth_can_execute 全為 true。
--   修復前：anon_can_execute 全為 true。
--
-- 【驗證 2】逐權限明細（想看清楚 public 那條隱含授權是否真的掉了）
--   select p.proname,
--          case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end as grantee,
--          a.privilege_type
--     from pg_proc p
--     cross join lateral aclexplode(p.proacl) a
--    where p.pronamespace = 'public'::regnamespace
--      and p.proname like 'analytics\_%'
--    order by 1, 2;
--   期望：看不到 PUBLIC、也看不到 anon；只看到 authenticated 與函式擁有者。
--
-- 【驗證 3】端到端（終端機，用 anon key）——期望 401 / 403，不再是 200
--   curl -s -o /dev/null -w '%{http_code}\n' -X POST \
--     "$SUPABASE_URL/rest/v1/rpc/analytics_member_growth" \
--     -H "apikey: $ANON_KEY" -H "Authorization: Bearer $ANON_KEY" \
--     -H "Content-Type: application/json" -d '{"p_months":12}'
--
-- 【驗證 4】後台未受影響：登入管理員 → /admin/analytics 應正常出圖，
--           Console 不應出現 42501 / permission denied for function。
--
-- =============================================================
-- §5 回滾（只在真的要撤回時用；⚠ 等於把營運指標重新開放給匿名）
-- -------------------------------------------------------------
-- grant execute on function public.analytics_member_growth(int) to anon;
-- （其餘 7 支同理；或直接從 migration-analytics.sql 重貼原 revoke 語句。）
-- =============================================================
