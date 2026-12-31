/**
 * src/lib/race-notices.ts — 賽事「注意事項／賽前須知」多項目序列化與解析
 *
 * 儲存於既有的 `events.body` 欄位（`MSW_RACE_NOTICES_V1:` 前綴 + JSON 陣列）：
 *   · 零 SQL migration，所有既有與日後新增的賽事（含複製賽事）立即具備此功能。
 *   · 向下相容：舊純文字 `events.body`（無前綴）會原樣回傳於 `legacyText`，不會遺失或錯解析。
 *   · 長度上限與 DB check 約束 `length(body) <= 5000` 一致。
 */

export const RACE_NOTICES_PREFIX = "MSW_RACE_NOTICES_V1:";
export const RACE_NOTICES_MAX_CHARS = 5000;
export const RACE_NOTICE_TITLE_MAX = 60;
export const RACE_NOTICE_MAX_ITEMS = 20;

export interface RaceNoticeItem {
  id: string;
  title: string;
  content: string;
}

/** 後台常用一鍵快速新增範本（所有欄位仍可完全自由修改、增減與排序） */
export const RACE_NOTICE_PRESETS: ReadonlyArray<{
  label: string;
  title: string;
  placeholder: string;
}> = [
  {
    label: "註冊與報到",
    title: "註冊與報到",
    placeholder: "例如：領取選手包與計時晶片時間、所需身分證明文件、報到地點與截止時間…",
  },
  {
    label: "場地圈數",
    title: "場地圈數",
    placeholder: "例如：每段 1km 跑步圈數、進出 Roxzone 路線、IN / OUT 閘門與計圈提醒…",
  },
  {
    label: "比賽時留意事項",
    title: "比賽時留意事項",
    placeholder: "例如：熱身區位置、補給站位置、動作判罰標準、雙人／接力交棒規則…",
  },
  {
    label: "集合與交通",
    title: "集合與交通",
    placeholder: "例如：集合時間與地點、過關／交通建議、場館寄存行李須知…",
  },
];

function cpLength(s: string): number {
  return Array.from(s).length;
}

/**
 * 解析 `events.body`：
 *   · 若為 `MSW_RACE_NOTICES_V1:...` → 回傳結構化項目陣列，`legacyText = null`
 *   · 否則 → 視為舊純文字，`notices = []`
 */
export function parseRaceBody(raw: string | null | undefined): {
  notices: RaceNoticeItem[];
  legacyText: string | null;
} {
  if (typeof raw !== "string") return { notices: [], legacyText: null };
  const trimmed = raw.trim();
  if (!trimmed) return { notices: [], legacyText: null };

  if (!trimmed.startsWith(RACE_NOTICES_PREFIX)) {
    return { notices: [], legacyText: trimmed };
  }

  try {
    const jsonPart = trimmed.slice(RACE_NOTICES_PREFIX.length);
    const parsed: unknown = JSON.parse(jsonPart);
    if (!Array.isArray(parsed)) return { notices: [], legacyText: null };

    const notices: RaceNoticeItem[] = [];
    for (let i = 0; i < parsed.length && notices.length < RACE_NOTICE_MAX_ITEMS; i += 1) {
      const entry = parsed[i];
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const title = typeof obj.title === "string" ? obj.title.trim() : "";
      const content = typeof obj.content === "string" ? obj.content.trim() : "";
      if (!title && !content) continue;
      const id =
        typeof obj.id === "string" && obj.id.trim() !== ""
          ? obj.id.trim()
          : `n-${i + 1}`;
      notices.push({
        id,
        title: title.slice(0, RACE_NOTICE_TITLE_MAX),
        content,
      });
    }

    return { notices, legacyText: null };
  } catch {
    return { notices: [], legacyText: null };
  }
}

/**
 * 序列化為寫入 `events.body` 的字串；全部留空時回傳 `null`。
 */
export function serializeRaceNotices(items: RaceNoticeItem[]): string | null {
  const cleaned = items
    .map((item, idx) => ({
      id: item.id.trim() || `n-${idx + 1}`,
      title: item.title.trim(),
      content: item.content.trim(),
    }))
    .filter((item) => item.title !== "" || item.content !== "");

  if (cleaned.length === 0) return null;
  return `${RACE_NOTICES_PREFIX}${JSON.stringify(cleaned)}`;
}

/** 計算序列化後的字元長度（與伺服器 `cpLength` / Postgres `length()` 口徑一致） */
export function serializedNoticesLength(items: RaceNoticeItem[]): number {
  const serialized = serializeRaceNotices(items);
  return serialized ? cpLength(serialized) : 0;
}
