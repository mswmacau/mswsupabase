/**
 * src/lib/assets.ts — 公開素材網址與 bucket 前綴
 *
 * Owner：方砚。對齊 SPEC-R6.md §0.5：
 *   公開素材網址 = https://{SUPABASE_PROJECT_HOST}/storage/v1/object/public/site-assets/{path}
 * 任何地方都不許手寫這串網址，一律走 publicAssetUrl()。
 */

import { SUPABASE_URL, isSupabaseConfigured } from "./supabase/env";

/** 各類素材在 site-assets bucket 內的路徑前綴 */
export const ASSET_PREFIX = {
  event: "events",
  logo: "logo",
  hero: "hero",
  reward: "rewards",
} as const;

export type AssetKind = "event" | "logo" | "hero" | "run" | "coach" | "reward";

/** 把 site-assets 內部的 path 轉成可公開存取的完整網址；未設定 env 或無 path 回傳 null */
export function publicAssetUrl(path: string | null | undefined): string | null {
  if (!path || !isSupabaseConfigured) return null;
  const clean = path.replace(/^\/+/, "");
  return `${SUPABASE_URL}/storage/v1/object/public/site-assets/${clean}`;
}

/* =============================================================
 * 手機版／桌面版圖片的挑選（需求 2：上傳裁剪雙尺寸）
 *
 * 【重要】以下三個函式回傳的是 **bucket 內的相對路徑**，不是完整網址。
 *   要變成 <img src> 請自己再接 publicAssetUrl()：
 *     const src = publicAssetUrl(pickImage(slide.path, slide.path_mobile_path, w));
 *   這裡刻意保持純函式（不 import env、不碰 cookies、不碰 window），
 *   Server Component 與 client component 都能直接呼叫。
 *
 * 【為什麼不做「有手機版就一定用手機版」】
 *   手機版欄位是選配（見 supabase/migration-20261128-mobile-variants.sql）。
 *   migration 沒跑、或管理員只上傳了桌面版時，mobile 一律是 null，
 *   此時必須回退桌面版——前台永遠不該出現破圖。
 * ============================================================= */

/** 手機版斷點（px）：viewport 寬度小於此值時優先用手機版圖。 */
export const MOBILE_BREAKPOINT = 768;

/** 把可能為 undefined／空白的路徑正規化成「有值或 null」 */
function cleanPath(path: string | null | undefined): string | null {
  if (typeof path !== "string") return null;
  const trimmed = path.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * 取圖片路徑：手機寬度優先用手機版，沒有就回退桌面版（永不回傳破圖）。
 *
 * @param desktopPath  桌面版路徑（通常是資料表的 *_path 欄位）
 * @param mobilePath   手機版路徑（*_mobile_path 欄位，可為 null）
 * @param viewportWidth 目前視窗寬度；**傳 0 或負數＝不知道寬度＝一律桌面版**
 *                      （server 端渲染時沒有 window，就該傳 0）
 * @returns bucket 內相對路徑；兩者都空時回傳 null（呼叫端請渲染佔位／漸層）
 */
export function pickImage(
  desktop?: string | null,
  mobile?: string | null,
  viewportWidth = 0
): string | null {
  const desktopPath = cleanPath(desktop);
  const mobilePath = cleanPath(mobile);
  if (viewportWidth > 0 && viewportWidth < MOBILE_BREAKPOINT && mobilePath) {
    return mobilePath;
  }
  return desktopPath;
}

/**
 * 給 `<picture>` 用的成對路徑。
 * `mobileSrc` 為 null 時，呼叫端就**不要**渲染 `<source media="…">`，
 * 直接用 src 當唯一來源（避免多下載一份不存在的圖）。
 */
export function pickImagePair(
  desktop?: string | null,
  mobile?: string | null
): { src: string | null; mobileSrc: string | null } {
  return { src: cleanPath(desktop), mobileSrc: cleanPath(mobile) };
}

/** 有沒有手機版可切——給 `<picture>` 判斷要不要渲染 `<source>` */
export function hasMobileVariant(mobile?: string | null): boolean {
  return cleanPath(mobile) !== null;
}
