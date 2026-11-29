-- =============================================================
-- 輪播位置（placement）：首頁／HYROX 頁共用同一張 home_slides
-- 檔名：supabase/migration-20261129-slides-placement.sql
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行（一次跑完）
-- 設計依據：docs/plan-20261127/HYROX資料模型與API方案.md §11
--
-- 幂等：add column if not exists／drop constraint if exists → add／
--       drop index if exists → create／drop trigger if exists → create
--       本檔可重複執行；第二次跑不會報錯，也不會改動既有資料
--       （既有 30 張全部變成 placement='home'，與現況行為一致）。
--
-- -------------------------------------------------------------
-- 【貼之前先檢查】
--
--   select to_regclass('public.home_slides');                  -- 期望 home_slides（不是 null）
--   select count(*) from public.home_slides;                   -- 目前張數
--   select column_name from information_schema.columns
--    where table_schema='public' and table_name='home_slides'
--      and column_name='placement';                            -- 期望 0 列（還沒跑過）
-- -------------------------------------------------------------
--
-- 【貼完之後驗證】
--
--   -- ① 欄位與約束（placement 應為 text / NO，預設 'home'）
--   select column_name, data_type, is_nullable, column_default
--     from information_schema.columns
--    where table_schema='public' and table_name='home_slides'
--      and column_name='placement';
--
--   -- ② 既有列全部是 home（若原本有 N 張，這裡應回 N）
--   select placement, count(*) from public.home_slides group by placement;
--
--   -- ③ 索引與觸發器
--   select indexname from pg_indexes where tablename='home_slides';
--   select tgname from pg_trigger
--    where tgrelid='public.home_slides'::regclass and not tgisinternal;
--
--   -- ④ 上傳一支 hyrox 前綴的路徑不再被 CHECK 擋（用管理員 JWT 測）
--   curl -s -o /dev/null -w '%{http_code}\n' -X POST \
--        "$NEXT_PUBLIC_SUPABASE_URL/rest/v1/home_slides" \
--        -H "apikey: $NEXT_PUBLIC_SUPABASE_ANON_KEY" \
--        -H "authorization: Bearer $ADMIN_JWT" \
--        -H "content-type: application/json" \
--        -d '{"path":"hyrox/1-a.jpg","alt":"測試","placement":"hyrox"}'
--        → 期望 201（不是 400/23514）
--   -- 測完記得刪掉：delete from public.home_slides where path='hyrox/1-a.jpg';
--
--   -- ⑤ 每個位置各自 30 張上限（對同一位置連插 31 筆應在第 31 筆報錯）
--   --     （不要對正式資料做；在測試庫或用 transaction 包起來測）
-- -------------------------------------------------------------
--
-- 【設計取捨 1：為什麼加欄，不建 hyrox_slides】
--   同一種內容（圖＋替代文字＋連結＋排序＋排程＋上限），差別只在「出現在哪一頁」。
--   另建表要複製 5 條約束、1 支上限 trigger、2 條 RLS、1 支 API，換不到好處。
--
-- 【設計取捨 2：path 前綴放寬成 home/% 或 hyrox/%】
--   舊約束寫死 home/%，HYROX 的圖存不進去。放寬後兩頁各自用自己的資料夾，
--   但**不要求**前綴與 placement 一致（站主可能直接把首頁的圖重用，不必重傳）。
--   真正的分頁依據是 placement 欄，不是資料夾。
--
-- 【設計取捨 3：上限改成「每個位置 30 張」】
--   舊 trigger 是整表 30。首頁 10–20 ＋ HYROX 10–20 會直接撞上限，
--   等於功能上線即碰壁。改成按 placement 分開計。
--   ⚠️ 執行順序必須是「先 drop 舊 trigger → 換函式 → 建新 trigger」：
--      新函式引用 transition table 的 new_rows，舊 trigger 沒有 transition table，
--      反過來做的話，在換完函式、還沒換 trigger 的空檔 insert 會直接報錯。
-- =============================================================


-- ------------------------------------------------------------
-- §0  前置檢查
-- ------------------------------------------------------------
do $$
begin
  if to_regclass('public.home_slides') is null then
    raise exception '找不到 public.home_slides，請先執行 supabase/migration-home-slides.sql';
  end if;
end $$;


-- ------------------------------------------------------------
-- §1  placement 欄（既有列一律 home）
-- ------------------------------------------------------------
alter table public.home_slides
  add column if not exists placement text not null default 'home';

alter table public.home_slides drop constraint if exists home_slides_placement_enum;
alter table public.home_slides add constraint home_slides_placement_enum
  check (placement in ('home','hyrox'));

comment on column public.home_slides.placement is
  '輪播出現的位置：home＝首頁、hyrox＝/hyrox 頁。前台各自只讀自己那一種；後台用同一個頁面切換管理';


-- ------------------------------------------------------------
-- §2  path 前綴放寬：home/% 或 hyrox/%
--     （舊約束 home_slides_path_fmt 只准 home/%，不移除的話 HYROX 圖存不進去）
-- ------------------------------------------------------------
alter table public.home_slides drop constraint if exists home_slides_path_fmt;
alter table public.home_slides add constraint home_slides_path_fmt check (
  length(path) between 1 and 300
  and (path like 'home/%' or path like 'hyrox/%')
  and position('..' in path) = 0
  and position(chr(92) in path) = 0           -- chr(92) = 反斜線
);

-- path_mobile_path（2026-11-28 的手機版欄）沿用同一套前綴放寬。
-- 該欄在 migration-20261128-mobile-variants.sql 刻意沒有 CHECK，這裡只在
-- 「欄位存在」時補一條同口徑護欄，避免手機版存到別的資料夾。
do $$
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema='public' and table_name='home_slides'
       and column_name='path_mobile_path'
  ) then
    execute $sql$
      alter table public.home_slides drop constraint if exists home_slides_mobile_path_fmt;
      alter table public.home_slides add constraint home_slides_mobile_path_fmt check (
        path_mobile_path is null or (
          length(path_mobile_path) between 1 and 300
          and (path_mobile_path like 'home/%' or path_mobile_path like 'hyrox/%')
          and position('..' in path_mobile_path) = 0
          and position(chr(92) in path_mobile_path) = 0
        )
      );
    $sql$;
  else
    raise notice '略過 path_mobile_path 護欄：欄位不存在（migration-20261128 未執行）';
  end if;
end $$;


-- ------------------------------------------------------------
-- §3  索引：查詢口徑改成「位置 → 啟用 → 排序」
-- ------------------------------------------------------------
drop index if exists home_slides_active_sort_idx;
create index if not exists home_slides_placement_active_sort_idx
  on public.home_slides (placement, is_active, sort_order);


-- ------------------------------------------------------------
-- §4  上限：每個 placement 30 張
--     ⚠️ 先 drop trigger（見檔頭設計取捨 3 的順序說明）
-- ------------------------------------------------------------
drop trigger if exists home_slides_cap on public.home_slides;

create or replace function public.home_slides_enforce_cap()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- transition table（REFERENCES NEW TABLE AS new_rows）：
  -- 語句級 trigger 才看得到「這一句新增的列」的 placement；
  -- 用 BEFORE ROW 的 count(*) 會看到語句開始前的快照，bulk insert 時上限形同虛設。
  if exists (
    select 1
      from new_rows n
     where (select count(*) from public.home_slides s
             where s.placement = n.placement) > 30
  ) then
    raise exception '同一個位置的輪播最多 30 張，請先刪除不需要的圖片。'
      using errcode = '23514';
  end if;
  return null;
end;
$$;

comment on function public.home_slides_enforce_cap() is
  '每個 placement 最多 30 張（AFTER INSERT 語句級 + transition table）。errcode 23514，避免 P0001 被 API 誤判成 404。';

create trigger home_slides_cap
  after insert on public.home_slides
  referencing new table as new_rows
  for each statement
  execute function public.home_slides_enforce_cap();


-- ------------------------------------------------------------
-- §5  RLS 不動（home_slides_select_active／home_slides_admin_all 兩條照舊）
--     注意：RLS 分不出「呼叫者是哪一頁」，所以「HYROX 圖不出現在首頁」
--     唯一防線是查詢層的 .eq('placement', …)。查詢層已改成必填參數。
-- ------------------------------------------------------------


-- ------------------------------------------------------------
-- §6  讓 PostgREST 立刻認得新欄位（沒有這行，select placement 會繼續回 42703）
-- ------------------------------------------------------------
notify pgrst, 'reload schema';


-- =============================================================
-- §7  回滾段（本檔不執行）
--
-- -- drop trigger if exists home_slides_cap on public.home_slides;
-- -- create or replace function public.home_slides_enforce_cap()
-- --   returns trigger language plpgsql security definer set search_path=public as $f$
-- --   begin
-- --     if (select count(*) from public.home_slides) > 30 then
-- --       raise exception '首頁輪播最多 30 張，請先刪除不需要的圖片。' using errcode='23514';
-- --     end if;
-- --     return null;
-- --   end $f$;
-- -- create trigger home_slides_cap after insert on public.home_slides
-- --   for each statement execute function public.home_slides_enforce_cap();
-- -- drop index if exists home_slides_placement_active_sort_idx;
-- -- create index if not exists home_slides_active_sort_idx on public.home_slides (is_active, sort_order);
-- -- alter table public.home_slides drop constraint if exists home_slides_path_fmt;
-- -- alter table public.home_slides add constraint home_slides_path_fmt check (
-- --   length(path) between 1 and 300 and path like 'home/%'
-- --   and position('..' in path) = 0 and position(chr(92) in path) = 0);
-- -- alter table public.home_slides drop constraint if exists home_slides_placement_enum;
-- -- alter table public.home_slides drop column if exists placement;
-- -- notify pgrst, 'reload schema';
-- =============================================================
