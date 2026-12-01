/**
 * src/lib/hyrox-extra-metrics.ts — 完賽數據（名次／分段構成／配速）的唯一驗證口徑
 *
 * 背景（ISSUE-86）：審核報告指出「排名、總時間構成（RUNNING／FUNCTIONAL／
 * ROXZONE）、配速」都無處可存。做法不是開 6 個欄位，而是一個 jsonb：
 *   { "ov_rank": 94, "ag_rank": 18, "running_seconds": 2643,
 *     "functional_seconds": 2377, "roxzone_seconds": 551,
 *     "avg_pace_seconds_per_km": 291 }
 * 全部可選，缺就不放（不要塞 0——0 與「沒有這個值」在榜單上意義完全不同）。
 *
 * 與 DB 觸發器（migration-20261202-extra-metrics.sql）同一個白名單與值域。
 * 沒有任何 server-only import，client 可安全引用。
 *
 * Owner：白客（backend-engineer）｜需求：ISSUE-86（2026-12-02）
 */

/** 六個允許的 key（順序即表單顯示順序） */
export const EXTRA_METRIC_KEYS = [
  "ov_rank",
  "ag_rank",
  "running_seconds",
  "functional_seconds",
  "roxzone_seconds",
  "avg_pace_seconds_per_km",
] as const;

export type ExtraMetricKey = (typeof EXTRA_METRIC_KEYS)[number];

/** key → 中文標籤（後台顯示與稽核摘要共用，避免各寫一份） */
export const EXTRA_METRIC_LABELS: Record<ExtraMetricKey, string> = {
  ov_rank: "總排名",
  ag_rank: "年齡組排名",
  running_seconds: "跑步時間",
  functional_seconds: "體能站時間",
  roxzone_seconds: "Roxzone",
  avg_pace_seconds_per_km: "平均配速",
};

/** 每個 key 的合理上限（秒數上限 24 小時、名次上限 99999） */
const MAX_BY_KEY: Record<ExtraMetricKey, number> = {
  ov_rank: 99999,
  ag_rank: 99999,
  running_seconds: 86400,
  functional_seconds: 86400,
  roxzone_seconds: 86400,
  avg_pace_seconds_per_km: 3600,
};

export type ExtraMetricsResult =
  | { ok: true; value: Record<string, number> | null }
  | { ok: false; error: string; key?: string };

/**
 * 驗證並正規化 `extra_metrics`（會員提交與管理端 PATCH 共用）。
 *
 * 規則（與 DB 觸發器逐條對應）：
 *   · 只收上面 6 個 key；未知 key **明確報錯並指出 key**
 *   · 值必須是正整數（≥1）；字串（"94"）、小數、0、負數一律不收
 *   · 名次 ≤ 99999、秒數 ≤ 86400、配速 ≤ 3600
 *   · 全空（undefined／null／{}）→ value = null（DB 存 NULL）
 */
export function normalizeExtraMetrics(raw: unknown): ExtraMetricsResult {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "完賽數據格式錯誤：必須是物件。" };
  }

  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length === 0) return { ok: true, value: null };

  const out: Record<string, number> = {};

  for (const [key, value] of entries) {
    if (!(EXTRA_METRIC_KEYS as readonly string[]).includes(key)) {
      return {
        ok: false,
        key,
        error: `未知的完賽數據欄位「${key}」。`,
      };
    }
    const k = key as ExtraMetricKey;
    const label = EXTRA_METRIC_LABELS[k];

    if (typeof value !== "number" || !Number.isFinite(value)) {
      return { ok: false, key, error: `「${label}」必須是數字（整數）。` };
    }
    if (!Number.isInteger(value) || value < 1 || value > MAX_BY_KEY[k]) {
      return {
        ok: false,
        key,
        error: `「${label}」必須是 1–${MAX_BY_KEY[k]} 的整數。`,
      };
    }
    out[k] = value;
  }

  return { ok: true, value: out };
}

/** 已填幾個欄位（稽核摘要用） */
export function countFilledMetrics(
  value: Record<string, number> | null | undefined
): number {
  if (!value) return 0;
  return EXTRA_METRIC_KEYS.filter((k) => typeof value[k] === "number").length;
}
