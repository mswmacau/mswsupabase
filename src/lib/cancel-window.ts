/**
 * src/lib/cancel-window.ts — 會員自行取消報名的截止線（2026-12-17）
 *
 * 規則（站主要求）：「活動開始前的一小時內不能取消（只能聯絡教練）」。
 *   · 開始時間 = 日期 + 開始時刻（澳門時區 UTC+8）
 *   · 截止 = 開始時間 − 1 小時；now >= 截止 → 不可取消
 *   · 沒有開始時刻（或自由文字，例：晚上七時）→ 以當日 23:59:59 為界，不誤擋
 *   · 沒有日期（例如日期待定）→ 不設截止（與 DB 的 member_cancel_event_registration 一致）
 *
 * 這支只給介面顯示用；真正的守門在 DB RPC（member_cancel_*）內，
 * 兩邊口徑一致（同一條「開始前 1 小時」）。
 */

/** 澳門時區固定 UTC+8（無夏令時間） */
const MACAU_OFFSET = "+08:00";

function parseClock(value: string | null | undefined): { h: number; m: number } | null {
  if (!value) return null;
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isInteger(h) || !Number.isInteger(m)) return null;
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return { h, m };
}

/**
 * 取消截止時間（Date，絕對時刻）。日期缺失或格式錯 → null（= 不設截止）。
 */
export function cancelDeadline(
  dateISO: string | null | undefined,
  startTime: string | null | undefined
): Date | null {
  const date = (dateISO ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;

  const clock = parseClock(startTime ?? null);
  const start = clock
    ? new Date(
        `${date}T${String(clock.h).padStart(2, "0")}:${String(clock.m).padStart(2, "0")}:00${MACAU_OFFSET}`
      )
    : new Date(`${date}T23:59:59${MACAU_OFFSET}`);

  if (Number.isNaN(start.getTime())) return null;
  return new Date(start.getTime() - 60 * 60 * 1000);
}

/** 現在是否已過取消截止線（true = 不可自行取消，只能聯絡教練） */
export function isCancelTooLate(
  dateISO: string | null | undefined,
  startTime: string | null | undefined,
  now: Date = new Date()
): boolean {
  const deadline = cancelDeadline(dateISO, startTime);
  if (!deadline) return false;
  return now.getTime() >= deadline.getTime();
}
