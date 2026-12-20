/**
 * src/components/hyrox/api.ts — HYROX 報名相關 API 呼叫（client only）
 *
 * 為什麼不用 @/lib/fetch-json 的 postJson：
 *   報名契約的錯誤回應帶 `code`（VALIDATION / EVENT_CLOSED / ALREADY_REGISTERED …），
 *   前端要按 code 分流（例如 ALREADY_REGISTERED 要引導去看報名狀態、PROOF_REQUIRED
 *   要回去第三步重傳）。FetchError 只保留 message 與 fields，code 會丟掉，
 *   所以這裡自己包一層：**不拋錯，回傳判別式聯集**，呼叫端不會漏接錯誤分支。
 *
 * 失敗一律轉成可直接顯示的中文訊息；網路層與非 JSON 回應各給明確文案。
 */

import type { PaymentStatus } from "@/lib/types";

export interface HyroxApiFailure {
  ok: false;
  /** 契約錯誤碼；網路錯誤或未預期格式時為 "NETWORK" / "BAD_RESPONSE" */
  code: string;
  error: string;
  fields?: Record<string, string>;
}

export type HyroxApiResult<T> = ({ ok: true } & T) | HyroxApiFailure;

const NETWORK_ERROR = "網路中斷，請檢查連線後再試。";

/** 送出請求；永遠 resolve（錯誤以 {ok:false} 回傳） */
async function send<T extends object>(
  url: string,
  method: "GET" | "POST" | "PATCH",
  body?: unknown
): Promise<HyroxApiResult<T>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { ok: false, code: "NETWORK", error: NETWORK_ERROR };
  }

  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    // 最常見成因：端點還沒實作（回 HTML 404 頁）。如實講，不要假裝成功。
    return {
      ok: false,
      code: "BAD_RESPONSE",
      error:
        res.status === 404
          ? "這個功能還未接通（伺服器找不到接口），請聯絡管理員。"
          : `伺服器回應異常（HTTP ${res.status}），請稍後再試。`,
    };
  }

  const data: unknown = await res.json().catch(() => null);
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return {
      ok: false,
      code: "BAD_RESPONSE",
      error: `伺服器回應異常（HTTP ${res.status}），請稍後再試。`,
    };
  }

  const obj = data as Record<string, unknown>;
  if (!res.ok || obj.ok !== true) {
    return {
      ok: false,
      code:
        typeof obj.code === "string"
          ? obj.code
          : !res.ok
            ? "BAD_RESPONSE"
            : "ERROR",
      error:
        typeof obj.error === "string" && obj.error.trim().length > 0
          ? obj.error
          : !res.ok
            ? `伺服器回應異常（HTTP ${res.status}），請稍後再試。`
            : "提交失敗，請稍後再試。",
      fields:
        obj.fields && typeof obj.fields === "object"
          ? (obj.fields as Record<string, string>)
          : undefined,
    };
  }

  return { ok: true, ...(obj as unknown as T) };
}

/** 送出 JSON（POST）；永遠 resolve */
export function postHyrox<T extends object>(
  url: string,
  body: unknown
): Promise<HyroxApiResult<T>> {
  return send<T>(url, "POST", body);
}

/** 讀取 JSON（GET）；永遠 resolve */
export function getHyrox<T extends object>(url: string): Promise<HyroxApiResult<T>> {
  return send<T>(url, "GET");
}

/**
 * 局部更新（PATCH）；永遠 resolve。
 * 2026-11-29 新增：管理端補填 8 站分段（PATCH /api/admin/hyrox/results）。
 */
export function patchHyrox<T extends object>(
  url: string,
  body: unknown
): Promise<HyroxApiResult<T>> {
  return send<T>(url, "PATCH", body);
}

/* =============================================================
 * POST /api/hyrox/register
 * ============================================================= */

/**
 * 單題答案。口徑與 src/lib/hyrox-form-config.ts 的
 * validateAndNormalizeSubmission() 一致：
 *   · radio / select          → string（選項 value）
 *   · short_text / long_text  → string
 *   · number                  → string 或 number（後端一律 trim 成字串）
 *   · checkbox                → string[]
 *   · 未填                    → null 或直接省略該 key
 */
export type HyroxAnswerValue = string | number | string[] | null;

/**
 * POST /api/hyrox/register 的請求 body。
 * 契約來源：src/app/api/hyrox/register/route.ts 檔頭（定稿）＋實際讀取的欄位：
 *   event_id, profile{full_name,gender,phone,instagram?}, selected_tier_id?,
 *   answers?, disclaimer_accepted, proof_path?
 *   （2026-12-17：profile 唔再收 id_last4，改收 Instagram 選填。）
 *
 * 舊三題（group_pref / weekly_freq / longest_run）沒有獨立欄位，
 * 它們只是預設題目 id，照樣放進 answers 內；後端只認 registration_config.fields
 * 有定義的 id，未知 key 直接丟棄並雙寫回舊欄位。
 */
export interface RegisterPayload {
  event_id: string;
  profile: {
    full_name: string;
    gender: "male" | "female" | "undisclosed";
    phone: string;
    /** Instagram 帳號（選填；2026-12-17 取代 id_last4） */
    instagram?: string;
  };
  /** 多方案場次必填（有啟用 pricing_options 時）；無方案場次省略或 null → 後端沿用 events.fee_cents */
  selected_tier_id?: string | null;
  /** 動態問卷：key = 場次 registration_config.fields[].id，value = 該題答案 */
  answers?: Record<string, HyroxAnswerValue>;
  /** 只認 boolean true（後端 body.disclaimer_accepted !== true → 400 DISCLAIMER_REQUIRED） */
  disclaimer_accepted: boolean;
  /** 應付金額為 0 的免費方案可省略（路徑須落在 `${user.id}/` 下） */
  proof_path?: string | null;
}

export type RegisterResponse = {
  registration: { id: string; payment_status: PaymentStatus };
};

/* =============================================================
 * POST /api/hyrox/resubmit-proof
 * ============================================================= */

export interface ResubmitPayload {
  registration_id: string;
  proof_path: string;
}
