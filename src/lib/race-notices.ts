/**
 * src/lib/race-notices.ts — 賽事「注意事項／賽前須知」多項目序列化與解析
 *
 * 儲存於既有的 `events.body` 欄位（零 SQL migration，所有既有與日後新增賽事通用）：
 *   · V2 格式（現行）：`MSW_RACE_NOTICES_V2:{"published":true|false,"items":[...]}`
 *     支援後台獨立「上架／下架」開關，控制前台「② 賽前準備」按鈕是否開放。
 *   · V1 格式（向下相容）：`MSW_RACE_NOTICES_V1:[...]`
 *     自動解析 items，`published` 預設 `false`（待站主在後台按「上架」開放）。
 *   · 舊純文字 `events.body`（無前綴）：原樣回傳於 `legacyText`，不會遺失。
 */

export const RACE_NOTICES_PREFIX = "MSW_RACE_NOTICES_V1:";
export const RACE_NOTICES_V2_PREFIX = "MSW_RACE_NOTICES_V2:";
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

function normalizeItems(rawList: unknown): RaceNoticeItem[] {
  if (!Array.isArray(rawList)) return [];
  const notices: RaceNoticeItem[] = [];
  for (let i = 0; i < rawList.length && notices.length < RACE_NOTICE_MAX_ITEMS; i += 1) {
    const entry = rawList[i];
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
  return notices;
}

/**
 * 解析 `events.body`：
 *   · `MSW_RACE_NOTICES_V2:{published,items}` → 回傳結構化項目＋published 開關
 *   · `MSW_RACE_NOTICES_V1:[...]` → 向下相容回傳結構化項目，published 預設 false
 *   · 其餘 → 視為舊純文字，`notices = []`, `published = false`
 */
export function parseRaceBody(raw: string | null | undefined): {
  notices: RaceNoticeItem[];
  published: boolean;
  legacyText: string | null;
} {
  if (typeof raw !== "string") {
    return { notices: [], published: false, legacyText: null };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { notices: [], published: false, legacyText: null };
  }

  if (trimmed.startsWith(RACE_NOTICES_V2_PREFIX)) {
    try {
      const jsonPart = trimmed.slice(RACE_NOTICES_V2_PREFIX.length);
      const parsed: unknown = JSON.parse(jsonPart);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { notices: [], published: false, legacyText: null };
      }
      const obj = parsed as Record<string, unknown>;
      return {
        notices: normalizeItems(obj.items),
        published: obj.published === true,
        legacyText: null,
      };
    } catch {
      return { notices: [], published: false, legacyText: null };
    }
  }

  if (trimmed.startsWith(RACE_NOTICES_PREFIX)) {
    try {
      const jsonPart = trimmed.slice(RACE_NOTICES_PREFIX.length);
      const parsed: unknown = JSON.parse(jsonPart);
      return {
        notices: normalizeItems(parsed),
        published: false,
        legacyText: null,
      };
    } catch {
      return { notices: [], published: false, legacyText: null };
    }
  }

  return { notices: [], published: false, legacyText: trimmed };
}

/** 判斷本場賽事的「② 賽前準備／賽前須知」是否已上架開放 */
export function isRaceNoticesOpen(
  rawBody: string | null | undefined,
  legacyNotice?: string | null
): boolean {
  const parsed = parseRaceBody(rawBody);
  if (!parsed.published) return false;
  return parsed.notices.length > 0 || Boolean(legacyNotice?.trim());
}

/**
 * 序列化為寫入 `events.body` 的 V2 字串：
 *   · 全部留空且未上架 → `null`（不佔欄位）
 *   · 全部留空但已上架（例：賽事只使用舊欄位 `registration_note`）→ 保留最小 V2 封裝
 *     `{"published":true,"items":[]}`，避免儲存後靜默丟失上架狀態。
 */
export function serializeRaceNotices(
  items: RaceNoticeItem[],
  published = false
): string | null {
  const cleaned = items
    .map((item, idx) => ({
      id: item.id.trim() || `n-${idx + 1}`,
      title: item.title.trim(),
      content: item.content.trim(),
    }))
    .filter((item) => item.title !== "" || item.content !== "");

  if (cleaned.length === 0) {
    if (!published) return null;
    return `${RACE_NOTICES_V2_PREFIX}${JSON.stringify({
      published: true,
      items: [],
    })}`;
  }
  return `${RACE_NOTICES_V2_PREFIX}${JSON.stringify({
    published: Boolean(published),
    items: cleaned,
  })}`;
}

/** 計算序列化後的字元長度（與伺服器 `cpLength` / Postgres `length()` 口徑一致） */
export function serializedNoticesLength(
  items: RaceNoticeItem[],
  published = false
): number {
  const serialized = serializeRaceNotices(items, published);
  return serialized ? cpLength(serialized) : 0;
}
