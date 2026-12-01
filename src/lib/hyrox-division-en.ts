/**
 * src/lib/hyrox-division-en.ts — 類別英文名的唯一來源（2026-12-02 站主要求）
 *
 * 站主：「組別名稱在中文下方加入英文名備註」。
 * 中文主標一律用資料庫的 label（不動），英文只在下方以小字顯示。
 *
 * 為什麼要有對照表而不是用 DB 欄位：
 *   hyrox_divisions 目前沒有 en 欄位，且 code 是 FK 目標（白客：不可改名）。
 *   新增 4 類（men_double_pro／women_double_pro／men_relay／women_relay）尚未建立，
 *   這裡先把英文名備好；等 DB 建了、code 出現，就會自動對上，不用再改前端。
 */

export const DIVISION_EN: Record<string, string> = {
  men_open: "Open Men",
  men_open_pro: "Pro Men",
  women_open: "Open Women",
  women_open_pro: "Pro Women",
  men_double: "Doubles Men",
  men_double_pro: "Pro Doubles Men",
  women_double: "Doubles Women",
  women_double_pro: "Pro Doubles Women",
  mixed_double: "Mixed Doubles",
  mixed_relay: "Mixed Relay",
  // 接力單性別（DB 尚未建立；先備好，貼 SQL 後即可對上）
  men_relay: "Relay Men",
  women_relay: "Relay Women",
} as const;

/** 中文 label → code（DB 尚未建新 code 時的退路，避免英文小字整排空白） */
const LABEL_TO_CODE: Record<string, string> = {
  男子單人: "men_open",
  "男子單人 Pro": "men_open_pro",
  女子單人: "women_open",
  "女子單人 Pro": "women_open_pro",
  男子雙人: "men_double",
  "男子雙人 Pro": "men_double_pro",
  女子雙人: "women_double",
  "女子雙人 Pro": "women_double_pro",
  混合雙人: "mixed_double",
  混合四人: "mixed_relay",
};

/** 取英文副標：先看 code，再退回中文 label；都對不上回 null（不猜） */
export function divisionEn(code?: string | null, label?: string | null): string | null {
  if (code && DIVISION_EN[code]) return DIVISION_EN[code];
  if (label && LABEL_TO_CODE[label]) return DIVISION_EN[LABEL_TO_CODE[label]];
  return null;
}
