-- ============================================================
-- 20261202 數據分析：活動名單 ＋ HYROX 完賽明細
--
-- 站主常設要求（2026-12-02）：「所有數據都要接入數據分析」。
-- 這支補兩個目前完全看不到的區塊：
--   ① 活動名單（活動報名＋班表報名合併後的人數、來源、付款率）
--   ② HYROX 完賽明細（提交→核准漏斗、類別分佈、資料完整度）
--
-- 兩支都是唯讀 RPC，沿用既有分析 RPC 的三道規矩：
--   require_module('analytics') → is_admin() → 回 jsonb
-- 不改任何既有表／函式。
-- ============================================================

-- ------------------------------------------------------------
-- ① 活動名單分析
--    每人一列的 event_roster_summary 是來源；付款看 event_registrations
-- ------------------------------------------------------------
create or replace function public.analytics_event_roster(p_limit int default 20)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_limit int;
begin
  perform public.require_module('analytics', false);
  if not public.is_admin() then
    raise exception '只有管理員可以查看分析數據';
  end if;

  v_limit := greatest(1, least(coalesce(p_limit, 20), 100));

  return coalesce((
    select jsonb_agg(x order by x->>'event_date' desc nulls last)
    from (
      select jsonb_build_object(
        'event_id',        e.id,
        'title',           e.title,
        'event_date',      e.event_date,
        'fee_cents',       e.fee_cents,
        'total',           count(s.user_id),
        'via_event',       count(*) filter (where s.via_event),
        'via_session',     count(*) filter (where s.via_session),
        'both',            count(*) filter (where s.via_event and s.via_session),
        -- payment_status 的實際允許值（migration-paid-events-1.sql:234）：
        --   not_required / pending_review / confirmed / rejected
        'paid',            count(*) filter (where r.payment_status = 'confirmed'),
        'pending_payment', count(*) filter (where r.payment_status = 'pending_review'),
        'payment_rejected', count(*) filter (where r.payment_status = 'rejected'),
        'waived',          count(*) filter (where r.payment_status = 'not_required'),
        'no_payment',      count(*) filter (where s.user_id is not null and r.user_id is null),
        'session_approved', count(*) filter (where s.session_approved)
      ) as x
      from public.events e
      left join public.event_roster_summary s
        on s.event_id = e.id
      left join public.event_registrations r
        on r.event_id = e.id and r.user_id = s.user_id
      where e.status not in ('archived', 'draft')
      group by e.id, e.title, e.event_date, e.fee_cents
      order by e.event_date desc nulls last
      limit v_limit
    ) t
  ), '[]'::jsonb);
end;
$$;

comment on function public.analytics_event_roster(int) is
  '活動名單分析：每場活動的報名人數、來源（活動／班表）、付款分佈、簽到核准數（20261202）';

-- ------------------------------------------------------------
-- ② HYROX 完賽明細
--    totals：提交→核准漏斗與資料完整度
--    by_division：各類別提交／核准數
--    by_month：按月提交／核准
-- ------------------------------------------------------------
create or replace function public.analytics_hyrox_detail(p_months int default 12)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_months int;
  v_from   date;
  v_out    jsonb;
begin
  perform public.require_module('analytics', false);
  if not public.is_admin() then
    raise exception '只有管理員可以查看分析數據';
  end if;

  v_months := greatest(1, least(coalesce(p_months, 12), 36));
  v_from   := (current_date - make_interval(months => v_months))::date;

  with scope as (
    select id, status, division_code, race_date,
           athlete_name, station_splits, extra_metrics
      from public.hyrox_results
     where race_date >= v_from
  )
  select jsonb_build_object(
    'months', v_months,
    'totals', (
      select jsonb_build_object(
        'submitted',          count(*),
        'approved',           count(*) filter (where status = 'approved'),
        'pending',            count(*) filter (where status = 'pending'),
        'rejected',           count(*) filter (where status = 'rejected'),
        -- 只算「已處理」的比率，pending 不進分母，避免永遠看起來很低
        'approval_rate',      case
                                when count(*) filter (where status <> 'pending') = 0 then null
                                else round(
                                  count(*) filter (where status = 'approved')::numeric
                                  / count(*) filter (where status <> 'pending')::numeric, 3)
                              end,
        'with_athlete_name',  count(*) filter (where athlete_name is not null),
        'with_splits',        count(*) filter (where station_splits is not null),
        'with_extra_metrics', count(*) filter (where extra_metrics is not null)
      )
      from scope
    ),
    'by_division', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'code',  c.division_code,
               'label', coalesce(d.label, c.division_code),
               'count', c.n,
               'approved', c.a
             ) order by c.n desc), '[]'::jsonb)
      from (
        select division_code,
               count(*) as n,
               count(*) filter (where status = 'approved') as a
          from scope
         group by division_code
      ) c
      left join public.hyrox_divisions d on d.code = c.division_code
    ),
    'by_month', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'month',     m.month,
               'submitted', m.n,
               'approved',  m.a
             ) order by m.month), '[]'::jsonb)
      from (
        select to_char(date_trunc('month', race_date), 'YYYY-MM') as month,
               count(*) as n,
               count(*) filter (where status = 'approved') as a
          from scope
         group by 1
      ) m
    )
  )
  into v_out;

  return v_out;
end;
$$;

comment on function public.analytics_hyrox_detail(int) is
  'HYROX 完賽明細：提交／核准漏斗、類別分佈、按月趨勢、資料完整度（20261202）';

-- ------------------------------------------------------------
-- 權限：與其他 analytics_* 一致——匿名不可執行，登入者可（內部仍檢查 admin）
-- ------------------------------------------------------------
revoke all on function public.analytics_event_roster(int) from public, anon;
revoke all on function public.analytics_hyrox_detail(int) from public, anon;
grant execute on function public.analytics_event_roster(int) to authenticated;
grant execute on function public.analytics_hyrox_detail(int) to authenticated;

notify pgrst, 'reload schema';

-- ------------------------------------------------------------
-- 驗證（貼完可逐條跑）
-- ① 活動名單（12/16 應看得到 total / via_event / paid）
--    select jsonb_pretty(public.analytics_event_roster(5));
-- ② HYROX 明細
--    select jsonb_pretty(public.analytics_hyrox_detail(12));
-- ③ 非管理員不可執行（在 SQL Editor 以 anon 身分無法模擬，改由 API 驗）
-- ------------------------------------------------------------
