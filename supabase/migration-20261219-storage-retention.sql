-- =============================================================
-- migration-20261219-storage-retention.sql
-- 證明截圖保留期（7 天）自動清理：標記欄位 + race 審核時間 + 放行守衛
--
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上（一次跑完）
-- 幂等：add column if not exists / create or replace / drop … if exists
-- 依賴（缺一即停）：
--   schema.sql（run_submissions）
--   migration-hyrox-results.sql（hyrox_results）
--   migration-event-registrations.sql + migration-paid-events-1.sql（event_registrations）
--   migration-races.sql（race_registrations + race_registrations_guard）
--
-- 本檔唔刪任何資料列、唔改任何既有欄位值（除回填 race_registrations.payment_reviewed_at）。
-- 回滾段見檔尾。
-- =============================================================

-- §0 前置檢查（fail-fast）
do $$
begin
  if to_regclass('public.run_submissions') is null then
    raise exception '找不到 public.run_submissions（請先執行 schema.sql）';
  end if;
  if to_regclass('public.hyrox_results') is null then
    raise exception '找不到 public.hyrox_results（請先執行 migration-hyrox-results.sql）';
  end if;
  if to_regclass('public.event_registrations') is null then
    raise exception '找不到 public.event_registrations（請先執行 migration-event-registrations.sql）';
  end if;
  if to_regclass('public.race_registrations') is null then
    raise exception '找不到 public.race_registrations（請先執行 migration-races.sql）';
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'event_registrations'
       and column_name = 'payment_proof_path'
  ) then
    raise exception '缺少 event_registrations.payment_proof_path（請先執行 migration-paid-events-1.sql）';
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'hyrox_results'
       and column_name = 'reviewed_at'
  ) then
    raise exception '缺少 hyrox_results.reviewed_at（請先執行 migration-hyrox-results.sql）';
  end if;
end $$;


-- -------------------------------------------------------------
-- §1 欄位：清理標記（4 張表統一名稱 proof_purged_at）+ race 審核決定時間
--    · 路徑欄（image_path / split_image_path / payment_proof_path）保持不變：
--      作審計、避免撞 run_submissions(user_id, image_path) 唯一索引、
--      避免放寬 hyrox_results.image_path 的 NOT NULL 與格式 CHECK。
-- -------------------------------------------------------------
alter table public.run_submissions     add column if not exists proof_purged_at timestamptz;
alter table public.hyrox_results       add column if not exists proof_purged_at timestamptz;
alter table public.event_registrations add column if not exists proof_purged_at timestamptz;
alter table public.race_registrations  add column if not exists proof_purged_at timestamptz;
alter table public.race_registrations  add column if not exists payment_reviewed_at timestamptz;

comment on column public.run_submissions.proof_purged_at is
  '保留期清理：跑步截圖已由 Storage API 移除的時間。NULL＝未清除。image_path 保留作審計，不代表檔案仍在。';
comment on column public.hyrox_results.proof_purged_at is
  '保留期清理：完賽證明（image_path 與 split_image_path）已由 Storage API 移除的時間。NULL＝未清除。';
comment on column public.event_registrations.proof_purged_at is
  '保留期清理：HYROX 報名付款截圖已由 Storage API 移除的時間。NULL＝未清除。';
comment on column public.race_registrations.proof_purged_at is
  '保留期清理：賽事報名付款截圖已由 Storage API 移除的時間。NULL＝未清除。';
comment on column public.race_registrations.payment_reviewed_at is
  '管理員審核付款決定的時間（approved／rejected 時寫入；改回 pending／not_required 時清 NULL）。保留期由呢個時間起算。';


-- -------------------------------------------------------------
-- §2 race_registrations_guard：放行 service_role（Vercel Cron 寫 proof_purged_at）
--
--    原函式見 migration-races.sql:582-610，下面逐字沿用，只加開頭三行。
--    為什麼一定要加：原版對「非 admin」一律檢查 new.status in (submitted, cancelled)
--    否則 raise；service_role 冇 auth.uid() → is_admin() = false →
--    對 status 已是 confirmed / needs_info 嘅列做任何 UPDATE 都會被 raise。
--    會員（authenticated）行為完全不變。
-- -------------------------------------------------------------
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
  end if;

  return new;
end $$;


-- -------------------------------------------------------------
-- §3 回填 race_registrations.payment_reviewed_at（舊列用 updated_at 近似）
--
--    SQL Editor 係 postgres 身分（auth.uid() = null → is_admin() = false），
--    而舊列 status 多數已係 confirmed／needs_info → 會撞 §2 守衛的 raise。
--    所以先拆觸發器、回填、再掛返（同一段 SQL，一次交易，中途錯會全部回滾）。
--    亦先確認 touch_updated_at 觸發器在：冇它就唔知 updated_at 係唔係審核時間 →
--    唔回填（留 NULL＝永遠唔會自動清，寧願唔清都唔好提早清）。
-- -------------------------------------------------------------
drop trigger if exists race_registrations_guard on public.race_registrations;

do $$
declare
  v_has_touch boolean;
  v_n integer;
begin
  select exists (
    select 1 from pg_trigger t
     where t.tgrelid = 'public.race_registrations'::regclass
       and t.tgname = 'race_registrations_touch_updated_at'
       and not t.tgisinternal
  ) into v_has_touch;

  if not v_has_touch then
    raise notice '找唔到 race_registrations_touch_updated_at：唔回填 payment_reviewed_at（舊列留 NULL＝唔會自動清），新決定照常寫。';
  else
    update public.race_registrations
       set payment_reviewed_at = updated_at
     where payment_status in ('approved', 'rejected')
       and payment_reviewed_at is null;
    get diagnostics v_n = row_count;
    raise notice '已回填 race_registrations.payment_reviewed_at % 列（以 updated_at 近似審核時間）', v_n;
  end if;
end $$;

drop trigger if exists race_registrations_guard on public.race_registrations;
create trigger race_registrations_guard
  before update on public.race_registrations
  for each row execute function public.race_registrations_guard();


-- §4 讓 PostgREST 立刻認得新欄位
notify pgrst, 'reload schema';

-- =============================================================
-- 回滾段（需要時才跑；本檔平時唔執行；以下全部係註釋）
-- =============================================================
-- 先從 vercel.json 移除 crons 並部署（停用自動觸發），再跑以下 SQL：
-- alter table public.race_registrations  drop column if exists payment_reviewed_at;
-- alter table public.race_registrations  drop column if exists proof_purged_at;
-- alter table public.event_registrations drop column if exists proof_purged_at;
-- alter table public.hyrox_results       drop column if exists proof_purged_at;
-- alter table public.run_submissions     drop column if exists proof_purged_at;
-- race_registrations_guard 保留 service_role 放行版本（對會員零影響）。
-- 若要完全還原成 migration-races.sql:582-610 原文，記住還原後 service_role（cron）改 race_registrations 會再次被擋。
-- ⚠️ 回滾只還原「欄位／程式」，已經被刪除的 Storage 檔案無法還原。
