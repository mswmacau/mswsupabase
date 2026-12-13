/**
 * src/lib/time-input-mask.ts — 成績時間輸入的「分:秒」固定格式（全站共用）
 *
 * 2026-12-13 店主要求（管理員實測後定）：
 *   · 時間輸入框固定 分:秒，冒號由輸入框自動插入，用戶只填數字
 *   · 1111 → 11:11、630 → 6:30、45 → 0:45
 *   · 秒數必須 00–59（1199 → 11:99 不合法，要報中文錯誤）
 *   · 字母、過長數字、空白一律報錯，不得靜默接受
 *
 * 這裡只放純函式（client／server 都能引用），UI 由
 * src/components/hyrox/TimeMaskInput.tsx 使用同一份規則。
 * 分鐘不補零（6:30），秒永遠兩位（0:45）；分鐘最多 4 位（1439:59）。
 *
 * 2026-12-13 店主更正：成績時間欄是「選填」，整個輸入框留空是合法狀態，
 * 留空不等於格式錯誤。因此解析結果多一個 `empty`：
 *   · 空字串 → `{ state: "empty" }`（呼叫端不得當成錯誤）
 *   · 只有「有填但格式錯」才回 `invalid`（字母、秒 > 59、過長…）
 * 必填欄（例如完賽總時間）由各自的呼叫端把 `empty` 轉成「請填寫」，
 * 這樣選填／必填的分界線留在表單，而不是一刀切寫死在解析層。
 *
 * 2026-12-13 第三輪（第三方重驗 P0）：`applyTimeMaskEdit`／`applyClockMaskEdit`
 * 原本用「長度變長就當貼上」判斷，逐鍵打 1111 時第二鍵的原始值 `0:011`、
 * 逐鍵打 1930 時第四鍵的原始值 `1:930` 都會被當成歧義冒號而卡死。
 * 現在先分辨三種編輯：
 *   · 只刪字（退格）→ 原樣放行，不重新遮罩
 *   · 只多一個字元（逐鍵）→ 依「實際打過的數字」重新遮罩
 *   · 一次多個字元（貼上）→ 才用嚴格形狀檢查（4:2、19:3 照樣報錯）
 * 這樣逐鍵順暢，貼上歧義字串仍然擋得住。
 */

/** 輸入遮罩最多接受幾位數字（分 4 位＋秒 2 位）；再多即「過長」 */
export const TIME_MASK_MAX_DIGITS = 6;

const PAD2 = (n: number) => String(n).padStart(2, "0");

export type TimeMaskParse =
  | { state: "empty" }
  | { state: "ok"; seconds: number }
  | { state: "invalid"; error: string };

/**
 * 把使用者剛打的字轉成「數字字串」再遮罩：
 *   "1111" → "11:11"、"630" → "6:30"、"45" → "0:45"、"0:45" → "0:45"
 * 全零（0／00／000）視為清空，否則退格永遠刪不掉「0:00」。
 * 超過 6 位數字原樣返回（讓呼叫端報「過長」，不偷偷截斷）。
 *
 * 2026-12-13 第三輪：兩位數字預設當「秒」（45 → 0:45），但 63 這種秒數
 * 超界的，改顯示「6:3」等第三位（630 → 6:30）；逐鍵輸入時不要先亮出
 * 「0:63」再讓使用者以為壞了。
 */
export function maskTimeInput(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits === "") return "";
  if (/^0+$/.test(digits)) return "";
  if (digits.length > TIME_MASK_MAX_DIGITS) return digits;
  if (digits.length <= 2) {
    if (digits.length === 2 && Number(digits) > 59) {
      return `${digits[0]}:${digits[1]}`;
    }
    return `0:${digits.padStart(2, "0")}`;
  }
  return `${Number(digits.slice(0, -2))}:${digits.slice(-2)}`;
}

/** 秒數 → 輸入框／顯示字串（`45` → `0:45`、`671` → `11:11`、`4530` → `75:30`） */
export function formatTimeMask(seconds: number): string {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${PAD2(s % 60)}`;
}

export type TimeMaskEdit =
  | { state: "ok"; value: string }
  | { state: "invalid"; error: string };

/**
 * 這次編輯是否只是「插入了一個字元」？是就回那個字元，否則 null。
 * 逐鍵輸入（游標在末尾，或在中間插字）＝長度 +1 且刪掉任一字元可還原舊值。
 * 貼上整段字串長度通常一次跳很多，走不到這條路，於是仍由嚴格規則攔。
 */
function singleInsertedChar(prev: string, next: string): string | null {
  if (next.length !== prev.length + 1) return null;
  let i = 0;
  while (i < prev.length && prev[i] === next[i]) i += 1;
  // next 在 i 之後要與 prev 的 i 之後完全相同，差的那一字元就是新輸入
  return next.slice(i + 1) === prev.slice(i) ? (next[i] ?? null) : null;
}

/**
 * 這次編輯是否只是「刪掉了幾個字元」？是就回 true。
 * 逐字比對（兩指針）比只看長度準：貼上 `19:3` 到空欄位不會被誤判成刪字，
 * 但退格、選取後刪除都能放行，刪到一半的 `0:4`、`11:` 不會被遮罩彈回。
 */
function isDeletion(prev: string, next: string): boolean {
  if (next.length >= prev.length) return false;
  let i = 0;
  let j = 0;
  let removed = 0;
  while (i < prev.length && j < next.length) {
    if (prev[i] === next[j]) {
      i += 1;
      j += 1;
    } else {
      i += 1;
      removed += 1;
    }
  }
  removed += prev.length - i;
  return j === next.length && removed === prev.length - next.length;
}

/**
 * 逐鍵輸入時「使用者實際打過的數字」：遮罩自動補在 `0:xx` 的零不算
 * （`0:` 前綴與秒數的補零都是遮罩加的，例如打 6 會顯示 `0:06`）。
 * 例：`0:06` 再按 3 → 原始值 `0:063`，真正打過的是 `63`，
 * 否則位數會多算、六位上限提早爆，兩位數也會誤判成秒數 63。
 */
function typedTimeDigits(prev: string, next: string): string {
  const digits = next.replace(/\D/g, "");
  if (/^0:\d{2,3}$/.test(next) && /^0:\d{2}$/.test(prev)) {
    return digits.replace(/^0+/, "");
  }
  return digits;
}

/**
 * 輸入框每次按鍵／貼上的統一入口（TimeMaskInput 用）：
 *   · 先 trim、全形冒號 → 半形，再判斷（` 1：15：30 ` → `75:30`）
 *   · 逐鍵（本次只多一個數字）：照「打過的數字」重新遮罩，
 *     `0:01` + `1` → `0:11`、`1:11` + `1` → `11:11`，
 *     不會被「0:011」這種自動補冒號後的樣子誤判成歧義輸入
 *   · 貼上整段：`4:2` 這種「有冒號但秒不是兩位」→ invalid，不會靜默變成 `0:42`
 *   · 退格／刪字：照使用者刪完的樣子放行（`11:11` → `11:1` → `11:` → `11`）
 *   · 字母、超過 maxDigits → invalid
 */
export function applyTimeMaskEdit(
  raw: string,
  maxDigits: number = TIME_MASK_MAX_DIGITS,
  previousValue = ""
): TimeMaskEdit {
  const text = raw.trim().replace(/：/g, ":");
  const prev = previousValue.trim().replace(/：/g, ":");
  if (text === "") return { state: "ok", value: "" };

  // 退格／刪字優先：直接照使用者的結果走，不重新遮罩，
  // 否則刪到「11」會被補回「0:11」，字數反而變多、永遠刪不掉。
  if (isDeletion(prev, text)) return { state: "ok", value: text };

  if (/[^\d:]/.test(text)) {
    return { state: "invalid", error: "只可輸入數字（分:秒，例：11:11）。" };
  }

  const inserted = singleInsertedChar(prev, text);
  if (inserted !== null) {
    // 冒號由遮罩自動插入，手打的冒號直接忽略（不要變成「11:」卡住）
    if (inserted === ":") return { state: "ok", value: prev };

    if (/^\d$/.test(inserted)) {
      // 剛退到「6:」再補秒數：先留住冒號顯示 6:3，下一個數字才成 6:30
      if (/^\d{1,4}:$/.test(prev) && /^\d{1,4}:\d{1,2}$/.test(text)) {
        return { state: "ok", value: text };
      }
      const digits = typedTimeDigits(prev, text);
      if (digits.length > maxDigits) {
        return {
          state: "invalid",
          error: `數字太長，最多 ${maxDigits} 位（分:秒，例：11:11）。`,
        };
      }
      return { state: "ok", value: maskTimeInput(digits) };
    }
  }

  // 貼上舊的 h:mm:ss（例：1:15:30、1：15：30）→ 75:30
  const hms = /^(\d{1,2}):([0-5]\d):([0-5]\d)$/.exec(text);
  if (hms) {
    return {
      state: "ok",
      value: formatTimeMask(
        Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3])
      ),
    };
  }

  // 貼上（一次跳多個字元）才嚴格要求「分:秒」完整形狀；
  // 4:2、12:3 這類歧義字串一律報錯，不會靜默變成 0:42。
  if (text.includes(":") && !/^\d{1,4}:\d{2}$/.test(text)) {
    return {
      state: "invalid",
      error: "時間格式錯誤：請填 分:秒（例：11:11）。",
    };
  }

  const digits = text.replace(/\D/g, "");
  if (digits.length > maxDigits) {
    return {
      state: "invalid",
      error: `數字太長，最多 ${maxDigits} 位（分:秒，例：11:11）。`,
    };
  }
  return { state: "ok", value: maskTimeInput(text) };
}

/**
 * 解析輸入框的值（也容忍貼上純數字或舊的 `h:mm:ss`）：
 *   · `11:11` / `1111` → 671
 *   · `6:30` / `630` → 390
 *   · `0:45` / `45` → 45
 *   · `11:99` / `1199` → invalid（秒數 00–59）
 *   · `abc`、`4:2`、`12:345`、超過 6 位 → invalid
 * 空字串 → empty（選填欄位留空合法；必填欄位由呼叫端自行報「請填寫」）。
 */
export function parseTimeMask(raw: string): TimeMaskParse {
  const text = raw.trim().replace(/：/g, ":");
  if (text === "") return { state: "empty" };

  let minutes = 0;
  let seconds = 0;

  const clock = /^(\d{1,2}):([0-5]\d):([0-5]\d)$/.exec(text);
  if (clock) {
    return {
      state: "ok",
      seconds: Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]),
    };
  }

  const ms = /^(\d{1,4}):(\d{2})$/.exec(text);
  if (ms) {
    minutes = Number(ms[1]);
    seconds = Number(ms[2]);
  } else if (/^\d{1,6}$/.test(text)) {
    if (text.length <= 2) {
      minutes = 0;
      seconds = Number(text);
    } else {
      minutes = Number(text.slice(0, -2));
      seconds = Number(text.slice(-2));
    }
  } else {
    return {
      state: "invalid",
      error: "時間格式錯誤：請填 分:秒（例：11:11），只可輸入數字。",
    };
  }

  if (seconds < 0 || seconds > 59) {
    return { state: "invalid", error: "秒數必須介乎 00–59（例：11:11）。" };
  }

  return { state: "ok", seconds: minutes * 60 + seconds };
}

/* =============================================================
 * 24 小時制「時:分」（後台活動／HYROX 場次的開始、結束時間）
 *
 * 與上面的成績時間同一個原則：輸入框只收數字，冒號自動插入，
 * 亂填一律報中文錯誤，不靜默接受。
 *   · 930 → 09:30、1930 → 19:30、9 → 09:00（失焦補成 09:00）
 *   · 2400 → invalid（小時 00–23）、1960 → invalid（分鐘 00–59）
 * ============================================================= */

/** 時:分 遮罩最多接受幾位數字（HHMM） */
export const CLOCK_MASK_MAX_DIGITS = 4;

export type ClockMaskParse =
  | { state: "empty" }
  | { state: "ok"; value: string }
  | { state: "invalid"; error: string };

/** 只打數字 → 顯示字串（`1930` → `19:30`、`930` → `9:30`；不足 3 位先原樣顯示） */
export function maskClockInput(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits === "") return "";
  if (digits.length > CLOCK_MASK_MAX_DIGITS) return digits;
  if (digits.length <= 2) return digits;
  /*
   * 3 位優先當「H:MM」（930 → 9:30）。但 193 這種「MM 超界」的，
   * 改當「HH:M」（19:3）等第四位（1930 → 19:30）——
   * 逐鍵打 1930 時不要先跳出 1:93 這種不可能的分鐘數。
   */
  if (digits.length === 3) {
    if (Number(digits.slice(1)) > 59) {
      return `${digits.slice(0, 2)}:${digits.slice(2)}`;
    }
    return `${digits.slice(0, 1)}:${digits.slice(1)}`;
  }
  return `${digits.slice(0, 2)}:${digits.slice(2)}`;
}

export type ClockMaskEdit =
  | { state: "ok"; value: string }
  | { state: "invalid"; error: string };

/**
 * 輸入框每次按鍵／貼上的統一入口（ClockMaskInput 用）：
 *   · 先 trim、全形冒號 → 半形（` 9：30 ` → `09:30`）
 *   · 逐鍵（本次只多一個數字）：照數字重新遮罩，`19` + `3` → `19:3`、
 *     再加 `0` → `19:30`，不會被「1:930」這種自動補冒號後的樣子卡死
 *   · 貼上整段：只收 24 小時制的「時:分」；有冒號但形狀不完整（`19:3`）→ invalid
 *   · 退格／刪字：照使用者刪完的樣子放行（`19:30` → `19:3` → `19:` → `19`）
 *   · 字母、超過 4 位數字 → invalid
 */
export function applyClockMaskEdit(raw: string, previousValue = ""): ClockMaskEdit {
  const text = raw.trim().replace(/：/g, ":");
  const prev = previousValue.trim().replace(/：/g, ":");
  if (text === "") return { state: "ok", value: "" };

  // 退格／刪字：不重新遮罩，避免「19:」刪成「19」又被補回完整格式
  if (isDeletion(prev, text)) return { state: "ok", value: text };

  if (/[^\d:]/.test(text)) {
    return { state: "invalid", error: "只可輸入數字（24 小時制，例：19:30）。" };
  }

  const inserted = singleInsertedChar(prev, text);
  if (inserted !== null) {
    if (inserted === ":") return { state: "ok", value: prev };

    if (/^\d$/.test(inserted)) {
      // 剛退到「19:」再補分鐘：先顯示 19:3，下一個數字才成 19:30
      if (/^\d{1,2}:$/.test(prev) && /^\d{1,2}:\d{1,2}$/.test(text)) {
        return { state: "ok", value: text };
      }
      const digits = text.replace(/\D/g, "");
      if (digits.length > CLOCK_MASK_MAX_DIGITS) {
        return {
          state: "invalid",
          error: `數字太長，最多 ${CLOCK_MASK_MAX_DIGITS} 位（例：19:30）。`,
        };
      }
      return { state: "ok", value: maskClockInput(digits) };
    }
  }

  // 貼上（一次跳多個字元）才嚴格要求完整形狀，19:3 這類歧義字串照樣報錯
  if (text.includes(":") && !/^\d{1,2}:\d{2}$/.test(text)) {
    return {
      state: "invalid",
      error: "時間格式錯誤：請填 24 小時制（例：19:30）。",
    };
  }
  const digits = text.replace(/\D/g, "");
  if (digits.length > CLOCK_MASK_MAX_DIGITS) {
    return {
      state: "invalid",
      error: `數字太長，最多 ${CLOCK_MASK_MAX_DIGITS} 位（例：19:30）。`,
    };
  }
  return { state: "ok", value: maskClockInput(text) };
}

/** 解析時:分；空字串 → empty（選填欄位留空合法，由呼叫端決定是否必填） */
export function parseClockMask(raw: string): ClockMaskParse {
  const text = raw.trim().replace(/：/g, ":");
  if (text === "") return { state: "empty" };

  let hours: number;
  let minutes: number;

  const withColon = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (withColon) {
    hours = Number(withColon[1]);
    minutes = Number(withColon[2]);
  } else if (/^\d{1,2}:\d{2}:00$/.test(text)) {
    // 舊資料可能存了 HH:MM:00（秒數為零）；容忍並收成 HH:MM
    const parts = text.split(":");
    hours = Number(parts[0]);
    minutes = Number(parts[1]);
  } else if (/^\d{1,2}$/.test(text)) {
    // 只打「9」→ 09:00（失焦會補成完整格式）
    hours = Number(text);
    minutes = 0;
  } else if (/^\d{3,4}$/.test(text)) {
    hours = Number(text.slice(0, -2));
    minutes = Number(text.slice(-2));
  } else {
    return {
      state: "invalid",
      error: "時間格式錯誤：請填 24 小時制（例：19:30），只可輸入數字。",
    };
  }

  if (hours > 23) {
    return { state: "invalid", error: "小時必須介乎 00–23（例：19:30）。" };
  }
  if (minutes > 59) {
    return { state: "invalid", error: "分鐘必須介乎 00–59（例：19:30）。" };
  }

  return {
    state: "ok",
    value: `${PAD2(hours)}:${PAD2(minutes)}`,
  };
}

/** 秒數 → API 要求的 `HH:MM:SS`（會員／管理端 finish_time 欄位） */
export function timeMaskToClock(seconds: number): string {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${PAD2(Math.floor(s / 3600))}:${PAD2(Math.floor((s % 3600) / 60))}:${PAD2(s % 60)}`;
}

/** `HH:MM:SS`（或 `M:SS`）→ 輸入框的分:秒（`01:15:30` → `75:30`） */
export function clockToTimeMask(raw: string): string {
  const parsed = parseTimeMask(raw);
  return parsed.state === "ok" ? formatTimeMask(parsed.seconds) : raw;
}
