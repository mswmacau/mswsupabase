/**
 * src/lib/image-compress.ts — 瀏覽器端 canvas 壓縮（需求 D 根因修復的一部分）
 *
 * Owner：方砚。只在瀏覽器（client component）呼叫，會使用 document / canvas。
 *
 * 契約：SPEC-R6.md §3.2（2026-12-21 拍板 2A：全站輸出統一改 WebP，見 §9.2）
 *  - 長邊 ≤ 1600、初始品質 0.82
 *  - **輸出格式一律 `image/webp`**；瀏覽器唔支援 WebP 編碼時回退 PNG／JPEG，唔 throw
 *  - 結果 > 1.2MB（MAX_UPLOAD_BYTES）時降品質重試（最多 3 次），仍過大則長邊改 1280 再壓
 *  - HEIC / HEIF 直接拋出可顯示的中文錯誤
 *  - 原檔 > MAX_UPLOAD_SOURCE_MB 直接擋（不壓縮、不上傳）
 *  - 回傳 Blob 的 mime 與副檔名（由呼叫端推算）一致
 */

import { RULES } from "./config";

/** 可被前端直接顯示錯誤訊息的錯誤類別 */
export class ImgError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImgError";
  }
}

const HEIC_RE = /\.(heic|heif)$/i;

export interface CompressOptions {
  /** 長邊上限，預設 1600 */
  maxEdge?: number;
  /** 初始壓縮品質，預設 0.82 */
  quality?: number;
  /** 壓縮後體積上限（bytes），預設 MAX_UPLOAD_BYTES */
  maxBytes?: number;
  /** 原檔上限（MB），超過直接擋，預設 MAX_UPLOAD_SOURCE_MB */
  maxSourceMB?: number;
}

type Drawable = ImageBitmap | HTMLImageElement;

function isHeic(file: File): boolean {
  const t = file.type.toLowerCase();
  return t === "image/heic" || t === "image/heif" || HEIC_RE.test(file.name);
}

async function loadViaImg(file: File): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () =>
        reject(new ImgError("無法讀取這張圖片，請換一張再試。"));
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function loadBitmap(file: File): Promise<Drawable> {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file, {
        imageOrientation: "from-image",
      } as ImageBitmapOptions);
    } catch {
      // 某些瀏覽器不支援 from-image，退回不帶參數
      try {
        return await createImageBitmap(file);
      } catch {
        // 再退回 <img>
      }
    }
  }
  return await loadViaImg(file);
}

/**
 * 繪製來源封裝：管理 ImageBitmap / HTMLImageElement 的生命週期，
 * 並對 createImageBitmap 回傳「已 detached」ImageBitmap 的環境（headless chromium、
 * 部分瀏覽器的 PNG）做健壯處理——drawImage 拋 /detach/i 錯誤時，改用 <img> 重新載入。
 *
 * 為何要封裝：原 drawToBlob 在每次繪製後就 source.close()（ImageBitmap 一 close 即
 * detached），降品質重試會複用同一個已 detached 的 bitmap 再拋錯。這裡改為只在最後
 * dispose() 關閉一次，且回退為 <img> 後續繪製都複用同一個 <img>（不再重載）。
 */
class DrawSource {
  private current: Drawable;
  private readonly file: File;
  private disposed = false;

  constructor(file: File, initial: Drawable) {
    this.file = file;
    this.current = initial;
  }

  get width(): number {
    return this.current.width;
  }

  get height(): number {
    return this.current.height;
  }

  /**
   * 繪到 canvas 再編碼。**回傳 null 唔代表失敗**——部分瀏覽器唔認得請求的 mime
   * （例如舊 Safari 的 `image/webp`）會照回 PNG 或直接回 null，
   * 所以要由呼叫端驗 `blob.type` 並自行回退（見 encode()），呢層唔 throw。
   */
  async toBlobOrNull(
    width: number,
    height: number,
    mime: string,
    quality?: number
  ): Promise<Blob | null> {
    if (this.disposed) {
      throw new ImgError("圖片處理已結束，請重新上傳。");
    }
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new ImgError("瀏覽器不支援圖片壓縮，請改用其他瀏覽器。");

    try {
      ctx.drawImage(this.current, 0, 0, width, height);
    } catch (err) {
      // 部分環境（PNG + createImageBitmap）回傳的 ImageBitmap 在繪製時已 detached，
      // 改用 HTMLImageElement 重新載入繪製（<img> 的 drawImage 最穩，PNG 無 EXIF 方向問題）。
      if (err instanceof Error && /detach/i.test(err.message)) {
        const img = await loadViaImg(this.file);
        this.disposeCurrent(); // 關閉舊 bitmap（若有）
        this.current = img;
        ctx.drawImage(this.current, 0, 0, width, height);
      } else {
        throw err;
      }
    }

    return await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), mime, quality);
    });
  }

  private disposeCurrent(): void {
    // 僅 ImageBitmap 有 close；HTMLImageElement 無 close，object URL 已在 loadViaImg 釋放。
    if ("close" in this.current && typeof this.current.close === "function") {
      (this.current as ImageBitmap).close();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposeCurrent();
    this.disposed = true;
  }
}

/* =====================================================================
 * 編碼：全站統一輸出 WebP（2026-12-21 拍板 2A，見 §9.2）
 * ===================================================================== */

/** 目標輸出格式。改呢一行＝改全站所有上載入口的輸出格式 */
const OUTPUT_MIME = "image/webp";

/**
 * 先試 WebP；唔支援時回退 PNG／JPEG，**絕不 throw**。
 *
 * 【為什麼要驗 blob.type，唔可以只驗非 null】
 * `canvas.toBlob(cb, "image/webp")` 在唔認得 webp 的瀏覽器（舊 Safari、
 * 部分 Android WebView）唔會報錯：佢會照回 PNG（spec 的預設 fallback），
 * 甚至回 null。只驗非 null 就會把 PNG 當成 WebP 上傳——Storage 的
 * contentType 講 webp、實際位元組係 PNG，舊機／部分 CDN 會拒。
 *
 * 【為什麼唔 throw】
 * 編碼格式退讓係「降級」而唔係「失敗」：寧願上傳一張 JPEG，
 * 都唔可以令使用者上載唔到（尤其付款截圖）。
 */
async function encode(
  source: DrawSource,
  width: number,
  height: number,
  quality: number,
  alpha: boolean
): Promise<Blob> {
  const webp = await source.toBlobOrNull(width, height, OUTPUT_MIME, quality);
  if (webp && webp.type.toLowerCase() === OUTPUT_MIME) return webp;

  // 回退：PNG 來源（可能帶透明）→ PNG 保住 alpha；其餘 → JPEG
  const fallbackMime = alpha ? "image/png" : "image/jpeg";
  const fallback = await source.toBlobOrNull(
    width,
    height,
    fallbackMime,
    alpha ? undefined : quality // PNG 唔接受 quality 參數
  );
  if (fallback) return fallback;

  // 連回退都回 null（canvas 繪製失敗等）才算真失敗
  throw new ImgError("圖片壓縮失敗，請重新上傳。");
}

/**
 * 壓縮圖片。回傳的 Blob 其 type 與副檔名對應（呼叫端用 extFromMime 推算副檔名）。
 *
 * 輸出格式：一律 `image/webp`；瀏覽器唔支援 WebP 編碼時回退 PNG／JPEG
 * （回傳的 blob.type 會如實反映，呼叫端照 `blob.type` 推算副檔名即可）。
 */
export async function compressImage(
  file: File,
  opts: CompressOptions = {}
): Promise<Blob> {
  const maxEdge = opts.maxEdge ?? 1600;
  const startQuality = opts.quality ?? 0.82;
  const maxBytes = opts.maxBytes ?? RULES.MAX_UPLOAD_BYTES;
  const maxSourceMB = opts.maxSourceMB ?? RULES.MAX_UPLOAD_SOURCE_MB;

  // HEIC 明確報錯（SPEC §3.2）
  if (isHeic(file)) {
    throw new ImgError(
      "iPhone 的 HEIC 照片無法直接使用，請在「設定 → 相機 → 格式」改為「相容性最佳」，或先轉成 JPG 再上傳。"
    );
  }

  // 原檔上限
  if (file.size > maxSourceMB * 1024 * 1024) {
    throw new ImgError("圖片過大，請改用較小或較短邊的照片。");
  }

  const source = new DrawSource(file, await loadBitmap(file));
  try {
    const longEdge = Math.max(source.width, source.height);
    if (!longEdge || Number.isNaN(longEdge)) {
      throw new ImgError("無法讀取圖片尺寸，請換一張再試。");
    }

    // PNG 來源視為「可能帶透明」：WebP 支援 alpha，所以仍然輸出 WebP，
    // 但用較高品質（0.92）保住透明邊緣與細字
    const inputType = file.type || "image/jpeg";
    const hasAlpha = inputType === "image/png";

    const baseScale = Math.min(1, maxEdge / longEdge);
    const w = Math.max(1, Math.round(source.width * baseScale));
    const h = Math.max(1, Math.round(source.height * baseScale));

    let quality = hasAlpha ? 0.92 : startQuality;
    let blob = await encode(source, w, h, quality, hasAlpha);

    // 降品質重試（最多 3 次）
    let attempt = 0;
    while (blob.size > maxBytes && attempt < 3) {
      quality = Math.max(0.4, quality - 0.12);
      blob = await encode(source, w, h, quality, hasAlpha);
      attempt++;
    }

    // 仍過大 → 長邊改 1280 再壓一次
    if (blob.size > maxBytes) {
      const scale2 = Math.min(1, 1280 / longEdge);
      const w2 = Math.max(1, Math.round(source.width * scale2));
      const h2 = Math.max(1, Math.round(source.height * scale2));
      blob = await encode(source, w2, h2, quality, hasAlpha);
    }

    return blob;
  } finally {
    source.dispose();
  }
}

/** 由 Blob.mime 推算檔案副檔名（與 mime 一致，滿足 FE-1 ④） */
export function extFromMime(mime: string): string {
  const m = mime.toLowerCase();
  if (m === "image/png") return "png";
  if (m === "image/webp") return "webp";
  return "jpg"; // image/jpeg 等一律 jpg（符合 cover_path 正則）
}
