-- =============================================================
-- migration-20261218-leaderboard-copy.sql
-- 排行榜頁文案：site_pages.leaderboard.page_title
--   「排行榜」→「每月累積跑步排行榜」
--
-- 狀態：定稿（2026-12-18，T3）；由站主在 Supabase SQL Editor 執行。
-- 方案出處：docs/plan-20261218-leaderboard-hyrox-ui.md §2.3(d)。
--
-- 【為什麼一定要跑 SQL】
--   公開頁的文案實際讀 public.app_settings.site_pages（src/lib/content.ts 的
--   DEFAULT_PAGES 只是 fallback；DB 值只要是非空字串就原樣採用）。
--   所以只改前端預設值（T7，由方硯改 src/lib/content.ts:492）不會令線上字樣改變。
--   反過來：只跑本 SQL、未部署前端 → 舊前端繼續顯示舊字樣，不會壞。
--
-- 【守衛（與 migration-20261202-password-min-8.sql 同一套路）】
--   只在 leaderboard.page_title 仍是原始值「排行榜」時才改成新字；
--   站主自己在後台改過就尊重他的版本（raise notice、不覆寫）。
--   site_pages 鍵不存在 → 略過（raise notice）。
--
-- 【不動】
--   · 不改 site_pages 其他鍵、不改其他 app_settings 鍵、不改任何資料表結構／RLS。
--   · 不改 src/lib/content.ts（T7 由方硯負責）、不改後台表單欄位
--     （SitePageLeaderboard 仍只有 page_title／empty_month）。
--
-- 【可重跑】是：第二次執行時值已是新字（不等於舊值）→ 只 raise notice「非原值，未覆寫」。
-- 【回滾】把後台「內容管理 → 排行榜 → 頁面標題」改回「排行榜」即可（或反向 UPDATE）。
--
-- 【前置】migration-site-content.sql（已 seed site_pages；線上已存在）。
-- =============================================================

-- ------------------------------------------------------------
-- 1. 守衛式更新：只改仍是原始文案的情況
-- ------------------------------------------------------------
do $$
declare
  v_pages jsonb;
  v_old   text := '排行榜';
  v_new   text := '每月累積跑步排行榜';
begin
  select value into v_pages
    from public.app_settings
   where key = 'site_pages';

  if v_pages is null then
    raise notice 'site_pages 不存在，略過。';
    return;
  end if;

  if (v_pages #>> '{leaderboard,page_title}') = v_old then
    update public.app_settings
       set value = jsonb_set(v_pages, '{leaderboard,page_title}', to_jsonb(v_new), false),
           updated_at = now()
     where key = 'site_pages';
    raise notice 'leaderboard.page_title 已更新為：%', v_new;
  else
    raise notice 'leaderboard.page_title 目前是「%」，非原值，未覆寫。',
      coalesce(v_pages #>> '{leaderboard,page_title}', '(空)');
  end if;
end $$;

-- 讓 PostgREST 重載 schema cache（app_settings 值本身即時生效；此為保險）
notify pgrst, 'reload schema';


-- =============================================================
-- 2. 執行後驗證（唯讀；逐條跑，把結果貼給驗收）
-- =============================================================
--
-- -- V1. 目標鍵的值（預期：每月累積跑步排行榜）
-- select value #>> '{leaderboard,page_title}' as page_title
--   from public.app_settings
--  where key = 'site_pages';
--
-- -- V2. 同一個鍵的其他欄位未被動到（預期：empty_month 仍是原句）
-- select value #> '{leaderboard}' as leaderboard
--   from public.app_settings
--  where key = 'site_pages';
--   → 預期：{"page_title": "每月累積跑步排行榜", "empty_month": "本月尚無已確認紀錄，成為第一位上榜者。"}
--
-- -- V3. 其他 site_pages 鍵仍在（預期：about.about / coaches / hyrox 等全部照舊、列數不變）
-- select jsonb_object_keys(value) as page_key
--   from public.app_settings
--  where key = 'site_pages'
--  order by 1;
--
-- -- V4. 可重跑：把上面 do 區塊再貼一次
--   → 預期：只出現 NOTICE「leaderboard.page_title 目前是「每月累積跑步排行榜」，非原值，未覆寫。」，無 ERROR、值不變。
--
-- -- V5. 線上（部署前端 T5 後）：開 https://www.mswmacau.com/leaderboard
--   → 分頁標題＝「每月累積跑步排行榜」；hero 第 1 行「每月累積」、第 2 行「跑步」（紅字螢光底線）＋「排行榜」。
--   → 後台「內容管理 → 排行榜 → 頁面標題」欄位值＝「每月累積跑步排行榜」（9 字，未超 40 上限）。
-- =============================================================
