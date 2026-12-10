/**
 * GET /api/admin/training/registrations/members?q=
 *
 * 後台「手動補登」的會員搜尋（只有 id／姓名／電話／頭像，不含電郵）。
 *
 * 為什麼不重用 /api/admin/members：
 *   那一支屬於 members 模組，只有班表權限的管理員會 403；
 *   而且它回傳整份會員資料（含電郵、角色、積分），
 *   補登只需要「認人」，多給的欄位都是不必要的暴露。
 *
 * 授權：schedule 模組 write（補登是寫入動作）。
 * 搜尋：姓名（display_name / full_name）或電話片段，最多 12 筆，排除測試帳號。
 */

import { authorizeModule } from "@/lib/admin-guard";
import { jsonInternal, jsonOk } from "@/lib/api";

export const dynamic = "force-dynamic";

const MAX_ROWS = 12;

export async function GET(request: Request) {
  try {
    const auth = await authorizeModule("schedule", { write: true });
    if (!auth.ok) return auth.res;
    const { supabase } = auth;

    const raw = (new URL(request.url).searchParams.get("q") ?? "").trim();
    if (raw.length === 0) return jsonOk({ members: [] });

    /*
     * PostgREST 的 or() 語法用逗號分隔條件，使用者輸入若含 , ( ) 會被當成語法，
     * 輕則查詢失敗、重則條件被改寫。這裡只保留文字、數字、空白與 - _，
     * 其餘一律換成空白；換完為空就直接回空清單。
     */
    const safe = raw
      .slice(0, 40)
      .replace(/[^\p{L}\p{N}\s\-_]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();

    if (safe.length === 0) return jsonOk({ members: [] });

    const pattern = `%${safe}%`;

    const { data, error } = await supabase
      .from("profiles")
      .select("id, display_name, full_name, phone, avatar_url")
      .eq("role", "member")
      .eq("is_test", false)
      .or(
        [
          `display_name.ilike.${pattern}`,
          `full_name.ilike.${pattern}`,
          `phone.ilike.${pattern}`,
        ].join(",")
      )
      .order("display_name", { ascending: true })
      .limit(MAX_ROWS);

    if (error) {
      return jsonInternal("GET /api/admin/training/registrations/members", error);
    }

    const members = ((data ?? []) as {
      id: string;
      display_name: string | null;
      full_name: string | null;
      phone: string | null;
      avatar_url: string | null;
    }[]).map((m) => ({
      id: m.id,
      name: (m.full_name ?? "").trim() || (m.display_name ?? "").trim() || "（未具名會員）",
      phone: (m.phone ?? "").trim() || null,
      avatar_url: m.avatar_url,
    }));

    return jsonOk({ members });
  } catch (err) {
    return jsonInternal("GET /api/admin/training/registrations/members", err);
  }
}
