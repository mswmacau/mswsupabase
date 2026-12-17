/**
 * src/lib/profile-fields.ts — 會員實名資料的共同解析與驗證
 *
 * Owner：白客（backend-engineer）；前端不直接 import 本檔。
 * 契約來源：交付需求「付費活動（HYROX）＋會員實名資料」交付 2。
 *
 * 【為什麼獨立一支】/api/auth/signup 與 /api/profile/complete 驗的是同一組欄位，
 * 口徑（尤其電話正規化）必須完全一致，否則註冊時寫進 profiles 的電話
 * 與之後補資料時寫的會長得不一樣。只放一處，兩邊都 import。
 *
 * 【硬性規則】
 *   · 任何情況都回傳結果物件，不 throw —— 呼叫端負責轉成 HTTP 400。
 *   · 錯誤訊息是給終端客戶看的繁中句子，不含欄位路徑／SQL／堆疊。
 *   · 所有字串先 trim 再驗，長度以「字元（code point）」計，
 *     避免 emoji／罕用字被算成 2 個而誤判超長。
 *
 * 【電話口徑（澳門）】兩套模式（由 parseRealNameFields 的 options.phoneRule 選）：
 *   · "full"（預設，HYROX 報名用）：寬鬆驗證，容許空格、連字號、括號、+853／853 國碼，
 *     正規化後必須剛好 8 位數字，入庫存 8 位數字（不存國碼）。
 *   · "last4"（2026-12-18 起，會員註冊 / 完成註冊用）：只收集電話號碼最後 4 位數字。
 *     接受 4 位數字（或不小心貼上完整澳門 8 位號碼 → 自動取後 4 位），入庫存 4 位數字。
 *     DB 端 handle_new_user 與本檔用同一套規則清洗（見 migration-20261218-registration-fields.sql）。
 *
 * 【姓名】中英均可：2–40 個字元（code point），除控制字元與 < > 外不限制字形。
 *
 * 【2026-12-17】站主指示：註冊取消「身份證後四位」(id_last4)，改為
 * 「Instagram 帳號（選填）」。本檔唔再解析／要求 id_last4；新增 instagram 選填。
 * DB 端見 migration-20261217-member-instagram.sql（profiles.instagram + handle_new_user）。
 * 【2026-12-18】站主指示：會員註冊電話改為只收後 4 位數字、姓名標示「中英均可」、
 * 取消顯示名稱輸入（display_name 由 handle_new_user 用姓名／電郵前綴補上）。
 */

/** 與 DB check constraint profiles_gender_check 一字對齊 */
export const GENDERS = ["male", "female", "undisclosed"] as const;
export type GenderValue = (typeof GENDERS)[number];

/** 正規化後的實名欄位；null = 未填（DB 允許 null） */
export type RealNameFields = {
  full_name: string | null;
  gender: GenderValue | null;
  phone: string | null;
  /** Instagram 帳號（選填；2026-12-17 取代原 id_last4，不再收集證件後四位） */
  instagram: string | null;
};

export type ParseRealNameResult =
  | { ok: true; value: RealNameFields }
  | { ok: false; fields: Record<string, string> };

/** 以 code point 計長（中文／emoji 都算 1 個字） */
function charLen(s: string): number {
  return Array.from(s).length;
}

/** 控制字元與 HTML 角括號一律拒絕（避免日後被當成 HTML 或用來塞換行） */
const UNSAFE_RE = /[\u0000-\u001f\u007f<>]/;

export const FULL_NAME_MIN = 2;
export const FULL_NAME_MAX = 40;
export const PHONE_MAX = 30;

/** 註冊電話（後 4 位數字）：剛好 4 位數字 */
export const PHONE_LAST4_RE = /^[0-9]{4}$/;

/** 電話驗證模式：full＝完整澳門 8 位（HYROX 報名）；last4＝註冊只收後 4 位 */
export type PhoneRule = "full" | "last4";

/** Instagram 帳號上限（官方帳號名稱最長 30 字） */
export const INSTAGRAM_MAX = 30;
/** Instagram 帳號格式：去掉開頭 @ 之後，只准英文字母、數字、底線、點，1–30 字 */
export const INSTAGRAM_RE = /^[A-Za-z0-9._]{1,30}$/;

/**
 * Instagram 帳號正規化：trim、去掉開頭 @；空字串 → null（選填）。
 * 格式不合亦回 null —— 呼叫端要先用 INSTAGRAM_RE 判斷「無效」（見 parseRealNameFields）。
 */
export function normalizeInstagram(raw: string): string | null {
  const v = raw.trim().replace(/^@+/, "");
  if (v === "") return null;
  return INSTAGRAM_RE.test(v) ? v : null;
}

/** 國際電話位數（去掉 +、-、空格、括號後）：7–15 位數字 */
export const PHONE_INTL_MIN = 7;
export const PHONE_INTL_MAX = 15;

/**
 * 國際電話正規化（會員個人資料／後台會員編輯用）：
 *   · 接受港澳、內地及海外號碼，唔再硬鎖澳門 8 位
 *   · 容許 +、-、空格、括號、點號等常見分隔符
 *   · 去掉分隔符與開頭 + 後，必須是 7–15 位數字，入庫只存數字
 * 個人資料頁（會員自己改資料）與管理員改會員用這個較寬口徑。
 * 註冊（2026-12-18 起）只收後 4 位（normalizePhoneLast4）；HYROX 報名仍要求完整 8 位（normalizePhone）。
 */
export function normalizePhoneIntl(raw: string): string | null {
  const cleaned = raw.replace(/[\s\-().]/g, "").replace(/^\+/, "");
  // 澳門 +853 後面剛好 8 位時剝掉國碼，與舊資料的 8 位本地號碼保持一致
  const local = cleaned.replace(/^853(?=[0-9]{8}$)/, "");
  return new RegExp(`^[0-9]{${PHONE_INTL_MIN},${PHONE_INTL_MAX}}$`).test(local)
    ? local
    : null;
}

/**
 * 電話正規化（澳門寬鬆口徑）
 *   "+853 6612 3456" / "853-66123456" / "66123456" → "66123456"
 * 不是 8 位數字 → null
 *
 * 國碼只在「後面剛好還有 8 位數字」時才剝掉（lookahead），
 * 避免把剛好以 853 開頭的 8 位本地號碼吃掉 3 位變成 5 位而誤判為無效。
 * 同一套規則在 DB 的 handle_new_user 也有一份（2026-12-18 起該 trigger 同時支援
 * 註冊的 4 位後四位，見 migration-20261218-registration-fields.sql）。
 */
export function normalizePhone(raw: string): string | null {
  const cleaned = raw.replace(/[\s\-()]/g, "");
  const stripped = cleaned.replace(/^\+?853(?=[0-9]{8}$)/, "");
  return /^[0-9]{8}$/.test(stripped) ? stripped : null;
}

/**
 * 電話後 4 位正規化（會員註冊用；2026-12-18 起）
 *   "5678" → "5678"
 *   "6612 3456" / "+853 6612 3456" → "3456"（不小心貼上完整澳門號碼時自動取後 4 位）
 * 其餘（不是 4 位，也不是 8 位澳門號碼）→ null
 */
export function normalizePhoneLast4(raw: string): string | null {
  let cleaned = raw.replace(/[\s\-()]/g, "");
  // 完整澳門 8 位號碼（可帶 +853／853）→ 取後 4 位
  if (cleaned.length > 8) {
    cleaned = cleaned.replace(/^\+?853(?=[0-9]{8}$)/, "");
  }
  if (/^[0-9]{8}$/.test(cleaned)) cleaned = cleaned.slice(-4);
  return PHONE_LAST4_RE.test(cleaned) ? cleaned : null;
}

/**
 * 解析並驗證實名資料。
 *
 * @param body   readJson() 的結果
 * @param mode   "required"：姓名／性別／電話必填（/api/profile/complete、HYROX 報名）
 *               "optional"：可全部不填，但填了就必須合法（/api/auth/signup）
 *               （Instagram 選填，兩邊都唔會強制。）
 * @param options.phoneRule "full"（預設：8 位澳門電話，HYROX 報名）｜
 *                          "last4"（只收電話號碼後 4 位數字，會員註冊 / 完成註冊）
 */
export function parseRealNameFields(
  body: Record<string, unknown>,
  mode: "required" | "optional",
  options?: { phoneRule?: PhoneRule }
): ParseRealNameResult {
  const fields: Record<string, string> = {};
  const required = mode === "required";
  const phoneRule: PhoneRule = options?.phoneRule ?? "full";

  /** 取出字串欄位；非字串（含 number / object）一律當作格式錯誤 */
  function readString(key: string): { present: boolean; value: string; bad: boolean } {
    const raw = body[key];
    if (raw === undefined || raw === null) return { present: false, value: "", bad: false };
    if (typeof raw !== "string") return { present: true, value: "", bad: true };
    const value = raw.trim().replace(/\s+/g, " ");
    return { present: value.length > 0, value, bad: false };
  }

  /* ---------- full_name ---------- */
  let fullName: string | null = null;
  {
    const f = readString("full_name");
    if (f.bad) {
      fields.full_name = "姓名格式錯誤。";
    } else if (!f.present) {
      if (required) fields.full_name = "請填寫姓名（中英均可）。";
    } else if (UNSAFE_RE.test(f.value)) {
      fields.full_name = "姓名含有不允許的符號。";
    } else if (charLen(f.value) < FULL_NAME_MIN || charLen(f.value) > FULL_NAME_MAX) {
      fields.full_name = `姓名長度需為 ${FULL_NAME_MIN}–${FULL_NAME_MAX} 個字。`;
    } else {
      fullName = f.value;
    }
  }

  /* ---------- gender ---------- */
  let gender: GenderValue | null = null;
  {
    const f = readString("gender");
    if (f.bad) {
      fields.gender = "性別格式錯誤。";
    } else if (!f.present) {
      if (required) fields.gender = "請選擇性別。";
    } else if (!(GENDERS as readonly string[]).includes(f.value)) {
      fields.gender = "性別只能是 male、female 或 undisclosed。";
    } else {
      gender = f.value as GenderValue;
    }
  }

  /* ---------- phone（full＝8 位澳門電話；last4＝註冊只收後 4 位數字） ---------- */
  let phone: string | null = null;
  {
    const f = readString("phone");
    if (f.bad) {
      fields.phone = "電話格式錯誤。";
    } else if (!f.present) {
      if (required) {
        fields.phone =
          phoneRule === "last4"
            ? "請填寫電話號碼後 4 位數字。"
            : "請填寫聯絡電話。";
      }
    } else if (f.value.length > PHONE_MAX) {
      fields.phone = `電話最多 ${PHONE_MAX} 個字元。`;
    } else if (phoneRule === "last4") {
      const normalized = normalizePhoneLast4(f.value);
      if (!normalized) {
        fields.phone =
          "請填寫電話號碼後 4 位數字（只需填最後 4 位，例如 5678）。";
      } else {
        phone = normalized;
      }
    } else {
      const normalized = normalizePhone(f.value);
      if (!normalized) {
        fields.phone = "請填寫 8 位澳門手機號碼（可帶 +853）。";
      } else {
        phone = normalized;
      }
    }
  }

  /* ---------- instagram（選填；2026-12-17 取代原 id_last4） ---------- */
  let instagram: string | null = null;
  {
    const f = readString("instagram");
    if (f.bad) {
      fields.instagram = "Instagram 帳號格式錯誤。";
    } else if (f.present) {
      const v = f.value.replace(/^@+/, "");
      if (!INSTAGRAM_RE.test(v)) {
        fields.instagram = `Instagram 帳號只能包含英文字母、數字、底線與點，最多 ${INSTAGRAM_MAX} 字。`;
      } else {
        instagram = v;
      }
    }
    // 無填 → null（選填，唔算錯）
  }

  if (Object.keys(fields).length > 0) return { ok: false, fields };

  return {
    ok: true,
    value: { full_name: fullName, gender, phone, instagram },
  };
}
