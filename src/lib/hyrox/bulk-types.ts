/**
 * src/lib/hyrox/bulk-types.ts — 待審核中心「批量審核」前後端共用型別與常數
 *
 * 規格：docs/plan-20261217-bulk-review.md §3.1–§3.4
 * 純型別＋常數，無任何 runtime 依賴（client 元件可直接 import）。
 *
 * Owner：白客（backend-engineer）
 */

/** 單次批量最多審核筆數（去重後） */
export const BULK_MAX_IDS = 50;
/** 請求 body 的 ids 原始陣列長度上限（去重前） */
export const BULK_RAW_IDS_MAX = 500;
/** 批量拒絕共用原因最少字元數（Array.from 計字） */
export const BULK_NOTE_MIN = 2;
/** 批量拒絕共用原因最多字元數（Array.from 計字） */
export const BULK_NOTE_MAX = 500;

/** 逐筆結果的錯誤碼（付款＋成績共用） */
export type BulkItemErrorCode =
  | "ALREADY_REVIEWED"
  | "NOT_FOUND"
  | "INVALID_DECISION"
  | "VALIDATION"
  | "FORBIDDEN"
  | "INTERNAL"
  | "SCHEMA_OUTDATED";

/** 批量端點回傳的單筆結果（成功：status（＋award）；失敗：code＋message（＋status）） */
export type BulkItemResult = {
  id: string;
  ok: boolean;
  code?: BulkItemErrorCode;
  message?: string;
  status?: string;
  award?: Record<string, unknown> | null;
};

export type PaymentBulkSummary = {
  total: number;
  succeeded: number;
  already_reviewed: number;
  failed: number;
  points_awarded: number;
};

export type ResultsBulkSummary = {
  total: number;
  succeeded: number;
  already_reviewed: number;
  failed: number;
};

export type PaymentBulkResponse = {
  ok: true;
  results: BulkItemResult[];
  summary: PaymentBulkSummary;
};

export type ResultsBulkResponse = {
  ok: true;
  results: BulkItemResult[];
  summary: ResultsBulkSummary;
};

/** POST /api/admin/hyrox/review/bulk 請求 body */
export type PaymentBulkRequest = {
  ids: string[];
  decision: "confirmed" | "rejected";
  note?: string;
};

/** POST /api/admin/hyrox/results/review/bulk 請求 body */
export type ResultsBulkRequest = {
  ids: string[];
  action: "approve" | "reject";
  admin_note?: string;
};
