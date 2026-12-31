/**
 * src/lib/schedule-colors.ts — 月曆課程色票唯一來源（前後台共用）
 *
 * 設計原則（深色底 #0f0f0f 上一眼分辨、零近似撞色）：
 *   · 保留原有 6 色（blue / green / amber / teal / violet / orange），
 *     既有課程與圖例 100% 不變動。
 *   · 新增 8 種在色相環（360°）與明度上明確拉開的高對比專屬色：
 *     正紅（crimson）、冰青（cyan）、檸檬黃（yellow）、粉玫（pink）、
 *     螢光萊姆（lime）、淺薰衣草（lavender）、銀白（silver）、古銅棕（bronze）。
 *   · 刻意避開「比賽」專屬洋紅 #D946EF（race），不會與賽事混淆。
 *   · 同一時間每個啟用課程應使用不同顏色；後台 UI 與 API 雙重鎖定避免重複。
 */

export interface ScheduleColorDef {
  key: string;
  label: string;
  hex: string;
}

export const SCHEDULE_COLORS: readonly ScheduleColorDef[] = [
  // 原有 6 色
  { key: "blue", label: "鈷藍", hex: "#378ADD" },
  { key: "green", label: "草綠", hex: "#639922" },
  { key: "amber", label: "金琥珀", hex: "#EF9F27" },
  { key: "teal", label: "翡翠青", hex: "#1D9E75" },
  { key: "violet", label: "靛紫", hex: "#534AB7" },
  { key: "orange", label: "亮橙", hex: "#F9761F" },
  // 新增 8 種高對比專屬色（色相與明度完全錯開，且避開賽事洋紅 #D946EF）
  { key: "crimson", label: "正紅", hex: "#E11D48" },
  { key: "cyan", label: "冰青", hex: "#22D3EE" },
  { key: "yellow", label: "檸檬黃", hex: "#FACC15" },
  { key: "pink", label: "粉玫", hex: "#F472B6" },
  { key: "lime", label: "螢光綠", hex: "#A3E635" },
  { key: "lavender", label: "淺薰紫", hex: "#C4B5FD" },
  { key: "silver", label: "銀白", hex: "#E2E8F0" },
  { key: "bronze", label: "古銅棕", hex: "#B45309" },
] as const;

export const SCHEDULE_RACE_HEX = "#D946EF";
export const SCHEDULE_NEUTRAL_HEX = "#9ca3af";

const HEX_BY_KEY: Record<string, string> = {
  ...Object.fromEntries(SCHEDULE_COLORS.map((c) => [c.key, c.hex])),
  // 舊別名相容
  purple: "#534AB7",
  red: "#E11D48",
  rose: "#F472B6",
  gray: "#9ca3af",
  grey: "#9ca3af",
  race: SCHEDULE_RACE_HEX,
};

const LABEL_BY_KEY: Record<string, string> = Object.fromEntries(
  SCHEDULE_COLORS.map((c) => [c.key, c.label])
);

export function resolveScheduleColorHex(key: string | null | undefined): string {
  if (!key) return SCHEDULE_NEUTRAL_HEX;
  return HEX_BY_KEY[key.trim().toLowerCase()] ?? SCHEDULE_NEUTRAL_HEX;
}

export function getScheduleColorLabel(key: string | null | undefined): string {
  if (!key) return "未指定";
  const norm = key.trim().toLowerCase();
  return LABEL_BY_KEY[norm] ?? norm;
}

export function scheduleColorOrder(key: string): number {
  const norm = key.trim().toLowerCase();
  const idx = SCHEDULE_COLORS.findIndex((c) => c.key === norm);
  return idx >= 0 ? idx : 999;
}
