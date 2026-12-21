/**
 * src/lib/race-stages.ts — 賽事三階段（§14）共用文案與格式化（純 TS）
 *
 * Owner：方砚（frontend-engineer）｜規格：plan §14.3.4
 *
 * 【為什麼要獨立一支】
 * 同一個「已填內容摘要」會出現在三處：賽事頁「賽事進度」卡（RaceStagesCard）、
 * 會員後台 `/dashboard`「我的賽事報名」卡、以及 `/dashboard/records?tab=races`。
 * 三處只准用呢個 helper 出字，唔准自己再寫「需要／不需要」——否則三邊用字走音。
 *
 * 【為什麼唔 import server-only 模組】
 * 呢支只做字串／日期格式化，Server Component 與 Client Component 都可以安全 import。
 * 型別上刻意用結構化（唔依賴 @/lib/types 的具體 interface），
 * 令後端加 `needs_photographer` 先後都照跑；欄位未存在（undefined）＝唔渲染該行。
 */

/* =====================================================================
 * 文案常數（逐字，繁體／澳門用語；來源：plan §14.1.4、§14.2.2、§14.5）
 * ===================================================================== */

/** 三階段標題（§14.5 #85–#87） */
export const RACE_STAGE_LABELS = {
  1: "賽前統計",
  2: "賽前準備",
  3: "賽後回顧",
} as const;

export type RaceStageNo = keyof typeof RACE_STAGE_LABELS;

/** 報名狀態用字（賽事頁新卡、後台、dashboard、records 共用；「待確認」一套） */
export const RACE_REG_STATUS_LABEL: Record<string, string> = {
  submitted: "待確認",
  confirmed: "已確認",
  needs_info: "需補資料",
  cancelled: "已取消",
};

/** 段② 賽前準備（本期固定未開放；唔出連結，唔好出死連結） */
export const RACE_STAGE2_STATUS = "未開放";
export const RACE_STAGE2_NOTE = "賽前準備將於賽前開放，屆時會再公佈連結。";

/** 段① 已取消（逐字沿用 API 409：registrations/route.ts） */
export const RACE_STAGE1_CANCELLED =
  "你在這場賽事的報名已取消，如需重新報名請聯絡教練。";

/** 段③ 賽後回顧三態 */
export const RACE_STAGE3_STATUS = {
  early: "未到賽後",
  open: "已公開",
  pending: "相片整理中，稍後公佈",
} as const;
export const RACE_STAGE3_EARLY_NOTE = "賽事完賽後，相片會在這裡公開。";
export const RACE_STAGE3_ALBUM_CTA = "相片回顧";

/** 段① 掣字 */
export const RACE_STAGE1_CTA = {
  edit: "查看／修改報名",
  readonly: "查看報名",
  signIn: "登入",
  register: "報名",
  signedOut: "登入後查看你的報名",
  notRegistered: "尚未報名",
  closed: "報名已截止",
} as const;

/** 登入後提示條（§14.1.4；#112／#113） */
export const RACE_STAGE_NOTICE_TEXT = {
  needsInfo: "你的賽事報名需要補資料",
  needsInfoCta: "去補資料",
  openCta: "去報名",
  openMessage: (raceTitle: string) => `${raceTitle} 現正接受報名`,
} as const;

/* =====================================================================
 * 格式化
 * ===================================================================== */

/** "2027-01-09" → "1 月 9 日"（UTC 解析，唔經本地時區；唔顯示週幾） */
export function monthDayLabel(day: string | null | undefined): string {
  if (typeof day !== "string") return "";
  const hit = /^(\d{4})-(\d{2})-(\d{2})/.exec(day.trim());
  if (!hit) return "";
  const m = Number(hit[2]);
  const d = Number(hit[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return "";
  return `${m} 月 ${d} 日`;
}

/** 最少需要的報名形狀（MyRaceRegistration 與 records 的 raw row 都符合） */
export type StageEntryLike = {
  teammate_names?: string | null;
  category?: { name?: string | null; day?: string | null } | null;
};

export type StageRegistrationLike = {
  status: string;
  /** `a` 檔未貼 → undefined（非 boolean）→ 攝影收費服務行整行唔出 */
  needs_photographer?: unknown;
  entries?: readonly StageEntryLike[] | null;
};

/**
 * 參賽組別：[] → "組別資料暫不可用"；
 * 每項 "男子單人 · 1 月 9 日"；多項用「、」連接（組別名冇日期就只出組別名）。
 */
export function entryLabels(
  entries: readonly StageEntryLike[] | null | undefined
): string {
  const names = (entries ?? [])
    .map((e) => {
      const name = e.category?.name?.trim();
      if (!name) return null;
      const day = monthDayLabel(e.category?.day);
      return day ? `${name} · ${day}` : name;
    })
    .filter((v): v is string => Boolean(v));
  return names.length > 0 ? names.join("、") : "組別資料暫不可用";
}

/** 隊友：全部空 → null（呼叫端唔渲染該行）；多個用「、」連接 */
export function teammateLabel(
  entries: readonly StageEntryLike[] | null | undefined
): string | null {
  const names = (entries ?? [])
    .map((e) => (typeof e.teammate_names === "string" ? e.teammate_names.trim() : ""))
    .filter((v) => v !== "");
  return names.length > 0 ? names.join("、") : null;
}

/**
 * 攝影收費服務（是否）：只認 boolean；非 boolean（`a` 檔未貼 → undefined）→ null。
 * 唔會把 undefined 當成 false 顯示「不需要」假資料。
 */
export function photographerFlag(reg: unknown): boolean | null {
  if (!reg || typeof reg !== "object") return null;
  const v = (reg as { needs_photographer?: unknown }).needs_photographer;
  return typeof v === "boolean" ? v : null;
}

/** "攝影收費服務：需要" / "攝影收費服務：不需要"；非 boolean → null（唔渲染） */
export function photographerLine(v: unknown): string | null {
  return typeof v === "boolean"
    ? `攝影收費服務：${v ? "需要" : "不需要"}`
    : null;
}

export type StageRow = { label: string; value: string };

/**
 * 段① 的 4 行（賽事頁、dashboard、records 共用同一份）：
 *   參賽組別（永不隱藏）／隊友（有才出）／攝影收費服務（boolean 才有）／報名狀態（永不隱藏）
 */
export function stage1Rows(reg: StageRegistrationLike): StageRow[] {
  const rows: StageRow[] = [
    { label: "參賽組別", value: entryLabels(reg.entries) },
  ];
  const mates = teammateLabel(reg.entries);
  if (mates) rows.push({ label: "隊友", value: mates });
  const photo = photographerFlag(reg);
  if (photo !== null) {
    rows.push({ label: "攝影收費服務", value: photo ? "需要" : "不需要" });
  }
  rows.push({
    label: "報名狀態",
    value: RACE_REG_STATUS_LABEL[reg.status] ?? reg.status,
  });
  return rows;
}
