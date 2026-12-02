-- ============================================================
-- 20261202 活動 ↔ 班表：同一份名單
--
-- 站主要求（2026-12-02）：
--   「後台要統一管理，名單要共用同一份」「走活動也要走班表」
--
-- 現況問題：
--   · 活動報名 → public.event_registrations（付費狀態在這裡）
--   · 班表報名 → public.training_checkins（pending → 審核通過才給分）
--   兩張表互不相通：同一個人可以報兩次、教練點名看不到活動報名的人、
--   班表容量 40 不會因活動報名而扣減 → 可能超收。
--
-- 做法（不刪任何資料、不改既有欄位語意）：
--   ① training_sessions 加 event_id（一堂課可歸屬一個活動）
--   ② 建 event_roster：把兩邊的報名攤平成同一份名單（含來源）
--   ③ 建 event_roster_summary：每個 (活動, 會員) 一列，看得出他從哪邊來
--   ④ 把已存在的同日同時段「活動＋班次」自動連結（只補 event_id 為 null 的）
--
-- 這支只做「讀」的整合；寫入端（活動報名自動佔班表名額）在程式層做，
-- 因為需要沿用既有 API 的權限與稽核。
-- ============================================================

-- ① 班次 ↔ 活動
alter table public.training_sessions
  add column if not exists event_id uuid references public.events(id) on delete set null;

create index if not exists training_sessions_event_idx
  on public.training_sessions (event_id);

comment on column public.training_sessions.event_id is
  '此班次屬於哪個活動（同一活動可有活動報名與班表報名兩個入口，名單在 event_roster 合併）';

-- ④ 自動連結：同日期 + 同開始時間（澳門時間）的 HYROX 活動
update public.training_sessions s
set event_id = e.id
from public.events e
where s.event_id is null
  and e.series = 'hyrox'
  and e.event_date = s.session_date
  and e.start_time = to_char(s.starts_at at time zone 'Asia/Macau', 'HH24:MI');

-- ② 合併名單（原始列，含來源）
create or replace view public.event_roster
with (security_invoker = true) as
select
  s.event_id,
  c.user_id,
  'session'::text              as source,
  c.status,
  c.created_at
from public.training_checkins c
join public.training_sessions s on s.id = c.session_id
where s.event_id is not null
union all
select
  r.event_id,
  r.user_id,
  'event'::text                as source,
  r.status,
  r.created_at
from public.event_registrations r;

comment on view public.event_roster is
  '活動名單原始列：union 活動報名與班表報名，source 指出入口（20261202）';

-- ③ 每人一列（後台列表用）
create or replace view public.event_roster_summary
with (security_invoker = true) as
select
  event_id,
  user_id,
  bool_or(source = 'event')                             as via_event,
  bool_or(source = 'session')                           as via_session,
  bool_or(source = 'event' and status = 'registered')    as event_registered,
  bool_or(source = 'event' and status = 'cancelled')     as event_cancelled,
  bool_or(source = 'session' and status = 'pending')     as session_pending,
  bool_or(source = 'session' and status = 'approved')    as session_approved,
  min(created_at)                                        as first_at,
  max(created_at)                                        as last_at
from public.event_roster
group by event_id, user_id;

comment on view public.event_roster_summary is
  '活動名單彙總：每個 (活動, 會員) 一列，標示來源與兩邊狀態（20261202）';

revoke all on public.event_roster from anon, authenticated;
revoke all on public.event_roster_summary from anon, authenticated;
grant select on public.event_roster to authenticated;
grant select on public.event_roster_summary to authenticated;

notify pgrst, 'reload schema';

-- ------------------------------------------------------------
-- 驗證
-- ① 班次已連結到活動（12/16 應回 1 列）
--    select s.id, s.session_date, s.starts_at, e.title, e.event_date, e.start_time
--      from public.training_sessions s join public.events e on e.id = s.event_id
--     where s.session_date = '2026-12-16';
--
-- ② 名單可讀（貼前可能是 0 列，代表兩邊都還沒有人報名）
--    select * from public.event_roster_summary limit 10;
--
-- ③ 不會影響現有報名（筆數應不變）
--    select count(*) from public.event_registrations;
--    select count(*) from public.training_checkins;
-- ------------------------------------------------------------
