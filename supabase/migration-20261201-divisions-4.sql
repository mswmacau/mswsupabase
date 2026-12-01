-- =============================================================
-- 補齊 4 個比賽類別：男雙 Pro／女雙 Pro／男接力／女接力
-- 檔名：supabase/migration-20261201-divisions-4.sql
-- 執行位置：Supabase Dashboard → SQL Editor → 整段貼上執行
--
-- 背景：站主的 12 類裡有 4 類不存在（hyrox_divisions 只有 8 列）。
--       原本以為是後台少按了什麼，實際上是「這張表沒有管理 API」——
--       類別只能靠 migration 新增，後台看不到入口。
--
-- 【這支只做一件事：加 4 列類別】
--   · 不動任何既有成績（hyrox_results 一列都不碰）
--   · 不動既有 8 個類別（code／label／sort_order／is_active 全部原樣）
--   · 不動任何 API／檢視／RLS
--
-- 幂等：insert ... on conflict (code) do nothing
--   · 重跑不會報錯、不會重複
--   · 若某個 code 已存在（例如站主先手動加過），**不會覆寫**它現在的
--     label／sort_order／is_active —— 已經有人調整過的資料不該被遷移檔蓋回去
--
-- -------------------------------------------------------------
-- 【貼之前】
--   select code, label, sort_order from public.hyrox_divisions order by sort_order;
--   → 期望 8 列，且不含 men_double_pro / women_double_pro / men_relay / women_relay
--
--   select count(*) from public.hyrox_divisions;                 -- 期望 8
-- -------------------------------------------------------------
--
-- 【貼之後】
--   select code, label, team_size, sort_order, is_active
--     from public.hyrox_divisions order by sort_order;
--   → 期望 **12 列**，新增的 4 列插在：
--       men_double_pro   55（男子雙人 50 之後）
--       women_double_pro 65（女子雙人 60 之後）
--       men_relay        85（混合四人 80 之後）
--       women_relay      95
--
--   select count(*) from public.hyrox_divisions;                 -- 期望 12
--   select count(*) from public.hyrox_results where division_code like '%pro' and division_code like '%double%';
--   → 貼之前是 0；貼之後仍是 0（本檔不產生任何成績）
--
--   -- 前台/後台能不能選到（貼完 60 秒快取內生效；要立刻看可重啟或等一會）
--   curl -s "$SUPABASE_URL/rest/v1/hyrox_divisions?select=code,label&is_active=eq.true&order=sort_order" \
--        -H "apikey: $ANON_KEY" | head -c 400
-- -------------------------------------------------------------

-- ------------------------------------------------------------
-- 插入 4 個類別
--   team_size：2 = 雙人（要用 team_name + 1 位隊友）
--              4 = 接力（要用 team_name + 3 位隊友）
--   sort_order 沿用既有「10 的間隔、同組相鄰」的規則，插在中間不動其他人
-- ------------------------------------------------------------
insert into public.hyrox_divisions (code, label, team_size, sort_order, is_active) values
  ('men_double_pro',   '男子雙人 Pro', 2, 55, true),
  ('women_double_pro', '女子雙人 Pro', 2, 65, true),
  ('men_relay',        '男子接力',     4, 85, true),
  ('women_relay',      '女子接力',     4, 95, true)
on conflict (code) do nothing;

-- 讓 PostgREST 立刻看到新列（實務上 insert 不需要，但本專案踩過 schema cache 的坑，
-- 統一在檔尾 notify 一次，成本為零）
notify pgrst, 'reload schema';


-- =============================================================
-- 回滾（本檔不執行；先確認沒有任何成績引用這 4 個 code 再刪）
--
--   select division_code, count(*) from public.hyrox_results
--    where division_code in ('men_double_pro','women_double_pro','men_relay','women_relay')
--    group by division_code;        -- 期望 0 筆；不是 0 就不要刪
--
-- -- delete from public.hyrox_divisions
-- --  where code in ('men_double_pro','women_double_pro','men_relay','women_relay');
-- -- notify pgrst, 'reload schema';
-- =============================================================
