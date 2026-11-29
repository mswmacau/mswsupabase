-- =============================================================
-- 8 站分段（station_splits）＋ 站榜（hyrox_station_leaderboard）
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行（一次跑完）
--
-- ① 全部可重跑：add column if not exists／drop constraint if exists → add／
--    create or replace function／drop trigger if exists／create or replace view
--    → 第二次跑不會報錯，也不會改動既有資料（只會把 {} 正規化成 NULL 的規則再確認一次）。
--
-- ② 貼之前先確認沒有任何既有成績帶這個欄位（欄位是新的，答案必然是 0）：
--
--      select count(*) as rows_with_splits
--        from public.hyrox_results
--       where station_splits is not null;            -- 期望 0
--
--    若上面這句報 42703（column does not exist）＝ 本檔還沒跑過，屬於預期狀態。
--
-- ③ 貼完之後驗證（本檔 §7 有完整清單；這裡是最短版本）：
--
--      curl -s -o /dev/null -w '%{http_code}\n' \
--        "$NEXT_PUBLIC_SUPABASE_URL/rest/v1/hyrox_results?select=station_splits&limit=0" \
--        -H "apikey: $NEXT_PUBLIC_SUPABASE_ANON_KEY"          # 期望 200（不是 400）
--
--      curl -s -o /dev/null -w '%{http_code}\n' \
--        "$NEXT_PUBLIC_SUPABASE_URL/rest/v1/hyrox_station_leaderboard?select=station_code&limit=0" \
--        -H "apikey: $NEXT_PUBLIC_SUPABASE_ANON_KEY"          # 期望 200（不是 404）
--
-- 【設計取捨 1：為什麼 CHECK 不驗 key 白名單】
--   Postgres 不允許 CHECK 內含子查詢，8 個 key 的白名單＋數值範圍＋
--   「合計 < finish_seconds」（跨欄位）只能寫在 BEFORE 觸發器裡。
--   CHECK 只負責「必須是 JSON 物件」這一件不需要看別欄的事。
--
-- 【設計取捨 2：為什麼站榜疊在 hyrox_results_public 上，而不是直接查 hyrox_results】
--   工單要求 security_invoker = true（避免檢視繞過 RLS）。但 hyrox_results 的
--   RLS 只放行「本人 or 管理員」，invoker 模式下 anon 讀底表會被濾成 0 列 →
--   公開站榜永遠是空的。正確做法是疊在**已經授予 anon** 的 hyrox_results_public
--   （definer + security_barrier，且已含 approved／is_test=false／is_active 三個
--   過濾）之上：invoker 模式下 anon 只需 hyrox_results_public 的 SELECT 權限，
--   而那份權限本來就存在。副作用是「只納 approved」由底層檢視保證，不必重寫。
--   （若日後 hyrox_results_public 被改成 security_invoker=true，本站榜會跟著回空，
--    這是同一個原因，不是新 bug。）
--
-- 【資料表變更摘要】
--   新增欄位：hyrox_results.station_splits（jsonb，可空）
--   新增約束：hyrox_results_station_splits_object（只驗「是物件」）
--   新增函式：hyrox_results_station_splits_guard()（BEFORE INSERT OR UPDATE）
--   修改檢視：hyrox_results_public（尾端追加 station_splits 一欄，其餘不動）
--   新增檢視：hyrox_station_leaderboard（security_invoker = true）
--   既有資料：一列都不動；既有欄位：一個都不改
--
-- Owner：白客（backend-engineer）｜工單：docs/plan-20261129/工單-20261129-1200-8站分段.md
-- =============================================================


-- ------------------------------------------------------------
-- §1  hyrox_results.station_splits — 8 站分段秒數（選填）
--
--      形狀：{"skierg": 261, "sled_push": 178, …}（key 固定 8 個，值是整數秒）
--      為什麼是 jsonb 而不是 8 個欄位：站點順序與數量由 HYROX 官方定義，
--      日後若改版（例如加第 9 站），加欄位要動 API／表單／榜單三處；
--      jsonb + 觸發器白名單只需改函式內的一個陣列。
--      為什麼可空：全程選填——不填不影響提交與完賽榜，管理員可後補。
-- ------------------------------------------------------------
alter table public.hyrox_results
  add column if not exists station_splits jsonb;

comment on column public.hyrox_results.station_splits is
  '8 站分段秒數（選填）。key 只准 skierg/sled_push/sled_pull/burpee_broad_jump/rowing/farmers_carry/sandbag_lunge/wall_ball；值是 30–2400 的整數秒，8 站合計必須小於 finish_seconds（BEFORE 觸發器強制）。空物件會被正規化成 NULL';

-- 只驗「是 JSON 物件」；key 白名單與跨欄位加總在觸發器（見 §2）
alter table public.hyrox_results
  drop constraint if exists hyrox_results_station_splits_object;
alter table public.hyrox_results
  add constraint hyrox_results_station_splits_object
  check (station_splits is null or jsonb_typeof(station_splits) = 'object');


-- ------------------------------------------------------------
-- §2  hyrox_results_station_splits_guard() — 8 站白名單＋範圍＋合計
--
--      語意（與 API 的 400 驗證同口徑，這裡是最後一道防線——繞過 API
--      直接打 PostgREST 也擋得住）：
--        · key 必須在白名單內，否則 raise 並指出是哪個 key
--        · 值必須是 JSON number 的整數，30–2400 秒
--        · 8 站合計必須 < finish_seconds（跑步段時間不含在內，所以不能相等）
--        · {} 正規化成 NULL（前端「全部清空」會送空物件）
--      為什麼 raise 而不是 quietly null：靜默丟棄會讓會員以為填了、管理員看不到。
-- ------------------------------------------------------------
create or replace function public.hyrox_results_station_splits_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  -- 8 站固定順序（與表單、榜單同一份清單）
  v_allowed constant text[] := array[
    'skierg', 'sled_push', 'sled_pull', 'burpee_broad_jump',
    'rowing', 'farmers_carry', 'sandbag_lunge', 'wall_ball'
  ];
  v_key   text;
  v_value jsonb;
  v_secs  numeric;
  v_sum   numeric := 0;
begin
  if new.station_splits is null then
    return new;
  end if;

  -- 空物件 → NULL（「8 站全部留空」等於沒填，不要留一個 {} 讓榜單查詢多掃）
  if new.station_splits = '{}'::jsonb then
    new.station_splits := null;
    return new;
  end if;

  if jsonb_typeof(new.station_splits) <> 'object' then
    raise exception '項目時間格式錯誤：必須是物件。' using errcode = 'P0001';
  end if;

  for v_key, v_value in
    select kv.key, kv.value from jsonb_each(new.station_splits) as kv
  loop
    if not (v_key = any (v_allowed)) then
      raise exception '項目時間出現未知的站點「%」。', v_key using errcode = 'P0001';
    end if;

    if jsonb_typeof(v_value) <> 'number' then
      raise exception '站點「%」的時間必須是數字（秒）。', v_key using errcode = 'P0001';
    end if;

    v_secs := (v_value #>> '{}')::numeric;
    if v_secs <> trunc(v_secs) then
      raise exception '站點「%」的時間必須是整數秒。', v_key using errcode = 'P0001';
    end if;
    if v_secs < 30 or v_secs > 2400 then
      raise exception '站點「%」的時間必須介於 30–2400 秒。', v_key using errcode = 'P0001';
    end if;

    v_sum := v_sum + v_secs;
  end loop;

  if v_sum >= new.finish_seconds then
    raise exception '8 站合計（% 秒）必須小於完賽時間（% 秒）。',
      v_sum, new.finish_seconds using errcode = 'P0001';
  end if;

  return new;
end $$;

comment on function public.hyrox_results_station_splits_guard() is
  'hyrox_results.station_splits 的守衛：key 白名單（8 站）、整數 30–2400 秒、合計 < finish_seconds、{} → NULL';

drop trigger if exists hyrox_results_station_splits_guard on public.hyrox_results;
create trigger hyrox_results_station_splits_guard
  before insert or update on public.hyrox_results
  for each row execute function public.hyrox_results_station_splits_guard();

-- 觸發器函式照本專案紀律收回 EXECUTE（預設會給 PUBLIC；觸發器內部呼叫不受影響）
revoke all on function public.hyrox_results_station_splits_guard() from public, anon, authenticated;


-- ------------------------------------------------------------
-- §3  hyrox_results_public — 尾端追加 station_splits
--
--      create or replace view 只允許「在尾端追加欄位」，所以這一段的欄位
--      順序必須與 migration-hyrox-results.sql §3 完全一致，只多最後一欄。
--      station_splits 是「賽後公開的分段時間」，不含任何會員識別資訊，
--      放進公開檢視沒有隱私問題（站榜要讀它）。
--      若這句報錯，代表線上那份檢視的欄位順序已被別處改過——先跑
--      §7-① 看清楚現況，不要直接 drop view（會連帶影響完賽榜）。
-- ------------------------------------------------------------
create or replace view public.hyrox_results_public as
select
  r.id,
  d.code         as division_code,
  d.label        as division_label,
  d.team_size,
  r.race_name,
  r.race_date,
  r.finish_seconds,
  r.team_name,
  r.teammates,
  p.display_name,
  substr(md5(p.id::text), 1, 8) as public_code,
  r.station_splits
from public.hyrox_results r
join public.profiles p        on p.id = r.user_id
join public.hyrox_divisions d on d.code = r.division_code
where r.status = 'approved'
  and p.is_test = false
  and d.is_active = true;

comment on view public.hyrox_results_public is
  'HYROX 完賽排行榜公開榜：只出必要欄位，不含 user_id／電話／email／截圖路徑；只出 approved 且排除測試帳號（20261129 追加 station_splits）';

-- create or replace 會保留既有 grant 與 reloption；保險起見再下一次（可重跑）
do $$
begin
  begin
    execute 'alter view public.hyrox_results_public set (security_invoker = false, security_barrier = true)';
  exception when others then
    raise notice 'hyrox_results_public reloption 未變更（PG < 15？）：%', sqlerrm;
  end;
end $$;

revoke all on public.hyrox_results_public from anon, authenticated;
grant select on public.hyrox_results_public to anon, authenticated;


-- ------------------------------------------------------------
-- §4  hyrox_station_leaderboard — 站榜（jsonb_each 攤平）
--
--      · security_invoker = true：**不繞過 RLS**（工單硬要求）。
--        因此底層必須是已授予 anon 的 hyrox_results_public（理由見檔頭
--        設計取捨 2）；直接查 hyrox_results 會得到 0 列。
--      · 只納 approved：由 hyrox_results_public 的 where 保證。
--      · rank：dense_rank() 分區 (station_code, division_code)，同秒同名次。
--      · 防禦：只攤平 jsonb_typeof = 'number' 且字面形狀是 1–5 位純數字的
--        成員（歷史資料若被人工塞了字串或 1e9，這裡直接略過，不讓整支查詢
--        因為 ::int 轉型失敗而 500）。
--      · 站名／順序用 values 清單 join，不在 select 裡寫 8 段 CASE。
-- ------------------------------------------------------------
create or replace view public.hyrox_station_leaderboard
with (security_invoker = true)
as
select
  v.id                          as result_id,
  e.key                         as station_code,
  s.label                       as station_label,
  s.ord                         as station_order,
  v.division_code,
  v.division_label,
  v.race_name,
  v.race_date,
  (e.value #>> '{}')::int       as seconds,
  dense_rank() over (
    partition by e.key, v.division_code
    order by (e.value #>> '{}')::int
  )                             as rank,
  v.display_name,
  v.public_code
from public.hyrox_results_public v
cross join lateral jsonb_each(v.station_splits) as e
join (
  values
    ('skierg',            'SkiErg',             1),
    ('sled_push',         'Sled Push',          2),
    ('sled_pull',         'Sled Pull',          3),
    ('burpee_broad_jump', 'Burpee Broad Jumps', 4),
    ('rowing',            'Rowing',             5),
    ('farmers_carry',     'Farmers Carry',      6),
    ('sandbag_lunge',     'Sandbag Lunges',     7),
    ('wall_ball',         'Wall Balls',         8)
) as s(code, label, ord) on s.code = e.key
where v.station_splits is not null
  and jsonb_typeof(v.station_splits) = 'object'
  and jsonb_typeof(e.value) = 'number'
  and (e.value #>> '{}') ~ '^[0-9]{1,5}$';

comment on view public.hyrox_station_leaderboard is
  'HYROX 站榜：8 站分段攤平後的排名（dense_rank 分區 station_code + division_code）。security_invoker=true，權限沿用 hyrox_results_public（只含 approved、排除測試帳號與停用類別）';

revoke all on public.hyrox_station_leaderboard from anon, authenticated;
grant select on public.hyrox_station_leaderboard to anon, authenticated;


-- ------------------------------------------------------------
-- §5  讓 PostgREST 立刻看到新欄位／新檢視
--     （不跑這句，API 會繼續回 42703／PGRST205 直到 schema cache 自然過期）
-- ------------------------------------------------------------
notify pgrst, 'reload schema';


-- ------------------------------------------------------------
-- §6  回滾段（需要時才逐段解除註解執行；不對外開放就把功能關掉即可）
--
--   drop view if exists public.hyrox_station_leaderboard;
--   drop trigger if exists hyrox_results_station_splits_guard on public.hyrox_results;
--   drop function if exists public.hyrox_results_station_splits_guard();
--   alter table public.hyrox_results drop constraint if exists hyrox_results_station_splits_object;
--   -- 最後才移除欄位（會連同所有已填的分段時間一起消失，先備份再跑）
--   -- alter table public.hyrox_results drop column if exists station_splits;
--   notify pgrst, 'reload schema';
-- ------------------------------------------------------------


-- ------------------------------------------------------------
-- §7  貼完之後的驗證（可直接貼上跑；每句都有期望值）
-- ------------------------------------------------------------

-- ① 欄位存在、且目前沒有任何資料帶分段
--    select column_name, data_type, is_nullable
--      from information_schema.columns
--     where table_schema = 'public' and table_name = 'hyrox_results'
--       and column_name = 'station_splits';                     -- 期望 1 列 jsonb YES
--    select count(*) from public.hyrox_results where station_splits is not null;  -- 期望 0

-- ② 檢視的 security_invoker 必須是 true（若為 false 或空值，不要上線）
--    select relname, reloptions
--      from pg_class
--     where relname in ('hyrox_station_leaderboard', 'hyrox_results_public');
--      -- 期望 hyrox_station_leaderboard 的 reloptions 含 security_invoker=true

-- ③ 匿名讀得到（在 Dashboard 貼 ⇒ 以 postgres 身分，這句只證明 SQL 本身對；
--    真正的 anon 驗證用檔頭 ③ 的 curl）
--    set role anon;
--    select count(*) from public.hyrox_station_leaderboard;      -- 期望 0（尚無資料）而不是報錯
--    reset role;

-- ④ 守衛有掛上（8 個觸發器事件都在）
--    select tgname, tgenabled
--      from pg_trigger
--     where tgrelid = 'public.hyrox_results'::regclass and not tgisinternal;
--      -- 期望看到 hyrox_results_guard 與 hyrox_results_station_splits_guard

-- ⑤ 守衛真的會擋（用一段必然失敗的 update 驗；會報錯是正確結果）
--    update public.hyrox_results set station_splits = '{"nosuchkey": 100}'::jsonb
--     where id = (select id from public.hyrox_results limit 1);
--      -- 期望 ERROR: 項目時間出現未知的站點「nosuchkey」。
-- ------------------------------------------------------------
