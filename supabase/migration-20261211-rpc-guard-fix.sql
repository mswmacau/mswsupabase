-- =============================================================
-- migration-20261211-rpc-guard-fix.sql
--
-- 【P0 安全修復】reverse_checkin_points 未登入可呼叫 + 可重複扣分
--
-- 站主 2026-12-11 在正式站實測（anon key，uuid 全零）：
--   POST /rest/v1/rpc/reverse_checkin_points → HTTP 200、body 0
--   函式存在才可能有 200（不存在是 PGRST202、無權限是 42501），
--   代表 security definer 的函式本體被「未登入」完整執行了。
--
-- 兩個根因：
--   ① migration-20261211-roster-edit.sql:400 只寫
--        revoke all on function ... from public;
--      漏掉 anon。Supabase 建函式時會透過 default privileges 給
--      anon / authenticated「顯式」EXECUTE，revoke public 動不到它。
--      （同 repo 的 registration-guards.sql:103 寫法是對的：from public, anon）
--   ② reverse_checkin_points 體內沒有 is_admin() 檢查（另外三支有）。
--   ③ 附帶缺陷：v_net 只加總 ('checkin','event_participation')，
--      不含自己寫入的 'checkin_revoke' 負帳 → 同一筆可被反覆沖銷，
--      每呼叫一次會員就被多扣一次分。
--
-- 本檔做三件事：
--   §1 重建 reverse_checkin_points：補 is_admin() 守衛 + 冪等（計入 checkin_revoke / checkin_restore）
--   §2 四支函式的授權收緊：revoke from public, anon；grant to authenticated
--   §3 reload schema + 驗證 SQL
--
-- 刻意「不改」的東西：
--   · 不動 revoke_checkin / delete_checkin / admin_add_checkin 的函式本體
--     （它們已有 is_admin()，屬授權過寬但不可利用；改本體風險大於收益）
--   · 不動其他 migration 的 SQL（同批全 repo 排查清單見交付報告，另案處理）
--
-- 可重複執行：全部 create or replace / revoke 具冪等性，
--             不 drop 任何物件、不改任何資料。
-- =============================================================

-- -------------------------------------------------------------
-- §0 前置檢查
--    reverse_checkin_points 由本檔重建，不必檢查；
--    另外三支必須先跑過 roster-edit，否則下面的 revoke 會報 42883。
-- -------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.is_admin()') is null then
    raise exception '缺少 public.is_admin()，請先執行 schema.sql 再跑本檔。';
  end if;
  if to_regprocedure('public.add_points(uuid,integer,text,text,uuid)') is null then
    raise exception '缺少 public.add_points(...)，請先執行 schema.sql 再跑本檔。';
  end if;
  if to_regprocedure('public.revoke_checkin(uuid,text)') is null
     or to_regprocedure('public.delete_checkin(uuid,text)') is null
     or to_regprocedure('public.admin_add_checkin(uuid,uuid,text,text)') is null then
    raise exception '缺少 roster-edit 的三支函式，請先執行 migration-20261211-roster-edit.sql 再跑本檔。';
  end if;
end
$$;

-- -------------------------------------------------------------
-- §1 重建 reverse_checkin_points
--
-- 簽名與舊版逐字一致（p_checkin_id uuid, p_user_id uuid, p_reason text），
-- 否則 create or replace 會變成「新增多載」，舊的可利用版本仍然活著。
--
-- 兩處行為修正：
--   ① 函式開頭 is_admin() 守衛（寫法對齊同檔其他函式：ONLY_ADMIN / 42501）
--   ② v_net 的 ref_type 清單加入 'checkin_revoke' 與 'checkin_restore'：
--      · 加入 checkin_revoke → 已沖銷過的帳算出來是 0，
--        走 if v_net = 0 then return 0 分支，重複呼叫不會再扣第二次（冪等）。
--      · 必須同時加入 checkin_restore，否則「撤銷 → 補登 → 再撤銷」會壞掉：
--        補登寫入 checkin_restore(+60)，若清單不含它，
--        sum(60, -60) = 0 → 第二次撤銷回 0、不扣分，
--        結果狀態變 rejected 但會員白拿 60 分。
--      · 這個四項清單與 admin_add_checkin 自己算 v_net 的口徑完全一致
--        （migration-20261211-roster-edit.sql:362-368），兩支才不會各算各的。
-- -------------------------------------------------------------
create or replace function public.reverse_checkin_points(
  p_checkin_id uuid,
  p_user_id    uuid,
  p_reason     text
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_net integer := 0;
begin
  -- 【本次修復】原本完全沒有這道檢查，anon 可直接呼叫並扣任何人的分。
  if not public.is_admin() then
    raise exception 'ONLY_ADMIN' using errcode = '42501';
  end if;

  -- 【本次修復】必須計入 checkin_revoke / checkin_restore，
  -- 否則同一筆可被無限次沖銷（漏 revoke），或撤銷後補登再撤銷時漏扣（漏 restore）。
  select coalesce(sum(delta), 0)
    into v_net
    from public.point_transactions
   where ref_id = p_checkin_id
     and ref_type in (
       'checkin', 'event_participation', 'checkin_restore', 'checkin_revoke'
     );

  if v_net = 0 then
    return 0;
  end if;

  perform public.add_points(
    p_user_id,
    -v_net,
    coalesce(nullif(btrim(coalesce(p_reason, '')), ''), '撤銷簽到（退回已發積分）'),
    'checkin_revoke',
    p_checkin_id
  );

  return v_net;
end;
$$;

comment on function public.reverse_checkin_points(uuid, uuid, text) is
  '內部用：沖銷某筆簽到的積分（補一筆 checkin_revoke 負帳），回傳被沖銷的淨額。冪等：已沖銷過回 0。僅管理員。';

-- -------------------------------------------------------------
-- §2 授權收緊（本次 P0 的核心）
--
-- 為什麼「from public」不夠：
--   PostgreSQL 對函式有兩層授權來源——
--     (a) PUBLIC 的隱含 EXECUTE（可用 revoke ... from public 拿掉）
--     (b) Supabase 的 default privileges 在建函式當下「顯式」寫入
--         anon=X / authenticated=X 到 pg_proc.proacl
--   (b) 是具名授權，revoke public 完全不會動到它。必須點名 revoke anon。
--
-- 為什麼不能連 authenticated 一起 revoke：
--   /api/admin/training/registrations 的 route 是用「使用者 session」的
--   supabase client 呼叫這些 RPC（src/app/api/admin/training/registrations/route.ts:308/397/472），
--   不是 service_role。撤掉 authenticated 的 EXECUTE，後台的
--   補登／撤銷／刪除會全部 42501，功能直接掛掉。
--   真正的守門是函式體內的 is_admin()，不是授權層。
-- -------------------------------------------------------------
revoke all on function public.reverse_checkin_points(uuid, uuid, text)      from public, anon;
revoke all on function public.revoke_checkin(uuid, text)                    from public, anon;
revoke all on function public.delete_checkin(uuid, text)                    from public, anon;
revoke all on function public.admin_add_checkin(uuid, uuid, text, text)     from public, anon;

grant execute on function public.reverse_checkin_points(uuid, uuid, text)   to authenticated;
grant execute on function public.revoke_checkin(uuid, text)                 to authenticated;
grant execute on function public.delete_checkin(uuid, text)                 to authenticated;
grant execute on function public.admin_add_checkin(uuid, uuid, text, text)  to authenticated;

-- -------------------------------------------------------------
-- §3 PostgREST 快取：讓權限與函式定義即時生效
-- -------------------------------------------------------------
notify pgrst, 'reload schema';

-- =============================================================
-- §4 貼上後的驗證（複製到 SQL Editor 執行，不需改任何字）
-- =============================================================
--
-- 【驗證 1】四支函式的 ACL：anon 不得出現 'anon=X'，authenticated 必須有 'authenticated=X'
--   select p.proname,
--          pg_get_userbyid(a.grantee) as grantee,
--          a.privilege_type
--     from pg_proc p
--     cross join lateral aclexplode(p.proacl) a
--    where p.pronamespace = 'public'::regnamespace
--      and p.proname in ('reverse_checkin_points','revoke_checkin',
--                        'delete_checkin','admin_add_checkin')
--    order by p.proname, grantee;
--   期望：只看到 authenticated=EXECUTE 與函式擁有者，看不到 anon。
--
-- 【驗證 2】一行斷言版（有 anon 就回 false，期望四列全 true）
--   select p.proname,
--          has_function_privilege('authenticated', p.oid, 'execute') as auth_ok,
--          has_function_privilege('anon',            p.oid, 'execute') as anon_blocked_should_be_false
--     from pg_proc p
--    where p.pronamespace = 'public'::regnamespace
--      and p.proname in ('reverse_checkin_points','revoke_checkin',
--                        'delete_checkin','admin_add_checkin')
--    order by 1;
--   期望：auth_ok = true、anon_blocked_should_be_false = false。
--   注意：service_role 仍會有 EXECUTE（Supabase 預設），這是正常的，
--         但 anon 與 authenticated 的界線必須如上。
--
-- 【驗證 3】冪等性（在正式站用管理員帳號各跑一次，或本機測試庫）
--   -- 3a 先看某筆已確認報名的帳本餘額
--   select ref_id, ref_type, delta
--     from public.point_transactions
--    where ref_type in ('checkin','event_participation','checkin_revoke')
--    order by created_at desc limit 10;
--   -- 3b 連續呼叫兩次，第一次回 60（或當時淨額），第二次必須回 0
--   select public.reverse_checkin_points('<checkin_id>', '<user_id>', '測試');
--   select public.reverse_checkin_points('<checkin_id>', '<user_id>', '測試');
--   -- 期望：第一列 > 0，第二列 = 0；profiles.points 只被扣一次。
--
-- 【驗證 4】anon 呼叫必須被拒（在終端機，用 anon key）
--   curl -s -o /dev/null -w '%{http_code}\n' -X POST \
--     "$SUPABASE_URL/rest/v1/rpc/reverse_checkin_points" \
--     -H "apikey: $ANON_KEY" -H "Authorization: Bearer $ANON_KEY" \
--     -H "Content-Type: application/json" \
--     -d '{"p_checkin_id":"00000000-0000-0000-0000-000000000000","p_user_id":"00000000-0000-0000-0000-000000000000","p_reason":"x"}'
--   期望：401 / 403（42501 permission denied for function），不再是 200。
--   修復前為 200 + body 0。
--
-- =============================================================
-- §5 回滾（逐段執行，只在真的要撤回時用）
-- -------------------------------------------------------------
-- 回滾「授權」：把 anon 的 EXECUTE 加回去（⚠ 等於重新打開漏洞，僅供急救）
--   grant execute on function public.reverse_checkin_points(uuid, uuid, text) to anon;
--
-- 回滾「函式本體」：需從 migration-20261211-roster-edit.sql 重貼 §1 的舊定義。
--   注意：舊定義沒有 is_admin() 且不冪等，回滾等於恢復 P0 漏洞。
-- =============================================================
