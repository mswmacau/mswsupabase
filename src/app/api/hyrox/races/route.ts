/**
 * GET /api/hyrox/races — 賽事下拉清單（公開，只回 active）
 *
 * 契約：docs/plan-20261127/HYROX資料模型與API方案.md §9.5.1
 *   200 { ok:true, races:[{ id, name, city, held_on, held_until, season }] }
 *   排序：held_on 新到舊 → name 升冪；上限 200。
 *
 * 【降級：表還沒建時回空陣列，不回 500】
 *   migration-20261129-races.sql 還沒貼時，PostgREST 會回 42P01／PGRST205。
 *   這支是「表單的加分資料」——拿不到就讓表單回退自由文字賽事名，
 *   不能因為下拉還沒上架就讓會員交不了成績（與 /api/hyrox/results 的降級紀律一致）。
 *
 * 【為什麼用 anon client】
 *   同一份資料給所有人看，不需要 cookie；也就不會讓呼叫端被迫動態渲染。
 *   anon 受 RLS 限制，只讀得到 status='active'（policy 在 migration §5）。
 *
 * Owner：白客（backend-engineer）
 */

import { anonClient } from "@/lib/supabase/anon";
import {
  jsonInternal,
  jsonMethodNotAllowed,
  jsonOk,
} from "@/lib/api";

/** 下拉上限（與 src/lib/queries.ts 的 getHyroxRaces 同值） */
const RACES_LIMIT = 200;

const COLUMNS = "id,name,city,held_on,held_until,season";

/** 表不存在（migration 未貼） */
function isSchemaMissing(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  const message =
    "message" in error ? String((error as { message?: unknown }).message ?? "") : "";
  if (code === "42P01" || code === "PGRST205") return true;
  return /could not find the table|does not exist|schema cache/i.test(message) &&
    /hyrox_races/i.test(message);
}

export async function POST() {
  return jsonMethodNotAllowed();
}
export const PUT = POST;
export const PATCH = POST;
export const DELETE = POST;

export async function GET() {
  try {
    const supabase = anonClient();
    // 未設定 Supabase：回空清單（表單自動回退自由文字），不回 400 擋住整頁
    if (!supabase) {
      return jsonOk({ races: [] });
    }

    const { data, error } = await supabase
      .from("hyrox_races")
      .select(COLUMNS)
      .eq("status", "active")
      .order("held_on", { ascending: false })
      .order("name", { ascending: true })
      .limit(RACES_LIMIT);

    if (error) {
      if (isSchemaMissing(error)) return jsonOk({ races: [] });
      return jsonInternal("GET /api/hyrox/races", error);
    }

    const races = ((data as unknown as Record<string, unknown>[]) ?? []).map((r) => ({
      id: String(r.id ?? ""),
      name: String(r.name ?? ""),
      city: typeof r.city === "string" && r.city ? r.city : null,
      held_on: String(r.held_on ?? ""),
      held_until: typeof r.held_until === "string" ? r.held_until : null,
      season: typeof r.season === "string" && r.season ? r.season : null,
    }));

    const res = jsonOk({ races });
    // 60 秒 CDN 快取：賽事主檔一天改不到幾次，沒必要每次打 DB
    res.headers.set("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
    return res;
  } catch (err) {
    return jsonInternal("GET /api/hyrox/races", err);
  }
}
