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
 * 2026-12-14 第五輪（第二輪重驗 P0／P1／P2）：
 *   · 完賽時間（allowHours）初始化／OCR 帶入 ≥ 3600 秒時直接用 H:MM:SS
 *     （`formatDurationInputValue`）：舊版 6000 秒顯示成 `100:00`，退格改秒後
 *     下一個數字會被讀成 6 位 HH:MM:SS，靜默變成 `1:00:05`
 *   · 移除「5 位完整值不准再打第 6 位」的封鎖（`isCompleteFiveDigitDuration`）：
 *     它令 100000／123456 這類 6 位完賽時間在第 6 鍵卡死；現在 6 個數字如實
 *     讀成 HH:MM:SS（1:15:30 再打一位＝11:53:00，畫面會即時顯示換算）
 *   · 分:秒欄逐鍵中途放寬：4 位以上尾兩位 > 59、但最後一位 0–5 時，先顯示
 *     一位秒（10600 → 106:0 → 106:00、19959 → 199:5 → 199:59），不再卡死
 *   · 時:分欄退格後補分鐘第一位限 0–5（19: + 7 → 即時報錯）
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

/**
 * 時間上限：23:59:59（＝24 小時制的一日）。
 * 與會員提交 API（86399）及 DB 的 finish_seconds 檢查同一個數字，
 * 前端擋在 86399 才不會出現「表單收 24:00:01、API 卻退件」。
 */
export const DURATION_MAX_SECONDS = 86399;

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
 *
 * 2026-12-14 店主要求（截圖 120:32／170:70 留在框內）：
 *   遮罩任何時候都不准出現秒數 ≥ 60。原本 3 位以上一律「尾兩位當秒」，
 *   逐鍵打 170 會先亮出「1:70」、貼上 170:70 也原樣留住，等提交才報錯。
 *   現在尾兩位 > 59 時，秒只取最後一位（170 → 17:0 → 1707 → 17:07），
 *   讓下一個數字自然長成兩位秒；貼上整段則由 applyTimeMaskEdit 直接攔。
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
  const seconds = digits.slice(-2);
  if (Number(seconds) > 59) {
    // 秒數先只放一位（170 → 17:0），永遠不會顯示 :60 以上
    return `${digits.slice(0, -1)}:${digits.slice(-1)}`;
  }
  return `${Number(digits.slice(0, -2))}:${seconds}`;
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
 * 遮罩欄的值係唔係「只剩純數字」（退格／選取刪除之後的過渡值）。
 * 遮罩每次都會插入冒號，畫面上合法的值一定含 ":"；冇冒號就只會係退格殘留。
 * 這種值唔可以交俾「純數字＝秒數」的解析器（parseStationTime、
 * parseDurationInput…），否則 4:21 退到 42 再失焦／送出，就會被靜默改成
 * 42 秒 —— P2 要求呢種情況要報錯或還原，唔可以靜默當秒數。
 */
export function isIncompleteMaskedValue(raw: string): boolean {
  const text = raw.trim();
  return text !== "" && !text.includes(":");
}

/**
 * 「分:秒」欄的秒數規則（逐鍵與貼上共用）：
 *   · 3 位：尾兩位 > 59 時只當「秒數第一位」顯示（170 → 17:0），該位必須
 *     0–5，否則 176 會顯示成不可能的 17:6 秒
 *   · 4 位以上：尾兩位就是秒，> 59 時只有「最後一位 0–5、前面 1–4 位當分鐘」
 *     這種逐鍵中途值放行（1060 → 106:0）；貼上仍然一律報錯
 *     （1199 不准變 11:99，7560 不准留 756:0 這種半成形值）
 * 完賽時間欄（allowHours）另有「位數用盡才進位」的規則，唔用呢個函式。
 */
function secondsDigitsError(digits: string): string | null {
  if (digits.length < 3) return null;
  if (Number(digits.slice(-2)) <= 59) return null;
  if (digits.length === 3) {
    return Number(digits[2]) <= 5 ? null : "秒數第一位只可 0–5（例：17:05）。";
  }
  return "秒數必須介乎 00–59（例：17:05）。";
}

/**
 * 逐鍵中途「尾兩位 > 59」但其實只是分鐘未打完，不是錯誤：
 *   · 4 位以上：最後一位係秒的第一位（0–5），前面全部當分鐘
 *     （1060 → 106:0、1199 → 119:9、19905 → 199:05）
 *   · 3 位：第 3 個數字由「有冒號」的完整值逐鍵打落去，其實係分鐘第三位
 *     （打字 19959：0:19 → 19:9 → 199:5 → 199:59）
 *     純數字殘留（退格到 `17` 再打 6）唔算，維持「秒第一位只可 0–5」。
 * 分鐘最多 4 位（1439:59）；再多就唔係分:秒欄可以表示的時間。
 */
function midTypingSecondsDigitsAllowed(prev: string, digits: string): boolean {
  if (digits.length < 3) return false;
  if (Number(digits.slice(-2)) <= 59) return false;
  const lastDigit = Number(digits.slice(-1));
  if (digits.length >= 4) {
    return lastDigit <= 5 && digits.length - 1 <= 4;
  }
  return lastDigit > 5 && prev.includes(":");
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
        // 退格之後補的第一位秒數只可 0–5：6:9 一定是 6 分 90 秒，直接報錯
        if (Number(text.split(":")[1][0]) > 5) return firstSecondDigitError();
        return { state: "ok", value: text };
      }
      const digits = typedTimeDigits(prev, text);
      if (digits.length > maxDigits) {
        return {
          state: "invalid",
          error: `數字太長，最多 ${maxDigits} 位（分:秒，例：11:11）。`,
        };
      }
      const secondsError = secondsDigitsError(digits);
      if (secondsError && !midTypingSecondsDigitsAllowed(prev, digits)) {
        return { state: "invalid", error: secondsError };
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
  if (text.includes(":")) {
    const ms = /^(\d{1,4}):(\d{2})$/.exec(text);
    if (!ms) {
      return {
        state: "invalid",
        error: "時間格式錯誤：請填 分:秒（例：11:11）。",
      };
    }
    // 貼上 170:70 這種秒數超界的，直接擋（不遮罩、不改寫、不入框）
    if (Number(ms[2]) > 59) {
      return { state: "invalid", error: "秒數必須介乎 00–59（例：11:11）。" };
    }
  }

  const digits = text.replace(/\D/g, "");
  if (digits.length > maxDigits) {
    return {
      state: "invalid",
      error: `數字太長，最多 ${maxDigits} 位（分:秒，例：11:11）。`,
    };
  }
  // 貼上純數字同樣不准出現秒數 ≥ 60（1199 → 不當 11:99）
  const secondsError = secondsDigitsError(digits);
  if (secondsError) return { state: "invalid", error: secondsError };
  return { state: "ok", value: maskTimeInput(text) };
}

/* =============================================================
 * 完賽時間專用：同時收「分:秒」與「時:分:秒」
 *
 * 2026-12-14 店主要求：
 *   · 75:30 與 1:15:30 都接受，逐鍵打字與貼上都要得，換算後同一個秒數
 *   · 時上限 24、分與秒上限 59；打 60 要進位，不准出現 :60 或以上
 *   · 超過 24 小時（例如 25:00:00）即時擋，不入框
 *
 * 2026-12-14 第四輪（第三方重驗 P0：6 位數字逐鍵被靜默篡改）：
 *   舊版 5 位一律讀成「時:分:秒」並即時進位，逐鍵打 101930 時第 5 鍵的
 *   `10193` 被讀成 1:01:93 再進位成 1:02:33，第 6 鍵又從畫面取數字，
 *   最後變成 10:23:30（使用者從未打過這個時間）；235959 更在第 6 鍵被
 *   上限擋死。根因是「逐鍵中途就進位」＋「下一鍵由畫面反推數字」。
 *   現在規則是「排版只按位數，進位只發生在形狀已完整時」：
 *     · 1–2 位 → 秒（45 → 0:45；75 → 7:5 等第 3 位）
 *     · 3 位   → 分:秒（753 → 7:53；尾兩位 ≥60 時只放一位秒：99:9）
 *     · 4 位   → 分:秒（7530 → 75:30）；尾兩位 ≥60 時改讀「時:分:秒」
 *                的開頭（7560 → 7:56:0）。這裡刻意不進位：4 位一進位，
 *                1163（1:16:30 的第 4 鍵）會變成 12:03，第 5 鍵就永遠
 *                回不到 1:16:30
 *     · 5 位   → 先試「時:分:秒」（11530 → 1:15:30），不成就試
 *                兩點寫法（10193 → 10:19:3，等第 6 位成 10:19:30）
 *     · 6 位   → 時:分:秒，分／秒 ≥60 才進位（101930 → 10:19:30）
 *   所以每一鍵只會多顯示一位，唔會把之前打過的數字改寫成另一個時間。
 * ============================================================= */

/** 總秒數 → `1:15:30`（時不補零、分秒補兩位；只用於「時:分:秒」模式） */
export function formatDurationHMS(seconds: number): string {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(s / 3600)}:${PAD2(Math.floor((s % 3600) / 60))}:${PAD2(s % 60)}`;
}

/**
 * 完賽時間欄（allowHours）的初始顯示值：≥ 1 小時直接用 H:MM:SS，其餘 分:秒。
 *   · 6000 → `1:40:00`（不再寫成 `100:00`，否則退格改秒會被讀成 6 位而變樣）
 *   · 4530 → `1:15:30`
 *   · 3599 → `59:59`（不足一小時保留 分:秒，與使用者手打的寫法一致）
 * 既有成績、OCR 帶入、後台審核草稿都必須經此函式，唔可以再各自呼叫
 * formatTimeMask，否則 100:00 這種「分:秒」寫法會同逐鍵規則打架。
 */
export function formatDurationInputValue(seconds: number): string {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return s >= 3600 ? formatDurationHMS(s) : formatTimeMask(s);
}

/**
 * 數字字串 → 顯示字串（完賽時間欄用）
 *   · 1–2 位：秒（45 → 0:45）；尾兩位 > 59 時只放一位（75 → 7:5）
 *   · 3 位：分:秒（753 → 7:53）；秒 ≥60 時放一位秒（999 → 99:9）
 *   · 4 位：分:秒（7530 → 75:30）；秒 ≥60 時讀成時:分:秒開頭（7560 → 7:56:0）
 *   · 5 位：時:分:秒（11530 → 1:15:30）；不合法則讀兩點寫法（10193 → 10:19:3）
 *   · 6 位：時:分:秒，分／秒進位（101930 → 10:19:30、246060 → 25:01:00）
 * 形狀不成（例如 9999、1663 這種分鐘或秒第一位超界的組合）就原樣返回數字，
 * 由呼叫端報錯；中途值一律不進位，見上面的第四輪說明。
 */
export function maskDurationInput(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits === "") return "";
  if (/^0+$/.test(digits)) return "";
  if (digits.length > TIME_MASK_MAX_DIGITS) return digits;

  const n = digits.length;

  if (n <= 2) {
    if (n === 2 && Number(digits) > 59) return `${digits[0]}:${digits[1]}`;
    return `0:${digits.padStart(2, "0")}`;
  }

  if (n === 3) {
    const s = Number(digits.slice(1));
    if (s <= 59) return `${Number(digits[0])}:${digits.slice(1)}`;
    return `${digits.slice(0, 2)}:${digits.slice(2)}`;
  }

  if (n === 4) {
    const s = Number(digits.slice(2));
    if (s <= 59) return `${Number(digits.slice(0, 2))}:${digits.slice(2)}`;
    // 尾兩位 ≥60：讀成「時:分:秒」的開頭（秒只放第一位，必須 0–5）
    const h = Number(digits[0]);
    const m = Number(digits.slice(1, 3));
    if (m <= 59 && Number(digits[3]) <= 5) {
      return `${h}:${digits.slice(1, 3)}:${digits[3]}`;
    }
    return digits;
  }

  if (n === 5) {
    // 先試完整的「時:分:秒」（11530 → 1:15:30，兩個 60 以內）
    const h1 = Number(digits[0]);
    const m1 = Number(digits.slice(1, 3));
    const s1 = Number(digits.slice(3));
    if (m1 <= 59 && s1 <= 59) return `${h1}:${digits.slice(1, 3)}:${digits.slice(3)}`;
    // 再試兩點寫法（10193 → 10:19:3，第 6 位才是秒的個位）
    const h2 = Number(digits.slice(0, 2));
    const m2 = Number(digits.slice(2, 4));
    if (m2 <= 59 && Number(digits[4]) <= 5) {
      return `${h2}:${digits.slice(2, 4)}:${digits[4]}`;
    }
    return digits;
  }

  // 6 位＝時:分:秒；分／秒 60 以上進位（24000 → 2:40:00、101930 → 10:19:30）
  const h = Number(digits.slice(0, 2));
  const m = Number(digits.slice(2, 4));
  const s = Number(digits.slice(4));
  return formatDurationHMS(h * 3600 + m * 60 + s);
}

/**
 * 完賽時間欄每次按鍵／貼上的統一入口（TimeMaskInput 的 allowHours 模式）：
 *   · 逐鍵：照打過的數字重新遮罩；中途不進位，位數用盡才進位
 *     （101930 → 10:19:30、235959 → 23:59:59、7560 → 7:56:0 等第 5 位）
 *   · 5 位完整值再打第 6 位照收：6 個數字如實讀成 HH:MM:SS
 *     （1:15:30 + 0 → 11:53:00；舊版為擋靜默改寫而封鎖，結果 6 位完賽卡死）
 *   · 貼上 `1:15:30` → `1:15:30`、`75:30` → `75:30`、`1:60:00` → `2:00:00`
 *   · 貼上 `170:70` → `171:10`（秒 70 進位成分，不是原樣留住）
 *   · 貼上 `25:00:00`／`24:00:00` → invalid（超過 24 小時上限）
 *   · 退格照刪完的樣子放行；字母、超過 6 位 → invalid
 */
export function applyDurationMaskEdit(
  raw: string,
  previousValue = "",
  maxSeconds: number = DURATION_MAX_SECONDS
): TimeMaskEdit {
  const text = raw.trim().replace(/：/g, ":");
  const prev = previousValue.trim().replace(/：/g, ":");
  if (text === "") return { state: "ok", value: "" };

  if (isDeletion(prev, text)) return { state: "ok", value: text };

  if (/[^\d:]/.test(text)) {
    return { state: "invalid", error: "只可輸入數字（分:秒 或 時:分:秒）。" };
  }

  const overLimit = (total: number): TimeMaskEdit | null =>
    total > maxSeconds
      ? { state: "invalid", error: `時間不可超過 ${formatDurationHMS(maxSeconds)}（上限 24 小時）。` }
      : null;

  const inserted = singleInsertedChar(prev, text);
  if (inserted !== null) {
    if (inserted === ":") return { state: "ok", value: prev };
    if (/^\d$/.test(inserted)) {
      // 剛退到「75:」再補秒數：先顯示 75:3，下一個數字才成 75:30
      if (/^\d{1,4}:$/.test(prev) && /^\d{1,4}:\d{1,2}$/.test(text)) {
        const firstSecondDigit = text.split(":")[1][0];
        if (Number(firstSecondDigit) > 5) return firstSecondDigitError();
        const total = Number(prev.replace(/\D/g, "")) * 60 + Number(text.split(":")[1]);
        return overLimit(total) ?? { state: "ok", value: text };
      }
      // 剛退到「1:15:」再補秒數：先顯示 1:15:3
      if (/^\d{1,2}:\d{2}:$/.test(prev) && /^\d{1,2}:\d{2}:\d{1,2}$/.test(text)) {
        const firstSecondDigit = text.split(":")[2][0];
        if (Number(firstSecondDigit) > 5) return firstSecondDigitError();
        const [h, m, s] = text.split(":").map(Number);
        return overLimit(h * 3600 + m * 60 + s) ?? { state: "ok", value: text };
      }
      /*
       * 2026-12-14 第五輪：5 位完整值＋第 6 鍵照收。
       * 以前這裡會擋（1:15:30 再打一位 → 報錯），結果 100000／101530／123456
       * 這類 6 位完賽時間有 42.9% 在第 6 鍵卡死。現在 6 個數字如實讀成
       * HH:MM:SS（1:15:30 + 0 → 11:53:00），換算小字會即時顯示系統的理解，
       * 唔會靜默改寫成使用者睇唔出的另一個時間。
       */
      const digits = typedTimeDigits(prev, text);
      if (digits.length > TIME_MASK_MAX_DIGITS) {
        return {
          state: "invalid",
          error: `數字太長，最多 ${TIME_MASK_MAX_DIGITS} 位（例：75:30 或 1:15:30）。`,
        };
      }
      const masked = maskDurationInput(digits);
      const parsed = parseTimeMask(masked);
      if (parsed.state === "invalid") {
        // 逐鍵中途的半成品（7:5、1:15:3、7:56:0）先放行，下一個數字才成完整形狀
        const partial = partialDurationSeconds(masked);
        if (partial !== null) return overLimit(partial) ?? { state: "ok", value: masked };
        return { state: "invalid", error: unmaskableDurationError(masked, parsed.error) };
      }
      return overLimit(parsed.state === "ok" ? parsed.seconds : 0) ?? {
        state: "ok",
        value: masked,
      };
    }
  }

  // 貼上整段「時:分:秒」（1:15:30、1：15：30）：分／秒可 60 以上，進位後再檢查上限
  const hms = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(text);
  if (hms) {
    const total = Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]);
    return overLimit(total) ?? { state: "ok", value: formatDurationHMS(total) };
  }

  // 貼上整段「分:秒」（75:30、75:60）
  if (text.includes(":")) {
    const ms = /^(\d{1,4}):(\d{2})$/.exec(text);
    if (!ms) {
      return {
        state: "invalid",
        error: "時間格式錯誤：請填 分:秒（例：75:30）或 時:分:秒（例：1:15:30）。",
      };
    }
    const total = Number(ms[1]) * 60 + Number(ms[2]);
    return overLimit(total) ?? { state: "ok", value: formatTimeMask(total) };
  }

  // 貼上純數字：4 位內當分:秒、5–6 位當時:分:秒（與逐鍵同一讀法）
  const digits = text.replace(/\D/g, "");
  if (digits.length > TIME_MASK_MAX_DIGITS) {
    return {
      state: "invalid",
      error: `數字太長，最多 ${TIME_MASK_MAX_DIGITS} 位（例：75:30 或 1:15:30）。`,
    };
  }
  const masked = maskDurationInput(digits);
  const parsed = parseTimeMask(masked);
  if (parsed.state === "invalid") {
    const partial = partialDurationSeconds(masked);
    if (partial !== null) return overLimit(partial) ?? { state: "ok", value: masked };
    return { state: "invalid", error: unmaskableDurationError(masked, parsed.error) };
  }
  return overLimit(parsed.state === "ok" ? parsed.seconds : 0) ?? { state: "ok", value: masked };
}

/** 上限的中文寫法（`2400` → `40:00`、`86399` → `23:59:59`） */
export function timeLimitLabel(maxSeconds: number): string {
  return maxSeconds >= 3600 ? formatDurationHMS(maxSeconds) : formatTimeMask(maxSeconds);
}

/**
 * 遮罩砌唔成形狀時，給一句使用者睇得明的中文錯誤。
 * 例：1663（16 分 63 秒）、1199——4 位數的分:秒最多 99:59，
 * 再長的時間要寫成 時:分:秒（166 分鐘＝2:46:xx）。
 */
function unmaskableDurationError(masked: string, fallback: string): string {
  return /^\d{1,6}$/.test(masked)
    ? "時間格式錯誤：分:秒最多 99:59；更長的時間請用 時:分:秒（例：2:46:39）。"
    : fallback;
}

/**
 * 逐鍵中途的半成品秒數（`7:5` → 425、`1:15:3` → 4503、`7:56:0` → 27360）；
 * 不是半成品回 null。只在「上一個字與下一個字之間」出現，用來照樣做上限檢查：
 * 打 17070 時第 5 位的 `1707:0` 已經超站點上限，不可以因為形狀未完整就放行。
 */
function partialDurationSeconds(value: string): number | null {
  const ms = /^(\d{1,4}):(\d)$/.exec(value);
  if (ms) return Number(ms[1]) * 60 + Number(ms[2]);
  const hms = /^(\d{1,2}):(\d{2}):(\d)$/.exec(value);
  if (hms) return Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]);
  return null;
}

/**
 * 補秒數第一位（十位）不是 0–5 的統一錯誤。
 * 秒只可以 00–59，十位打 6–9 一定超界（6:9 ＝ 6 分 90 秒），
 * 與其靜默當成「進位」或把它挪去做分鐘，不如即時報錯、保留原值。
 */
function firstSecondDigitError(): TimeMaskEdit {
  return {
    state: "invalid",
    error: "秒數第一位只可 0–5（秒數必須介乎 00–59，例：6:05）。",
  };
}

/** 時間輸入框的統一選項（TimeMaskInput 與測試共用同一份規則） */
export interface TimeEditOptions {
  /** 允許「時:分:秒」（完賽時間）；預設 false＝固定「分:秒」 */
  allowHours?: boolean;
  /** 「分:秒」模式最多幾位數字（配速 4 位、其餘 6 位） */
  maxDigits?: number;
  /** 秒數上限；超過即 invalid（輸入框據此阻擋，錯值不入框、不入庫） */
  maxSeconds?: number;
}

/**
 * 輸入框每次編輯的唯一入口：
 *   · 分:秒（站點／跑步／完賽數據）→ 嚴格遮罩，秒永不 ≥ 60，貼上 170:70 直接擋
 *   · 時:分:秒（完賽時間，allowHours）→ 60 進位、上限 24 小時
 *   · 有 maxSeconds 時再驗一次範圍（站點 40:00、跑步 60:00…），
 *     超限回 invalid，呼叫端保留上一個合法值，錯值不會留在框裡。
 */
export function editTimeInput(
  raw: string,
  previousValue = "",
  options: TimeEditOptions = {}
): TimeMaskEdit {
  const { allowHours = false, maxDigits = TIME_MASK_MAX_DIGITS, maxSeconds } = options;

  const result = allowHours
    ? applyDurationMaskEdit(raw, previousValue, maxSeconds ?? DURATION_MAX_SECONDS)
    : applyTimeMaskEdit(raw, maxDigits, previousValue);
  if (result.state !== "ok") return result;

  if (maxSeconds !== undefined && result.value !== "") {
    const parsed = parseTimeMask(result.value);
    if (parsed.state === "invalid") {
      // 逐鍵中途的半成品（7:5、1:15:3）不是錯誤，但上限照樣要驗；
      // 剛刪到「1:」「1:15:」這種只剩冒號的，也必須放行，否則退格會卡死。
      const partial = partialDurationSeconds(result.value);
      if (partial === null) {
        if (/:$/.test(result.value)) return result;
        /*
         * 刪剩純數字（`11`、`40`）係退格過渡，一定要放行，否則退格會卡死；
         * 佢過唔到 parseTimeMask，失焦／送出照樣報錯，唔會靜默當秒數。
         */
        if (!result.value.includes(":")) return result;
        return { state: "invalid", error: parsed.error };
      }
      if (partial > maxSeconds) {
        return {
          state: "invalid",
          error: `時間不可超過 ${timeLimitLabel(maxSeconds)}。`,
        };
      }
      return result;
    }
    if (parsed.state === "ok" && parsed.seconds > maxSeconds) {
      return {
        state: "invalid",
        error: `時間不可超過 ${timeLimitLabel(maxSeconds)}。`,
      };
    }
  }

  return result;
}

/**
 * 解析輸入框的值（只收「形狀完整」的值：分:秒 或 時:分:秒）：
 *   · `11:11` → 671、`75:30` → 4530（分:秒；總分鐘可超過 60）
 *   · `1:15:30` → 4530（時:分:秒；與 75:30 同一個秒數）
 *   · `1:60:00` → 7200、`75:60` → 4560（店主要求：60 進位，不准出現 :60）
 *   · `25:00:00`、`24:00:00` → invalid（時上限 24 小時，即最多 23:59:59）
 *   · `abc`、`4:2`、超過 6 位 → invalid
 * 空字串 → empty（選填欄位留空合法；必填欄位由呼叫端自行報「請填寫」）。
 *
 * 2026-12-14 第四輪（P2）：唔再接受「冇冒號」的純數字。
 * 以前退格刪到剩「11」會靜默當成 11 秒送出；現在 1–2 位、`11:`、
 * `17:0` 這類未完成形狀一律 invalid，由表單報錯，唔會變成另一個時間。
 * 逐鍵中途的半成品由 editTimeInput 放行顯示，但提交／失焦一定解析失敗。
 *
 * 進位規則只在本檔這一處：分／秒打 60 以上就往上進，回傳的永遠是總秒數，
 * 所以顯示端不可能出現 `:60`；上限則與 API／DB 同一個數字（86399 秒）。
 */
export function parseTimeMask(raw: string): TimeMaskParse {
  const text = raw.trim().replace(/：/g, ":");
  if (text === "") return { state: "empty" };

  let total = 0;

  const clock = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(text);
  if (clock) {
    total = Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  } else {
    const ms = /^(\d{1,4}):(\d{2})$/.exec(text);
    if (ms) {
      total = Number(ms[1]) * 60 + Number(ms[2]);
    } else if (/^\d{1,6}$/.test(text)) {
      return {
        state: "invalid",
        error: "時間格式不完整：請填 分:秒（例：11:11）或 時:分:秒（例：1:15:30）。",
      };
    } else if (/^\d{1,4}:$/.test(text)) {
      return {
        state: "invalid",
        error: "時間格式不完整：請補秒數（例：11:05）。",
      };
    } else if (/:\d$/.test(text)) {
      return {
        state: "invalid",
        error: "時間格式不完整：秒數要兩位（例：17:05 或 7:56:05）。",
      };
    } else {
      return {
        state: "invalid",
        error:
          "時間格式錯誤：請填 分:秒（例：11:11）或 時:分:秒（例：1:15:30），只可輸入數字。",
      };
    }
  }

  if (total > DURATION_MAX_SECONDS) {
    return { state: "invalid", error: "時間不可超過 23:59:59（上限 24 小時）。" };
  }

  return { state: "ok", seconds: total };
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
 * 「HH:MM」完整形狀的即時範圍檢查（小時 00–23、分鐘 00–59）。
 * 未成形的中途值（`19`、`19:3`）回 null：那是逐鍵的過渡，不是錯誤。
 * 2026-12-14：新增，讓 2500／1960 這類超限值在按鍵當下就被擋，
 * 不再「先留在框裡、等失焦或提交才報錯」。
 */
function clockRangeError(value: string): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!m) return null;
  if (Number(m[1]) > 23) return "小時必須介乎 00–23（例：19:30）。";
  if (Number(m[2]) > 59) return "分鐘必須介乎 00–59（例：19:30）。";
  return null;
}

/**
 * 輸入框每次按鍵／貼上的統一入口（ClockMaskInput 用）：
 *   · 先 trim、全形冒號 → 半形（` 9：30 ` → `09:30`）
 *   · 逐鍵（本次只多一個數字）：照數字重新遮罩，`19` + `3` → `19:3`、
 *     再加 `0` → `19:30`，不會被「1:930」這種自動補冒號後的樣子卡死
 *   · 貼上整段：只收 24 小時制的「時:分」；有冒號但形狀不完整（`19:3`）→ invalid
 *   · 超出 00–23／00–59（`2400`、`1960`、`25:00`）→ 即時 invalid，不入框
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
      let candidate: string;
      // 剛退到「19:」再補分鐘：先顯示 19:3，下一個數字才成 19:30
      if (/^\d{1,2}:$/.test(prev) && /^\d{1,2}:\d{1,2}$/.test(text)) {
        candidate = text;
      } else {
        const digits = text.replace(/\D/g, "");
        if (digits.length > CLOCK_MASK_MAX_DIGITS) {
          return {
            state: "invalid",
            error: `數字太長，最多 ${CLOCK_MASK_MAX_DIGITS} 位（例：19:30）。`,
          };
        }
        candidate = maskClockInput(digits);
      }
      const rangeError = clockRangeError(candidate);
      if (rangeError) return { state: "invalid", error: rangeError };
      const minuteError = clockMinuteFirstDigitError(candidate);
      if (minuteError) return { state: "invalid", error: minuteError };
      return { state: "ok", value: candidate };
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
  const value = maskClockInput(text);
  const rangeError = clockRangeError(value);
  if (rangeError) return { state: "invalid", error: rangeError };
  const minuteError = clockMinuteFirstDigitError(value);
  if (minuteError) return { state: "invalid", error: minuteError };
  return { state: "ok", value };
}

/**
 * 分鐘的第一位（十位）只可 0–5：退格到「19:」再補分鐘時，
 * 19:6／19:7 一定是 19:60 以上，即時報錯，唔好先留在框裡等第 4 位。
 * 未成形的 `19`、`19:3`、`19:30` 都由這裡或 clockRangeError 處理。
 */
function clockMinuteFirstDigitError(value: string): string | null {
  const m = /^\d{1,2}:(\d)$/.exec(value);
  if (m && Number(m[1]) > 5) {
    return "分鐘第一位只可 0–5（分鐘必須介乎 00–59，例：19:30）。";
  }
  return null;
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

/**
 * `HH:MM:SS`（或 `M:SS`）→ 完賽時間欄（allowHours）的初始值。
 * 與 clockToTimeMask 的分別：≥ 1 小時保留 H:MM:SS（`01:40:00` → `1:40:00`），
 * 唔會寫成 `100:00`，否則退格改秒時 6 個數字會被重新解讀成另一個時間。
 */
export function clockToDurationInput(raw: string): string {
  const parsed = parseTimeMask(raw);
  return parsed.state === "ok" ? formatDurationInputValue(parsed.seconds) : raw;
}
