/**
 * src/lib/review/bulk-types.ts — 待審核中心「批量審核」擴充（跑步／簽到／兌換）前後端共用型別與常數
 *
 * 規格：docs/plan-20261218-bulk-review-extend.md §3.1、§3.2
 * 純型別＋常數，無任何 runtime 依賴（client 元件可直接 import）。
 * 本檔自足，**不 import** `src/lib/hyrox/bulk-types.ts`；兩檔常數口徑一致
 * （上限 50 筆／原始 ids 500／原因 2–500 字），改動時兩邊須同步。
 *
 * Owner：白客（backend-engineer）
 */

/** 單次批量最多審核筆數（去重後） */
export const REVIEW_BULK_MAX_IDS = 50;
/** 請求 body 的 ids 原始陣列長度上限（去重前） */
export const REVIEW_BULK_RAW_IDS_MAX = 500;
/** 批量駁回共用原因最少字元數（Array.from 計字） */
export const REVIEW_BULK_NOTE_MIN = 2;
/** 批量駁回共用原因最多字元數（Array.from 計字） */
export const REVIEW_BULK_NOTE_MAX = 500;

export type ReviewBulkErrorCode =
  | "ALREADY_REVIEWED"
  | "NOT_FOUND"
  | "SESSION_NOT_HELD"
  | "VALIDATION"
  | "FORBIDDEN"
  | "INTERNAL"
  | "SCHEMA_OUTDATED";

export type ReviewBulkItem = {
  id: string;
  ok: boolean;
  code?: ReviewBulkErrorCode;
  message?: string;
  status?: string;
  /** 跑步成功：km（僅 approve）；monthly_awarded；checkin_award（RPC 原值） */
  km?: number | null;
  monthly_awarded?: boolean;
  checkin_award?: Record<string, unknown> | null;
};

export type ReviewBulkSummary = {
  total: number; succeeded: number; already_reviewed: number; failed: number;
};
export type RunsBulkSummary = ReviewBulkSummary & {
  km_approved: number; monthly_awarded_count: number;
};
export type CheckinsBulkSummary = ReviewBulkSummary;
export type RedemptionsBulkSummary = ReviewBulkSummary & {
  approved: number; rejected: number; points_refunded: number;
};

/** POST /api/admin/review-run/bulk 與 /api/admin/review-checkin/bulk 請求 */
export type ApproveBulkRequest = { ids: string[]; approve: boolean; admin_note?: string };
/** POST /api/admin/redemptions/review/bulk 請求 */
export type RedemptionsBulkRequest = { ids: string[]; decision: "approved" | "rejected" };

export type RunsBulkResponse = { ok: true; results: ReviewBulkItem[]; summary: RunsBulkSummary };
export type CheckinsBulkResponse = { ok: true; results: ReviewBulkItem[]; summary: CheckinsBulkSummary };
export type RedemptionsBulkResponse = { ok: true; results: ReviewBulkItem[]; summary: RedemptionsBulkSummary };
