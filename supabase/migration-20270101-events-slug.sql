-- =============================================================
-- migration-20270101-events-slug.sql  【草稿／未執行】
-- events.slug：對外可讀短網址代稱（/races/<slug>、/hyrox/<slug>）
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上
-- 幂等：add column if not exists／drop … if exists／create … if not exists
-- 依賴：supabase/schema-r6.sql（public.events）
-- 唔改任何既有資料列：slug 一律 NULL，由後台逐場填（見方案 §2.6）
-- 零新表、零 RLS／policy 改動（加欄自動繼承 events 既有 policy）
-- 回滾：見檔尾註解
-- =============================================================

-- §0 前置檢查（fail-fast）
do $$
begin
  if to_regclass('public.events') is null then
    raise exception '找不到 public.events：請先執行 supabase/schema-r6.sql';
  end if;
end $$;

-- §1 欄位（可空：NULL＝前台照舊用 uuid）
alter table public.events add column if not exists slug text;

comment on column public.events.slug is
  '對外短網址代稱（小寫英數＋單一連字號，2–60 字；全站唯一，race 與 hyrox 共用 namespace）；NULL＝前台照舊用 uuid';

-- §2 格式護欄
--   · 只准 [a-z0-9-]，首尾唔可以係 -，唔可以連續 --
--   · 唔准保留字（/hyrox/register 等靜態路由；對齊 src/proxy.ts 的 HYROX_STATIC_SEGMENTS）
--   · 唔准 uuid 形狀（避免同「用 id 查」撞語意）
alter table public.events drop constraint if exists events_slug_fmt;
alter table public.events add constraint events_slug_fmt check (
  slug is null or (
    length(slug) between 2 and 60
    and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    and slug <> all (array['register', 'prep', 'new', 'edit', 'admin', 'api', 'results', 'submit'])
    and slug !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  )
);

-- §3 唯一（NULL 可以多個，所以用 partial unique index）
create unique index if not exists events_slug_key
  on public.events (slug)
  where slug is not null;

-- §4（刻意唔做）自動 backfill
--   slug 係站主意願（hk-2027 定 aia-hyrox-hong-kong；中文名要人決定），migration 唔代佢決定。
--   要一句示範（逐場執行，唔好一次過跑）：
--     update public.events set slug = 'hk-2027' where id = '<uuid>' and slug is null;
--   跑之前先查有冇人用咗：
--     select id, title, slug from public.events order by event_date;

-- §5 通知 PostgREST 重載 schema（唔做就要等，前台會一直 42703）
notify pgrst, 'reload schema';

-- =============================================================
-- 回滾（只寫註解，唔執行；次序：先拆索引，再拆約束，最後拆欄）
-- =============================================================
-- drop index if exists public.events_slug_key;
-- alter table public.events drop constraint if exists events_slug_fmt;
-- alter table public.events drop column if exists slug;
-- notify pgrst, 'reload schema';
-- =============================================================
