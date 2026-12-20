/**
 * 跳脫並淨化用於 Supabase / PostgREST `ilike` 與 `.or()` 條件的搜尋關鍵字。
 *
 * 1. trim 並裁切至 maxLen 字元（預設 64）。
 * 2. 移除會破壞 PostgREST `.or()` / filter 語法的字元（`*`, `,`, `(`, `)`），並正規化空白。
 * 3. 跳脫 SQL LIKE 萬用字元與跳脫符：`\`、`%`、`_`。
 */
export function escapeIlike(raw: string, maxLen = 64): string {
  const limit = Number.isFinite(maxLen) && maxLen > 0 ? Math.trunc(maxLen) : 64;
  return raw
    .trim()
    .slice(0, limit)
    .replace(/[*,()]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\\/g, "\\\\")
    .replace(/%/g, "\\%")
    .replace(/_/g, "\\_");
}
