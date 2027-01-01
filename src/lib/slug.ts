/**
 * src/lib/slug.ts — 網址代稱（slug）純函式（plan-20270101-slug-urls §2.3）
 *
 * 零 React／零 JSX／零伺服器依賴：後台 RaceForm（賽事）同 HyroxEventForm（HYROX）
 * 共用同一份格式規則、8 個系統保留字、兩句錯誤文案同「自動建議」演算法。
 * 前端只做即時提示；最終由 API（parseRaceFields／parseEventFields）＋ DB CHECK 再驗。
 *
 * 2027-01-01 由 src/app/admin/events/RaceForm.tsx 抽出（減 /admin/hyrox bundle：
 * HyroxEventForm 唔再經 RaceForm 連帶拉入 AlbumLinksEditor／RaceNoticesEditor 等依賴）。
 * 行為與文案逐字不變（原本在 RaceForm.tsx L173-282）。
 */

/** 同 DB CHECK／proxy.ts 同一條 regex：小寫英數＋單一連字號，2–60 字 */
export const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** uuid 形狀（8-4-4-4-12 hex）唔准用做 slug（會同「用 id 查」撞語意） */
export const SLUG_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * 系統保留字（8 個）：對齊 DB CHECK events_slug_fmt／後端 parseRaceFields（_shared.ts）／
 * src/proxy.ts HYROX_STATIC_SEGMENTS＝register、results、submit、admin＋prep、new、edit、api
 */
export const SLUG_RESERVED: ReadonlySet<string> = new Set([
  "register",
  "results",
  "submit",
  "prep",
  "new",
  "edit",
  "admin",
  "api",
]);

export const SLUG_MAX = 60;

/** title → slug 基本形：轉小寫、只留 a-z0-9、其餘轉 -、收斂多個 -、去頭尾 - */
export function slugifyTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** 喺 - 邊界截到 ≤ max 字（唔斬斷字） */
export function cutSlug(value: string, max: number): string {
  if (value.length <= max) return value;
  const cut = value.slice(0, max);
  const at = cut.lastIndexOf("-");
  return (at >= 2 ? cut.slice(0, at) : cut).replace(/^-+|-+$/g, "");
}

/** `suggestSlug` 參數：title／系列（race｜hyrox）／日期（YYYY-MM-DD，可空）／已用集合 */
export interface SuggestSlugArgs {
  title: string;
  series: string;
  eventDate: string;
  taken: ReadonlySet<string>;
}

/**
 * 自動建議 slug（§2.3 演算法）：
 *   1) ASCII a-z0-9 保留，其餘（中文／空格／標點／emoji）轉 -、收斂、去頭尾
 *   2) 結果 <3 字或只含數字 → fallback `${series}-${event_date}`
 *   3) 截 ≤60（- 邊界）
 *   4) 撞名／保留字／uuid 形 → 依次試 `-{年}` → `-2`、`-3`…
 * 匯出共用：HyroxEventForm（series: "hyrox"）同 RaceForm（series: "race"）用同一份。
 */
export function suggestSlug(args: SuggestSlugArgs): string {
  const { title, series, eventDate, taken } = args;
  let base = slugifyTitle(title);
  if (base.length < 3 || /^[0-9]+$/.test(base)) {
    base = slugifyTitle(`${series}-${eventDate}`);
  }
  base = cutSlug(base, SLUG_MAX);
  if (base.length < 2) {
    base = slugifyTitle(`${series}-${eventDate}`) || "race";
  }

  const ok = (v: string) =>
    v.length >= 2 &&
    v.length <= SLUG_MAX &&
    SLUG_RE.test(v) &&
    !SLUG_RESERVED.has(v) &&
    !SLUG_UUID_RE.test(v) &&
    !taken.has(v);

  if (ok(base)) return base;
  const year = /^(\d{4})/.exec(eventDate)?.[1] ?? "";
  if (year) {
    const withYear = cutSlug(`${base}-${year}`, SLUG_MAX);
    if (ok(withYear)) return withYear;
  }
  for (let n = 2; n < 1000; n += 1) {
    const suffix = `-${n}`;
    const cand = `${cutSlug(base, SLUG_MAX - suffix.length)}${suffix}`;
    if (ok(cand)) return cand;
  }
  return base;
}

/**
 * 網址代稱（slug）前端驗證：空字串＝合法回 null；唔合法回錯誤文案
 * （兩句同後端 parseRaceFields／parseEventFields／DB CHECK 一字不差）。
 * 匯出共用：RaceForm（events.race）同 HyroxEventForm（events.hyrox）用同一份。
 */
export function slugValidationError(raw: string): string | null {
  const slug = raw.trim();
  if (slug === "") return null;
  if (
    slug.length < 2 ||
    slug.length > SLUG_MAX ||
    !SLUG_RE.test(slug) ||
    SLUG_UUID_RE.test(slug)
  ) {
    return "網址代稱只接受小寫英文字母、數字與單一連字號（2–60 字）。";
  }
  if (SLUG_RESERVED.has(slug)) {
    return "這個網址代稱是系統保留字，請改用其他。";
  }
  return null;
}
