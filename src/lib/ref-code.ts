/**
 * src/lib/ref-code.ts — 報名編號（M-09）
 *
 * 為什麼需要：報名成功後，系統沒有任何郵件或站內通知，成功卡也只有一句
 * 「管理員會在核對轉帳截圖後更新狀態」。會員離開頁面就無法證明自己報過名，
 * 只好重複轉帳或私訊查詢。
 *
 * 做法：由報名列 id（uuid）推出一組人類可讀、可對帳的短編號，不新增欄位、
 * 不改 DB、不需要 migration：
 *   "3f9c1a2b-...." → "MSW-3F9C1A2B"
 *
 * 安全性：id 本身是 uuid，前 8 位十六進位只有 32 bits，但這組編號
 * 只用來「對帳時報給管理員聽」，不是存取憑證——任何頁面都不會用編號查資料，
 * 後台仍以 uuid 操作。因此即使被看到也不構成越權。
 *
 * 顯示位置：報名成功卡、會員中心／HYROX 頁的「你已報名」卡。
 */

export function registrationRef(id: string | null | undefined): string | null {
  const raw = String(id ?? "").replace(/-/g, "").trim();
  if (raw.length < 8) return null;
  return `MSW-${raw.slice(0, 8).toUpperCase()}`;
}
