/**
 * src/components/fx/confetti.ts — 報名成功彩帶爆發（零第三方依賴，Canvas 2D）
 *
 * Owner：方硯（2026-12-18 站主需求 6）。對齊方案書 §5。
 *
 * 為什麼是 imperative 函式而不是 React 元件：
 *   五個成功處理器都在 async 函式裡、而且 A／B／C 成功後按鈕會即時被 React 換掉
 *   （unmount）。畫布是 **模組層單例、掛在 document.body**，不進 React 樹：
 *   router.refresh() 重繪、按鈕卸載都不影響它。
 *
 * 行為（12-18 站主調整後的定案）：
 *   · 96 片全部散開、飛走／淡出（總長 1.9 秒），**按鈕表面零彩帶停留**——
 *     本檔只有「爆炸初速＋重力＋阻力＋旋轉」四樣，沒有任何回落、停留、
 *     壓扁回彈或停駐錨點表面的分支／參數（§5.2 第二版）。
 *   · origin="center"（預設）：錨點正中心，角度 −150°～−30°（上拋扇形）。
 *   · origin="top"（成功卡模式）：爆發點改水平扇形 ±80°（左右雙向），
 *     避免粒子一飛出視窗上緣被裁掉。
 *
 * 安全閥（全部回 false 且什麼都不做）：
 *   · SSR（typeof document === "undefined"）
 *   · prefersReducedMotion()（重用 home/usePrefersReducedMotion 的純函式；
 *     不建立畫布、不跑 rAF）
 *   · document.visibilityState === "hidden"
 *   · 錨點不存在／量不到尺寸／CSS 變數讀不到顏色
 *   每次觸發先取消上一輪 rAF（連按只有一輪動畫）。
 */

import { prefersReducedMotion } from "@/components/fx/home/usePrefersReducedMotion";

export type ConfettiBurstOptions = {
  /** center（預設）＝錨點正中心；top ＝成功卡標題列，水平扇形 ±80° */
  origin?: "center" | "top";
  /** 粒子數，預設 96 */
  count?: number;
};

interface Particle {
  x0: number;
  y0: number;
  vx: number;
  vy: number;
  g: number;
  k: number;
  rot0: number;
  vr: number;
  w: number;
  h: number;
  circle: boolean;
  flip: number;
  phase: number;
  life: number;
  color: string;
}

interface Palette {
  colors: string[];
  white: string;
}

const CANVAS_ID = "msw-confetti-canvas";
/** 高於 Nav 的 z-50（見 RegisterBar 的層級註記）；pointer-events:none 不擋任何點擊 */
const Z_INDEX = 60;
const DEFAULT_COUNT = 96;
const MAX_COUNT = 240;
const BURST_MS = 1900;
const DEG = Math.PI / 180;

/** 顏色一律讀 CSS 變數（@theme 輸出的 --color-*），本檔不寫死任何 hex */
const COLOR_VARS = [
  "--color-vital",
  "--color-vital-bright",
  "--color-cobalt-bright",
  "--color-white",
  "--color-gold",
] as const;

/* ===================== 模組層單例狀態 ===================== */
let canvas: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;
let rafId = 0;
let dpr = 1;
let particles: Particle[] = [];
let resizeBound = false;

function readPalette(): Palette {
  const computed = window.getComputedStyle(document.documentElement);
  const colors: string[] = [];
  let white = "";
  for (const name of COLOR_VARS) {
    const value = computed.getPropertyValue(name).trim();
    if (!value) continue;
    colors.push(value);
    if (name === "--color-white") white = value;
  }
  if (!white) white = colors[0] ?? "";
  return { colors, white };
}

function sizeCanvas(): void {
  if (!canvas || !ctx) return;
  dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(window.innerWidth * dpr));
  canvas.height = Math.max(1, Math.round(window.innerHeight * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function ensureContext(): CanvasRenderingContext2D | null {
  if (!canvas) {
    const el = document.createElement("canvas");
    el.id = CANVAS_ID;
    el.setAttribute("aria-hidden", "true");
    el.style.position = "fixed";
    el.style.inset = "0";
    el.style.width = "100%";
    el.style.height = "100%";
    el.style.pointerEvents = "none";
    el.style.zIndex = String(Z_INDEX);
    document.body.appendChild(el);
    canvas = el;
  }
  ctx = canvas.getContext("2d");
  if (!ctx) return null;
  if (!resizeBound) {
    window.addEventListener("resize", sizeCanvas);
    resizeBound = true;
  }
  sizeCanvas();
  return ctx;
}

function stopLoop(): void {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
}

function clearCanvas(): void {
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
}

function clampCount(count: number | undefined): number {
  if (typeof count !== "number" || !Number.isFinite(count)) return DEFAULT_COUNT;
  return Math.max(1, Math.min(MAX_COUNT, Math.round(count)));
}

/** 依錨點 rect 產生一整批粒子（只有初速＋重力＋阻力＋旋轉，無任何停留分支） */
function createParticles(
  rect: DOMRect,
  origin: "center" | "top",
  count: number,
  palette: Palette
): Particle[] {
  const fromTop = origin === "top";
  const cx = rect.left + rect.width / 2;
  const cy = fromTop
    ? rect.top + Math.min(rect.height / 2, 80)
    : rect.top + rect.height / 2;
  const out: Particle[] = [];
  for (let i = 0; i < count; i += 1) {
    const angle = fromTop
      ? ((Math.random() < 0.5 ? 0 : 180) + (Math.random() * 2 - 1) * 80) * DEG
      : (-90 + (Math.random() * 2 - 1) * 60) * DEG;
    const speed = 380 + Math.random() * 640;
    const kind = Math.random();
    const circle = kind > 0.93;
    const w = circle
      ? 5 + Math.random() * 3
      : kind > 0.76
        ? 4 + Math.random() * 2
        : 7 + Math.random() * 8;
    const h = circle
      ? w
      : kind > 0.76
        ? 10 + Math.random() * 8
        : 4 + Math.random() * 4.5;
    out.push({
      x0: cx + (Math.random() * 2 - 1) * rect.width * 0.33,
      y0: cy + (Math.random() * 2 - 1) * rect.height * 0.2,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      g: 1750 + Math.random() * 500,
      k: 1.1 + Math.random() * 0.5,
      rot0: Math.random() * Math.PI * 2,
      vr: (Math.random() * 2 - 1) * 11,
      w,
      h,
      circle,
      flip: 5 + Math.random() * 10,
      phase: Math.random() * Math.PI * 2,
      life: 1.15 + Math.random() * 0.75,
      color: palette.colors[Math.floor(Math.random() * palette.colors.length)],
    });
  }
  return out;
}

/**
 * 畫一格（t＝秒）。每片粒子：指數衰減阻力下的位移 ＋ 0.5·g·t² 重力、
 * 旋轉 ＋ 翻面 flutter（cos）、末 38% 線性淡出。
 * 變換矩陣直接寫入 setTransform（不使用畫布狀態堆疊）。
 */
function drawFrame(t: number, white: string): void {
  const c = ctx;
  if (!c) return;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, window.innerWidth, window.innerHeight);
  for (const p of particles) {
    if (t > p.life) continue;
    const decay = Math.exp(-p.k * t);
    const x = p.x0 + (p.vx * (1 - decay)) / p.k;
    const y = p.y0 + (p.vy * (1 - decay)) / p.k + 0.5 * p.g * t * t;
    const fadeStart = p.life * 0.62;
    const alpha =
      t < fadeStart ? 1 : Math.max(0, 1 - (t - fadeStart) / (p.life - fadeStart));
    if (alpha <= 0.01) continue;
    const rot = p.rot0 + p.vr * t;
    const flutter = p.circle
      ? 1
      : 0.32 + 0.68 * Math.abs(Math.cos(t * p.flip + p.phase));
    const cos = Math.cos(rot) * dpr;
    const sin = Math.sin(rot) * dpr;
    c.globalAlpha = alpha;
    c.setTransform(cos, sin, -sin * flutter, cos * flutter, x * dpr, y * dpr);
    c.fillStyle = p.color;
    if (p.circle) {
      c.beginPath();
      c.arc(0, 0, p.w / 2, 0, Math.PI * 2);
      c.fill();
    } else {
      c.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      c.globalAlpha = alpha * 0.22;
      c.fillStyle = white || p.color;
      c.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * 0.4);
    }
  }
  c.globalAlpha = 1;
}

/**
 * 由 anchor 的位置引爆彩帶。
 * SSR／reduced-motion／頁面不可見時回 false 且什麼都不做。
 */
export function fireConfettiFrom(
  anchor: Element | null | undefined,
  options: ConfettiBurstOptions = {}
): boolean {
  if (typeof document === "undefined") return false;
  if (prefersReducedMotion()) return false;
  if (document.visibilityState === "hidden") return false;
  if (!anchor) return false;
  const rect = anchor.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;

  const palette = readPalette();
  if (palette.colors.length === 0) return false;

  const origin = options.origin === "top" ? "top" : "center";
  const count = clampCount(options.count);

  stopLoop();
  if (!ensureContext()) return false;
  clearCanvas();

  particles = createParticles(rect, origin, count, palette);
  const white = palette.white;
  const start = performance.now();

  const step = (now: number) => {
    const t = (now - start) / 1000;
    if (t >= BURST_MS / 1000) {
      rafId = 0;
      particles = [];
      clearCanvas();
      return;
    }
    drawFrame(t, white);
    rafId = requestAnimationFrame(step);
  };
  rafId = requestAnimationFrame(step);
  return true;
}
