/**
 * src/lib/upload.ts — 瀏覽器直傳 Supabase Storage（需求 D 根因修復的核心）
 *
 * Owner：方砚。流程：壓縮 → 直傳 → 回傳 path；檔案位元組完全不經過 Vercel（H2）。
 * 統一 Storage 錯誤中文化（SPEC §3.2 錯誤映射表）。
 *
 * 重要：本檔只能在瀏覽器端（client component）呼叫。
 */

import { createClient } from "./supabase/client";
import { compressImage, extFromMime, ImgError } from "./image-compress";
import type { CompressOptions } from "./image-compress";
import type { AssetKind } from "./assets";
import { RULES } from "./config";

/**
 * 付款／成績截圖的壓縮參數（2026-12-21 §9.2.2 改點 3）。
 *
 * 【為什麼唔用 compressImage 預設（1600／0.82／1.2MB）】
 * 截圖入面有二維碼、轉帳金額、交易編號，站主要用嚟人手審核；
 * 壓到睇唔清就等於冇上載。所以長邊 2000、品質 0.92，
 * 體積上限放寬到 5MB（＝賽事報名付款截圖的後端上限
 * src/app/api/races/_shared.ts PROOF_MAX_BYTES，前後端對齊）。
 */
const PAYMENT_COMPRESS: CompressOptions = {
  maxEdge: 2000,
  quality: 0.92,
  maxBytes: 5 * 1024 * 1024,
};

/**
 * 上傳上限的**唯一來源**（2026-12-01 D-04）。
 * 原本三套：ProofUploader 10MB、config 12MB、壓縮後 1.2MB。
 * 現在所有入口（完賽證明／項目時間／活動封面／輪播／教練／禮品／付款截圖）
 * 都走這裡：`file.size` 超過就擋，文案逐字共用同一個模板。
 */
export function uploadTooLargeMessage(sizeBytes: number): string {
  const mb = (sizeBytes / 1024 / 1024).toFixed(1);
  return `檔案 ${mb} MB 超過 ${RULES.MAX_UPLOAD_SOURCE_MB} MB 上限，請先壓縮或重新截圖。`;
}

/** 上傳區的統一說明句（所有入口共用，逐字相同） */
export const UPLOAD_LIMIT_HINT = `支援 JPG / PNG / WEBP，上限 ${RULES.MAX_UPLOAD_SOURCE_MB} MB；大圖會自動壓縮`;

/**
 * 可上傳的種類 = 既有 AssetKind ＋ 付費活動的付款截圖 "payment"。
 *
 * 【為什麼不是直接改 AssetKind】AssetKind 定義在 src/lib/assets.ts，那份型別
 * 同時被前台元件（封面／教練／優惠券等）使用。本次交付的檔案範圍不含
 * assets.ts，所以在 upload.ts 就地擴充一個 union，既有 kind 的行為與
 * BUCKET 對應完全不變，只是多一個 "payment" 分支。
 */
export type UploadKind = AssetKind | "payment";

const BUCKET: Record<UploadKind, string> = {
  event: "site-assets",
  logo: "site-assets",
  hero: "site-assets",
  run: "run-screenshots",
  coach: "site-assets",
  reward: "site-assets",
  // 付款截圖與跑步截圖同性質（個人隱私資料）→ 私有桶＋signed URL 讀取
  payment: "run-screenshots",
};

/** 由 Storage 錯誤映射到給終端客戶看的中文訊息（SPEC §3.2） */
function mapStorageError(err: {
  message?: string;
  statusCode?: number | string;
}): ImgError {
  const code = Number(err.statusCode);
  const msg = (err.message ?? "").toLowerCase();
  if (
    code === 400 ||
    code === 403 ||
    /row violates row-level security/i.test(msg) ||
    /permission/i.test(msg)
  ) {
    return new ImgError("沒有上傳權限，請重新登入後再試。");
  }
  if (code === 401) return new ImgError("登入逾期，請重新登入。");
  if (code === 413) return new ImgError("圖片過大，請改用較小或較短邊的照片。");
  return new ImgError(`圖片上傳失敗：${err.message ?? "請稍後再試。"}`);
}

function yyyymm(): string {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** 產生不覆寫的同名物件路徑（含 Date.now() + 6 位亂數，SPEC §1.4 硬規則） */
function buildPath(kind: UploadKind, ext: string, uid?: string): string {
  const ts = Date.now();
  const rand = Math.random().toString(36).slice(2, 8);
  const base = `${ts}-${rand}.${ext}`;
  switch (kind) {
    case "event":
      return `events/${yyyymm()}/${base}`;
    case "logo":
      return `logo/${base}`;
    case "hero":
      return `hero/${base}`;
    case "run":
      return `${uid}/${base}`;
    case "coach":
      return `coaches/${base}`;
    case "reward":
      return `rewards/${yyyymm()}/${base}`;
    // 付款截圖：與 "run" 同一套 {uid}/{ts}-{rand}.{ext} 規則（run-screenshots 的
    // RLS 以第一層資料夾等於 auth.uid() 判定寫入權，見 schema.sql 的 runshots_*）
    case "payment":
      return `${uid}/${base}`;
  }
}

/**
 * 壓縮後直傳 Storage，回傳內部 path（不是完整網址）。
 * path 會送給 Route Handler，再由後端做存在性檢查後寫 DB。
 *
 * @param opts 額外壓縮參數（可選）。唔傳＝各 kind 的預設：
 *   - `"payment"`（HYROX 報名付款／成績截圖）→ 高畫質 2000／0.92／5MB；
 *   - 其餘 → `compressImage` 預設（1600／0.82／1.2MB）。
 *   輸出格式一律 WebP（瀏覽器唔支援時自動回退 PNG／JPEG，見 image-compress.ts）。
 */
export async function uploadImageFile(
  file: File,
  kind: UploadKind,
  opts?: CompressOptions
): Promise<string> {
  const supabase = createClient();
  if (!supabase) {
    throw new ImgError("尚未連接 Supabase，請稍後再試。");
  }

  // 單一上限：所有入口都在這裡擋，不再各自判斷（D-04）
  if (file.size > RULES.MAX_UPLOAD_SOURCE_MB * 1024 * 1024) {
    throw new ImgError(uploadTooLargeMessage(file.size));
  }

  const blob = await compressImage(
    file,
    kind === "payment" ? { ...PAYMENT_COMPRESS, ...opts } : opts
  );

  let uid: string | undefined;
  if (kind === "run" || kind === "payment") {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ImgError("登入逾期，請重新登入。");
    uid = user.id;
  }

  const ext = extFromMime(blob.type || "image/jpeg");
  const path = buildPath(kind, ext, uid);

  try {
    const { error } = await supabase.storage
      .from(BUCKET[kind])
      .upload(path, blob, {
        upsert: false,
        cacheControl: "31536000",
        contentType: blob.type || "image/jpeg",
      });

    if (error) throw mapStorageError(error);
  } catch (err) {
    if (err instanceof ImgError) throw err;
    // 網路層錯誤（TypeError: Failed to fetch 等）
    if (err instanceof TypeError) {
      throw new ImgError("網路中斷，請檢查連線後重新上傳。");
    }
    throw new ImgError("圖片上傳失敗，請稍後再試。");
  }

  return path;
}

/**
 * 首頁輪播圖專用：與 uploadImageFile 同一套壓縮／直傳／錯誤映射，
 * 差別只有路徑前綴固定 `home/`（migration-home-slides.sql 的
 * home_slides_path_fmt 約束要求 path 以 home/ 開頭）。
 *
 * 2026-12-01 D-05：原本 SlidesManager 自己抄了一份，行為必須等價——
 * 這裡刻意保留原本的錯誤文案（不套 mapStorageError 的「圖片上傳失敗：xxx」），
 * 以免後台使用者看到的句子改變。
 */
export async function uploadSlideImage(file: File): Promise<string> {
  const supabase = createClient();
  if (!supabase) throw new ImgError("尚未連接 Supabase，請稍後再試。");

  if (file.size > RULES.MAX_UPLOAD_SOURCE_MB * 1024 * 1024) {
    throw new ImgError(uploadTooLargeMessage(file.size));
  }

  // P3-6：保留 1680×720 裁切解析度，同時維持 MAX_UPLOAD_BYTES (1.2MB) 上限（守 H2）
  const blob = await compressImage(file, { maxEdge: 1680 });
  const ext = extFromMime(blob.type || "image/jpeg");
  const path = `home/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;

  const { error } = await supabase.storage
    .from("site-assets")
    .upload(path, blob, {
      upsert: false,
      cacheControl: "31536000",
      contentType: blob.type || "image/jpeg",
    });

  if (error) {
    const msg = (error.message ?? "").toLowerCase();
    if (/row-level security|permission|not authorized/i.test(msg)) {
      throw new ImgError("沒有上傳權限，請重新登入後再試。");
    }
    throw new ImgError("圖片上傳失敗，請稍後再試。");
  }

  return path;
}
