"use client";

/**
 * src/components/admin/ImageCropDialog.tsx — 上傳前裁剪：一次裁出桌面＋手機兩個尺寸
 *
 * Owner：方砚（需求 2 前端）。對齊主理人 20261128 工單：
 *  - 文案凍結：本檔只出現「裁剪圖片」「拖曳選取範圍；系統會同時輸出電腦與手機兩個尺寸」
 *    「完成裁剪」「取消」四條；另加 aria-label（不算可見文案）。
 *    （2026-12-18 新增 "coach" 模式：dual／square 凍結不變；coach 新增描述 1 句
 *     「拖曳選取範圍；系統會同時輸出教練卡照片與頭像兩個尺寸」＋框標題 2 句。）
 *  - 操作模型：**每個框各自一份中心點與縮放值**（2026-12-03 ISSUE-28 改）。
 *    21:9 與 4:3 需要的取景本來就不同，共用一組 view 會讓其中一個框永遠取不到想要的範圍，
 *    而且當某軸「已填滿」時拖曳沒有反應、使用者會以為壞掉。現在各拖各的、各縮各的。
 *  - 輸出：dual → 1680×720 ＋ 1200×900；square → 1200×1200；
 *    coach → 900×1200（教練卡 3:4）＋ 512×512（頭像 1:1）；jpeg q0.9
 *    （原圖有透明通道改 png）。
 *  - `CropOutput` 形狀不變（不加新欄位）：coach 模式下 `desktop`＝教練卡照片、
 *    `mobile` 槽裝頭像（語意隨 mode 而定，見下方 CropOutput 註解）。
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
 * canvas 直接用目標像素（1680/720 等）。兩者是同一條式子的等比例縮放，
 * 所以「看到的就是輸出的」。物件定位（left/top 百分比）在 x 軸以框寬為基準、
 * y 軸以框高為基準，正好對應上面分開算的圖片寬／高。
 *
 * 【可平移範圍只看「自己那個框」】
 * 每個框的 relW/relH 不同 → 可平移範圍不同，所以夾取也用該框自己的界線：
 *   cx ∈ [ halfW, 1 − halfW ]，halfW = 1 / (2 × zoom × relW)
 * 當 zoom = 1 且 relW = 1（例如 21:9 的框裝 16:9 的圖）時 halfW = 0.5，
 * 該軸「完全沒有可移動空間」——這不是 bug，是 cover 語意的必然結果。
 * 這種軸會給回饋：游標變成 not-allowed、框下顯示一行提示（放大後就能動）。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { AdminModal } from "@/components/admin/ui";

/**
 * "dual"：21:9＋4:3 兩張（HYROX／橫幅輪播）；
 * "hero"：首頁全幅電影感背景 16:9（1920×1080）＋手機直式 3:4（900×1200）；
 * "square"：1:1 一張（Logo 用）；
 * "coach"：教練卡照片 3:4（900×1200）＋頭像 1:1（512×512）兩張
 */
export type ImageCropMode = "dual" | "hero" | "square" | "coach";

/**
 * 裁剪結果；desktop 一律有值。
 * mobile 的語意隨 mode：
 *   dual   → 手機版 4:3（1200×900）
 *   square → 一律 null
 *   coach  → 頭像 1:1（512×512）
 */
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
  /** 讀屏用短名（滑桿 aria-label）；不是可見文案 */
  short: string;
  /** 可見框標題（只在 coach 模式填；dual／square 唔填 → 唔渲染，維持原凍結文案） */
  caption?: string;
  /** 圓形參考線（只有頭像框 true） */
  round?: boolean;
}

const DUAL_FRAMES: readonly FrameSpec[] = [
  /*
   * 橫幅輪播（例如 HYROX 頁）維持 21:9 桌面 ＋ 4:3 手機。
   */
  { key: "desktop", w: 1680, h: 720, label: "電腦版 21:9 選取範圍", short: "電腦版" },
  { key: "mobile", w: 1200, h: 900, label: "手機版 4:3 選取範圍", short: "手機版" },
];

const HERO_FRAMES: readonly FrameSpec[] = [
  /*
   * 首頁全幅電影感 Hero 背景（Direction E）：
   *   · 電腦全幅 1440×812 ≈ 16:9（輸出 1920×1080 高清寬螢幕）
   *   · 手機全幅 390×780 直式取景，用 3:4 直式（輸出 900×1200）保留主體不裁切過頭
   */
  {
    key: "desktop",
    w: 1920,
    h: 1080,
    label: "電腦版全幅背景 16:9 選取範圍",
    short: "電腦版 16:9",
    caption: "電腦版全幅背景 16:9 · 輸出 1920×1080",
  },
  {
    key: "mobile",
    w: 900,
    h: 1200,
    label: "手機版全幅背景 3:4 直式選取範圍",
    short: "手機版 3:4",
    caption: "手機版全幅背景 3:4 直式 · 輸出 900×1200",
  },
];

const SQUARE_FRAMES: readonly FrameSpec[] = [
  { key: "square", w: 1200, h: 1200, label: "1:1 選取範圍", short: "1:1" },
];

const COACH_FRAMES: readonly FrameSpec[] = [
  // 教練卡照片：對應 /coaches 卡片 aspect-[3/4]，輸出 900×1200
  {
    key: "photo",
    w: 900,
    h: 1200,
    label: "教練卡照片 3:4 選取範圍",
    short: "教練卡照片",
    caption: "教練卡照片 3:4 · 輸出 900×1200",
  },
  // 頭像：前台頭像群 56px 圓形，輸出 512×512（≈9× 餘裕，2× 屏都清晰）
  {
    key: "avatar",
    w: 512,
    h: 512,
    label: "頭像 1:1 選取範圍",
    short: "頭像",
    caption: "頭像 1:1 · 輸出 512×512",
    round: true,
  },
];

/** 縮放範圍：1×（剛好填滿）～3× */
const MIN_ZOOM = 1;
const MAX_ZOOM = 3;

/** 浮點容差：可用位移小於這個值就當成「該軸已填滿」 */
const EPS = 1e-6;

/** 圖片讀取／輸出失敗時的提示。刻意沿用 AssetUploader 既有的同一句，不新增文案。 */
const CROP_FAILED = "上傳失敗，請稍後再試。";

/** 單一裁切框的視角：cx/cy = 圖片中心（normalized 0–1）、zoom = 相對 cover 的倍率 */
interface View {
  cx: number;
  cy: number;
  zoom: number;
}

const INITIAL_VIEW: View = { cx: 0.5, cy: 0.5, zoom: MIN_ZOOM };

/** 每個框一份初始視角（各自 zoom = 1、置中） */
function initialViews(frames: readonly FrameSpec[]): Record<string, View> {
  const out: Record<string, View> = {};
  for (const frame of frames) out[frame.key] = { ...INITIAL_VIEW };
  return out;
}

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

/**
 * 該框在該 zoom 下的「半個可平移範圍」。
 * halfW = 0.5 表示 cx 被鎖死在 0.5（該軸已填滿、無法左右移動）。
 */
function frameHalf(
  frame: FrameSpec,
  imgW: number,
  imgH: number,
  zoom: number
): { halfW: number; halfH: number } {
  const { relW, relH } = coverRatio(imgW, imgH, frame.w, frame.h);
  return {
    halfW: 1 / (2 * zoom * relW),
    halfH: 1 / (2 * zoom * relH),
  };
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
  const frames =
    mode === "square"
      ? SQUARE_FRAMES
      : mode === "coach"
        ? COACH_FRAMES
        : mode === "hero"
          ? HERO_FRAMES
          : DUAL_FRAMES;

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

  /**
   * 每個框各自一份視角（ISSUE-28）。key 為 frame.key：
   * dual → { desktop, mobile }；square → { square }。
   */
  const [views, setViews] = useState<Record<string, View>>(() =>
    initialViews(frames)
  );

  const viewOf = useCallback(
    (frame: FrameSpec): View => views[frame.key] ?? INITIAL_VIEW,
    [views]
  );

  /** 只改「這一個框」的視角，並用該框自己的界線夾取（不影響另一個框） */
  const setFrameView = useCallback(
    (frame: FrameSpec, next: View) => {
      const zoom = clamp(next.zoom, MIN_ZOOM, MAX_ZOOM);
      let cx = next.cx;
      let cy = next.cy;
      if (meta) {
        const { halfW, halfH } = frameHalf(frame, meta.w, meta.h, zoom);
        cx = clamp(next.cx, halfW, 1 - halfW);
        cy = clamp(next.cy, halfH, 1 - halfH);
      }
      setViews((prev) => {
        const current = prev[frame.key] ?? INITIAL_VIEW;
        if (current.cx === cx && current.cy === cy && current.zoom === zoom) {
          return prev;
        }
        return { ...prev, [frame.key]: { cx, cy, zoom } };
      });
    },
    [meta]
  );

  /**
   * 圖片解碼完成、按鈕可按時把焦點放到「完成裁剪」。
   * （useOverlay 開場會聚焦 [data-autofocus]，但按鈕在 meta 就緒前是 disabled，
   *   對 disabled 元素 focus() 無效，所以在這裡補一次。）
   */
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (meta) confirmRef.current?.focus();
  }, [meta]);

  /* ---------------- 拖曳平移（只動被拖的那個框） ---------------- */
  const dragRef = useRef<{
    pointerId: number;
    key: string;
    startX: number;
    startY: number;
    cx: number;
    cy: number;
    zoom: number;
    boxW: number;
    boxH: number;
    relW: number;
    relH: number;
    /** 該軸是否已填滿（移動不會有任何效果） */
    lockX: boolean;
    lockY: boolean;
  } | null>(null);

  /** 拖曳當下的「無效方向」回饋：哪個框、哪一軸（null＝目前拖的方向有效） */
  const [blocked, setBlocked] = useState<{
    key: string;
    axis: "x" | "y";
  } | null>(null);

  function onPointerDown(
    event: React.PointerEvent<HTMLDivElement>,
    frame: FrameSpec
  ) {
    if (!meta) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const { relW, relH } = coverRatio(meta.w, meta.h, frame.w, frame.h);
    const view = viewOf(frame);
    dragRef.current = {
      pointerId: event.pointerId,
      key: frame.key,
      startX: event.clientX,
      startY: event.clientY,
      cx: view.cx,
      cy: view.cy,
      zoom: view.zoom,
      boxW: rect.width,
      boxH: rect.height,
      relW,
      relH,
      lockX: 1 - 1 / (view.zoom * relW) <= EPS,
      lockY: 1 - 1 / (view.zoom * relH) <= EPS,
    };
    setBlocked(null);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;

    // 回饋：主要拖曳方向剛好落在「已填滿」的軸 → 游標改成 not-allowed，
    // 讓使用者知道「不是壞了，是這個比例沒有空間」，而不是默默沒反應。
    let axis: "x" | "y" | null = null;
    if (drag.lockX && drag.lockY) {
      axis = Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
    } else if (drag.lockX && Math.abs(dx) > Math.abs(dy)) {
      axis = "x";
    } else if (drag.lockY && Math.abs(dy) > Math.abs(dx)) {
      axis = "y";
    }
    setBlocked((prev) => {
      const nextBlocked = axis ? { key: drag.key, axis } : null;
      if (!prev && !nextBlocked) return prev;
      if (prev && nextBlocked && prev.key === nextBlocked.key && prev.axis === nextBlocked.axis) {
        return prev;
      }
      return nextBlocked;
    });

    const frame = frames.find((f) => f.key === drag.key);
    if (!frame) return;
    // 圖片在「這個框」內的實際像素尺寸（與預覽同一條式子：boxW × zoom × relW）
    const dw = drag.boxW * drag.zoom * drag.relW;
    const dh = drag.boxH * drag.zoom * drag.relH;
    setFrameView(frame, {
      cx: drag.cx - dx / dw,
      cy: drag.cy - dy / dh,
      zoom: drag.zoom,
    });
  }

  function endDrag(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setBlocked(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  /** 鍵盤也能平移：拖曳的替代操作（焦點在框上按方向鍵，Shift ＝大步） */
  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>, frame: FrameSpec) {
    if (!meta) return;
    const step = event.shiftKey ? 0.05 : 0.01;
    const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
    const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
    if (dx === 0 && dy === 0) return;
    event.preventDefault();
    const view = viewOf(frame);
    setFrameView(frame, { cx: view.cx + dx, cy: view.cy + dy, zoom: view.zoom });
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
        const view = viewOf(frame);
        const canvas = renderFrame(
          img,
          frame,
          view.cx,
          view.cy,
          view.zoom,
          !meta.alpha
        );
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
    const view = viewOf(frame);
    const rel = meta
      ? coverRatio(meta.w, meta.h, frame.w, frame.h)
      : { relW: 1, relH: 1 };
    const widthPct = 100 * view.zoom * rel.relW;
    const heightPct = 100 * view.zoom * rel.relH;

    const half = meta
      ? frameHalf(frame, meta.w, meta.h, view.zoom)
      : { halfW: 0.5, halfH: 0.5 };
    const lockX = 1 - 2 * half.halfW <= EPS;
    const lockY = 1 - 2 * half.halfH <= EPS;
    const blockedHere = blocked?.key === frame.key;

    const cursorClass = blockedHere
      ? "cursor-not-allowed active:cursor-not-allowed"
      : lockX && lockY
        ? "cursor-not-allowed active:cursor-not-allowed"
        : "cursor-grab active:cursor-grabbing";

    return (
      <div key={frame.key} className="min-w-0">
        {/* 框標題（只在 coach 模式；dual／square 唔填 caption → 唔渲染，維持原凍結文案） */}
        {frame.caption && (
          <p className="mb-1 text-[11px] font-bold leading-snug text-white/85">
            {frame.caption}
          </p>
        )}
        <div
          role="group"
          tabIndex={0}
          aria-label={frame.label}
          style={{ aspectRatio: `${frame.w} / ${frame.h}`, touchAction: "none" }}
          className={`relative w-full overflow-hidden rounded-lg border border-ink-line bg-black/60 ${cursorClass}`}
          onPointerDown={(event) => onPointerDown(event, frame)}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onKeyDown={(event) => onKeyDown(event, frame)}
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
          {/* 圓形參考線：只喺頭像框（round: true）。框外圍（圓以外）壓暗，突顯圓形裁切範圍 */}
          {frame.round && <i aria-hidden="true" className="crop-circle-guide" />}
        </div>

        {/* 該軸已填滿時的說明：拖了沒反應不是壞掉，是這個比例沒有空間 */}
        {meta && (lockX || lockY) && (
          <p className="mt-1 text-[11px] leading-snug text-white/45">
            {lockX && lockY
              ? "此比例下已填滿，無法左右或上下移動（可先放大）"
              : lockX
                ? "此比例下已填滿，無法左右移動（可先放大）"
                : "此比例下已填滿，無法上下移動（可先放大）"}
          </p>
        )}

        {/* 每個框自己的縮放滑桿：只縮放這個框 */}
        <input
          type="range"
          min={MIN_ZOOM}
          max={MAX_ZOOM}
          step={0.01}
          value={view.zoom}
          disabled={!meta || busy}
          aria-label={`${frame.short}縮放`}
          onChange={(event) =>
            setFrameView(frame, { ...view, zoom: Number(event.target.value) })
          }
          className="mt-1.5 block h-11 w-full accent-[var(--color-vital)]"
        />
      </div>
    );
  }

  const ready = meta !== null;

  return (
    <AdminModal
      title="裁剪圖片"
      description={
        mode === "coach"
          ? "拖曳選取範圍；系統會同時輸出教練卡照片與頭像兩個尺寸"
          : "拖曳選取範圍；系統會同時輸出電腦與手機兩個尺寸"
      }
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
              : mode === "coach"
                ? "grid grid-cols-1 gap-3 sm:grid-cols-[3fr_4fr]"
                : mode === "hero"
                  ? "grid grid-cols-1 items-start gap-4 sm:grid-cols-[16fr_9fr]"
                  : "grid grid-cols-1 gap-3 sm:grid-cols-[3fr_2fr]"
          }
        >
          {frames.map(renderBox)}
        </div>

        {(error || loadFailed) && (
          <p role="alert" className="text-xs leading-relaxed text-red-300">
            {error ?? CROP_FAILED}
          </p>
        )}
      </div>
    </AdminModal>
  );
}
