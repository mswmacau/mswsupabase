/**
 * src/lib/admin-form-validation.ts — 後台三個活動類表單的共用驗證（D-07）
 *
 * 為什麼要有這一支：
 *   活動（EventManager）、賽事（RaceForm）、HYROX 場次（HyroxEventForm）原本各自
 *   寫驗證，同一件事出現三種講法，例如空標題：
 *     · EventManager：沒有前端驗證，等 API 回「請填寫活動標題（1–120 字）。」
 *     · RaceForm：「請填寫賽事名稱。」
 *     · HyroxEventForm：「請填寫場次標題。」
 *   使用者同一個錯看到三句不同的字，維運也難查。
 *
 * 本檔只放「規則 + 逐字文案」，不含任何 UI 或資料結構，三邊 import 同一份。
 * 欄位本質不同的部分（賽事組別 divisions、活動 series、HYROX 的費用幣別）
 * 不進來這裡，留在各自的表單。
 *
 * 與 API 的關係：不動 API 契約、不改伺服器端訊息；前端先驗一次只是少一次來回，
 * 伺服器仍是最終防線（它的訊息可能比這裡更細，屬正常）。
 */

/** 標題長度上限（與 DB check constraint／API 白名單同值：120） */
export const FORM_TITLE_MAX = 120;
/** 地點長度上限（events API：120） */
export const FORM_LOCATION_MAX = 120;
/** 名額範圍（events API：1–99999） */
export const FORM_CAPACITY_MIN = 1;
export const FORM_CAPACITY_MAX = 99999;
/** 排序範圍（events 表 sort_order；負數無意義） */
export const FORM_SORT_MIN = 0;
export const FORM_SORT_MAX = 9999;

/** 三個表單逐字共用的錯誤訊息 */
export const FORM_MSG = {
  /** 空標題與超長標題共用同一句（都違反 1–120 字） */
  title: `請填寫標題（1–${FORM_TITLE_MAX} 字）。`,
  startDateRequired: "請選擇開始日期。",
  /** 日期與時間共用：哪一種結束早於開始都講這句 */
  endBeforeStart: "結束時間不可早於開始時間。",
  locationTooLong: `地點請填 ${FORM_LOCATION_MAX} 字以內。`,
  capacityInvalid: `名額請填 ${FORM_CAPACITY_MIN}–${FORM_CAPACITY_MAX} 的整數。`,
  sortInvalid: `排序請填 ${FORM_SORT_MIN}–${FORM_SORT_MAX} 的整數。`,
  feeInvalid: "費用請填 0 或正數（澳門幣）。",
  phoneInvalid: "電話請填 7–15 位數字（可加 +、-、空格、*）。",
} as const;

/** 標題：trim 後 1–120 字；回傳錯誤字串或 null */
export function validateTitle(value: string): string | null {
  const v = value.trim();
  if (Array.from(v).length < 1 || Array.from(v).length > FORM_TITLE_MAX) {
    return FORM_MSG.title;
  }
  return null;
}

/** 開始日期必填；回傳錯誤字串或 null */
export function validateStartDate(value: string): string | null {
  return value.trim() === "" ? FORM_MSG.startDateRequired : null;
}

/**
 * 結束不可早於開始。
 * · 純日期：字串比較即可（YYYY-MM-DD）
 * · 同日時再比時間（HH:MM）：結束時間早於開始時間 → 同一個訊息
 */
export function validateEndNotBeforeStart(
  startDate: string,
  endDate: string,
  startTime?: string,
  endTime?: string
): string | null {
  const sd = startDate.trim();
  const ed = endDate.trim();
  if (sd && ed) {
    if (ed < sd) return FORM_MSG.endBeforeStart;
    if (ed === sd && startTime?.trim() && endTime?.trim() && endTime.trim() < startTime.trim()) {
      return FORM_MSG.endBeforeStart;
    }
  }
  return null;
}

/**
 * 是否需要比較起訖「時鐘」。
 * 跨日活動（end_date 存在且晚於 event_date）的結束時間本來就會早於開始時間，
 * 例如 12-20 19:00 → 12-21 02:00，不能拿同一天的時鐘大小去擋。
 * 只有「未填結束日期」或「結束日期＝開始日期」屬同日活動，才需要比。
 */
export function timesNeedOrderCheck(eventDate: string, endDate: string): boolean {
  const sd = eventDate.trim();
  const ed = endDate.trim();
  return ed === "" || ed === sd;
}

/**
 * 嚴格整數解析（禮品積分／庫存／每人上限／排序、教練排序等）。
 * 只收 `-?digits`，其餘（e、1e3、1.5、abc）一律回 NaN，留空回 null。
 * 配合 `type="text"` 使用：`type="number"` 會把非法輸入吞成空字串，
 * 令「亂填」被誤判成「留空」而靜默送 null。
 */
export function parseStrictInteger(value: string): number | null {
  const v = value.trim();
  if (v === "") return null;
  if (!/^-?\d+$/.test(v)) return Number.NaN;
  return Number(v);
}

/** 地點長度（選填；null/undefined 視為空） */
export function validateLocation(value: string | null | undefined): string | null {
  return (value ?? "").trim().length > FORM_LOCATION_MAX ? FORM_MSG.locationTooLong : null;
}

/** 名額（空 = 不限）；合法回 null */
export function validateCapacity(value: string): string | null {
  const v = value.trim();
  if (v === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < FORM_CAPACITY_MIN || n > FORM_CAPACITY_MAX) {
    return FORM_MSG.capacityInvalid;
  }
  return null;
}

/** 排序（必填整數 0–9999） */
export function validateSortOrder(value: string): string | null {
  const v = value.trim();
  const n = Number(v);
  if (v === "" || !Number.isInteger(n) || n < FORM_SORT_MIN || n > FORM_SORT_MAX) {
    return FORM_MSG.sortInvalid;
  }
  return null;
}

/** 費用（元，可為 0；負數或非數字 → 錯誤） */
export function validateFeeYuan(value: string): string | null {
  const v = value.trim();
  if (v === "") return FORM_MSG.feeInvalid;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return FORM_MSG.feeInvalid;
  return null;
}

/**
 * 一般聯絡電話（後台收款電話等）：選填，填了就要有 7–15 位數字。
 * 容許 +、-、空格、括號等常見寫法；去掉分隔符後必須全是數字。
 * 2026-12-17 站主：收款電話可以輸入 * 遮蓋（例如 +853 66***054），
 * * 當作一位數字（萬用字元）計入 7–15 位。
 * 澳門本地 8 位手機的嚴格口徑另見 src/lib/profile-fields.ts 的 normalizePhone。
 */
export function validateContactPhone(value: string, required = false): string | null {
  const v = value.trim();
  if (v === "") return required ? "請填寫聯絡電話。" : null;
  const digits = v.replace(/[\s\-()]/g, "").replace(/^\+/, "");
  if (!/^[0-9*]+$/.test(digits) || digits.length < 7 || digits.length > 15) {
    return FORM_MSG.phoneInvalid;
  }
  return null;
}
