"use client";

/**
 * src/components/AssetUploader.tsx — 共用圖片上傳 + 預覽 + 更換 + 移除
 *
 * Owner：方砚。對齊 SPEC-R6.md §3.1（AssetUploader props）。
 *  - event → 16/9、logo → 1/1、hero → 2/1 預覽框
 *  - 上傳中禁用所有操作並顯示 spinner
 *  - disabled 生效
 *  - 移除後 onChange(null)
 * 備註：封面「確認移除」對話框由父層（EventManager）在 onChange(null) 時處理，
 *       本元件只負責把值清成 null。
 *
 * T-11（V1 O2–O4）：尺寸／比例提示改為常駐顯示——未上傳與已上傳狀態都看得到；
 *       各 kind 有建議像素（父層傳入的 hint 可覆寫）；iPhone HEIC 處理提示統一在此。
 *
 * 需求 2（20261128）：新增 cropMode。預設 "none" ＝ 行為與改動前**完全一樣**
 *       （6 個既有呼叫端不傳這個 prop，一條程式都不會走到新分支）。
 *       "dual"／"square"／"coach"（2026-12-18 新增）時選檔後先開 ImageCropDialog，
 *       確認後才把裁好的 File 交給既有的 uploadImageFile() 壓縮上傳——
 *       壓縮規則（長邊 1600、≤1.2MB）沒有第二套。
 *       "coach" 的兩張＝教練卡照片（第 1 個參數）＋頭像（第 2 個參數）。
 *       onChange 的第二個參數是 optional：舊呼叫端的 `(p) => …` 不受影響。
 */

import { useRef, useState } from "react";
import { ImagePlus, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { UPLOAD_LIMIT_HINT } from "@/lib/upload";
import { uploadImageFile } from "@/lib/upload";
import { publicAssetUrl } from "@/lib/assets";
import {
  ImageCropDialog,
  type CropOutput,
  type ImageCropMode,
} from "@/components/admin/ImageCropDialog";

export interface AssetUploaderProps {
  kind: "event" | "logo" | "hero" | "coach" | "reward";
  value: string | null;
  /**
   * 第一個參數＝主圖（`dual`＝電腦版、`square`＝1:1、`coach`＝教練卡照片 3:4）；
   * 第二個參數只在 `cropMode !== "none"` 時可能出現（`dual`＝手機版路徑、
   * `coach`＝頭像路徑；`square` 一律 null）。既有呼叫端只寫 `(p) => …` 不受影響。
   */
  onChange: (path: string | null, mobilePath?: string | null) => void;
  disabled?: boolean;
  aspect?: "16/9" | "2/1" | "1/1" | "auto";
  hint?: string;
  /**
   * "none"（預設）＝維持現況，選檔即上傳；
   * "dual"＝先裁剪，一次輸出 16:9（桌面）＋4:3（手機）；
   * "square"＝先裁剪，只輸出 1:1 一張；
   * "coach"＝先裁剪，一次輸出教練卡照片 3:4（900×1200）＋頭像 1:1（512×512）。
   */
  cropMode?: ImageCropMode | "none";
}

/** T-11：各 kind 的建議像素與比例（父層可用 hint 覆寫） */
const KIND_HINTS: Record<AssetUploaderProps["kind"], string> = {
  logo: "建議 512×512 正方形。",
  hero: "建議 1600×900。",
  event: "活動封面；建議 1600×900（16:9），不符比例會被裁切。",
  coach: "選檔後裁剪：教練卡照片 3:4（輸出 900×1200）＋ 頭像 1:1（輸出 512×512）。",
  reward: "禮品圖；建議 800×800 正方形，不符比例會被裁切。",
};

/** T-11：iPhone HEIC 常駐提示（V1 O4；選到 HEIC 檔時另有上傳錯誤說明） */
const HEIC_HINT = "iPhone 相片請先轉 JPG，或在相機設定改為「相容性最佳」。";

export function AssetUploader({
  kind,
  value,
  onChange,
  disabled = false,
  aspect = "auto",
  hint,
  cropMode = "none",
}: AssetUploaderProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  /** 待裁剪的原始檔；非 null 時裁剪彈窗開著 */
  const [cropFile, setCropFile] = useState<File | null>(null);

  const preview = value ? publicAssetUrl(value) : null;
  const aspectClass =
    aspect === "16/9"
      ? "aspect-[16/9]"
      : aspect === "1/1"
        ? "aspect-square"
        : aspect === "2/1"
          ? "aspect-[2/1]"
          : "";

  async function handleFile(f: File) {
    // cropMode !== "none"：先裁剪，不上傳（確認後才走 uploadCropped）
    if (cropMode !== "none") {
      setError(null);
      setCropFile(f);
      // 重設 input 值，才選得回同一個檔案
      if (fileRef.current) fileRef.current.value = "";
      return;
    }

    setError(null);
    setPending(true);
    try {
      const path = await uploadImageFile(f, kind);
      onChange(path);
    } catch (e) {
      setError(e instanceof Error ? e.message : "上傳失敗，請稍後再試。");
    } finally {
      setPending(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  /**
   * 裁剪確認後：桌面版先上傳、再上傳手機版，**兩張都成功才呼叫一次 onChange**
   * （避免出現「桌面版換了、手機版還是舊的」這種半套狀態）。
   */
  async function uploadCropped(result: CropOutput) {
    setCropFile(null);
    setError(null);
    setPending(true);
    try {
      const desktopPath = await uploadImageFile(result.desktop, kind);
      const mobilePath = result.mobile
        ? await uploadImageFile(result.mobile, kind)
        : null;
      onChange(desktopPath, mobilePath);
    } catch (e) {
      setError(e instanceof Error ? e.message : "上傳失敗，請稍後再試。");
    } finally {
      setPending(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  const isDisabled = disabled || pending;

  return (
    <div className="space-y-2">
      <input
        ref={fileRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        disabled={isDisabled}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleFile(f);
        }}
      />

      {preview ? (
        <div className="space-y-3">
          <div
            className={`relative overflow-hidden rounded-xl border border-ink-line bg-black/30 ${aspectClass}`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={preview}
              alt="封面預覽"
              className="h-full w-full object-cover"
            />
            {pending && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/55">
                <Loader2 size={26} className="animate-spin text-white" />
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={isDisabled}
              onClick={() => fileRef.current?.click()}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-white/25 px-4 text-xs font-semibold text-white/85 transition hover:border-white/60 disabled:opacity-50"
            >
              <RefreshCw size={14} /> 更換
            </button>
            <button
              type="button"
              disabled={isDisabled}
              onClick={() => onChange(null)}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-red-500/50 px-4 text-xs font-semibold text-red-300 transition hover:bg-red-500/15 disabled:opacity-50"
            >
              <Trash2 size={14} /> 移除
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={isDisabled}
          onClick={() => fileRef.current?.click()}
          className="flex w-full flex-col items-center gap-2 rounded-xl border border-dashed border-white/25 bg-black/20 px-4 py-9 text-center transition hover:border-cobalt-bright hover:bg-black/40 disabled:opacity-50"
        >
          {pending ? (
            <Loader2 size={28} className="animate-spin text-white/75" />
          ) : (
            <ImagePlus size={28} className="text-white/70" />
          )}
          <span className="text-sm font-semibold text-white/75">
            {pending ? "上傳中…" : "點擊上傳圖片"}
          </span>
        </button>
      )}

      {/* T-11：提示常駐顯示——已上傳後仍看得到建議（V1 O2/O3） */}
      <p className="text-xs text-white/70">
        {hint ?? KIND_HINTS[kind]} {UPLOAD_LIMIT_HINT} {HEIC_HINT}
      </p>
      {error && (
        <p role="alert" aria-live="polite" className="text-xs text-red-300">
          {error}
        </p>
      )}

      {cropFile && cropMode !== "none" && (
        <ImageCropDialog
          // key：換一張原始檔就換一個實例，objectURL／縮放／中心點全部重來
          key={`${cropFile.name}-${cropFile.size}-${cropFile.lastModified}`}
          file={cropFile}
          mode={cropMode}
          onCancel={() => setCropFile(null)}
          onConfirm={(result) => void uploadCropped(result)}
        />
      )}
    </div>
  );
}
