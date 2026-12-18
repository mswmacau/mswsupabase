-- =============================================================
-- migration-20261219c-guard-proof-path.sql
-- 加固 race_registrations_guard：換圖時 payment_proof_path 必須是
-- 「本人／本場」目錄下的路徑（白名單前綴），否則 P0001
--
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上（一次跑完）
-- 幂等：只 create or replace 一支函式（同名、同參數、同回傳型別）→ 可重跑任意次
-- 依賴（缺一即停，見 §1）：
--   migration-20261129-races.sql（race_registrations ＋ race_registrations_guard 觸發器）
--   migration-20261219-storage-retention.sql（payment_reviewed_at / proof_purged_at 兩欄）
--   migration-20261219b-guard-retention-cols.sql（守衛已含保留期兩欄護欄）
--
-- 本檔唔改任何資料列、唔改欄位、唔改 RLS 政策／GRANT、唔動觸發器掛載、
-- 唔動 Storage 物件。只把 public.race_registrations_guard() 換成「再加路徑白名單
-- 的新版」：函式體逐字沿用 migration-20261219b-guard-retention-cols.sql §2 現版，
-- 只喺「非管理員」分支的 `else`（＝換圖）開頭多一段路徑合法性檢查。
--
-- 【點解要（P3-2 之後的殘留缺口）】
--   20261219b 之後，會員帶自己 JWT 直接 PATCH 自己嗰列，仍然可以做：
--     update race_registrations
--        set payment_proof_path = null,                 -- 或者亂填一個唔屬於自己嘅路徑
--            payment_reviewed_at = null,
--            proof_purged_at = null
--      where user_id = '<自己 uid>';
--   ⇒ `payment_proof_path` 變咗（走 else 分支）、兩欄又剛好都係 NULL（合規）→ 守衛放行。
--   後果：
--     · 路徑寫 NULL：舊截圖物件再冇任何列指向 → 永久孤兒（cron 的候選條件要求
--       `payment_proof_path is not null`，所以永遠選唔到它）＝白佔 bucket，與「省空間」相反；
--     · 路徑亂填（例如別人的 `<他人 uid>/races/<他人 event>/…`）：該字串之後會隨
--       管理員審核（寫入 payment_reviewed_at）而進入 cron 候選，7 天後 cron 以
--       service_role 呼叫 Storage remove() → **刪咗別人嘅物件**（cron 側唔會再驗路徑歸屬）。
--       即係由「白佔空間」升級成「跨用戶刪檔」的攻擊面。
--     · 這兩條路徑都在 1b2f429 之前就已存在，但對「approved 後 7 天自動清除」而言
--       同樣是繞過／武器化路徑，所以用 DB 層白名單一次收掉。
--
-- 【本次改動（只加，唔減）】
--   非管理員（`not public.is_admin()`）分支的 `else`（＝換圖）**開頭**，先驗新路徑：
--     if new.payment_proof_path is null
--        or strpos(new.payment_proof_path, new.user_id::text || '/races/' || new.event_id::text || '/') <> 1
--        or position('..' in new.payment_proof_path) > 0
--     then raise exception '付款證明路徑不合法。' using errcode = 'P0001';
--     end if;
--   · 前綴 `strpos(...) <> 1`＝必須以 `<user_id>/races/<event_id>/` 開頭，與
--     src/app/api/races/_shared.ts 的 buildProofPath() 完全一致
--     （`${userId}/races/${eventId}/${Date.now()}.${ext}`，c313a7c 重傳路由用它）。
--     `new.user_id`／`new.event_id` 前面已由「不可變更」檢查保證等於 old，唔會被同一次
--     UPDATE 改掉；所以毋須另查 old。
--   · `position('..' in ...) > 0`：縱深防禦（src/app/api/races/_shared.ts 的
--     buildProofPath 亦對應 DB CHECK：≤500 字、無 `..`、無反斜線、不以 `/` 開頭）。
--   · 下面原有的「兩欄只准一齊清成 NULL」檢查、`if` 分支（未換圖靜默還原）、
--     event_id／user_id 不可變、payment_status 還原、status 白名單、service_role 早退，
--     全部一字不改。
--
-- 【唔受影響嘅對象（已核對）】
--   · 管理員：public.is_admin() 為 true → 唔入非管理員分支（後台可照改路徑／清空）。
--   · service_role（Vercel Cron GET /api/cron/purge-proofs）：函式開頭早退，
--     寫 proof_purged_at 照舊成功。
--   · 會員重傳（c313a7c 之後的 POST /api/races/[id]/registrations/proof）：
--     新路徑由 buildProofPath(user.id, eventId, ext) 產生 → 前綴吻合、無 `..` → 放行；
--     同時兩欄送 null → 兩個檢查都過。
--   · 會員改其他欄位（member_note／巴士／住宿…）：唔碰 payment_proof_path → 走 `if` 分支，
--     完全唔會撞到本檢查。
--   · 舊資料：檢查對象係 `new.payment_proof_path`（路由今次寫入的新路徑），
--     唔係 `old.payment_proof_path`。即使某列仍是改版前的舊格式路徑
--     （`races/{eventId}/{uid}/…`），會員經路由重傳時 new 已是新格式 → 唔受影響；
--     會員若原封不動保留舊路徑（未換圖）亦走 `if` 分支 → 唔受影響。
--   · run_submissions / hyrox_results / event_registrations：會員冇 UPDATE 權，今次唔改。
--
-- 【風險】
--   1. 只係 create or replace function，唔會鎖表（唔改欄位、唔重建觸發器）。
--   2. 若日後改動 buildProofPath 的目錄格式（例如改成 `{uid}/proofs/{eventId}/…`），
--      必須同步改本函式這段前綴，否則會員重傳會一律 P0001（fail-closed，唔會誤放行）。
--   3. 既有資料唔會被改：本檔唔執行任何 UPDATE。
--   4. 重跑安全：一次過 replace 同一支函式 ＋ 同一個自檢；無任何 DDL 副作用。
--   5. `position('..' in …)` 會誤殺純路徑字串「..」（例如檔名 `a..b.jpg`）；
--      buildProofPath 產生的檔名只有 `<timestamp>.<ext>`，唔會有 `..`，所以安全。
--
-- 【回滾】
--   把 migration-20261219b-guard-retention-cols.sql §2 的 `create or replace function`
--   整段重貼一次即可（還原成「有保留期兩欄護欄、冇路徑白名單」的 20261219b 版）。
--   ⚠️ 回滾等於重新打開「路徑設 NULL／亂填」缺口；正常情況唔應回滾。
-- =============================================================


-- =============================================================
-- §1 前置檢查（fail-fast；與 §2／§3 同一交易，失敗即全部回滾）
-- =============================================================
begin;

do $$
declare
  v_def text;
begin
  if to_regclass('public.race_registrations') is null then
    raise exception '找不到 public.race_registrations（請先執行 supabase/migration-20261129-races.sql）';
  end if;

  if not exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.race_registrations'::regclass
       and t.tgname = 'race_registrations_guard'
       and not t.tgisinternal
  ) then
    raise exception '找不到觸發器 race_registrations_guard（請先執行 supabase/migration-20261129-races.sql）';
  end if;

  -- 必須先有 20261219b：守衛要有保留期兩欄護欄，否則本檔會蓋走它。
  v_def := pg_get_functiondef('public.race_registrations_guard()'::regprocedure);
  if strpos(v_def, '保留期欄位只可以由系統或管理員更新。') = 0 then
    raise exception 'race_registrations_guard 未含保留期兩欄護欄（請先執行 supabase/migration-20261219b-guard-retention-cols.sql）';
  end if;
end $$;


-- =============================================================
-- §2 守衛函式：逐字沿用 migration-20261219b-guard-retention-cols.sql §2
--     ＋ `else`（換圖）開頭加「新路徑必在本人／本場目錄」白名單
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
      -- 2026-12-19c：換圖時新路徑必須落在「本人／本場」目錄（白名單前綴）。
      -- 擋住「path 設 NULL → 舊圖變永久孤兒」同「亂填別人目錄 → cron 以
      -- service_role 誤刪別人物件」（見檔頭）。new.user_id／new.event_id 已由
      -- 上面的不可變檢查保證等於 old，所以在此直接用 new.*。
      if new.payment_proof_path is null
         or strpos(new.payment_proof_path, new.user_id::text || '/races/' || new.event_id::text || '/') <> 1
         or position('..' in new.payment_proof_path) > 0
      then
        raise exception '付款證明路徑不合法。' using errcode = 'P0001';
      end if;

      -- 換咗圖（＝會員重傳）：只准兩欄一齊清成 NULL，
      -- 否則保留期時鐘可以由會員自己撥快／撥慢（見 20261219b 檔頭 P3-2）。
      if new.payment_reviewed_at is not null or new.proof_purged_at is not null then
        raise exception '保留期欄位只可以由系統或管理員更新。' using errcode = 'P0001';
      end if;
    end if;
  end if;

  return new;
end $$;


-- =============================================================
-- §3 交易內自檢：函式 body 必須含預期全部標記（唔中即整段回滾）
-- =============================================================
do $$
declare
  v_def text;
begin
  v_def := pg_get_functiondef('public.race_registrations_guard()'::regprocedure);

  if strpos(v_def, '付款證明路徑不合法。') = 0
     or strpos(v_def, 'strpos(new.payment_proof_path') = 0
     or strpos(v_def, '保留期欄位只可以由系統或管理員更新。') = 0
     or strpos(v_def, 'new.payment_reviewed_at := old.payment_reviewed_at;') = 0
     or strpos(v_def, 'new.proof_purged_at := old.proof_purged_at;') = 0
     or strpos(v_def, 'service_role') = 0
     or strpos(v_def, 'new.payment_status := old.payment_status;') = 0
  then
    raise exception '自檢失敗：race_registrations_guard 未包含預期的路徑白名單／保留期護欄／service_role 放行／payment_status 還原';
  end if;

  raise notice 'OK：race_registrations_guard 已含保留期兩欄護欄＋換圖路徑白名單＋ service_role 放行';
end $$;

commit;

notify pgrst, 'reload schema';


-- =============================================================
-- §4 執行後驗證（唯讀，可貼進 SQL Editor 逐條跑）
-- =============================================================
--
-- -- V1. 新文案＋白名單判斷在函式內（預期兩欄皆 true）
-- select strpos(d, '付款證明路徑不合法。') > 0 as has_path_guard,
--        strpos(d, 'strpos(new.payment_proof_path') > 0 as has_path_prefix_check
--   from (select pg_get_functiondef('public.race_registrations_guard()'::regprocedure) as d) s;
--
-- -- V2. 20261219b 的兩欄護欄沒被覆蓋（預期三欄皆 true）
-- select strpos(d, '保留期欄位只可以由系統或管理員更新。') > 0 as has_retention_raise,
--        strpos(d, 'new.payment_reviewed_at := old.payment_reviewed_at;') > 0 as restores_reviewed_at,
--        strpos(d, 'service_role') > 0 as has_service_role
--   from (select pg_get_functiondef('public.race_registrations_guard()'::regprocedure) as d) s;
--
-- -- V3. 兩個觸發器仍在且啟用（預期兩列、tgenabled = O）
-- select tgname, tgenabled from pg_trigger
--  where tgrelid = 'public.race_registrations'::regclass and not tgisinternal
--  order by tgname;
--
-- -- V4. 會員身分實測模板（同一交易內切角色，最後回滾）。
-- --     ⚠️ 生產 public.race_registrations 目前 0 列、亦唔在生產 DB 造測試報名，
-- --        故本實測「未執行」，只留模板（QA 已用函式定義＋路由代碼核對相容性）。
-- --     <USER_UUID>／<EVENT_UUID> 換成測試帳號；該列 status 需為 submitted／cancelled，
-- --     否則 RLS with check 會先擋。
-- begin;
--   set local role authenticated;
--   set local request.jwt.claims = '{"sub":"<USER_UUID>","role":"authenticated"}';
--
--   -- ① 路徑設 NULL ＋ 兩欄送 null（預期 P0001「付款證明路徑不合法。」）
--   update public.race_registrations
--      set payment_proof_path = null,
--          payment_reviewed_at = null,
--          proof_purged_at = null
--    where user_id = '<USER_UUID>';
--
--   -- ② 路徑亂填（別人的 uid 前綴）＋ 兩欄送 null（預期 P0001「付款證明路徑不合法。」）
--   update public.race_registrations
--      set payment_proof_path = '<OTHER_USER_UUID>/races/<EVENT_UUID>/123.jpg',
--          payment_reviewed_at = null,
--          proof_purged_at = null
--    where user_id = '<USER_UUID>';
--
--   -- ③ 正確前綴 ＋ 兩欄送 null（預期成功；＝ c313a7c 重傳路由寫入的形狀）
--   update public.race_registrations
--      set payment_proof_path = '<USER_UUID>/races/<EVENT_UUID>/123.jpg',
--          payment_reviewed_at = null,
--          proof_purged_at = null
--    where user_id = '<USER_UUID>';
--
--   -- ④ 未換圖偷寫保留期（預期 UPDATE 成功但值不變；= 20261219b 行為，確認沒被改動）
--   update public.race_registrations
--      set payment_reviewed_at = '2099-01-01T00:00:00Z'
--    where user_id = '<USER_UUID>';
-- rollback;
--
-- -- ⑤ 管理員仍可改（同一交易內切 admin，預期成功；路徑不受白名單約束）
-- begin;
--   set local role authenticated;
--   set local request.jwt.claims = '{"sub":"<ADMIN_UUID>","role":"authenticated"}';
--   update public.race_registrations
--      set payment_proof_path = null, payment_reviewed_at = now()
--    where user_id = '<USER_UUID>';
-- rollback;
-- =============================================================
