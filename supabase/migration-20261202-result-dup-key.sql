-- =============================================================
-- 重複提交守衛：判重鍵加入「賽事」維度（ISSUE-87）
-- 檔名：supabase/migration-20261202-result-dup-key.sql
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行
--
-- 背景：舊唯一鍵是 (user_id, division_code, race_date)，只看「人＋類別＋日期」。
--   結果：
--     · 同一天兩場不同賽事（上午 A 賽、下午 B 賽）→ 第二場被 409
--     · 同一場賽事的兩個項目（例如 Open 與 Pro）若日期相同 → 也被擋
--   但「同一場賽事、同一類別、同一天」的重複提交仍然要擋（防手滑雙擊）。
--
-- 新判重鍵：
--   user_id + division_code + race_date + coalesce(race_id::text, lower(btrim(race_name)))
--   · 有 race_id → 以 race_id 認賽事（最可靠；改名不影響）
--   · 沒有 race_id（舊資料／自由文字）→ 用賽事名稱正規化（trim + 小寫）
--
-- 為什麼用「表達式唯一索引」而不是 UNIQUE 約束：
--   Postgres 的 UNIQUE 約束不能含運算式／coalesce；唯一索引可以。
--
-- 幂等：drop constraint if exists → create unique index if not exists；可重複執行。
-- 不改任何既有列；舊鍵比新鍵嚴格，所以既有資料不可能違反新索引。
--
-- -------------------------------------------------------------
-- 【貼之前】
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--    where conrelid='public.hyrox_results'::regclass
--      and conname='hyrox_results_user_division_date_key';   -- 應存在
--
--   -- 確認沒有「新鍵」的重複（期望 0 列；有就代表已經有同日同賽事同類別的資料）
--   select user_id, division_code, race_date,
--          coalesce(race_id::text, lower(btrim(race_name))) as race_key, count(*)
--     from public.hyrox_results
--    group by 1,2,3,4 having count(*) > 1;
--
-- 【貼之後】
--   select conname from pg_constraint
--    where conrelid='public.hyrox_results'::regclass
--      and conname='hyrox_results_user_division_date_key';   -- 期望 0 列
--
--   select indexname, indexdef from pg_indexes
--    where tablename='hyrox_results'
--      and indexname='hyrox_results_user_division_date_race_key';  -- 1 列，且含 coalesce
-- -------------------------------------------------------------

do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public'
       and table_name = 'hyrox_results'
       and column_name = 'race_id'
  ) then
    raise exception '找不到 hyrox_results.race_id，請先執行 supabase/migration-20261129-races.sql';
  end if;
end $$;

-- 舊鍵：先移除（它同時是「同名索引」，drop 會一併移除底下索引）
alter table public.hyrox_results
  drop constraint if exists hyrox_results_user_division_date_key;

-- 新鍵：人 + 類別 + 日期 + 賽事
create unique index if not exists hyrox_results_user_division_date_race_key
  on public.hyrox_results (
    user_id,
    division_code,
    race_date,
    coalesce(race_id::text, lower(btrim(race_name)))
  );

notify pgrst, 'reload schema';


-- =============================================================
-- 回滾（本檔不執行）
-- -- drop index if exists public.hyrox_results_user_division_date_race_key;
-- -- alter table public.hyrox_results
-- --   add constraint hyrox_results_user_division_date_key
-- --   unique (user_id, division_code, race_date);
-- =============================================================
