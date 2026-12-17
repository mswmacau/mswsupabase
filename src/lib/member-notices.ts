/**
 * 2026-12-17 「身份證後四位」清理通知：對象判斷（純函式）。
 * 條件全部成立先顯示：
 *  ① profile 物件真係有 `id_last4_notice_dismissed_at` 呢個 key（＝清理 SQL 已貼；未貼時 select("*") 唔會回呢個 key）
 *  ② 未關閉（dismissed_at 為 null／空）
 *  ③ 係受影響會員（id_last4_purged_at 有值）
 *  ④ 未填 Instagram（instagram 空白）
 */
export type IdLast4NoticeProfile = {
  id_last4_purged_at?: string | null;
  id_last4_notice_dismissed_at?: string | null;
  instagram?: string | null;
};

export function shouldShowIdLast4Notice(
  profile: IdLast4NoticeProfile | null | undefined
): boolean {
  if (!profile) return false;
  if (!Object.prototype.hasOwnProperty.call(profile, "id_last4_notice_dismissed_at")) return false;
  if (profile.id_last4_notice_dismissed_at) return false;
  if (!profile.id_last4_purged_at) return false;
  if ((profile.instagram ?? "").trim() !== "") return false;
  return true;
}
