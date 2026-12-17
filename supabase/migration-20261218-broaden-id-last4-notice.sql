-- =============================================================
-- migration-20261218-broaden-id-last4-notice.sql
--
-- 站主追加（2026-12-18）：「擴大提示對象至所有 2026-12-17 前註冊嘅會員。」
-- 背景：2026-12-17 20:37（commit b2074ca，停收身份證後四位版本）之後註冊嘅會員
--       從未見過 id_last4 欄位；之前只標記了真正有 id_last4 資料嘅 57 位。
-- 本檔：把「身份證後四位已停收並拆除」站內提示嘅對象，補標記至所有
--       created_at < 2026-12-17 20:37:00+08 註冊嘅會員（含測試帳號）。
-- 只寫 profiles.id_last4_purged_at（＝提示對象標記），唔改任何其他資料。
-- 可重跑：第二次執行 0 列更新。
-- 前置：supabase/migration-20261217-purge-id-last4.sql 已執行（兩欄已存在）。
-- =============================================================

begin;

comment on column public.profiles.id_last4_purged_at is
  '2026-12-17 身份證後四位拆除通知標記：非 null＝顯示提示的對象（符合未關閉及未填 Instagram 等條件時）。初時只標記真正有 id_last4 資料嘅會員；2026-12-18 起擴大至所有 2026-12-17 20:37 前註冊嘅會員。不含任何證件資料。';

do $$
declare
  v_cutoff        timestamptz := timestamptz '2026-12-17 20:37:00+08';
  v_before        bigint;
  v_marked_before bigint;
  v_newly         bigint;
begin
  select count(*) into v_before
    from public.profiles
   where created_at < v_cutoff;

  select count(*) into v_marked_before
    from public.profiles
   where created_at < v_cutoff
     and id_last4_purged_at is not null;

  update public.profiles
     set id_last4_purged_at = now()
   where created_at < v_cutoff
     and id_last4_purged_at is null;
  get diagnostics v_newly = row_count;

  raise notice '擴大提示對象：cutoff 前註冊 %、之前已標記 %、今次新標記 %',
    v_before, v_marked_before, v_newly;
end $$;

select
  count(*) filter (where created_at <  timestamptz '2026-12-17 20:37:00+08') as before_cutoff,
  count(*) filter (where created_at <  timestamptz '2026-12-17 20:37:00+08'
                     and id_last4_purged_at is not null)            as marked_before_cutoff,
  count(*) filter (where created_at <  timestamptz '2026-12-17 20:37:00+08'
                     and id_last4_purged_at is null)                as unmarked_before_cutoff,
  count(*) filter (where created_at >= timestamptz '2026-12-17 20:37:00+08'
                     and id_last4_purged_at is not null)            as marked_after_cutoff
from public.profiles;

commit;
