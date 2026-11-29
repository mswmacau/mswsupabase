/**
 * src/lib/home-slides.ts — 首頁圖片輪播的資料讀取（前台公開 + 後台全量）
 *
 * 資料表：supabase/migration-home-slides.sql 的 public.home_slides。
 * 型別刻意寫在本檔，不動 src/lib/types.ts（該檔由其他人維護）。
 *
 * 兩個 getter 的分工：
 *   · getActiveSlides()：前台用。anonClient + unstable_cache（60 秒、tag `home-slides`）。
 *     匿名客戶端不含 cookie，才不會把首頁變成動態渲染；篩選「啟用中＋在排程期間內」
 *     的條件寫在 RLS 政策裡（見 migration §4），資料庫就是唯一事實來源，
 *     這裡不再用 JS 過濾時間（避免時區與快取造成前後端不一致）。
 *   · getAllSlides()：後台用。不快取、用帶 cookie 的 server client，
 *     這樣 RLS 的 home_slides_admin_all 政策才會讓管理員看到停用中／已排程下架的列。
 *
 * 【為什麼 getActiveSlides 內層再包 cache()】
 * 與 src/lib/queries.ts 的 getSiteTheme() 同一套模式：同一請求內若多處呼叫，
 * React.cache 只打一次 DB；跨請求則由 unstable_cache 以 tag 管理。
 * 寫入端（api/admin/slides）用 revalidateTag(HOME_SLIDES_TAG) 失效。
 *
 * 【表還沒建時的取捨（重要）】
 * 客戶要先跑 migration，我們沒有 DB 權限無法代跑。表不存在時 PostgREST 會回
 * 42P01 / PGRST205，這裡一律吞掉回空陣列——首頁不能因為「輪播功能還沒啟用」
 * 就整頁 500。真正的「請先跑 SQL」提示放在後台（API 回 SCHEMA_OUTDATED），
 * 因為那才是會去跑 SQL 的人看到的畫面。
 */

import { cache } from "react";
import { unstable_cache } from "next/cache";
import { anonClient } from "./supabase/anon";
import { createClient } from "./supabase/server";
import { hasColumn } from "./schema-probe";

/** 一筆首頁輪播圖。欄位與 public.home_slides 一一對應。 */
export interface HomeSlide {
  id: string;
  /** site-assets bucket 內的路徑，形如 home/1730000000000-ab12cd.jpg */
  path: string;
  /** 替代文字（無障礙必填，1–120 字） */
  alt: string;
  /**
   * 手機版圖（4:3）的路徑；**選配**。資料表尚未執行
   * supabase/migration-20261128-mobile-variants.sql 時一律是 null，
   * 前台請用 pickImage()（src/lib/assets.ts）自動回退到 path。
   * getActiveSlides() 會先用 hasColumn() 探測再決定要不要選這一欄
   * （欄位不存在時 select 會整個 400，後台清單會變成 0 筆）。
   */
  path_mobile_path?: string | null;
  /**
   * 輪播位置：`home` 首頁、`hyrox` HYROX 頁。
   * 欄位尚未建立（migration 未跑）時一律視為 `home`，行為與改動前相同。
   */
  placement?: SlidePlacement;
  /** 點整張圖要去的站內路徑（只會是單一 / 開頭），可為 null */
  link_url: string | null;
  sort_order: number;
  is_active: boolean;
  starts_at: string | null;
  ends_at: string | null;
}

/** getActiveSlides() 的 cache tag；revalidateTag 必須用同一個字串（see api/admin/slides） */
export const HOME_SLIDES_TAG = "home-slides";

/** 硬上限，與 migration-home-slides.sql 的 trigger 一致 */
export const HOME_SLIDES_MAX = 30;

/** 明確列出欄位，不用 select("*")——日後加欄位不會把資料量悄悄放大 */
const SLIDE_COLUMNS =
  "id,path,alt,link_url,sort_order,is_active,starts_at,ends_at";

/**
 * 手機版圖欄位（需求 2）。站主還沒貼
 * supabase/migration-20261128-mobile-variants.sql 時這一欄不存在，
 * 硬選會讓整個查詢回 400（42703）→ 首頁輪播變成 0 張。
 * 因此先用 hasColumn() 探測，不存在就維持原本的欄位清單。
 */
const MOBILE_COLUMN = "path_mobile_path";

/**
 * 輪播位置欄位（需求 5）。
 * 同樣用 hasColumn 探測：站主未貼 migration 前硬選這一欄，
 * PostgREST 會回 400（42703），首頁輪播會整塊消失。
 */
const PLACEMENT_COLUMN = "placement";

/** 輪播位置。預設 `home`——所有既有呼叫端一行都不用改。 */
export type SlidePlacement = "home" | "hyrox";

/** DB 列 → HomeSlide（補上型別與 null 正規化；結構穩定，缺欄位也不會炸） */
function toSlide(row: Record<string, unknown>): HomeSlide {
  return {
    id: String(row.id ?? ""),
    path: String(row.path ?? ""),
    alt: String(row.alt ?? ""),
    link_url: typeof row.link_url === "string" && row.link_url ? row.link_url : null,
    sort_order: Number(row.sort_order ?? 0),
    is_active: row.is_active !== false,
    starts_at: typeof row.starts_at === "string" ? row.starts_at : null,
    ends_at: typeof row.ends_at === "string" ? row.ends_at : null,
    // 欄位不存在／舊資料沒填 → 一律當首頁（與改動前的行為一致）
    placement: row.placement === "hyrox" ? "hyrox" : "home",
    // 欄位不存在／該列沒填 → null（前台回退桌面版）
    path_mobile_path:
      typeof row.path_mobile_path === "string" && row.path_mobile_path
        ? row.path_mobile_path
        : null,
  };
}

/**
 * 公開讀取的實作（不快取）。`placement` 決定要哪一種位置的輪播。
 *
 * 【為什麼不用 select("*") 再過濾】
 * placement 欄位是後加的：migration 未跑時 select 這一欄會整個 400，
 * 連原本該顯示的首頁輪播都會消失。所以先用 hasColumn 探測，
 * 不存在就當作「全部都是首頁」，與改動前完全一致。
 */
async function fetchActiveSlides(
  placement: SlidePlacement
): Promise<HomeSlide[]> {
  const supabase = anonClient();
  if (!supabase) return [];

  const [withMobile, withPlacement] = await Promise.all([
    hasColumn("home_slides", MOBILE_COLUMN),
    hasColumn("home_slides", PLACEMENT_COLUMN),
  ]);

  /**
   * HYROX 頁的輪播 fail closed：欄位不存在時回空陣列。
   *
   * 不能像首頁那樣「回全部列」——那會把首頁的形象圖當成 HYROX 的圖貼上去，
   * 站主看到的是錯的內容，比看不到更糟。首頁相反：欄位不存在時必須照舊顯示，
   * 否則 migration 未跑就整個首頁沒有輪播。
   */
  if (placement === "hyrox" && !withPlacement) return [];

  const columns = [
    SLIDE_COLUMNS,
    ...(withMobile ? [MOBILE_COLUMN] : []),
    ...(withPlacement ? [PLACEMENT_COLUMN] : []),
  ].join(",");

  let query = supabase.from("home_slides").select(columns);
  // 欄位不存在時不能加 eq（會 42703 整個查詢失敗）：舊資料一律視為首頁
  if (withPlacement) query = query.eq(PLACEMENT_COLUMN, placement);

  const { data, error } = await query
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true })
    .limit(HOME_SLIDES_MAX);

  // 表還沒建（42P01 / PGRST205）或任何讀取錯誤 → 回空陣列，頁面照常渲染
  if (error || !data) return [];

  // 欄位清單是執行期組出來的，supabase-js 的 select 泛型會推成 ParserError；
  // 這裡的形狀由 toSlide() 逐欄正規化，所以用 unknown 過一層是安全的。
  return (data as unknown as Record<string, unknown>[]).map(toSlide);
}

/** 公開讀取：只回「啟用中且在排程期間內」的輪播圖，依 sort_order 升冪。 */
export const getActiveSlides = unstable_cache(
  cache(async (): Promise<HomeSlide[]> => fetchActiveSlides("home")),
  ["home-slides", "home"],
  { tags: [HOME_SLIDES_TAG], revalidate: 60 }
);

/**
 * HYROX 頁的輪播（需求 5）。
 *
 * 刻意做成**另一個** unstable_cache 而不是 getActiveSlides(placement)：
 * 兩者共用同一組 tag（任何一次寫入都會一起失效），但 key 不同，
 * 不會出現「首頁的圖被當成 HYROX 頁的圖」這種跨頁污染。
 */
export const getHyroxSlides = unstable_cache(
  cache(async (): Promise<HomeSlide[]> => fetchActiveSlides("hyrox")),
  ["home-slides", "hyrox"],
  { tags: [HOME_SLIDES_TAG], revalidate: 60 }
);

/**
 * 探測 home_slides 是否已建立（給後台頁用）。
 *
 * 【為什麼需要這個】getAllSlides() 讀不到資料時一律回空陣列（前台不能因為
 * 功能沒啟用就整頁 500）。但後台如果不說原因，管理員只會看到「0 張」，
 * 不知道要先去跑 migration。這個函式讓後台頁能在 **server 端**就把提示渲染出來，
 * 不依賴瀏覽器 JS（本機 dev 環境的 client JS 未 hydration 時照樣看得到）。
 *
 * 注意：不能用 `head: true` 的 count 查詢探測——實測 PostgREST 對不存在的表
 * 回 count=0 且不帶 error，探不出來。這裡用一次真正的 select。
 */
export async function isSlidesTableReady(): Promise<boolean> {
  const supabase = await createClient();
  if (!supabase) return false;

  const { error } = await supabase.from("home_slides").select("id").limit(1);
  if (error) {
    console.warn("[home-slides] 資料表尚未就緒：", error.message);
    return false;
  }
  return true;
}

/**
 * 後台讀取：全部（含停用），不快取。
 * 用帶 cookie 的 server client，才吃得到 is_admin() 那條 RLS 政策。
 *
 * `placement` 預設 `home`：舊呼叫端（後台頁的 initialSlides）一行都不用改。
 * 欄位不存在時忽略這個條件、回全部列——與改動前的行為一致。
 */
export async function getAllSlides(
  placement: SlidePlacement = "home"
): Promise<HomeSlide[]> {
  const supabase = await createClient();
  if (!supabase) return [];

  const [withMobile, withPlacement] = await Promise.all([
    hasColumn("home_slides", MOBILE_COLUMN),
    hasColumn("home_slides", PLACEMENT_COLUMN),
  ]);

  const columns = [
    SLIDE_COLUMNS,
    ...(withMobile ? [MOBILE_COLUMN] : []),
    ...(withPlacement ? [PLACEMENT_COLUMN] : []),
  ].join(",");

  // 後台同理：HYROX 分頁在欄位不存在時回空清單，不要顯示首頁那批（會誤編）
  if (placement === "hyrox" && !withPlacement) return [];

  let query = supabase.from("home_slides").select(columns);
  if (withPlacement) query = query.eq(PLACEMENT_COLUMN, placement);

  const { data, error } = await query
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true })
    .limit(HOME_SLIDES_MAX);

  if (error || !data) {
    // 沒權限／表不存在都在這裡吞掉；後台 UI 另有 GET 對帳會顯示真正原因
    if (error) console.warn("[home-slides] getAllSlides 讀取失敗：", error.message);
    return [];
  }

  return (data as unknown as Record<string, unknown>[]).map(toSlide);
}
