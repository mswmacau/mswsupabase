-- =============================================================
-- migration-20261218-leaderboard-view-fix.sql
-- 修復：排行榜頁「月度里程榜」一片空白，只剩累積總榜
--
-- 狀態：**定稿（2026-12-18）**——由 docs/preview-20261218/proposed-migration-fix-monthly-leaderboard.sql
--       草稿定稿搬入（T1）。**緊急、先跑**：站主 2026-12-18 批准後由站主在
--       Supabase SQL Editor 執行（本檔只重建 public.monthly_leaderboard 這張 view；
--       不建立／不修改任何資料表、不改任何資料列、不改任何 RLS／GRANT 其他對象）。
--       方案出處：docs/plan-20261218-leaderboard-hyrox-ui.md §1（T1）。
--       部署次序見 supabase/README-執行順序.md 第九節。
--
-- 【問題（站主原文）】
--   「排行榜中，里程榜出現問題，看不到當月的排行，只看到累積總榜」。
--
-- 【根因（靜態對照已確認；與主理人實測一致）】
--   現行 public.monthly_leaderboard 建在 public.monthly_running_stats 之上：
--     supabase/migration-20261211-leaderboard-runs.sql:55-68
--       from public.monthly_running_stats s …
--   但 public.monthly_running_stats 在 2026-11-23 已被加上「本人或管理員」條件：
--     supabase/migration-security-monthly-stats.sql:79-89
--       where status = 'approved'
--         and (user_id = auth.uid() or public.is_admin())
--   匿名訪客（anon）的 auth.uid() 為 null、public.is_admin() 為 false
--   （schema.sql:71-82：is_admin() = exists(profiles where id = auth.uid() and role='admin')），
--   所以 monthly_running_stats 對匿名回 0 列 → 建在它上面的 monthly_leaderboard
--   也回 0 列 → 前台「月度里程榜」整區空白。
--   累積總榜 public_leaderboard 直接讀 public.profiles（不經 stats），因此照常顯示。
--   （已登入的一般會員只會看到自己那一列；管理員看得到全部——所以只有公開前台壞。）
--
--   主理人實測證據：anon REST
--     GET /rest/v1/monthly_leaderboard?select=period_month&limit=1
--     → Content-Range: */0
--
--   時間線（誰把洞打開的）：
--     2026-11-23  migration-security-monthly-stats.sql：monthly_leaderboard 改為
--                 「直接聚合 run_submissions」，當下是好的（不再依賴 stats）。
--     2026-12-11  migration-20261211-leaderboard-runs.sql：為了補 public_leaderboard.runs，
--                 順手把 monthly_leaderboard 又寫回 `from monthly_running_stats`，
--                 於是 11-23 的修補被退回 → 匿名 0 列。
--
--   我另外核對過，確認沒有第二個原因：前台 src/lib/queries.ts:1568-1601 以
--   .from("monthly_leaderboard").eq("period_month", month) 查詢，month 預設
--   currentMonth()（leaderboard/page.tsx:26），另有 prevMonth 與近 6 個月選單；
--   錯誤時 fallback 也是查同一個 view；而 view 本身全表 0 列（不分月份），
--   所以問題確定在 view 層，不是月份參數或前端篩選。
--
-- 【修的內容（只此一項）】
--   把 public.monthly_leaderboard 改成「直接由 public.run_submissions 聚合」：
--     定義 ＝ 2026-11-23 版（migration-security-monthly-stats.sql:55-69）
--           ＋ 2026-12-11 版的測試帳號過濾（coalesce(p.is_test,false)=false）
--           ＋ 欄位順序／名稱／型別與現行 view 完全相同（前台 select 清單不必改）。
--
-- 【刻意不動】
--   · public.monthly_running_stats：定義、`user_id = auth.uid() or public.is_admin()`
--     條件、anon 被 revoke 的權限，全部原封不動
--     （動它等於重新打開 2026-11-23 修的「authenticated 可讀全體 user_id」外洩）。
--   · public.public_leaderboard：不動（目前正常）。
--   · public.site_stats、public.profiles、public.run_submissions、任何 RLS、任何資料列。
--   · public_code 定義不變：substr(md5(user_id::text), 1, 8)，不暴露 user_id。
--
-- 【前置條件（假設已跑過）】
--   schema.sql、schema-r6.sql、migration-profile-test-flag.sql、
--   migration-leaderboard-no-id.sql、migration-security-monthly-stats.sql、
--   migration-20261211-leaderboard-runs.sql。
--   本檔只在 B0 驗證 profiles.is_test 與兩張底表存在；其餘不重做。
--
-- 【為什麼用 drop + create，而不是 create or replace view】
--   create or replace view 的好處是保留既有 grant 與相依物件，但硬性要求
--   「欄位名、型別、順序」與線上現行定義逐欄一致；本檔是靜態草稿，無法登入 DB
--   確認線上定義沒被任何未入庫的操作改過（例如 runs 曾否是 integer）。
--   drop + create 對現行欄位形狀不敏感，而且：
--     · 整段在單一交易內：中途任何一步失敗 → 整段回滾，舊 view 原樣保留；
--     · 交易內其他連線看不到中間狀態（drop 會取得 AccessExclusiveLock）；
--     · drop 刻意「不加 cascade」：若真有未預期的相依物件，這裡直接報錯回滾，
--       不會靜默砍掉別人的 view／函式；
--     · 重建後同一交易內補回 comment、grant、owner。
--   若站主偏好 create or replace：把 B1＋B2 的 drop/create 換成單一句
--   `create or replace view`（欄位清單與 2026-11-23 版逐字相同，理論上必過），
--   其餘照舊；風險是欄位形狀若與預期不符會直接報錯（一樣會回滾，不會壞資料）。
--
-- 【欄位對照：2026-11-23 版 vs 2026-12-11 版 → 本檔】
--   # | 2026-11-23（直接聚合 run_submissions）   | 2026-12-11（建在 stats 上） | 本檔
--   --+------------------------------------------+----------------------------+----
--   1 | public_code  text                        | public_code  text          | 同
--   2 | period_month text（'YYYY-MM'）            | period_month text          | 同
--   3 | total_km     numeric（sum(km)）           | total_km     numeric       | 同
--   4 | runs         bigint（count(*)）           | runs         bigint        | 同
--   5 | display_name text                        | display_name text          | 同
--   6 | avatar_url   text                        | avatar_url   text          | 同
--   7 | points       integer                     | points       integer       | 同
--   型別依據：run_submissions.km numeric(8,2)（schema.sql）、period_month text、
--   profiles.points integer（schema.sql:52）、display_name/avatar_url text。
--   差異只在 WHERE：本檔＝ status='approved' ＋ role='member'
--   ＋ coalesce(is_test,false)=false（與 2026-12-11 的 public_leaderboard 同口徑）。
--
-- 【可重跑（idempotent）】是：drop view if exists → create view → comment → grant
--   → 自檢 → commit。重跑任意次結果相同。
--
-- 【風險】
--   1. drop view 需 AccessExclusiveLock：若當時有長查詢在讀這個 view，本語句會排隊
--      等待（正常 < 1 秒）。建議低流量時段執行。
--   2. 若 monthly_leaderboard 上有未預期相依物件，drop 會報錯並整段回滾 →
--      先跑 §A 的 A3 確認回傳 0 列。
--   3. 修好後，畫面上「當月」仍可能是空的——如果當月真的還沒有任何 approved 的
--      會員提交。這是資料事實，不是 bug：用 §C 的 C2 查各月列數，
--      並在排行榜頁切換到有資料的月份（/leaderboard?m=YYYY-MM）。
--   4. 前台有 60 秒 unstable_cache（queries.ts:1599），修好後最多等 60 秒
--      才看到新資料；必要時重新整理一次即可，不需重新部署。
--
-- 【回滾】
--   1. 執行前先跑 §A 的 A2，把現行定義（pg_get_viewdef）複製保存。
--   2. 需回滾時：在單一交易內
--        drop view public.monthly_leaderboard;
--      再貼回 A2 抄下的舊定義，補回 comment 與
--        grant select on public.monthly_leaderboard to anon, authenticated;
--      然後 commit;（舊定義就是「匿名 0 列」的壞狀態，正常情況不應回滾。）
-- =============================================================


-- =============================================================
-- §A 執行前檢查（唯讀。先單獨跑這幾條，確認環境再跑 §B）
-- =============================================================
--
-- -- A1. is_test 欄位存在？（預期 1 列）
-- select column_name, data_type, is_nullable, column_default
--   from information_schema.columns
--  where table_schema = 'public'
--    and table_name   = 'profiles'
--    and column_name  = 'is_test';
--
-- -- A2. 記下現行定義（複製結果保存，當作回滾依據）
-- select pg_get_viewdef('public.monthly_leaderboard'::regclass, true) as current_def;
--
-- -- A3. monthly_leaderboard 是否有相依物件？（預期 0 列；有列就先別跑 §B）
-- select distinct c.relname as dependent_view
--   from pg_depend d
--   join pg_rewrite dep on dep.oid = d.objid
--   join pg_class   c   on c.oid   = dep.ev_class
--   join pg_rewrite ref on ref.oid = d.refobjid
--  where d.classid   = 'pg_rewrite'::regclass
--    and ref.ev_class = 'public.monthly_leaderboard'::regclass
--    and c.oid       <> 'public.monthly_leaderboard'::regclass;
--
-- -- A4.（選配）確認 monthly_running_stats 目前確實帶了 auth 條件（佐證根因）
-- select pg_get_viewdef('public.monthly_running_stats'::regclass, true);


-- =============================================================
-- §B 修復本體（單一交易；請整段貼上執行）
-- =============================================================
begin;

-- ------------------------------------------------------------
-- B0. 前置檢查（只讀 catalog；不符就中止，整段回滾）
-- ------------------------------------------------------------
do $pre$
begin
  if not exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name   = 'profiles'
       and column_name  = 'is_test'
  ) then
    raise exception '前置不足：public.profiles.is_test 不存在。請先執行 supabase/migration-profile-test-flag.sql（或 migration-schema-reconcile.sql），再跑本檔。';
  end if;

  if to_regclass('public.run_submissions') is null
     or to_regclass('public.profiles') is null then
    raise exception '前置不足：public.run_submissions 或 public.profiles 不存在，環境不符，已中止。';
  end if;
end
$pre$;

-- ------------------------------------------------------------
-- B1. 移除舊 monthly_leaderboard（刻意不用 cascade：有相依就報錯回滾）
-- ------------------------------------------------------------
drop view if exists public.monthly_leaderboard;

-- ------------------------------------------------------------
-- B2. 重建：直接由 run_submissions 聚合（不再依賴 monthly_running_stats）
--     · 欄位順序／名稱／型別＝現行 view 完全不變，前台 select 清單不必改
--     · 只輸出 public_code（md5 前 8 碼），不暴露 user_id
--     · 條件與 public_leaderboard 同口徑：role='member' 且 is_test 為 false
-- ------------------------------------------------------------
create view public.monthly_leaderboard
with (security_invoker = false) as
select
  substr(md5(s.user_id::text), 1, 8) as public_code,
  s.period_month,
  sum(s.km)                          as total_km,
  count(*)                           as runs,
  p.display_name,
  p.avatar_url,
  p.points
from public.run_submissions s
join public.profiles p on p.id = s.user_id
where s.status = 'approved'
  and p.role = 'member'
  and coalesce(p.is_test, false) = false
group by s.user_id, s.period_month, p.display_name, p.avatar_url, p.points;

-- 擁有者與其他公開 view 一致（security_invoker=false 以擁有者權限讀底表）
alter view public.monthly_leaderboard owner to postgres;

comment on view public.monthly_leaderboard is
  '對外月度里程榜：只含 role=member 且 is_test=false 的 approved 提交。'
  'public_code = substr(md5(run_submissions.user_id::text),1,8)，與 public_leaderboard 同一算法，'
  '刻意不暴露 user_id。2026-12-18 起改為直接聚合 run_submissions，不依賴 monthly_running_stats'
  '（後者有「本人或管理員」條件，會讓匿名讀到 0 列）。';

grant select on public.monthly_leaderboard to anon, authenticated;

-- ------------------------------------------------------------
-- B3. 交易內自檢：view 的列數／總里程必須等於來源聚合；不符就整段回滾
-- ------------------------------------------------------------
do $check$
declare
  v_rows     bigint;
  v_km       numeric;
  v_src_rows bigint;
  v_src_km   numeric;
begin
  select count(*), coalesce(sum(total_km), 0)
    into v_rows, v_km
    from public.monthly_leaderboard;

  select count(*), coalesce(sum(km), 0)
    into v_src_rows, v_src_km
    from (
      select s.user_id, s.period_month, sum(s.km) as km
        from public.run_submissions s
        join public.profiles p on p.id = s.user_id
       where s.status = 'approved'
         and p.role = 'member'
         and coalesce(p.is_test, false) = false
       group by s.user_id, s.period_month
    ) x;

  if v_rows <> v_src_rows or v_km <> v_src_km then
    raise exception '自檢失敗：monthly_leaderboard % 列／% km，來源聚合 % 列／% km，已回滾。',
      v_rows, v_km, v_src_rows, v_src_km;
  end if;

  raise notice 'B3 OK — monthly_leaderboard 目前 % 列、總里程 % km（與來源聚合一致）', v_rows, v_km;

  if v_rows = 0 then
    raise notice '注意：view 目前 0 列。若 run_submissions 真的沒有 approved 的會員提交，這是資料事實、不是修復失敗。';
  end if;

  raise notice 'monthly_running_stats 權限未被本檔改動：anon 可讀=%（應為 false）',
    has_table_privilege('anon', 'public.monthly_running_stats', 'SELECT');
end
$check$;

commit;

-- 讓 PostgREST 立刻重載 schema（view 重建，OID 已變）
notify pgrst, 'reload schema';


-- =============================================================
-- §C 執行後驗證（唯讀；逐條跑，貼結果給驗收）
-- =============================================================
--
-- -- C1. 欄位清單與順序（不得出現 user_id / id）
-- select ordinal_position, column_name, data_type
--   from information_schema.columns
--  where table_schema = 'public' and table_name = 'monthly_leaderboard'
--  order by ordinal_position;
-- -- 預期 7 列：1 public_code text / 2 period_month text / 3 total_km numeric /
-- --           4 runs bigint / 5 display_name text / 6 avatar_url text / 7 points integer
--
-- -- C2. 總列數與各月列數（修好後 total_rows 應 > 0）
-- select count(*) as total_rows from public.monthly_leaderboard;
-- select period_month, count(*) as members, round(sum(total_km), 2) as km
--   from public.monthly_leaderboard
--  group by period_month
--  order by period_month desc;
--
-- -- C3. 對照來源：approved 的會員提交（view 列數必須等於此查詢）
-- select count(*) as expect_rows
--   from (
--     select s.user_id, s.period_month
--       from public.run_submissions s
--       join public.profiles p on p.id = s.user_id
--      where s.status = 'approved'
--        and p.role = 'member'
--        and coalesce(p.is_test, false) = false
--      group by s.user_id, s.period_month
--   ) x;
--
-- -- C4. 抽樣某月前 3 名（把 'YYYY-MM' 換成有資料的月份，例如 '2026-11'）
-- select public_code, period_month, total_km, runs, display_name, points
--   from public.monthly_leaderboard
--  where period_month = 'YYYY-MM'
--  order by total_km desc, points desc
--  limit 3;
--
-- -- C5. 三個安全性斷言
-- --   ① view 不得暴露識別碼欄位：預期 0
-- select count(*) as leaked_identity_columns
--   from information_schema.columns
--  where table_schema = 'public' and table_name = 'monthly_leaderboard'
--    and column_name in ('id', 'user_id');
-- --   ② anon 仍不可直讀 monthly_running_stats（本次沒動它）：預期 false
-- select has_table_privilege('anon', 'public.monthly_running_stats', 'SELECT') as anon_can_read_stats;
-- --   ③ anon 可讀 monthly_leaderboard：預期 true
-- select has_table_privilege('anon', 'public.monthly_leaderboard', 'SELECT') as anon_can_read_leaderboard;
--
-- -- C6. 以匿名身分實測（同一交易內切角色，最後回滾）
-- begin;
--   set local role anon;
--   select count(*) from public.monthly_leaderboard;      -- 預期＝C2 total_rows（> 0）
--   select * from public.monthly_leaderboard limit 2;      -- 不得出現任何 UUID（只有 8 碼 public_code）
--   select count(*) from public.monthly_running_stats;    -- 預期：permission denied（42501）；這正是 C5② 的結果
-- rollback;
--
-- -- C7. 確認 monthly_running_stats 定義沒被本次改動（結果應仍含 auth.uid()／is_admin()）
-- select pg_get_viewdef('public.monthly_running_stats'::regclass, true);
--
-- -- C8. 匿名 REST（Supabase URL 與 anon key 一律用環境變數占位，勿寫真值）
-- --   curl -s -D - -o /dev/null \
-- --     "$SUPABASE_URL/rest/v1/monthly_leaderboard?select=period_month,total_km,runs,display_name&order=total_km.desc&limit=3" \
-- --     -H "apikey: $ANON_KEY" -H "Authorization: Bearer $ANON_KEY"
-- --   預期：HTTP 200，Content-Range 不再是 */0（例：0-2/9）。
-- --
-- -- C9. 前台（瀏覽器）：開 /leaderboard 看「月度里程榜」有列；
-- --     若當月無資料，開 /leaderboard?m=YYYY-MM（有資料的月份）確認正常。
-- --     注意前台有 60 秒快取（queries.ts:1599），最多等 60 秒。
-- =============================================================
