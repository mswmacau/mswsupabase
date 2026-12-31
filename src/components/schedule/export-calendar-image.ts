"use client";

import type { ScheduleLegendItem } from "@/lib/types";
import { legendText } from "./ScheduleLegend";
import {
  RACE_LABEL,
  WEEKDAY_LABELS,
  colorHex,
  formatMonthTitle,
  sessionAccentHex,
  type ScheduleDay,
  type ScheduleSessionView,
} from "./schedule-utils";

export interface ExportCalendarOptions {
  year: number;
  month: number;
  headingSuffix: string;
  days: ScheduleDay[];
  legend: ScheduleLegendItem[];
  classesByColor?: Record<string, string[]>;
}

const FONT_STACK =
  '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", system-ui, -apple-system, sans-serif';

/** Hex (#RRGGBB) → rgba(...) */
function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "").trim();
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean;
  const num = Number.parseInt(full, 16);
  if (!Number.isFinite(num)) return `rgba(156, 163, 175, ${alpha})`;
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** 依寬度逐字換行（支援中英文混合，不截字） */
function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const lines: string[] = [];
  let current = "";
  for (const ch of Array.from(text)) {
    const candidate = current + ch;
    if (current && ctx.measureText(candidate).width > maxWidth) {
      lines.push(current);
      current = ch === " " ? "" : ch;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [""];
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

interface MeasuredCard {
  session: ScheduleSessionView;
  timeText: string;
  badgeText: string | null;
  titleLines: string[];
  height: number;
}

/**
 * 將完整展開的整月班表繪製成高解析度 PNG 並觸發下載。
 *
 * 刻意用原生 Canvas 2D 繪製而非 html2canvas：
 *   · 不受 Tailwind v4 oklab/color-mix 相容問題影響
 *   · 手機與桌面固定輸出 1680px 寬（2x Retina = 3360px 畫布，轉成 1680px 高清 PNG）
 *   · 每一週自動依當週最滿的一格動態撐高，保證文字完整呈現不截斷、不重疊
 */
export async function exportScheduleCalendarPng(
  opts: ExportCalendarOptions
): Promise<void> {
  const { year, month, headingSuffix, days, legend, classesByColor } = opts;

  if (typeof document === "undefined") return;
  if (document.fonts?.ready) {
    await document.fonts.ready.catch(() => {});
  }

  const width = 1680;
  const padX = 48;
  const padTop = 44;
  const padBottom = 40;
  const gridWidth = width - padX * 2;
  const colW = gridWidth / 7;
  const cellPadX = 10;
  const cellPadY = 10;
  const cardGap = 6;
  const cardPadX = 9;
  const cardPadY = 7;
  const titleLineH = 19;
  const headerBlockH = 82;
  const weekdayHeaderH = 42;
  const footerH = 46;

  // 先建立暫存 canvas 進行排版量測
  const measureCanvas = document.createElement("canvas");
  measureCanvas.width = 16;
  measureCanvas.height = 16;
  const mctx = measureCanvas.getContext("2d");
  if (!mctx) throw new Error("無法初始化圖片畫布。");

  /* ---- 1. 量測圖例高度（自動換行） ---- */
  mctx.font = `600 16px ${FONT_STACK}`;
  const legendPrepared = legend.map((item) => {
    const label = legendText(item, classesByColor);
    const textW = mctx.measureText(label).width;
    return {
      color: colorHex(item.color_key),
      label,
      totalW: 16 + 8 + textW + 24,
    };
  });

  type LegendPlaced = { x: number; y: number; color: string; label: string };
  const legendPlaced: LegendPlaced[] = [];
  let legX = padX;
  let legY = 0;
  const legendRowH = 28;
  for (const item of legendPrepared) {
    if (legX > padX && legX + item.totalW > width - padX) {
      legX = padX;
      legY += legendRowH;
    }
    legendPlaced.push({ x: legX, y: legY, color: item.color, label: item.label });
    legX += item.totalW;
  }
  const legendBlockH =
    legendPrepared.length > 0 ? legY + legendRowH + 16 : 0;

  /* ---- 2. 量測每一週（每列 7 格）的動態高度 ---- */
  const weekCount = Math.ceil(days.length / 7);
  const measuredByDay = new Map<string, MeasuredCard[]>();
  const weekHeights: number[] = [];
  const cardTextMaxW = colW - cellPadX * 2 - cardPadX * 2 - 6;

  for (let w = 0; w < weekCount; w += 1) {
    let maxRowH = 112;
    for (let c = 0; c < 7; c += 1) {
      const day = days[w * 7 + c];
      if (!day) continue;
      const cards: MeasuredCard[] = [];
      let contentH = cellPadY + 28; // 日期列高度

      for (const s of day.sessions) {
        const timeText = s.startTime ?? (s.kind === "race" ? "全天" : "待定");
        const badgeText =
          s.status === "cancelled"
            ? "已取消"
            : s.kind === "race"
              ? RACE_LABEL
              : s.paid
                ? "付費"
                : null;

        mctx.font = `700 14px ${FONT_STACK}`;
        const titleLines = wrapText(mctx, s.title, cardTextMaxW);
        // 第 1 列：時間 (+ 徽章) 17px；接著標題每行 19px
        const cardH = cardPadY * 2 + 17 + titleLines.length * titleLineH;
        cards.push({ session: s, timeText, badgeText, titleLines, height: cardH });
        contentH += cardH + cardGap;
      }

      if (day.sessions.length > 0) {
        contentH += cellPadY - cardGap;
      } else {
        contentH += cellPadY;
      }

      measuredByDay.set(day.date, cards);
      if (contentH > maxRowH) maxRowH = contentH;
    }
    weekHeights.push(maxRowH);
  }

  const totalGridH =
    weekdayHeaderH + weekHeights.reduce((sum, h) => sum + h, 0);
  const totalHeight =
    padTop + headerBlockH + legendBlockH + totalGridH + footerH + padBottom;

  /* ---- 3. 建立正式輸出畫布（2x 清晰度，縮放繪製） ---- */
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = totalHeight * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("無法建立輸出圖片畫布。");
  ctx.scale(scale, scale);

  // 背景
  ctx.fillStyle = "#0b0b0c";
  ctx.fillRect(0, 0, width, totalHeight);

  // 頂部紅條點綴
  ctx.fillStyle = "#dc2626";
  ctx.fillRect(0, 0, width, 6);

  /* ---- 4. 品牌標頭與月份標題 ---- */
  let cursorY = padTop;
  ctx.fillStyle = "#dc2626";
  ctx.fillRect(padX, cursorY + 4, 5, 52);

  ctx.font = `700 13px ${FONT_STACK}`;
  ctx.fillStyle = "rgba(255,255,255,0.52)";
  ctx.textBaseline = "top";
  ctx.fillText("MSW 街健館 · MACAU STREET WORKOUT", padX + 18, cursorY + 2);

  const titleText = `${formatMonthTitle(year, month)}${headingSuffix || "班表"}`;
  ctx.font = `900 34px ${FONT_STACK}`;
  ctx.fillStyle = "#ffffff";
  ctx.fillText(titleText, padX + 18, cursorY + 22);

  // 右側小標
  ctx.font = `600 14px ${FONT_STACK}`;
  ctx.fillStyle = "rgba(255,255,255,0.45)";
  const rightTag = "完整月曆表";
  const rightTagW = ctx.measureText(rightTag).width;
  ctx.fillText(rightTag, width - padX - rightTagW, cursorY + 34);

  cursorY += headerBlockH;

  /* ---- 5. 顏色圖例 ---- */
  if (legendPlaced.length > 0) {
    ctx.font = `600 16px ${FONT_STACK}`;
    ctx.textBaseline = "middle";
    for (const item of legendPlaced) {
      const yMid = cursorY + item.y + 11;
      drawRoundedRect(ctx, item.x, yMid - 6, 13, 13, 3);
      ctx.fillStyle = item.color;
      ctx.fill();

      ctx.fillStyle = "rgba(255,255,255,0.82)";
      ctx.fillText(item.label, item.x + 20, yMid + 1);
    }
    cursorY += legendBlockH;
  }

  /* ---- 6. 星期表頭 ---- */
  const gridTop = cursorY;
  ctx.fillStyle = "#151518";
  ctx.fillRect(padX, gridTop, gridWidth, weekdayHeaderH);

  ctx.strokeStyle = "rgba(255,255,255,0.14)";
  ctx.lineWidth = 1;
  ctx.strokeRect(padX + 0.5, gridTop + 0.5, gridWidth - 1, totalGridH - 1);

  ctx.font = `700 15px ${FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let c = 0; c < 7; c += 1) {
    const cx = padX + c * colW;
    if (c > 0) {
      ctx.beginPath();
      ctx.moveTo(cx + 0.5, gridTop);
      ctx.lineTo(cx + 0.5, gridTop + totalGridH);
      ctx.strokeStyle = "rgba(255,255,255,0.1)";
      ctx.stroke();
    }
    ctx.fillStyle = c >= 5 ? "#f87171" : "rgba(255,255,255,0.72)";
    ctx.fillText(`週${WEEKDAY_LABELS[c]}`, cx + colW / 2, gridTop + weekdayHeaderH / 2);
  }

  ctx.beginPath();
  ctx.moveTo(padX, gridTop + weekdayHeaderH + 0.5);
  ctx.lineTo(padX + gridWidth, gridTop + weekdayHeaderH + 0.5);
  ctx.strokeStyle = "rgba(255,255,255,0.14)";
  ctx.stroke();

  /* ---- 7. 繪製每一格日期與完整課程／賽事卡片 ---- */
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  let rowTop = gridTop + weekdayHeaderH;

  for (let w = 0; w < weekCount; w += 1) {
    const rowH = weekHeights[w];

    if (w > 0) {
      ctx.beginPath();
      ctx.moveTo(padX, rowTop + 0.5);
      ctx.lineTo(padX + gridWidth, rowTop + 0.5);
      ctx.strokeStyle = "rgba(255,255,255,0.1)";
      ctx.stroke();
    }

    for (let c = 0; c < 7; c += 1) {
      const day = days[w * 7 + c];
      if (!day) continue;

      const cellX = padX + c * colW;
      const cellY = rowTop;

      // 儲存格背景
      if (day.isToday) {
        ctx.fillStyle = "rgba(37, 99, 235, 0.14)";
        ctx.fillRect(cellX + 1, cellY + 1, colW - 2, rowH - 2);
      } else if (day.inMonth) {
        ctx.fillStyle = "#111114";
        ctx.fillRect(cellX + 1, cellY + 1, colW - 2, rowH - 2);
      } else {
        ctx.fillStyle = "#0b0b0c";
        ctx.fillRect(cellX + 1, cellY + 1, colW - 2, rowH - 2);
      }

      // 日期數字
      const dayNum = String(Number(day.date.slice(8, 10)));
      ctx.font = `800 16px ${FONT_STACK}`;
      ctx.fillStyle = day.isToday
        ? "#f87171"
        : day.inMonth
          ? "rgba(255,255,255,0.88)"
          : "rgba(255,255,255,0.22)";
      ctx.fillText(dayNum, cellX + cellPadX, cellY + cellPadY);

      if (day.isToday) {
        ctx.font = `700 11px ${FONT_STACK}`;
        ctx.fillStyle = "#f87171";
        ctx.fillText("今天", cellX + cellPadX + 26, cellY + cellPadY + 3);
      }

      // 當日每張卡片
      const cards = measuredByDay.get(day.date) ?? [];
      let cardY = cellY + cellPadY + 26;
      const cardW = colW - cellPadX * 2;

      for (const card of cards) {
        const accent = sessionAccentHex(card.session);
        const cancelled = card.session.status === "cancelled";

        // 卡片底色
        drawRoundedRect(ctx, cellX + cellPadX, cardY, cardW, card.height, 4);
        ctx.fillStyle = cancelled
          ? "rgba(156, 163, 175, 0.1)"
          : hexToRgba(accent, 0.18);
        ctx.fill();

        // 左側 4px 色條
        ctx.fillStyle = accent;
        ctx.fillRect(cellX + cellPadX, cardY, 4, card.height);

        // 時間列
        const textX = cellX + cellPadX + 4 + cardPadX;
        const metaY = cardY + cardPadY;
        ctx.font = `600 12px ${FONT_STACK}`;
        ctx.fillStyle = cancelled
          ? "rgba(255,255,255,0.4)"
          : "rgba(255,255,255,0.72)";
        ctx.fillText(card.timeText, textX, metaY);

        // 徽章（比賽 / 付費 / 已取消）
        if (card.badgeText) {
          ctx.font = `700 11px ${FONT_STACK}`;
          const badgeW = ctx.measureText(card.badgeText).width + 8;
          const badgeX = cellX + cellPadX + cardW - badgeW - 6;
          drawRoundedRect(ctx, badgeX, metaY - 1, badgeW, 15, 3);
          ctx.fillStyle = cancelled
            ? "rgba(255,255,255,0.12)"
            : hexToRgba(accent, 0.28);
          ctx.fill();
          ctx.fillStyle = cancelled ? "rgba(255,255,255,0.65)" : "#ffffff";
          ctx.fillText(card.badgeText, badgeX + 4, metaY + 1);
        }

        // 完整課名／賽事名（自動換行）
        ctx.font = `700 14px ${FONT_STACK}`;
        ctx.fillStyle = cancelled ? "rgba(255,255,255,0.42)" : "#ffffff";
        let lineY = metaY + 17;
        for (const line of card.titleLines) {
          ctx.fillText(line, textX, lineY);
          lineY += titleLineH;
        }

        cardY += card.height + cardGap;
      }
    }

    rowTop += rowH;
  }

  /* ---- 8. 頁尾 ---- */
  const footerY = gridTop + totalGridH + 18;
  ctx.font = `600 14px ${FONT_STACK}`;
  ctx.fillStyle = "rgba(255,255,255,0.42)";
  ctx.fillText("www.mswmacau.com · 澳門街健館 MSW", padX, footerY);

  const note = "實際場次與名額以網站最新公告為準";
  const noteW = ctx.measureText(note).width;
  ctx.fillText(note, width - padX - noteW, footerY);

  /* ---- 9. 轉成 PNG 下載 ---- */
  const filename = `MSW-${year}年${month}月${headingSuffix || "班表"}.png`;
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png")
  );
  if (!blob) throw new Error("圖片產生失敗，請稍後再試。");

  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } finally {
    // 延遲回收，確保行動端瀏覽器完成下載觸發
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
}
