-- =============================================================
-- MSW 街健館 — 戶外 HYROX 自由化報名表單與多方案定價系統
-- 檔名：supabase/migration-20261208-hyrox-form-builder.sql
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上 → Run
-- 可重跑：全部使用 add column if not exists / drop constraint if exists / create or replace
-- =============================================================

-- 1) events.registration_config：每場活動獨立的報名流程文案、收費方案、自訂問卷設定
alter table public.events
  add column if not exists registration_config jsonb;

comment on column public.events.registration_config is
  '戶外 HYROX 報名流程與表單設定（jsonb）：含各步驟文案、免責聲明、多方案收費選項（單選）、Google Form 風格自訂題目清單。null = 沿用系統預設三步與預設三題。';

alter table public.events
  drop constraint if exists events_registration_config_object;
alter table public.events
  add constraint events_registration_config_object
  check (registration_config is null or jsonb_typeof(registration_config) = 'object');

-- 2) event_registrations：所選收費方案快照 + 自訂問卷回答（含題目標題快照）
alter table public.event_registrations
  add column if not exists selected_tier_id    text,
  add column if not exists selected_tier_label text,
  add column if not exists custom_answers      jsonb;

comment on column public.event_registrations.selected_tier_id is
  '會員所選收費方案 ID（對應 events.registration_config.pricing_options[].id）；單一價格場次為 null。';
comment on column public.event_registrations.selected_tier_label is
  '會員所選收費方案名稱快照（例如「聖誕全套組（MOP 80）」），避免日後後台改名或刪方案導致歷史紀錄遺失。';
comment on column public.event_registrations.custom_answers is
  '自訂表單所有題目回答（jsonb），格式：{"<field_id>": {"label": "題目名稱快照", "type": "radio|checkbox|...", "value": "回答或陣列"}}。';

alter table public.event_registrations
  drop constraint if exists event_registrations_custom_fields_check;
alter table public.event_registrations
  add constraint event_registrations_custom_fields_check
  check (
    (selected_tier_id is null or char_length(selected_tier_id) <= 80)
    and (selected_tier_label is null or char_length(selected_tier_label) <= 200)
    and (custom_answers is null or jsonb_typeof(custom_answers) = 'object')
  );

-- 3) 升級 before-insert trigger：優先依據該筆報名的實際應付金額 payment_amount_cents 決定付款狀態
--    原因：多方案場次中，不同方案可能有不同價格（例如免費 0 元 vs 付費 50/60/80 元），
--    不能只看 events.fee_cents。
create or replace function public.trg_event_registration_payment_default()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event_fee integer;
  v_effective_fee integer;
begin
  -- 呼叫端已明確指定非預設值時尊重不覆蓋
  if new.payment_status is not null and new.payment_status <> 'not_required' then
    return new;
  end if;

  if new.payment_amount_cents is not null then
    v_effective_fee := new.payment_amount_cents;
  else
    select coalesce(ev.fee_cents, 0) into v_event_fee
      from public.events ev
     where ev.id = new.event_id;
    v_effective_fee := coalesce(v_event_fee, 0);
  end if;

  if v_effective_fee > 0 then
    new.payment_status := 'pending_review';
  else
    new.payment_status := 'not_required';
  end if;

  return new;
end;
$$;

revoke all on function public.trg_event_registration_payment_default()
  from public, anon, authenticated;

-- 4) 立即通知 PostgREST 重新載入 schema cache
notify pgrst, 'reload schema';

-- =============================================================
-- 驗證 SQL（執行後可單獨跑以確認）
-- select column_name, data_type from information_schema.columns
--  where table_schema = 'public'
--    and ((table_name = 'events' and column_name = 'registration_config')
--      or (table_name = 'event_registrations'
--          and column_name in ('selected_tier_id', 'selected_tier_label', 'custom_answers')));
-- 期望回傳 4 列。
-- =============================================================
