/**
 * src/app/admin/_components/adminModules.ts — 兩級管理員的「模組」定義與對照
 *
 * 為什麼要這一支：白客的 getMyAdminAccess() 回的是
 * `Record<13 個模組, 'full' | 'read' | 'none'>`，但側欄是「路徑」、
 * 頁面是「路徑」，兩邊都需要同一份對照才能一致。對照表只能有一份，
 * 否則側欄隱藏了、直接打 URL 還進得去（或反過來）。
 *
 * 純常數 + 純函式：server 與 client 都可以 import（AdminNav 是 client component）。
 */

/**
 * 型別來源：白客的 src/lib/admin-guard.ts（後端守衛與 SQL 都用同一份）。
 * 這裡用 `import type` 再轉出，**不自己重定義** —— 兩份型別一旦漂移，
 * 前端會對著不存在的模組名做判斷。
 */
import type { AdminModule, ModuleAccess } from "@/lib/admin-guard";

export type { AdminModule, ModuleAccess };

export type AdminAccess = Record<AdminModule, ModuleAccess>;

/** 模組中文名（拒訪卡與除錯訊息用，與側欄標籤一致） */
export const MODULE_LABELS: Record<AdminModule, string> = {
  analytics: "數據分析",
  schedule: "班表",
  events: "活動",
  members: "會員",
  review: "待審核",
  points: "積分與發券",
  rewards: "禮品",
  commerce: "兌換與商戶",
  content: "網站內容",
  slides: "首頁輪播",
  coaches: "教練",
  theme: "外觀設定",
  audit: "操作紀錄",
  errors: "錯誤記錄",
};

/**
 * 第一級（站主）：全部 full —— 只作為 AdminNav 的預設 prop（未傳 access 時）。
 *
 * ⚠️ 這裡刻意**不**再保留第二級矩陣與「全 none」兩張表：
 *   · 權限矩陣的唯一來源是後端的 migration-admin-levels.sql（admin_module_access）
 *     與 src/lib/queries.ts 的 getMyAdminAccess()
 *   · 前端留一份「第二級 = 哪些 full/read/none」的死常數，會讓人誤以為
 *     那是可以切換權限的開關，或以為存在某條繞過後端的路徑
 * 若日後真的需要在前端判斷特定級別，請從後端回傳的 access map 讀，不要複製矩陣。
 */
export const FULL_ACCESS: AdminAccess = {
  analytics: "full",
  schedule: "full",
  events: "full",
  members: "full",
  review: "full",
  points: "full",
  rewards: "full",
  commerce: "full",
  content: "full",
  slides: "full",
  coaches: "full",
  theme: "full",
  audit: "full",
  errors: "full",
};



/**
 * 側欄／子路由 → 模組。
 *
 * 13 個模組對 14 個側欄項目（多出來的是「今日工作台」，它不屬任何模組，
 * 一律顯示）。子路由歸父模組，避免「側欄看不到但直接打 URL 進得去」：
 *   · /admin/merchants、/admin/point-rules → commerce（商戶 PIN／積分規則）
 *   · /admin/hyrox → events（HYROX 是活動的分頁）
 *   · /admin/coupons、/admin/checkins、/admin/monthly → points（發券／簽到／月度達標）
 */
export const PATH_MODULE: Record<string, AdminModule> = {
  "/admin/analytics": "analytics",
  "/admin/schedule": "schedule",
  // 班表報名名單（2026-12-11）：與班表同一個模組。
  // 側欄沒有這個項目（由 /admin/schedule 每列與待審核頁進入），
  // 列在這裡是為了讓「路徑→模組」的對照保持完整。
  "/admin/schedule/roster": "schedule",
  "/admin/events": "events",
  // 賽事名單（HYROX 成績提交的下拉來源）與 HYROX 同一模組：
  // 兩者都是「活動」的子集，另開模組會多一個站主永遠不會單獨設定的權限格。
  "/admin/races": "events",
  "/admin/hyrox": "events",
  // 完賽榜類別管理（12 個比賽類別）：與 HYROX 同屬活動模組
  "/admin/hyrox-divisions": "events",
  // 活動名單（活動報名＋班表報名合併）：與活動同一模組
  "/admin/event-roster": "events",
  "/admin/members": "members",
  "/admin/review": "review",
  "/admin/points": "points",
  "/admin/coupons": "points",
  // 簽到確認頁的按鈕打 /api/admin/review-checkin（守衛 = review），
  // 不是 points。此頁已被 /admin/review?tab=checkins 吸收、僅保留舊書籤，
  // 但模組歸屬仍要與實際守衛一致，否則日後 points≠review 時會「進得去、按不了」。
  "/admin/checkins": "review",
  "/admin/monthly": "points",
  // 跑步審核：內容屬於「待審核」，與 /admin/review 同一個工作流
  "/admin/runs": "review",
  // 訓練場次（唯讀）：班表的唯讀檢視
  "/admin/sessions": "schedule",
  "/admin/rewards": "rewards",
  "/admin/redemptions": "commerce",
  "/admin/merchants": "commerce",
  // 積分規則的 API 是 authorizeModule("points")，頁面就跟著歸 points；
  // 之前歸 commerce 會造成「commerce=none 但 points=full 的人看不到這頁」
  "/admin/point-rules": "points",
  "/admin/content": "content",
  "/admin/slides": "slides",
  "/admin/coaches": "coaches",
  "/admin/site-settings": "theme",
  "/admin/audit-log": "audit",
  // 錯誤記錄（20261211）：第二級 read、第一級 full。列入對照表是為了讓
  // 側欄與「直接打 URL」用同一份判斷（頁面本身仍會自己做一次 canView）。
  "/admin/errors": "errors",
};

/**
 * 這個模組看不看得到（full / read 都算看得到，none 看不到）。
 *
 * ⚠️ 刻意寫成「白名單」（=== full || === read）而不是「黑名單」（!== none）：
 * 後端契約保證 13 個鍵齊全，但前端不該假設它一定拿得到——
 * 若 access[mod] 是 undefined（鍵名不符、map 不完整、RPC 版本不同），
 * `undefined !== "none"` 會是 **true → 放行**，那是 fail-open。
 * 白名單寫法下 undefined → false → 顯示拒訪卡（fail closed）。
 *
 * 這條對 audit 模組尤其關鍵：/admin/audit-log 是 server component 直查
 * admin_audit_log，**沒有對應的 API 守衛**，頁面這道判斷是唯一防線。
 */
export function canView(access: AdminAccess, mod: AdminModule): boolean {
  const level = access[mod];
  return level === "full" || level === "read";
}

/**
 * 這個模組是不是唯讀（不給寫入 UI）。
 *
 * 寫成「不是 full 就算唯讀」而不是「等於 read 才算唯讀」，是因為
 * undefined／未知值應該往保守方向倒：當成唯讀 → 少給一顆寫入按鈕；
 * 若寫成 `=== "read"`，未知值會回 false（當成可寫），那是寬鬆方向。
 * 呼叫端通常會先 canView 再問 isReadOnly，所以 "none" 走不到這裡，
 * 但順序若被改動，保守值也不會出事。
 */
export function isReadOnly(access: AdminAccess, mod: AdminModule): boolean {
  return access[mod] !== "full";
}
