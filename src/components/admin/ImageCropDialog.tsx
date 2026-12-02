"use client";

/**
 * src/components/admin/ImageCropDialog.tsx — 上傳前裁剪：一次裁出桌面＋手機兩個尺寸
 *
 * Owner：方砚（需求 2 前端）。對齊主理人 20261128 工單：
 *  - 文案凍結：本檔只出現「裁剪圖片」「拖曳選取範圍；系統會同時輸出電腦與手機兩個尺寸」
 *    「完成裁剪」「取消」四條；另加 aria-label（不算可見文案）。
 *  - 操作模型：多個固定框 **共用同一個中心點與同一個縮放值**
 *    （不是兩個獨立裁切框）——管理員拖一次就看到所有尺寸的真實結果。
 *  - 輸出：dual → 1600×900 ＋ 1200×900；square → 1200×1200；jpeg q0.9
 *    （原圖有透明通道改 png）。
 *
 * 【為什麼預覽不用 object-fit: cover + transform，而用「絕對定位＋百分比尺寸」】
 * 工單允許「模擬即可」，但真正的硬要求是「預覽與 canvas 輸出必須對得上」。
 * 這裡讓**預覽與 canvas 用同一條公式**，只差一個比例常數：
 *
 *   arImg = imgW / imgH，arFrame = frameW / frameH
 *   relW = arImg >= arFrame ? arImg / arFrame : 1        ← 圖片寬度佔框寬的倍率
 *   relH = arImg >= arFrame ? 1 : arFrame / arImg        ← 圖片高度佔框高的倍率
 *   （zoom = 1 時 relW、relH 至少一個剛好為 1 → 即 CSS cover「剛好填滿」）
 *
 *   框內圖片寬 = frameW × zoom × relW
 *   框內圖片高 = frameH × zoom × relH
 *   左 = frameW/2 − cx × 圖片寬     上 = frameH/2 − cy × 圖片高
 *
 * 預覽把 frameW/frameH 換成百分比（width: 100×zoom×relW %、left: 50 − cx×該值 %），
 * canvas 直接用目標像素（1600/900 等）。兩者是同一條式子的等比例縮放，
 * 所以「看到的就是輸出的」。物件定位（left/top 百分比）在 x 軸以框寬為基準、
 * y 軸以框高為基準，正好對應上面分開算的圖片寬／高。
 *
 * 【共用的中心點要對「每一個框」都成立】
 * 各框的 relW/relH 不同 → 可平移範圍不同。取所有框裡最嚴的那一組界線：
 *   cx ∈ [ max(halfW), 1 − max(halfW) ]，halfW = 1 / (2 × zoom × relW)
 * 這樣任何一個框都不會露出空白邊（cover 語意）。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { AdminModal } from "@/components/admin/ui";

/** "dual"：16:9＋4:3 兩張；"square"：1:1 一張（Logo 用） */
export type ImageCropMode = "dual" | "square";

/** 裁剪結果；desktop 一律有值，mobile 只有 dual 才有 */
export interface CropOutput {
  desktop: File;
  mobile: File | null;
}

interface FrameSpec {
  key: string;
  /** 輸出尺寸＝預覽框比例的來源（只在這一個地方定義，預覽與 canvas 都讀它） */
  w: number;
  h: number;
  /** 讀屏用；不是可見文案 */
  label: string;
}

const DUAL_FRAMES: readonly FrameSpec[] = [
  /*
   * 2026-12-03：首頁輪播桌面顯示由 16:9 改為 21:9（ISSUE-28 的桌面取景問題）。
   * 裁切框同步改成 21:9，站主在後台框到的範圍＝前台實際看到的範圍。
   * 舊圖仍是 16:9，前台會被上下再裁一點，重新上傳／重裁一次即可對齊。
   */
  { key: "desktop", w: 1680, h: 720, label: "電腦版 21:9 選取範圍" },
  { key: "mobile", w: 1200, h: 900, label: "手機版 4:3 選取範圍" },
];

const SQUARE_FRAMES: readonly FrameSpec[] = [
  { key: "square", w: 1200, h: 1200, label: "1:1 選取範圍" },
];

/** 縮放範圍：1×（剛好填滿）～3× */
const MIN_ZOOM = 1;
const MAX_ZOOM = 3;

/** 圖片讀取／輸出失敗時的提示。刻意沿用 AssetUploader 既有的同一句，不新增文案。 */
const CROP_FAILED = "上傳失敗，請稍後再試。";

/** 圖片與框的相對倍率（見檔頭公式） */
function coverRatio(
  imgW: number,
  imgH: number,
  frameW: number,
  frameH: number
): { relW: number; relH: number } {
  const arImg = imgW / imgH;
  const arFrame = frameW / frameH;
  return arImg >= arFrame
    ? { relW: arImg / arFrame, relH: 1 }
    : { relW: 1, relH: arFrame / arImg };
}

/** 所有框共同允許的中心點範圍（取最嚴的一組） */
function centerBounds(
  frames: readonly FrameSpec[],
  imgW: number,
  imgH: number,
  zoom: number
): { halfW: number; halfH: number } {
  let halfW = 0;
  let halfH = 0;
  for (const f of frames) {
    const { relW, relH } = coverRatio(imgW, imgH, f.w, f.h);
    halfW = Math.max(halfW, 1 / (2 * zoom * relW));
    halfH = Math.max(halfH, 1 / (2 * zoom * relH));
  }
  return { halfW, halfH };
}

function clamp(n: number, min: number, max: number): number {
  return n < min ? min : n > max ? max : n;
}

/** 依「中心點＋縮放」把圖片畫進一張 target 尺寸的 canvas（與預覽同公式） */
function renderFrame(
  img: HTMLImageElement,
  frame: FrameSpec,
  cx: number,
  cy: number,
  zoom: number,
  /** 有透明通道（輸出 png）時不要填底色，否則 Logo 的去背會變成黑塊 */
  fillBackdrop = true
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = frame.w;
  canvas.height = frame.h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 2d context 不可用");

  const { relW, relH } = coverRatio(
    img.naturalWidth,
    img.naturalHeight,
    frame.w,
    frame.h
  );
  const dw = frame.w * zoom * relW;
  const dh = frame.h * zoom * relH;

  // 只在不透明圖（轉 jpeg）時填黑底：避免透明區被 jpeg 轉成白／雜色。
  // 透明圖走 png，填了反而會毀掉去背（Logo 最常見），所以直接跳過。
  if (fillBackdrop) {
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, frame.w, frame.h);
  }
  ctx.drawImage(img, frame.w / 2 - cx * dw, frame.h / 2 - cy * dh, dw, dh);
  return canvas;
}

/**
 * 原圖有沒有透明通道：把圖縮到 ≤48px 畫一次，掃 alpha。
 * 目的只是決定輸出 jpeg 還是 png（有透明就別壓成 jpeg 把底變黑）。
 */
function detectAlpha(img: HTMLImageElement): boolean {
  const size = 48;
  const ar = img.naturalWidth / img.naturalHeight;
  const w = ar >= 1 ? size : Math.max(1, Math.round(size * ar));
  const h = ar >= 1 ? Math.max(1, Math.round(size / ar)) : size;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  ctx.drawImage(img, 0, 0, w, h);
  try {
    const { data } = ctx.getImageData(0, 0, w, h);
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 250) return true;
    }
  } catch {
    // 跨網域／被瀏覽器擋讀像素時無法判斷 → 當作沒有透明通道
    return false;
  }
  return false;
}

function canvasToFile(
  canvas: HTMLCanvasElement,
  mime: string,
  name: string
): Promise<File | null> {
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => {
        resolve(blob ? new File([blob], name, { type: mime }) : null);
      },
      mime,
      0.9
    );
  });
}

export interface ImageCropDialogProps {
  /** 使用者剛選的原始檔 */
  file: File;
  mode: ImageCropMode;
  onCancel: () => void;
  onConfirm: (result: CropOutput) => void;
}

export function ImageCropDialog({
  file,
  mode,
  onCancel,
  onConfirm,
}: ImageCropDialogProps) {
  const frames = mode === "square" ? SQUARE_FRAMES : DUAL_FRAMES;

  /**
   * objectURL：在第一次渲染時建立，卸載時 revoke（避免記憶體持續增長）。
   * 呼叫端請用 `key` 讓換一張圖就換一個實例，這樣 URL 與視角都會重新開始，
   * 也不會出現「還在用上一張圖的 URL」。
   */
  const [src] = useState(() => URL.createObjectURL(file));
  useEffect(() => () => URL.revokeObjectURL(src), [src]);

  /** 已解碼的原圖（量 naturalWidth/Height 與輸出都靠它） */
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [meta, setMeta] = useState<{ w: number; h: number; alpha: boolean } | null>(
    null
  );
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const img = new Image();
    const handleLoad = () => {
      if (cancelled) return;
      imgRef.current = img;
      setMeta({
        w: img.naturalWidth,
        h: img.naturalHeight,
        alpha: detectAlpha(img),
      });
    };
    const handleError = () => {
      if (!cancelled) setLoadFailed(true);
    };

    img.addEventListener("load", handleLoad);
    img.addEventListener("error", handleError);
    img.src = src;

    return () => {
      cancelled = true;
      img.removeEventListener("load", handleLoad);
      img.removeEventListener("error", handleError);
    };
  }, [src]);

  /** 共用視角：cx/cy = 圖片中心（normalized 0–1）、zoom = 相對 cover 的倍率 */
  const [view, setView] = useState({ cx: 0.5, cy: 0.5, zoom: MIN_ZOOM });

  /**
   * 圖片解碼完成、按鈕可按時把焦點放到「完成裁剪」。
   * （useOverlay 開場會聚焦 [data-autofocus]，但按鈕在 meta 就緒前是 disabled，
   *   對 disabled 元素 focus() 無效，所以在這裡補一次。）
   */
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (meta) confirmRef.current?.focus();
  }, [meta]);

  const applyView = useCallback(
    (next: { cx: number; cy: number; zoom: number }) => {
      const zoom = clamp(next.zoom, MIN_ZOOM, MAX_ZOOM);
      if (!meta) {
        setView({ cx: 0.5, cy: 0.5, zoom });
        return;
      }
      const { halfW, halfH } = centerBounds(frames, meta.w, meta.h, zoom);
      setView({
        cx: clamp(next.cx, halfW, 1 - halfW),
        cy: clamp(next.cy, halfH, 1 - halfH),
        zoom,
      });
    },
    [frames, meta]
  );

  /* ---------------- 拖曳平移（任一框內拖＝兩個框同步） ---------------- */
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    cx: number;
    cy: number;
    zoom: number;
    boxW: number;
    boxH: number;
    relW: number;
    relH: number;
  } | null>(null);

  function onPointerDown(
    event: React.PointerEvent<HTMLDivElement>,
    frame: FrameSpec
  ) {
    if (!meta) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const { relW, relH } = coverRatio(meta.w, meta.h, frame.w, frame.h);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      cx: view.cx,
      cy: view.cy,
      zoom: view.zoom,
      boxW: rect.width,
      boxH: rect.height,
      relW,
      relH,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    // 圖片在這個框內的實際像素尺寸（與預覽同一條式子：frameW × zoom × relW）
    const dw = drag.boxW * drag.zoom * drag.relW;
    const dh = drag.boxH * drag.zoom * drag.relH;
    applyView({
      cx: drag.cx - (event.clientX - drag.startX) / dw,
      cy: drag.cy - (event.clientY - drag.startY) / dh,
      zoom: drag.zoom,
    });
  }

  function endDrag(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  /** 鍵盤也能平移：拖曳的替代操作（焦點在框上按方向鍵，Shift ＝大步） */
  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!meta) return;
    const step = event.shiftKey ? 0.05 : 0.01;
    const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
    const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
    if (dx === 0 && dy === 0) return;
    event.preventDefault();
    // 步長以「圖片自身的寬／高比例」計，所以兩個框按同一鍵的相對位移一致
    applyView({ cx: view.cx + dx, cy: view.cy + dy, zoom: view.zoom });
  }

  /* ---------------- 完成裁剪：輸出 File 交給呼叫端上傳 ---------------- */
  async function handleConfirm() {
    const img = imgRef.current;
    if (!img || !meta || busy) return;
    setBusy(true);
    setError(null);
    try {
      const mime = meta.alpha ? "image/png" : "image/jpeg";
      const ext = meta.alpha ? "png" : "jpg";
      const base = file.name.replace(/\.[^.]+$/, "").trim().slice(0, 60) || "image";

      const outputs: File[] = [];
      for (const frame of frames) {
        const canvas = renderFrame(img, frame, view.cx, view.cy, view.zoom, !meta.alpha);
        const out = await canvasToFile(
          canvas,
          mime,
          `${base}-${frame.w}x${frame.h}.${ext}`
        );
        if (!out) throw new Error("canvas toBlob 回傳 null");
        outputs.push(out);
      }

      onConfirm({ desktop: outputs[0], mobile: outputs[1] ?? null });
    } catch {
      setError(CROP_FAILED);
    } finally {
      setBusy(false);
    }
  }

  /* ---------------- 預覽框 ---------------- */
  function renderBox(frame: FrameSpec) {
    const rel = meta
      ? coverRatio(meta.w, meta.h, frame.w, frame.h)
      : { relW: 1, relH: 1 };
    const widthPct = 100 * view.zoom * rel.relW;
    const heightPct = 100 * view.zoom * rel.relH;

    return (
      <div key={frame.key} className="min-w-0">
        <div
          role="group"
          tabIndex={0}
          aria-label={frame.label}
          style={{ aspectRatio: `${frame.w} / ${frame.h}`, touchAction: "none" }}
          className="relative w-full cursor-grab overflow-hidden rounded-lg border border-ink-line bg-black/60 active:cursor-grabbing"
          onPointerDown={(event) => onPointerDown(event, frame)}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onKeyDown={onKeyDown}
        >
          {meta ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={src}
              alt=""
              draggable={false}
              className="absolute select-none"
              style={{
                width: `${widthPct}%`,
                height: `${heightPct}%`,
                left: `${50 - view.cx * widthPct}%`,
                top: `${50 - view.cy * heightPct}%`,
                maxWidth: "none",
              }}
            />
          ) : (
            <div className="absolute inset-0 flex items-center justify-center">
              <Loader2
                size={22}
                className={loadFailed ? "hidden" : "animate-spin text-white/60"}
              />
            </div>
          )}
        </div>
      </div>
    );
  }

  const ready = meta !== null;

  return (
    <AdminModal
      title="裁剪圖片"
      description="拖曳選取範圍；系統會同時輸出電腦與手機兩個尺寸"
      onClose={() => {
        if (!busy) onCancel();
      }}
      dismissible={!busy}
      width={mode === "square" ? "max-w-md" : "max-w-2xl"}
      footer={
        <>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="btn-base btn-ghost min-h-11 px-4 text-sm"
          >
            取消
          </button>
          <button
            type="button"
            ref={confirmRef}
            data-autofocus
            onClick={() => void handleConfirm()}
            disabled={busy || !ready}
            className="btn-base btn-vital min-h-11 px-4 text-sm"
          >
            {busy ? <Loader2 size={16} className="animate-spin" /> : "完成裁剪"}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <div
          className={
            mode === "square"
              ? "mx-auto w-full max-w-[240px]"
              : "grid grid-cols-1 gap-3 sm:grid-cols-[3fr_2fr]"
          }
        >
          {frames.map(renderBox)}
        </div>

        <input
          type="range"
          min={MIN_ZOOM}
          max={MAX_ZOOM}
          step={0.01}
          value={view.zoom}
          disabled={!ready || busy}
          aria-label="縮放"
          onChange={(event) =>
            applyView({ ...view, zoom: Number(event.target.value) })
          }
          className="block h-11 w-full accent-[var(--color-vital)]"
        />

        {(error || loadFailed) && (
          <p role="alert" className="text-xs leading-relaxed text-red-300">
            {error ?? CROP_FAILED}
          </p>
        )}
      </div>
    </AdminModal>
  );
}
