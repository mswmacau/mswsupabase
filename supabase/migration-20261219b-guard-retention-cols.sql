-- =============================================================
-- migration-20261219b-guard-retention-cols.sql
-- 加固 race_registrations_guard：非管理員不得寫「保留期」兩欄
-- （race_registrations.payment_reviewed_at / race_registrations.proof_purged_at）
--
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上（一次跑完）
-- 幂等：只 create or replace 一支函式（同名、同參數、同回傳型別）→ 可重跑任意次
-- 依賴（缺一即停，見 §1）：
--   migration-20261129-races.sql（race_registrations ＋ race_registrations_guard 觸發器）
--   migration-20261219-storage-retention.sql
--     （race_registrations.payment_reviewed_at / proof_purged_at 兩欄已存在、
--       守衛已加 service_role 放行）
--
-- 本檔唔改任何資料列、唔改欄位、唔改 RLS 政策／GRANT、唔動觸發器掛載、
-- 唔動 Storage 物件。只把 public.race_registrations_guard() 換成「加咗護欄的新版」：
-- 函式體逐字沿用 migration-20261219-storage-retention.sql §2 現版，只喺
-- 「非管理員」分支（`if not public.is_admin() then`）尾巴、status 白名單檢查之後，
-- 多一段保留期兩欄的護欄。
--
-- 【點解要（P3-2 威脅模型）】
--   race_registrations 對 authenticated 有表級 GRANT（select/insert/update/delete），
--   加上政策 race_registrations_update_own，會員帶自己 JWT 可以 PATCH 自己嗰列；
--   而舊版 race_registrations_guard() 只守 event_id / user_id / payment_status / status，
--   對 2026-12-19 新增嘅保留期兩欄完全無保護。會員只要直接打 PostgREST
--   （唔經 /api/races/[id]/registrations/proof），就可以：
--     · 把自己嗰列 payment_reviewed_at 寫成 2099 年 → 保留期對佢永遠唔生效，
--       已上載嘅證明截圖永遠唔會被 GET /api/cron/purge-proofs 清走
--       （cron 條件：payment_reviewed_at <= now() - interval '7 days'）；
--     · 把 payment_reviewed_at 寫成 1970 年 → 提早被清；
--     · 把 proof_purged_at 寫成任意值 → 令該列永遠選唔進 cron
--       （.is("proof_purged_at", null)）＝截圖永遠滯留，或者反過來偽造「已清除」狀態。
--   所以護欄寫在觸發器（DB 層），唔係寫在 API：API 擋唔到直接打 REST 嘅人。
--
-- 【本次改動（只加，唔減）】
--   非管理員（`not public.is_admin()`）分支內：
--     a) 若 `new.payment_proof_path is not distinct from old.payment_proof_path`
--        （＝除咗換圖以外的一切更新，包括完全唔碰呢兩欄嘅其他改動）：
--          靜默還原 `new.payment_reviewed_at := old.payment_reviewed_at;`
--                   `new.proof_purged_at := old.proof_purged_at;`
--        → 與 payment_status 同款處理：會員寫乜都當冇寫，唔會爆 403 鎖死整列。
--     b) 否則（＝換咗 proof 路徑，即會員重傳）：
--          只准兩欄都清成 NULL。若 `new.payment_reviewed_at is not null
--          or new.proof_purged_at is not null` → raise exception（errcode P0001）
--          「保留期欄位只可以由系統或管理員更新。」
--        → 與 POST /api/races/[id]/registrations/proof 重傳時「顯式送
--          payment_reviewed_at: null、proof_purged_at: null」相容（c313a7c）。
--          注意 PostgREST 只 SET 請求體出現嘅欄，未出現嘅欄 `new.xxx = old.xxx`：
--          所以「只改 payment_proof_path、唔送兩欄」會被 raise，而呢個正是我們要嘅
--          （想重傳就一定要同時清兩欄 → 保留期時鐘重新起算）。
--     c) 唔動「payment_proof_path 本身可否被會員改」嘅判定：會員重傳要能換圖。
--        徹底防止會員偽造新圖（隨便塞一個自己上載嘅路徑）需要走服務端路由；本次唔做，
--        現有設計仍然係「路徑由伺服器組、client 不能指定」＋ storage RLS 限本人資料夾。
--
-- 【唔受影響嘅對象（已核對）】
--   · 管理員：public.is_admin() 為 true → 唔入非管理員分支，兩欄照寫（後台審核、
--     清除標記等一律唔受限）。
--   · service_role（Vercel Cron GET /api/cron/purge-proofs）：函式開頭
--     `if coalesce(auth.role(), '') = 'service_role' then return new; end if;` 早退，
--     寫 proof_purged_at 照舊會成功。
--   · 會員重傳（c313a7c 之後的路由）：送 payment_proof_path ＋ payment_status:"pending"
--     ＋ payment_reviewed_at:null ＋ proof_purged_at:null → 走 b) 分支，兩欄皆 null → 放行。
--   · 會員改其他欄位（member_note／巴士／住宿…）：唔碰 payment_proof_path → 走 a) 分支，
--     兩欄被還原成原值 → 更新照樣成功。
--   · run_submissions / hyrox_results / event_registrations：會員冇 UPDATE 權
--     （只有 service_role／管理員寫），今次唔需要改。
--
-- 【風險】
--   1. 只係 create or replace function，唔會鎖表（唔會改欄位／重建觸發器）。
--   2. 倘若日後新增會員端路由會改 payment_proof_path 但唔清兩欄，會被 P0001 擋住；
--      到時要一齊改該路由（同 proof/route.ts 一樣顯式送 null）。
--   3. 既有資料（已 approved／rejected 而有 payment_reviewed_at 嘅列）唔會被改：
--      本檔唔執行任何 UPDATE。
--   4. 重跑安全：一次過 replace 同一支函式、同一個自檢；無任何 DDL 副作用。
--
-- 【回滾】
--   把 migration-20261219-storage-retention.sql §2 的 `create or replace function`
--   整段重貼一次即可（還原成「只放行 service_role、冇保留期護欄」的 20261219 版）。
--   ⚠️ 回滾等於重新打開 P3-2；正常情況唔應回滾。
-- =============================================================


-- =============================================================
-- §1 前置檢查（fail-fast；與 §2／§3 同一交易，失敗即全部回滾）
-- =============================================================
begin;

do $$
begin
  if to_regclass('public.race_registrations') is null then
    raise exception '找不到 public.race_registrations（請先執行 supabase/migration-20261129-races.sql）';
  end if;

  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'race_registrations'
       and column_name = 'payment_reviewed_at'
  ) then
    raise exception '缺少 race_registrations.payment_reviewed_at（請先執行 supabase/migration-20261219-storage-retention.sql）';
  end if;

  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'race_registrations'
       and column_name = 'proof_purged_at'
  ) then
    raise exception '缺少 race_registrations.proof_purged_at（請先執行 supabase/migration-20261219-storage-retention.sql）';
  end if;

  if not exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.race_registrations'::regclass
       and t.tgname = 'race_registrations_guard'
       and not t.tgisinternal
  ) then
    raise exception '找不到觸發器 race_registrations_guard（請先執行 supabase/migration-20261129-races.sql）';
  end if;
end $$;


-- =============================================================
-- §2 守衛函式：逐字沿用 migration-20261219-storage-retention.sql §2
--     ＋ 非管理員分支尾巴加「保留期兩欄」護欄（見檔頭【本次改動】）
-- =============================================================
create or replace function public.race_registrations_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- 2026-12-19：系統（service_role，Vercel Cron／維運）放行
  if coalesce(auth.role(), '') = 'service_role' then
    return new;
  end if;

  -- 報名歸屬不可變更：避免「把自己的報名改掛到別場賽事／別人名下」
  if new.event_id is distinct from old.event_id then
    raise exception '報名所屬賽事不可更改。' using errcode = 'P0001';
  end if;
  if new.user_id is distinct from old.user_id then
    raise exception '報名人不可以更改。' using errcode = 'P0001';
  end if;

  -- 以下兩條只約束「非管理員」；管理員走 race_registrations_admin_all 政策，
  -- 但觸發器對管理員同樣會執行，所以要先判斷身分。
  if not public.is_admin() then
    -- 付款狀態是對帳欄位：會員寫什麼都還原成原值
    new.payment_status := old.payment_status;

    -- 縱深防禦：即使 RLS 被誤關，會員也不能把自己改成已確認
    if new.status not in ('submitted', 'cancelled') then
      raise exception '報名狀態只能由管理員變更。' using errcode = 'P0001';
    end if;

    -- 2026-12-19b：保留期兩欄（payment_reviewed_at／proof_purged_at）護欄。
    -- 冇換圖（包括完全唔碰呢兩欄嘅其他更新）→ 靜默還原，會員偷寫無效。
    if new.payment_proof_path is not distinct from old.payment_proof_path then
      new.payment_reviewed_at := old.payment_reviewed_at;
      new.proof_purged_at := old.proof_purged_at;
    else
      -- 換咗圖（＝會員重傳）：只准兩欄一齊清成 NULL，
      -- 否則保留期時鐘可以由會員自己撥快／撥慢（見檔頭 P3-2）。
      if new.payment_reviewed_at is not null or new.proof_purged_at is not null then
        raise exception '保留期欄位只可以由系統或管理員更新。' using errcode = 'P0001';
      end if;
    end if;
  end if;

  return new;
end $$;


-- =============================================================
-- §3 交易內自檢：函式 body 必須含預期三段（唔中即整段回滾）
-- =============================================================
do $$
declare
  v_def text;
begin
  v_def := pg_get_functiondef('public.race_registrations_guard()'::regprocedure);

  if strpos(v_def, '保留期欄位只可以由系統或管理員更新。') = 0
     or strpos(v_def, 'new.payment_reviewed_at := old.payment_reviewed_at;') = 0
     or strpos(v_def, 'new.proof_purged_at := old.proof_purged_at;') = 0
     or strpos(v_def, 'service_role') = 0
     or strpos(v_def, 'new.payment_status := old.payment_status;') = 0
  then
    raise exception '自檢失敗：race_registrations_guard 未包含預期的保留期護欄／service_role 放行／payment_status 還原';
  end if;

  raise notice 'OK：race_registrations_guard 已含保留期兩欄護欄（非管理員：未換圖還原、換圖只准清 NULL）＋ service_role 放行';
end $$;

commit;

notify pgrst, 'reload schema';


-- =============================================================
-- §4 執行後驗證（唯讀，可貼進 SQL Editor 逐條跑）
-- =============================================================
--
-- -- V1. 護欄文案在函式內（預期 true）
-- select strpos(pg_get_functiondef('public.race_registrations_guard()'::regprocedure),
--               '保留期欄位只可以由系統或管理員更新。') > 0 as has_retention_guard;
--
-- -- V2. 未換圖時還原兩欄（預期兩欄皆 true）
-- select strpos(d, 'new.payment_reviewed_at := old.payment_reviewed_at;') > 0 as restores_reviewed_at,
--        strpos(d, 'new.proof_purged_at := old.proof_purged_at;') > 0 as restores_purged_at
--   from (select pg_get_functiondef('public.race_registrations_guard()'::regprocedure) as d) s;
--
-- -- V3. 原有行為無被覆蓋（預期三欄皆 true）
-- select strpos(d, 'service_role') > 0 as has_service_role,
--        strpos(d, 'public.is_admin()') > 0 as has_admin_check,
--        strpos(d, 'new.payment_status := old.payment_status;') > 0 as keeps_payment_status_guard
--   from (select pg_get_functiondef('public.race_registrations_guard()'::regprocedure) as d) s;
--
-- -- V4. 觸發器仍在且啟用（預期 race_registrations_guard 一列、tgenabled = O）
-- select tgname, tgenabled from pg_trigger
--  where tgrelid = 'public.race_registrations'::regclass and not tgisinternal
--  order by tgname;
--
-- -- V5. 會員身分實測（同一交易內切角色，最後回滾；<USER_UUID> 用測試帳號，
-- --     且該列 status 需為 submitted／cancelled，否則 RLS with check 會先擋）
-- --   ① 未換圖偷寫 reviewed_at → UPDATE 成功但值不變（觸發器靜默還原）
-- --   ② 只改 payment_proof_path、唔清兩欄 → 400／P0001
-- --      「保留期欄位只可以由系統或管理員更新。」
-- --   ③ 改 payment_proof_path ＋ 兩欄送 null → 成功（＝會員重傳）
-- begin;
--   set local role authenticated;
--   set local request.jwt.claims = '{"sub":"<USER_UUID>","role":"authenticated"}';
--   -- ①
--   update public.race_registrations set payment_reviewed_at = '2099-01-01T00:00:00Z'
--    where user_id = '<USER_UUID>';
--   select payment_reviewed_at from public.race_registrations where user_id = '<USER_UUID>';
--   -- ②（預期報錯，整條 update 失敗）
--   update public.race_registrations
--      set payment_proof_path = '<USER_UUID>/races/<EVENT_UUID>/test.jpg'
--    where user_id = '<USER_UUID>';
-- rollback;
-- =============================================================
