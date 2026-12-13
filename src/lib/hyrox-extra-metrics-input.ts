/**
 * src/lib/hyrox-extra-metrics-input.ts — 完賽數據「輸入框 ↔ 秒數」的解析與格式化
 *
 * 【為什麼要多這一支】
 * ISSUE-86（二階段）讓完賽數據從「只有 API 收得到」變成「會員填得進、後台改得動」。
 * 表單要收的是人看得懂的字串（`52:03`／`1:15:00`／`4:51`），送給 API 的卻是秒數，
 * 而會員表單與後台審核卡**兩邊**都要做同一件事。放在同一支純函式模組，
 * 就不會出現「會員表單接受 1:15:00、後台卻只認 mm:ss」這種走鐘。
 *
 * 【驗證口徑不重複實作】
 * 這裡只負責「字串 → 數字」與「數字 → 顯示字串」。
 * 「值域合不合法」一律呼叫 `hyrox-extra-metrics.ts` 的 `normalizeExtraMetrics`
 * （逐欄呼叫，才能拿到指名該欄的中文錯誤句），所以規則永遠只有一份。
 *
 * 沒有任何 server-only import，client 可安全引用。
 */

import {
  EXTRA_METRIC_KEYS,
  EXTRA_METRIC_LABELS,
  normalizeExtraMetrics,
  type ExtraMetricKey,
} from "./hyrox-extra-metrics";
import { formatTimeMask, isIncompleteMaskedValue } from "./time-input-mask";

/** 一次解析的結果：空字串＝這一欄沒填（不是錯誤） */
export type ClockInputParse =
  | { state: "empty" }
  | { state: "ok"; seconds: number }
  | { state: "invalid" };

const PAD2 = (n: number) => String(n).padStart(2, "0");

/**
 * 時間欄（跑步／站點／Roxzone）：輸入框一律「分:秒」（總分鐘可超過 60）；
 * 舊資料的 `h:mm:ss` 與純秒數仍可解析，方便相容既有值。
 *   · `52:03`   → 3123
 *   · `75:30`   → 4530
 *   · `1:15:00` → 4500（僅相容舊寫法，輸入框會自動轉成 75:30）
 * 秒必須剛好兩位（`4:2` 有歧義，不接受）。
 */
export function parseDurationInput(raw: string): ClockInputParse {
  const text = raw.trim().replace(/：/g, ":");
  if (text === "") return { state: "empty" };

  const hms = /^(\d{1,2}):([0-5]\d):([0-5]\d)$/.exec(text);
  if (hms) {
    return {
      state: "ok",
      seconds: Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]),
    };
  }

  const ms = /^(\d{1,4}):([0-5]\d)$/.exec(text);
  if (ms) return { state: "ok", seconds: Number(ms[1]) * 60 + Number(ms[2]) };

  // 純秒數：最多 5 位（上限 86400 由 normalizeExtraMetrics 判，這裡不重複）
  if (/^\d{1,5}$/.test(text)) return { state: "ok", seconds: Number(text) };

  return { state: "invalid" };
}

/** 配速欄：只接受 `m:ss` 或純秒數（`4:51` → 291；`291` → 291） */
export function parsePaceInput(raw: string): ClockInputParse {
  const text = raw.trim().replace(/：/g, ":");
  if (text === "") return { state: "empty" };

  const ms = /^(\d{1,2}):([0-5]\d)$/.exec(text);
  if (ms) return { state: "ok", seconds: Number(ms[1]) * 60 + Number(ms[2]) };

  if (/^\d{1,4}$/.test(text)) return { state: "ok", seconds: Number(text) };

  return { state: "invalid" };
}

/** 名次欄：只接受整數（`128`）。負號、小數一律不算 */
export function parseRankInput(raw: string): ClockInputParse {
  const text = raw.trim();
  if (text === "") return { state: "empty" };
  if (!/^\d{1,6}$/.test(text)) return { state: "invalid" };
  return { state: "ok", seconds: Number(text) };
}

/** 秒 → 輸入框顯示字串：一律「分:秒」（總分鐘不換算成時，`4530` → `75:30`） */
export function formatDurationInput(seconds: number): string {
  return formatTimeMask(seconds);
}

/** 秒 → 配速顯示字串 `4:51`（每公里） */
export function formatPaceInput(seconds: number): string {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${PAD2(s % 60)}`;
}

/** 某個 key 是不是「時間型」（秒數）欄位 */
export function isDurationKey(key: ExtraMetricKey): boolean {
  return (
    key === "running_seconds" ||
    key === "functional_seconds" ||
    key === "roxzone_seconds"
  );
}

/**
 * 某個 key 的輸入提示（placeholder），表單與後台共用同一組。
 *
 * 2026-12-03 站主：「自動辨識如果有辨識不到的輸入框，請保持輸入框清空；
 * 原來的是有範例，請都預先保持輸入框清空，讓使用者更清楚哪些未填入。」
 * → 範例數字一律拿掉，這裡全部留空字串；格式說明改由下面的
 * `EXTRA_METRIC_HINTS` 在欄位下方以小字呈現（表單與後台都已經有渲染它）。
 * 這樣「欄位是空的」就 100% 等於「還沒填」，不會被誤認成已有值。
 */
export const EXTRA_METRIC_PLACEHOLDERS: Record<ExtraMetricKey, string> = {
  ov_rank: "",
  ag_rank: "",
  running_seconds: "",
  functional_seconds: "",
  roxzone_seconds: "",
  avg_pace_seconds_per_km: "",
};

/** 某個 key 的格式說明（摺疊展開後的一行小字） */
export const EXTRA_METRIC_HINTS: Record<ExtraMetricKey, string> = {
  ov_rank: "整數，例：128",
  ag_rank: "整數，例：12",
  running_seconds: "分:秒，例：52:03（只填數字，冒號自動加入）",
  functional_seconds: "分:秒，例：45:40（只填數字，冒號自動加入）",
  roxzone_seconds: "分:秒，例：9:11（只填數字，冒號自動加入）",
  avg_pace_seconds_per_km: "每公里 分:秒，例：4:51（只填數字，冒號自動加入）",
};

/** 表單／後台的草稿：key → 使用者打的字 */
export type ExtraMetricsDraft = Partial<Record<ExtraMetricKey, string>>;

export interface ExtraMetricsDraftResult {
  /** 可直接送給 API 的物件；六欄全空 → null（不要送 `{}`） */
  value: Record<string, number> | null;
  /** key → 錯誤訊息（只有格式／值域有問題的欄位才有） */
  errors: Partial<Record<ExtraMetricKey, string>>;
  /** 合法且已填的欄位數（給摺疊標題「已填 N / 6」） */
  filled: number;
}

/**
 * 草稿 → `{ value, errors, filled }`。
 *
 * 逐欄解析後**逐欄**呼叫 `normalizeExtraMetrics`：
 *   · 拿到的是該欄指名道姓的中文錯誤句（「『總排名』必須是 1–99999 的整數。」）
 *   · 值域規則（名次 ≤ 99999、秒 ≤ 86400、配速 ≤ 3600）永遠與 API／DB 一致
 * 最後再對整包驗一次，確保送出去的東西一定過得了後端。
 */
export function parseExtraMetricsDraft(draft: ExtraMetricsDraft): ExtraMetricsDraftResult {
  const errors: Partial<Record<ExtraMetricKey, string>> = {};
  const out: Record<string, number> = {};

  for (const key of EXTRA_METRIC_KEYS) {
    const raw = (draft[key] ?? "").trim();
    if (raw === "") continue;

    const label = EXTRA_METRIC_LABELS[key];
    /*
     * 時間類欄位一律經 TimeMaskInput（遮罩會插冒號），所以「冇冒號」只會係
     * 退格殘留（`42`）。唔可以交俾 parseDurationInput 當成 42 秒，
     * 否則會把使用者原本的 42:15 靜默改成 42 秒（P2）。
     */
    if (key !== "ov_rank" && key !== "ag_rank" && isIncompleteMaskedValue(raw)) {
      errors[key] =
        key === "avg_pace_seconds_per_km"
          ? `「${label}」格式不完整：請填 分:秒（例：4:51）。`
          : `「${label}」格式不完整：請填 分:秒（例：52:03）。`;
      continue;
    }
    const parsed =
      key === "ov_rank" || key === "ag_rank"
        ? parseRankInput(raw)
        : key === "avg_pace_seconds_per_km"
          ? parsePaceInput(raw)
          : parseDurationInput(raw);

    if (parsed.state === "empty") continue;
    if (parsed.state === "invalid") {
      errors[key] =
        key === "ov_rank" || key === "ag_rank"
          ? `「${label}」請填整數（例：${key === "ov_rank" ? "128" : "12"}）。`
          : key === "avg_pace_seconds_per_km"
            ? `「${label}」格式錯誤：請填 分:秒（例：4:51）。`
            : `「${label}」格式錯誤：請填 分:秒（例：52:03），秒數 00–59。`;
      continue;
    }

    // 值域交給唯一口徑；錯誤句直接沿用（含中括號標籤）
    const single = normalizeExtraMetrics({ [key]: parsed.seconds });
    if (!single.ok) {
      errors[key] = single.error;
      continue;
    }
    out[key] = parsed.seconds;
  }

  const filled = Object.keys(out).length;
  if (filled === 0) return { value: null, errors, filled: 0 };

  // 保險：整包再驗一次（理論上必定 ok，這裡是防未來改動）
  const all = normalizeExtraMetrics(out);
  if (!all.ok) {
    if (all.key) errors[all.key as ExtraMetricKey] = all.error;
    return { value: null, errors, filled: 0 };
  }
  return { value: all.value, errors, filled };
}

/** 把已存的 jsonb（或 API 回傳）轉成輸入框草稿（秒數 → 顯示字串） */
export function extraMetricsToDraft(
  value: Record<string, number> | null | undefined
): Record<ExtraMetricKey, string> {
  const draft = {} as Record<ExtraMetricKey, string>;
  for (const key of EXTRA_METRIC_KEYS) {
    const n = value?.[key];
    if (typeof n !== "number" || !Number.isFinite(n)) {
      draft[key] = "";
      continue;
    }
    draft[key] =
      key === "ov_rank" || key === "ag_rank"
        ? String(n)
        : key === "avg_pace_seconds_per_km"
          ? formatPaceInput(n)
          : formatDurationInput(n);
  }
  return draft;
}
