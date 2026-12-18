"use client";

/**
 * src/app/admin/hyrox/PaymentReview.tsx — 付款審核（逐場）
 *
 * 端點（與白客已實作的 route 對齊）：
 *   GET  /api/admin/hyrox/registrations?event_id=<uuid>
 *        → { ok:true, event:{id,title}, registrations: HyroxAdminRegistrationRow[] }
 *   POST /api/admin/hyrox/review
 *        → { registration_id, decision:"confirmed"|"rejected", note? }
 *
 * 為什麼要先選場次：後端那支 GET 需要 event_id（一次回一場的名單，
 * 避免管理員一次拉幾百筆含個資的列）。
 *
 * 390 寬：卡片堆疊，不用表格。截圖縮圖點開用後台既有 AdminModal（Esc／焦點鎖），
 * 不引入任何新依賴。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  Check,
  Download,
  FileText,
  ImageOff,
  Loader2,
  RefreshCw,
  UserCheck,
  X,
} from "lucide-react";
import {
  AdminError,
  AdminModal,
  AdminNotice,
  ConfirmDialog,
} from "@/components/admin/ui";
import {
  ImageLightbox,
  type LightboxItem,
} from "@/components/admin/ImageLightbox";
import { PaymentBadge } from "@/components/hyrox/PaymentBadge";
import { getHyrox, postHyrox } from "@/components/hyrox/api";
import {
  PAYMENT_META,
  eventDateValue,
  groupLabel,
  type HyroxAdminRegistrationRow,
  type HyroxEvent,
} from "@/components/hyrox/shared";
import {
  BULK_MAX_IDS,
  BULK_NOTE_MAX,
  BULK_NOTE_MIN,
  type BulkItemResult,
  type PaymentBulkResponse,
  type PaymentBulkSummary,
} from "@/lib/hyrox/bulk-types";
import type { PaymentStatus } from "@/lib/types";
import { resolveRegistrationConfig } from "@/lib/hyrox-form-config";
import type {
  HyroxRegistrationConfig,
  HyroxStoredAnswerEntry,
} from "@/lib/hyrox-form-config";
import { formatDate, formatDateTime } from "@/lib/utils";

/**
 * 名單一列：既有 HyroxAdminRegistrationRow 再補 attended_at
 * （白客的 GET 已回此欄；migration 未跑時一律 null）。
 * 只在本檔擴充型別，不動 src/components/hyrox/shared.ts。
 */
type RowWithAttendance = HyroxAdminRegistrationRow & {
  /** 已點名時間（ISO）；null = 未點名／功能未啟用 */
  attended_at: string | null;
  /**
   * 2026-12-19 保留期清理：證明圖片已由 Storage 移除的時間（ISO）。
   * 有值而 proof_url 為 null ＝ 圖片已過保留期自動清除（不是未上傳）。
   */
  proof_purged_at?: string | null;
};

/**
 * PATCH 出席點名（本檔專用薄包裝）。
 * 為什麼不用 components/hyrox/api.ts 的 getHyrox／postHyrox：它們只支援
 * GET/POST，而這支端點是 PATCH。回傳判別式聯集，呼叫端不會漏接錯誤。
 */
async function patchAttendance(
  registrationId: string,
  attended: boolean
): Promise<{ ok: true } | { ok: false; status: number; code?: string; error: string }> {
  try {
    const res = await fetch(
      `/api/admin/hyrox/registrations/${encodeURIComponent(registrationId)}/attendance`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ attended }),
      }
    );
    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("application/json")) {
      return {
        ok: false,
        status: res.status,
        error: `伺服器回應異常（HTTP ${res.status}），請稍後再試。`,
      };
    }
    const data = (await res.json().catch(() => null)) as
      | { ok?: boolean; error?: string; code?: string }
      | null;
    if (!data) {
      return { ok: false, status: res.status, error: "伺服器回應異常，請稍後再試。" };
    }
    if (data.ok === true) return { ok: true };
    return {
      ok: false,
      status: res.status,
      code: typeof data.code === "string" ? data.code : undefined,
      error: typeof data.error === "string" ? data.error : "操作失敗，請稍後再試。",
    };
  } catch {
    return { ok: false, status: 0, error: "網路中斷，請檢查連線後再試。" };
  }
}

const GENDER_LABEL: Record<string, string> = {
  male: "男",
  female: "女",
  undisclosed: "不透露",
};

/* =============================================================
 * 名單端點的回應（Wave 3 起多了方案與問卷欄位）
 * ============================================================= */

/**
 * GET /api/admin/hyrox/registrations 的回應。
 * 三欄都是「契約可能還沒上線」的選填欄：
 *   · registrations[].selected_tier_id / selected_tier_label / custom_answers
 *   · tier_summary（各方案已報名／已確認人數；沒方案時為空陣列）
 *   · event.registration_config（題目順序與選項文案，已合併預設值）
 * 沒回就全部走舊行為（顯示原本三題），不顯示 0、不 throw。
 */
type RegistrationListPayload = {
  registrations?: RowWithAttendance[];
  tier_summary?: unknown;
  registration_config?: unknown;
  event?: { id?: string; title?: string; registration_config?: unknown };
};

/** 正規化後的方案統計（給頂部統計條與卡片徽章用） */
type TierStat = {
  /** 方案 ID；tier_summary 只回名稱時為 null */
  id: string | null;
  label: string;
  /** 金額（分）；未知為 null */
  priceCents: number | null;
  /** 已報名人數 */
  count: number;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

function intOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : null;
}

/** 人數欄位可能是 registrations_count / registered / count…（依先後取第一個數字） */
function pickCount(r: Record<string, unknown>): number {
  for (const key of [
    "registrations_count",
    "registered",
    "count",
    "total",
    "people",
    "registered_count",
    "confirmed_count",
    "confirmed",
  ]) {
    const n = intOrNull(r[key]);
    if (n !== null) return n;
  }
  return 0;
}

/**
 * tier_summary 兩種形狀都吃：
 *   · 陣列：[{ tier_id, label, price_cents, registered }]
 *   · 物件：{ <tier_id>: 6 } 或 { <tier_id>: { label, registered } }
 * 回傳空陣列 = 沒資料 → 上層整條統計不渲染。
 */
function readTierSummary(raw: unknown): TierStat[] {
  if (raw == null) return [];

  if (Array.isArray(raw)) {
    return raw.flatMap((item) => {
      const r = asRecord(item);
      if (!r) return [];
      const count = pickCount(r);
      // 已停用又 0 人的方案不佔版面（停用但仍有人選的照樣列出，讓站主看得見）
      if (r.enabled === false && count === 0) return [];
      return [
        {
          id: str(r.tier_id) ?? str(r.id),
          label: str(r.label) ?? str(r.tier_label) ?? str(r.name) ?? "",
          priceCents: intOrNull(r.price_cents),
          count,
        },
      ];
    });
  }

  const rec = asRecord(raw);
  if (!rec) return [];
  return Object.entries(rec)
    .map(([key, value]) => {
      const inner = asRecord(value);
      if (!inner) {
        return { id: key, label: "", priceCents: null, count: intOrNull(value) ?? 0 };
      }
      return {
        id: str(inner.tier_id) ?? key,
        label: str(inner.label) ?? str(inner.tier_label) ?? "",
        priceCents: intOrNull(inner.price_cents),
        count: pickCount(inner),
      };
    })
    .filter((t) => t.label !== "" || t.count > 0);
}

/** 用場次設定補齊 tier_summary 缺的名稱／金額（設定是最可信的來源） */
function buildTierStats(raw: unknown, config: HyroxRegistrationConfig): TierStat[] {
  const byId = new Map(config.pricing_options.map((o) => [o.id, o]));
  return readTierSummary(raw)
    .map((t) => {
      const option = t.id ? byId.get(t.id) : undefined;
      const optionPrice =
        option && Number.isFinite(option.price_cents)
          ? Math.trunc(option.price_cents)
          : null;
      return {
        id: t.id,
        label: t.label || option?.label || t.id || "未命名方案",
        priceCents: t.priceCents ?? optionPrice,
        count: t.count,
      };
    })
    .filter((t) => t.label !== "" || t.count > 0);
}

/** 分 → MOP 數字（整數不帶小數） */
function mopText(cents: number): string {
  const mop = cents / 100;
  return Number.isInteger(mop) ? String(mop) : mop.toFixed(2);
}

/**
 * 舊版單價場次沒有方案 → 卡片只顯示原有「自填金額」。
 * 有方案時把 selected_tier_label（「聖誕全套組（澳門幣 80 元）」）拆成
 * 名稱 + 金額，避免把整串括號文案塞進徽章。
 *
 * 從**最後一個**左括號往右切：方案名稱本身可能含括號（例如「聖誕（限定）全套」），
 * 從第一個「（」切會把名稱鋸斷、甚至把「（2）」誤讀成金額。
 */
function splitTierLabel(raw: string): { name: string; amountCents: number | null } {
  const text = raw.trim();
  if (text === "") return { name: "", amountCents: null };

  const openIdx = Math.max(text.lastIndexOf("（"), text.lastIndexOf("("));
  if (openIdx < 0) return { name: text, amountCents: null };

  const head = text.slice(0, openIdx).trim();
  const tail = text.slice(openIdx).trim(); // 含左括號
  const name = head === "" ? text : head;

  // feeLabel 對 0 元回「免費」→「免費體驗（免費）」
  if (/^[（(]\s*免費\s*[）)]$/u.test(tail)) return { name, amountCents: 0 };

  const m = tail.match(
    /^[（(]\s*(?:澳門幣|MOP)?\s*([\d]+(?:\.\d+)?)\s*元?\s*[）)]$/iu
  );
  if (m) return { name, amountCents: Math.round(Number(m[1]) * 100) };

  // 拆不開（名稱自帶括號）→ 整串當名稱，金額交給 tier_summary
  return { name: text, amountCents: null };
}

/** 卡片上的方案徽章資料；null = 這筆沒有方案（舊報名／單價場次） */
function resolveRowTier(
  row: HyroxAdminRegistrationRow,
  stats: TierStat[]
): { label: string; amountCents: number | null } | null {
  const tierId = row.selected_tier_id ?? null;
  const label = row.selected_tier_label ?? null;
  const stat = tierId ? stats.find((s) => s.id === tierId) : undefined;

  if (stat) {
    const parsed = label ? splitTierLabel(label) : { name: "", amountCents: null };
    return {
      label: parsed.name || label || stat.label,
      amountCents: stat.priceCents ?? parsed.amountCents,
    };
  }

  if (label) {
    const parsed = splitTierLabel(label);
    return { label: parsed.name || label, amountCents: parsed.amountCents };
  }
  return null;
}

/* ---- 自訂題目回答 ---- */

/** custom_answers 的正規化（jsonb 可能是任意形狀，壞資料一律忽略該題） */
function readAnswers(raw: unknown): Array<[string, HyroxStoredAnswerEntry]> {
  const rec = asRecord(raw);
  if (!rec) return [];
  const out: Array<[string, HyroxStoredAnswerEntry]> = [];
  for (const [key, value] of Object.entries(rec)) {
    const entry = asRecord(value);
    if (!entry) continue;
    const v = entry.value;
    if (typeof v !== "string" && !Array.isArray(v)) continue;
    out.push([
      key,
      {
        label: str(entry.label) ?? key,
        type: (str(entry.type) ?? "short_text") as HyroxStoredAnswerEntry["type"],
        value: v as string | string[],
      },
    ]);
  }
  return out;
}

/** 依場次設定的題目順序排；設定裡沒有的題目接在後面（維持 API 原順序） */
function orderAnswers(
  entries: Array<[string, HyroxStoredAnswerEntry]>,
  fieldOrder: string[]
): Array<[string, HyroxStoredAnswerEntry]> {
  if (fieldOrder.length === 0) return entries;
  const rank = new Map(fieldOrder.map((id, i) => [id, i]));
  return [...entries].sort((a, b) => {
    const ra = rank.get(a[0]) ?? Number.MAX_SAFE_INTEGER;
    const rb = rank.get(b[0]) ?? Number.MAX_SAFE_INTEGER;
    return ra - rb;
  });
}

/** 選項值 → 顯示文字（radio／select 存的是 value，例如 group_pref 的 "A"） */
function displayAnswer(
  entry: HyroxStoredAnswerEntry,
  options?: Map<string, string>
): string {
  const one = (v: string): string => {
    const trimmed = v.trim();
    if (trimmed === "") return "";
    return options?.get(trimmed) ?? trimmed;
  };
  if (Array.isArray(entry.value)) {
    const joined = entry.value
      .map(one)
      .filter((v) => v !== "")
      .join("、");
    return joined === "" ? "—" : joined;
  }
  const text = one(entry.value);
  return text === "" ? "—" : text;
}

/**
 * 批量審核（2026-12-17）：
 *   · canWrite 預設 false（fail closed）：未傳（例如 /admin/hyrox 舊入口）
 *     完全不渲染勾選框、sticky 操作列與任何批量彈窗，其餘行為不變。
 *   · pointsPerConfirm 只給批量確認彈窗的積分摘要（後端實際發分仍以規則表為準）。
 */
export function PaymentReview({
  events,
  canWrite = false,
  pointsPerConfirm = 0,
}: {
  events: HyroxEvent[];
  canWrite?: boolean;
  pointsPerConfirm?: number;
}) {
  const router = useRouter();

  /** 預設選第一場已上架的場次（沒有就選列表第一場） */
  const defaultEventId =
    events.find((e) => e.status === "published")?.id ?? events[0]?.id ?? "";
  const [eventId, setEventId] = useState(defaultEventId);

  const [rows, setRows] = useState<RowWithAttendance[]>([]);
  const [loading, setLoading] = useState(false);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * 方案統計（各方案已報名人數）與表單欄位順序／選項文案。
   * API 沒回任何一項時：tierStats = [] → 頂部統計條整條不渲染；
   * fieldOrder = [] → 回答照 API 原順序（仍是有效的降級）。
   */
  const [tierStats, setTierStats] = useState<TierStat[]>([]);
  const [fieldOrder, setFieldOrder] = useState<string[]>([]);
  /** 題目 ID → 目前題目名稱（站主改過標題時以設定為準，不吃舊快照） */
  const [fieldLabels, setFieldLabels] = useState<Map<string, string>>(new Map());
  const [optionMaps, setOptionMaps] = useState<Map<string, Map<string, string>>>(
    new Map()
  );

  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  /** 看圖序列（該分區有截圖的列）；index 為目前顯示的那張 */
  const [lightbox, setLightbox] = useState<{
    items: LightboxItem[];
    index: number;
  } | null>(null);
  const [rejectTarget, setRejectTarget] =
    useState<HyroxAdminRegistrationRow | null>(null);
  const [rejectNote, setRejectNote] = useState("");
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [rejectPending, setRejectPending] = useState(false);

  /* ---- 批量審核狀態（僅 canWrite 時有 UI；狀態本身無害） ---- */
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkMode, setBulkMode] = useState<
    null | { kind: "confirm" } | { kind: "reject" }
  >(null);
  const [bulkNote, setBulkNote] = useState("");
  const [bulkNoteError, setBulkNoteError] = useState<string | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkPending, setBulkPending] = useState(false);
  const [bulkHint, setBulkHint] = useState<string | null>(null);
  const [bulkOutcome, setBulkOutcome] = useState<null | {
    decision: "confirmed" | "rejected";
    results: BulkItemResult[];
    summary: PaymentBulkSummary;
    labels: Record<string, string>;
  }>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);

  /**
   * 出席點名是否可用（B-15：預設 true，不再於掛載時發假 UUID 404 探測；
   * 若遠端未啟用會在點名時收到 503 SCHEMA_OUTDATED 自動降級為 false）。
   */
  const [attendanceEnabled, setAttendanceEnabled] = useState<boolean | null>(true);
  const [attendanceBusyId, setAttendanceBusyId] = useState<string | null>(null);

  /**
   * 取某一場的名單（effect 與「重新整理」共用）。
   * seq 守衛：快速切換場次時，較慢回來的舊請求不會蓋掉新名單。
   */
  const seqRef = useRef(0);
  const fetchRows = useCallback(async (id: string) => {
    const seq = ++seqRef.current;
    if (!id) {
      setRows([]);
      setTierStats([]);
      setFieldOrder([]);
      setFieldLabels(new Map());
      setOptionMaps(new Map());
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setSlow(false);
    setError(null);
    const res = await getHyrox<RegistrationListPayload>(
      `/api/admin/hyrox/registrations?event_id=${encodeURIComponent(id)}`
    );
    if (seq !== seqRef.current) return; // 已經換場次，丟掉這個回應
    if (res.ok) {
      const fresh = res.registrations ?? [];
      setRows(fresh);
      // 刷新後只保留「仍在待審」的已選 id（已審完／消失的自動剔除）
      setSelected((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set<string>();
        for (const id of prev) {
          if (
            fresh.some(
              (r) =>
                r.registration_id === id && r.payment_status === "pending_review"
            )
          ) {
            next.add(id);
          }
        }
        return next;
      });
      // 場次設定：題目順序與選項文案（API 回在 event.registration_config，已合併預設值；
      // 若日後改回頂層也吃得到）。完全沒回 → 用系統預設（舊三題）也無害。
      const config = resolveRegistrationConfig(
        res.event?.registration_config ?? res.registration_config ?? null
      );
      setFieldOrder(config.fields.map((f) => f.id));
      // 欄名以場次設定為準（站主改過題目文字時，舊報名也顯示新名稱）
      setFieldLabels(new Map(config.fields.map((f) => [f.id, f.label])));
      const maps = new Map<string, Map<string, string>>();
      for (const field of config.fields) {
        if (field.options && field.options.length > 0) {
          maps.set(
            field.id,
            new Map(field.options.map((o) => [o.value, o.label]))
          );
        }
      }
      setOptionMaps(maps);
      // tier_summary 沒回 → 空陣列 → 統計條不渲染（不顯示 0）
      setTierStats(buildTierStats(res.tier_summary, config));
    } else {
      setRows([]);
      setTierStats([]);
      setFieldOrder([]);
      setFieldLabels(new Map());
      setOptionMaps(new Map());
      setError(res.error);
    }
    setLoading(false);
  }, []);

  // 換場次就重新取數
  useEffect(() => {
    async function run() {
      await fetchRows(eventId);
    }
    void run();
  }, [eventId, fetchRows]);


  // 超過 3 秒給文字說明，而不是只有轉圈（重設在 fetchRows 內做）
  useEffect(() => {
    if (!loading) return;
    const t = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(t);
  }, [loading]);

  async function review(
    row: HyroxAdminRegistrationRow,
    decision: "confirmed" | "rejected",
    note?: string
  ) {
    setBusyId(row.registration_id);
    setActionError(null);
    const res = await postHyrox<{
      message?: string;
      registration?: { id: string; payment_status: string };
      award?: { points?: number; skipped?: boolean; reason?: string } | null;
    }>("/api/admin/hyrox/review", {
      registration_id: row.registration_id,
      decision,
      ...(note ? { note } : {}),
    });
    setBusyId(null);

    if (!res.ok) {
      setActionError(res.error);
      return false;
    }

    setRows((prev) =>
      prev.map((r) =>
        r.registration_id === row.registration_id
          ? {
              ...r,
              payment_status: decision,
              admin_note:
                decision === "rejected" ? note ?? r.admin_note : r.admin_note,
            }
          : r
      )
    );

    // 單筆審完的列若同時被勾選，從批量選取剔除（避免操作列計數含已處理列）
    setSelected((prev) => {
      if (!prev.has(row.registration_id)) return prev;
      const next = new Set(prev);
      next.delete(row.registration_id);
      return next;
    });

    // 後端發分結果在 award 裡（RPC 回傳）；跳過發分時也照實講，不要假裝發了
    const points = res.award?.points;
    const awarded =
      typeof points === "number" && points > 0
        ? `，並發放 ${points} 積分`
        : res.award?.skipped
          ? "（積分未重複發放）"
          : "";
    setNotice(
      res.message ??
        (decision === "confirmed"
          ? `已確認收款${awarded}。`
          : "已拒絕，會員可以重新上傳轉帳證明。")
    );
    router.refresh();
    return true;
  }

  async function confirmReject() {
    if (!rejectTarget) return;
    const note = rejectNote.trim();
    if (note.length < 2) {
      setRejectError("請填寫拒絕原因（至少 2 個字），會員會看到這段文字。");
      return;
    }
    setRejectPending(true);
    setRejectError(null);
    const ok = await review(rejectTarget, "rejected", note);
    setRejectPending(false);
    if (ok) {
      setRejectTarget(null);
      setRejectNote("");
    }
  }

  /**
   * 出席切換：點名／撤回。成功只更新那一列（不整頁 reload）。
   * 503（migration 未跑）→ 把整頁切成「未啟用」並用小字說明，
   * 不彈錯誤框（站主要的是「知到未開」，不是紅字嚇人）。
   */
  async function toggleAttendance(row: RowWithAttendance) {
    const next = !row.attended_at;
    setAttendanceBusyId(row.registration_id);
    setActionError(null);
    const res = await patchAttendance(row.registration_id, next);
    setAttendanceBusyId(null);

    if (!res.ok) {
      if (res.status === 503 || res.code === "SCHEMA_OUTDATED") {
        setAttendanceEnabled(false);
        return;
      }
      setActionError(res.error);
      return;
    }

    const nowIso = new Date().toISOString();
    setRows((prev) =>
      prev.map((r) =>
        r.registration_id === row.registration_id
          ? { ...r, attended_at: next ? nowIso : null }
          : r
      )
    );
    const who = row.full_name || row.display_name || "這位會員";
    setNotice(next ? `已為 ${who} 點名出席。` : `已取消 ${who} 的出席點名。`);
  }

  const pendingRows = rows.filter((r) => r.payment_status === "pending_review");
  const rejectedRows = rows.filter((r) => r.payment_status === "rejected");
  /**
   * 已確認：付款審核完成、但**活動當天仍要點名**，所以不能像以前那樣
   * 只算筆數、不列出來（否則核可後就永遠點不到名）。
   * 摺疊預設收起，避免名單越積越長；排序照站主要求：報名時間新→舊。
   */
  const confirmedRows = rows
    .filter((r) => r.payment_status === "confirmed")
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
  const confirmedCount = confirmedRows.length;
  const shownError = actionError ?? error;

  /* =============================================================
   * 批量審核（2026-12-17）：勾選、sticky 操作列、批量確認／拒絕、逐筆結果
   * ============================================================= */

  /** 可選取集合＝待審列（已確認／已拒絕分區永不渲染勾選框） */
  const selectableRows = pendingRows;
  const selectedRows = selectableRows.filter((r) =>
    selected.has(r.registration_id)
  );
  const allSelected =
    selectableRows.length > 0 &&
    selectableRows.every((r) => selected.has(r.registration_id));
  const someSelected = selectableRows.some((r) =>
    selected.has(r.registration_id)
  );

  // 全選框的 indeterminate（部分選取）
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someSelected && !allSelected;
    }
  }, [someSelected, allSelected]);

  // 已選列的報名費合計：方案價（resolveRowTier）→ 沒有方案時退回自填金額
  let selectedAmountCents = 0;
  let unknownAmountCount = 0;
  for (const row of selectableRows) {
    if (!selected.has(row.registration_id)) continue;
    const cents =
      resolveRowTier(row, tierStats)?.amountCents ??
      row.payment_amount_cents ??
      null;
    if (typeof cents === "number" && Number.isFinite(cents)) {
      selectedAmountCents += cents;
    } else {
      unknownAmountCount += 1;
    }
  }

  const knownAmountCount = Math.max(
    0,
    selectedRows.length - unknownAmountCount
  );
  const selectedAmountText =
    selected.size === 0
      ? "合計 MOP 0"
      : knownAmountCount === 0
        ? "金額未知"
        : unknownAmountCount > 0
          ? `合計 MOP ${mopText(selectedAmountCents)}（另有 ${unknownAmountCount} 筆金額未知）`
          : `合計 MOP ${mopText(selectedAmountCents)}`;

  function toggleSelect(id: string) {
    if (selected.has(id)) {
      const next = new Set(selected);
      next.delete(id);
      setSelected(next);
      setBulkHint(null);
      return;
    }
    if (selected.size >= BULK_MAX_IDS) {
      setBulkHint("一次最多審核 50 筆，請分批處理。");
      return;
    }
    const next = new Set(selected);
    next.add(id);
    setSelected(next);
    setBulkHint(null);
  }

  function toggleAll() {
    if (allSelected) {
      const next = new Set(selected);
      for (const r of selectableRows) next.delete(r.registration_id);
      setSelected(next);
      setBulkHint(null);
      return;
    }
    setSelected(
      new Set(selectableRows.slice(0, BULK_MAX_IDS).map((r) => r.registration_id))
    );
    setBulkHint(
      selectableRows.length > BULK_MAX_IDS
        ? "全選已達單次上限 50 筆，其餘請分批處理。"
        : null
    );
  }

  function openBulkMode(kind: "confirm" | "reject") {
    setBulkMode({ kind });
    setBulkNote("");
    setBulkNoteError(null);
    setBulkError(null);
  }

  /** 換場次時清空選取、上限提示與批量彈窗（避免把上一場的 id 帶到下一場） */
  function resetBulkSelection() {
    setSelected(new Set());
    setBulkHint(null);
    setBulkMode(null);
    setBulkNote("");
    setBulkNoteError(null);
    setBulkError(null);
  }

  function closeBulkModal() {
    if (bulkPending) return;
    setBulkMode(null);
    setBulkNote("");
    setBulkNoteError(null);
    setBulkError(null);
    setBulkHint(null);
  }

  /**
   * 看圖：以「該分區有截圖的列」建序列（待審／已確認／已拒絕各自成序列，互不混入）。
   */
  function openLightbox(sectionRows: RowWithAttendance[], registrationId: string) {
    const withProof = sectionRows.filter((r) => r.proof_url);
    if (withProof.length === 0) return;
    const items: LightboxItem[] = withProof.map((r) => {
      const who = r.full_name || r.display_name || "未填姓名";
      const label = `${who} 的轉帳證明`;
      return { url: r.proof_url as string, label, alt: label };
    });
    const idx = withProof.findIndex((r) => r.registration_id === registrationId);
    setLightbox({ items, index: Math.max(0, idx) });
  }

  async function submitBulk(decision: "confirmed" | "rejected") {
    if (bulkPending || selected.size === 0) return;
    const trimmedNote = bulkNote.trim();
    if (decision === "rejected") {
      const chars = Array.from(trimmedNote).length;
      if (chars < BULK_NOTE_MIN || chars > BULK_NOTE_MAX) {
        setBulkNoteError("請填寫拒絕原因（2–500 字），會員會看到這段文字。");
        return;
      }
    }
    setBulkPending(true);
    setBulkError(null);
    setBulkNoteError(null);

    // 依畫面順序送出去重後的 id（Set 已天然去重）
    const orderedIds = pendingRows
      .filter((r) => selected.has(r.registration_id))
      .map((r) => r.registration_id);
    const res = await postHyrox<PaymentBulkResponse>(
      "/api/admin/hyrox/review/bulk",
      decision === "confirmed"
        ? { ids: orderedIds, decision }
        : { ids: orderedIds, decision, note: trimmedNote }
    );

    if (!res.ok) {
      // 請求層失敗：留在原彈窗可直接重試；選取、rows 不變
      setBulkPending(false);
      setBulkError(res.error);
      return;
    }

    // 先快照名稱（待審列即將被搬走／刷新）
    const labels: Record<string, string> = {};
    for (const r of pendingRows) {
      labels[r.registration_id] = r.full_name || r.display_name || "未填姓名";
    }
    const results = res.results ?? [];
    const summary = res.summary;
    const okIds = new Set(
      results.filter((r) => r.ok).map((r) => r.id)
    );
    const alreadyIds = new Set(
      results
        .filter((r) => !r.ok && r.code === "ALREADY_REVIEWED")
        .map((r) => r.id)
    );
    const failedIds = new Set(
      results
        .filter((r) => !r.ok && r.code !== "ALREADY_REVIEWED")
        .map((r) => r.id)
    );

    // 本地 rows：成功列改狀態（搬到已確認／已拒絕）；ALREADY_REVIEWED 先移除
    // （不知現值，靠隨後的 fetchRows 歸位）；失敗列留在原位不動。
    setRows((prev) =>
      prev
        .filter((r) => !alreadyIds.has(r.registration_id))
        .map((r) =>
          okIds.has(r.registration_id)
            ? {
                ...r,
                payment_status: decision,
                admin_note:
                  decision === "rejected" ? trimmedNote : r.admin_note,
              }
            : r
        )
    );
    // 選取只保留失敗那批；成功與「已處理，略過」一律剔除
    setSelected(new Set(failedIds));
    setBulkMode(null);
    setBulkNote("");
    setBulkPending(false);
    setBulkOutcome({ decision, results, summary, labels });

    void fetchRows(eventId);
    if (summary.succeeded > 0) router.refresh();
  }

  /**
   * 各方案人數統計條：只有在名單端點真的回了 tier_summary 才出現。
   * 「總計」用實際列數（含沒有方案的舊報名），方案逐項照 API 給的人數，
   * 不自己補 0 的方案——站主要看的是「要準備幾支蜂蜜水」。
   */
  const tierTotal =
    rows.length > 0 ? rows.length : tierStats.reduce((n, t) => n + t.count, 0);
  const showTierBar = !loading && !error && tierStats.length > 0 && tierTotal > 0;

  /* 連一場都沒有 → 先請管理員建立場次 */
  if (events.length === 0) {
    return (
      <div className="card-dark px-4 py-14 text-center">
        <ImageOff size={26} className="mx-auto text-white/30" />
        <p className="mt-3 text-sm text-white/75">還沒有場次可以審核。</p>
        <p className="mt-1 text-xs text-white/50">
          先到「場次管理」建立一場 HYROX，報名進來後這裡才會有名單。
        </p>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-4 pb-2">
      {shownError && (
        <AdminError message={shownError} onDismiss={() => setActionError(null)} />
      )}
      {notice && <AdminNotice message={notice} onDismiss={() => setNotice(null)} />}

      {/* 場次選擇 ＋ 重新整理 */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 sm:max-w-sm">
          <label className="label" htmlFor="review-event">
            選擇場次
          </label>
          <select
            id="review-event"
            className="field"
            value={eventId}
            onChange={(e) => {
              setEventId(e.target.value);
              resetBulkSelection();
            }}
          >
            {events.map((e) => {
              const d = eventDateValue(e.event_date);
              return (
                <option key={e.id} value={e.id}>
                  {e.title}
                  {d ? `（${formatDate(d)}）` : "（日期待定）"}
                </option>
              );
            })}
          </select>
          {/* 入口④（Wave 4A）：直接跳去這場的報名表單編輯器 */}
          {eventId && (
            <Link
              href={`/admin/hyrox/${eventId}/form`}
              className="mt-1.5 inline-flex min-h-11 items-center gap-1.5 text-xs font-semibold text-blue-200 underline-offset-4 transition hover:text-white hover:underline"
            >
              <FileText size={13} /> 編輯此場次報名表
            </Link>
          )}
        </div>
        <button
          type="button"
          onClick={() => void fetchRows(eventId)}
          disabled={loading}
          aria-busy={loading}
          className="btn-base btn-ghost px-3 py-2 text-sm disabled:opacity-60"
        >
          {loading ? (
            <Loader2 size={16} className="animate-spin" />
          ) : (
            <RefreshCw size={16} />
          )}
          重新整理
        </button>
        {/*
          匯出 CSV（G-1）：純 <a download> 讓瀏覽器自己下載，不用 fetch+blob
          （iOS Safari 會把 blob 下載吃掉；同 RaceRoster 的既有做法）。
          端點：GET /api/admin/hyrox/registrations/export?event_id=&type=roster
          （UTF-8 BOM＋RFC5987 檔名，Excel 直開中文不亂碼）。
          390：外層 flex-col，這顆按鈕 w-full 全寬（§2.3 G-1）。
        */}
        <a
          href={`/api/admin/hyrox/registrations/export?event_id=${encodeURIComponent(eventId)}&type=roster`}
          download
          aria-disabled={!eventId}
          className={`btn-base btn-ghost min-h-11 w-full px-3 py-2 text-sm sm:w-auto ${
            eventId ? "" : "pointer-events-none opacity-50"
          }`}
        >
          <Download size={16} /> 匯出 CSV
        </a>
      </div>

      {/* 各方案人數統計條（390 自動換行；API 沒回 tier_summary 時整條不渲染） */}
      {showTierBar && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border border-cobalt/40 bg-cobalt/10 px-3 py-2 text-xs text-white/80">
          <span className="font-semibold text-white">總計 {tierTotal} 人</span>
          {tierStats.map((t) => (
            <span key={t.id ?? t.label} className="inline-flex items-center gap-2">
              <span aria-hidden className="text-white/25">
                ｜
              </span>
              <span className="min-w-0 break-words">
                {t.label}
                {t.priceCents === null
                  ? ""
                  : t.priceCents === 0
                    ? " 免費"
                    : ` MOP ${mopText(t.priceCents)}`}
                ：
                <span className="font-semibold text-white"> {t.count} 人</span>
              </span>
            </span>
          ))}
        </div>
      )}

      <p className="text-xs text-white/60">
        待審 {pendingRows.length} 筆，已拒絕 {rejectedRows.length} 筆，已確認{" "}
        {confirmedCount} 筆。確認收款會自動發放「付費活動報名獎」積分（金額由後端讀積分規則設定值）。
      </p>

      {/* 載入 */}
      {loading && (
        <div
          role="status"
          aria-live="polite"
          className="card-dark px-4 py-10 text-center"
        >
          <Loader2 size={22} className="mx-auto animate-spin text-white/60" />
          <p className="mt-3 text-sm text-white/70">正在讀取名單…</p>
          {slow && (
            <p className="mt-1 text-xs text-white/50">
              比平常慢，可以按「重新整理」再試一次。
            </p>
          )}
        </div>
      )}

      {/* 錯誤 → 可重試 */}
      {!loading && error && (
        <div className="card-dark px-4 py-10 text-center">
          <AlertCircle size={24} className="mx-auto text-red-300" />
          <p className="mt-3 break-words text-sm text-white/75">讀不到這場的名單。</p>
          <button
            type="button"
            onClick={() => void fetchRows(eventId)}
            className="btn-base btn-ghost mt-4 px-4 py-2 text-sm"
          >
            <RefreshCw size={15} /> 重試
          </button>
        </div>
      )}

      {/* 空狀態 */}
      {!loading &&
        !error &&
        pendingRows.length === 0 &&
        rejectedRows.length === 0 &&
        confirmedRows.length === 0 && (
        <div className="card-dark px-4 py-14 text-center">
          <ImageOff size={26} className="mx-auto text-white/30" />
          <p className="mt-3 text-sm text-white/75">這一場沒有待審的付款。</p>
          <p className="mt-1 text-xs text-white/50">
            會員提交轉帳截圖後會出現在這裡；已確認的 {confirmedCount} 筆不再列出。
          </p>
        </div>
      )}

      {!loading && pendingRows.length > 0 && (
        <section className="space-y-3">
          <h3 className="text-[11px] font-bold uppercase tracking-[0.22em] text-amber-300">
            待審 · {pendingRows.length}
          </h3>
          {pendingRows.map((row) => (
            <ReviewCard
              key={row.registration_id}
              row={row}
              tierStats={tierStats}
              optionMaps={optionMaps}
              fieldOrder={fieldOrder}
              fieldLabels={fieldLabels}
              busy={busyId === row.registration_id}
              attendanceEnabled={attendanceEnabled}
              attendanceBusy={attendanceBusyId === row.registration_id}
              onToggleAttendance={() => void toggleAttendance(row)}
              onConfirm={() => void review(row, "confirmed")}
              onReject={() => {
                setRejectTarget(row);
                setRejectNote("");
                setRejectError(null);
              }}
              onZoom={() => openLightbox(pendingRows, row.registration_id)}
              selectable={canWrite}
              checked={selected.has(row.registration_id)}
              onToggleSelect={() => toggleSelect(row.registration_id)}
              selectDisabled={bulkPending}
            />
          ))}
        </section>
      )}

      {/* 已確認（預設收起）：付款已定案，但活動當天要在這裡點名 */}
      {!loading && !error && confirmedRows.length > 0 && (
        <details className="card-dark px-4 py-3" data-confirmed-group>
          <summary className="flex min-h-11 cursor-pointer list-none select-none items-center gap-2 text-[11px] font-bold uppercase tracking-[0.22em] text-emerald-300 [&::-webkit-details-marker]:hidden">
            已確認（{confirmedRows.length}）
            <span className="text-[10px] font-normal normal-case tracking-normal text-white/45">
              展開可點名
            </span>
          </summary>
          <ul className="mt-3 space-y-3">
            {confirmedRows.map((row) => (
              <ReviewCard
                key={row.registration_id}
                row={row}
                tierStats={tierStats}
                optionMaps={optionMaps}
                fieldOrder={fieldOrder}
                fieldLabels={fieldLabels}
                busy={busyId === row.registration_id}
                showPaymentActions={false}
                attendanceEnabled={attendanceEnabled}
                attendanceBusy={attendanceBusyId === row.registration_id}
                onToggleAttendance={() => void toggleAttendance(row)}
                onConfirm={() => void review(row, "confirmed")}
                onReject={() => {
                  setRejectTarget(row);
                  setRejectNote("");
                  setRejectError(null);
                }}
                onZoom={() => openLightbox(confirmedRows, row.registration_id)}
                selectable={false}
              />
            ))}
          </ul>
        </details>
      )}

      {!loading && rejectedRows.length > 0 && (
        <section className="space-y-3">
          <h3 className="text-[11px] font-bold uppercase tracking-[0.22em] text-red-300">
            已拒絕 · {rejectedRows.length}（等會員重交）
          </h3>
          {rejectedRows.map((row) => (
            <ReviewCard
              key={row.registration_id}
              row={row}
              tierStats={tierStats}
              optionMaps={optionMaps}
              fieldOrder={fieldOrder}
              fieldLabels={fieldLabels}
              busy={busyId === row.registration_id}
              attendanceEnabled={attendanceEnabled}
              attendanceBusy={attendanceBusyId === row.registration_id}
              onToggleAttendance={() => void toggleAttendance(row)}
              onConfirm={() => void review(row, "confirmed")}
              onReject={() => {
                setRejectTarget(row);
                setRejectNote(row.admin_note ?? "");
                setRejectError(null);
              }}
              onZoom={() => openLightbox(rejectedRows, row.registration_id)}
              selectable={false}
            />
          ))}
        </section>
      )}

      {/* 批量審核 sticky 操作列（僅 canWrite 且有可選待審列時渲染） */}
      {canWrite && !loading && selectableRows.length > 0 && (
        <div
          role="region"
          aria-label="批量審核操作列"
          className="sticky bottom-0 z-20 border border-[var(--line-fine)] bg-ink-soft/95 px-3 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] backdrop-blur sm:rounded-xl"
        >
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <label className="flex min-h-11 items-center gap-2 text-xs text-white/75">
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleAll}
                  disabled={bulkPending}
                  aria-label={`全選本頁待審（共 ${selectableRows.length} 筆）`}
                  className="h-4 w-4 accent-[var(--color-vital)]"
                />
                全選（{selectableRows.length}）
              </label>
              <span className="text-xs text-white/70">
                已選 <strong className="text-white">{selected.size}</strong> 筆
              </span>
              <span className="text-xs text-white/60">{selectedAmountText}</span>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={() => openBulkMode("confirm")}
                disabled={selected.size === 0 || bulkPending}
                className="btn-base btn-vital min-h-11 w-full px-4 text-sm sm:w-auto"
              >
                <Check size={15} /> 批量確認收款（{selected.size}）
              </button>
              <button
                type="button"
                onClick={() => openBulkMode("reject")}
                disabled={selected.size === 0 || bulkPending}
                className="btn-base btn-ghost min-h-11 w-full px-4 text-sm text-red-300 sm:w-auto"
              >
                <X size={15} /> 批量拒絕（{selected.size}）
              </button>
            </div>
          </div>
          {bulkHint && (
            <p role="status" className="mt-1.5 text-[11px] text-amber-300">
              {bulkHint}
            </p>
          )}
        </div>
      )}

      {/* 大圖：共用 ImageLightbox（該分區序列；←／→ 循環、計數、另開原圖） */}
      {lightbox && (
        <ImageLightbox
          items={lightbox.items}
          index={lightbox.index}
          onIndexChange={(next) =>
            setLightbox((prev) => (prev ? { ...prev, index: next } : prev))
          }
          onClose={() => setLightbox(null)}
        />
      )}

      {/* 批量確認收款：二次確認（取消鍵預設焦點、pending 不可關） */}
      {canWrite && bulkMode?.kind === "confirm" && (
        <ConfirmDialog
          title={`確認收款 ${selected.size} 筆？`}
          description={
            <div className="space-y-2">
              <p>
                將把以下 <strong>{selected.size}</strong>{" "}
                筆標記為「已確認收款」，並依積分規則發放付費活動報名獎。
              </p>
              <p>
                合計報名費：
                <strong>
                  {knownAmountCount > 0
                    ? `MOP ${mopText(selectedAmountCents)}`
                    : "金額未知"}
                </strong>
                {knownAmountCount > 0 && unknownAmountCount > 0
                  ? `（另有 ${unknownAmountCount} 筆金額未知）`
                  : ""}
              </p>
              {pointsPerConfirm > 0 ? (
                <p>
                  每筆成功確認發放 <strong>{pointsPerConfirm}</strong> 分，最多{" "}
                  <strong>+{pointsPerConfirm * selected.size}</strong>{" "}
                  分（已發過者不重複發放，實際以送出結果為準）。
                </p>
              ) : (
                <p>目前「付費活動報名獎」積分規則為 0 分，確認收款不會發分。</p>
              )}
              <p className="text-xs text-white/55">
                操作送出後不可在頁面一鍵復原；若別的管理員已先審過，該筆會標示「已處理，略過」。
              </p>
            </div>
          }
          confirmLabel={`確認 ${selected.size} 筆收款`}
          pending={bulkPending}
          error={bulkError}
          onCancel={closeBulkModal}
          onConfirm={() => void submitBulk("confirmed")}
        />
      )}

      {/* 批量拒絕：同一個原因寫入這 N 筆（會員可見，必填 2–500 字） */}
      {canWrite && bulkMode?.kind === "reject" && (
        <AdminModal
          title={`拒絕這 ${selected.size} 筆付款`}
          description={`同一個原因會寫入這 ${selected.size} 筆的退回原因，會員都會看到。`}
          onClose={closeBulkModal}
          dismissible={!bulkPending}
          footer={
            <>
              <button
                type="button"
                onClick={closeBulkModal}
                disabled={bulkPending}
                className="btn-base btn-ghost"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void submitBulk("rejected")}
                disabled={bulkPending}
                className="btn-base btn-vital"
              >
                {bulkPending ? (
                  <>
                    <Loader2 size={16} className="animate-spin" /> 處理中…
                  </>
                ) : (
                  `確定拒絕 ${selected.size} 筆`
                )}
              </button>
            </>
          }
        >
          <div className="space-y-3">
            {bulkError && <AdminError message={bulkError} />}
            {bulkNoteError && <AdminError message={bulkNoteError} />}
            <label className="label" htmlFor="bulk-payment-reject-note">
              拒絕原因（會員可見，必填 2–500 字）
            </label>
            <textarea
              id="bulk-payment-reject-note"
              className="field min-h-24"
              maxLength={BULK_NOTE_MAX}
              value={bulkNote}
              onChange={(e) => {
                setBulkNote(e.target.value);
                if (
                  Array.from(e.target.value.trim()).length >= BULK_NOTE_MIN
                ) {
                  setBulkNoteError(null);
                }
              }}
              placeholder="例如：截圖看不到轉帳金額，請重新上傳完整截圖。"
            />
            <p className="text-xs text-white/50">
              {Array.from(bulkNote.trim()).length} / 500
            </p>
          </div>
        </AdminModal>
      )}

      {/* 批量逐筆結果（全部成功／部分完成／沒有項目被更新） */}
      {bulkOutcome && (
        <PaymentBulkOutcomeModal
          outcome={bulkOutcome}
          onClose={() => setBulkOutcome(null)}
        />
      )}

      {/* 拒絕原因 */}
      {rejectTarget && (
        <AdminModal
          title="拒絕這筆付款"
          description="原因會顯示給會員，請寫清楚要補什麼（例如截圖看不到金額）。"
          onClose={() => {
            if (!rejectPending) setRejectTarget(null);
          }}
          dismissible={!rejectPending}
          footer={
            <>
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                disabled={rejectPending}
                className="btn-base btn-ghost"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void confirmReject()}
                disabled={rejectPending}
                className="btn-base btn-vital"
              >
                {rejectPending ? (
                  <>
                    <Loader2 size={16} className="animate-spin" /> 處理中…
                  </>
                ) : (
                  <>
                    <X size={16} /> 確定拒絕
                  </>
                )}
              </button>
            </>
          }
        >
          <div className="space-y-3">
            {rejectError && <AdminError message={rejectError} />}
            <label className="label" htmlFor="reject-note">
              拒絕原因（會員可見）
            </label>
            <textarea
              id="reject-note"
              className="field min-h-24"
              maxLength={500}
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
              placeholder="例如：截圖看不到轉帳金額，請重新上傳完整截圖。"
            />
            <p className="text-xs text-white/50">{rejectNote.length} / 500</p>
          </div>
        </AdminModal>
      )}
    </div>
  );
}

/** 一筆報名：390 卡片直排，sm 以上左圖右資料 */
function ReviewCard({
  row,
  tierStats,
  optionMaps,
  fieldOrder,
  fieldLabels,
  busy,
  showPaymentActions = true,
  attendanceEnabled,
  attendanceBusy,
  onToggleAttendance,
  onConfirm,
  onReject,
  onZoom,
  selectable = false,
  checked = false,
  onToggleSelect,
  selectDisabled = false,
}: {
  row: RowWithAttendance;
  /** 各方案統計（含金額）→ 卡片的方案徽章與應付金額 */
  tierStats: TierStat[];
  /** 題目 ID → (選項值 → 顯示文字)，讓 "A" 這種代碼顯示成人看得懂的組別 */
  optionMaps: Map<string, Map<string, string>>;
  /** 場次設定的題目順序；空 = 照 API 原順序 */
  fieldOrder: string[];
  /** 題目 ID → 目前題目名稱（設定裡沒有的歷史題才退回回答快照的 label） */
  fieldLabels: Map<string, string>;
  busy: boolean;
  /** 已確認分組不顯示「確認收款／拒絕」（付款已定案，只剩點名） */
  showPaymentActions?: boolean;
  /** null = 探測中；false = migration 未跑（點名 disabled＋小字） */
  attendanceEnabled: boolean | null;
  attendanceBusy: boolean;
  onToggleAttendance: () => void;
  onConfirm: () => void;
  onReject: () => void;
  onZoom: (v: { url: string; label: string }) => void;
  /** 批量審核：只有待審且 canWrite 的卡片才渲染勾選框 */
  selectable?: boolean;
  checked?: boolean;
  onToggleSelect?: () => void;
  selectDisabled?: boolean;
}) {
  const name = row.full_name || row.display_name || "未填姓名";
  /**
   * signed URL 只有 1 小時效期：名單開著不動、或儲存空間暫時取不到圖時，
   * 縮圖會變成一張破圖（alt 文字還會撐高卡片）。失敗就退回佔位框，
   * 讓管理員知道「有截圖但載不到」，而不是看到一片破圖。
   */
  const [imgFailed, setImgFailed] = useState(false);
  /**
   * ISSUE-34：signed URL 要等 Storage 回應，載入完成前容器是純黑（bg-black/40），
   * 管理員看不出「還在載入」還是「圖壞了」。加一個載入旗標，載入前顯示骨架。
   */
  const [imgLoaded, setImgLoaded] = useState(false);
  const showProof = Boolean(row.proof_url) && !imgFailed;

  /** 方案徽章（舊報名／單價場次為 null，整行不顯示） */
  const tier = resolveRowTier(row, tierStats);
  /** 自訂題目回答；舊報名（無 custom_answers）退回落格顯示原本三題 */
  const answers = orderAnswers(readAnswers(row.custom_answers), fieldOrder);
  const hasCustomAnswers = answers.length > 0;

  return (
    <article className="card-dark min-w-0 p-4 md:p-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        {selectable && (
          <label className="flex shrink-0 items-center gap-2 sm:pt-1">
            <input
              type="checkbox"
              checked={checked}
              onChange={onToggleSelect}
              disabled={selectDisabled}
              aria-label={`選取 ${name} 的付款審核`}
              className="h-4 w-4 accent-[var(--color-vital)]"
            />
            <span className="sr-only">選取 {name}</span>
          </label>
        )}
        <div className="min-w-0 sm:w-28 sm:flex-none">
          {showProof ? (
            <button
              type="button"
              onClick={() =>
                onZoom({ url: row.proof_url!, label: `${name} 的轉帳證明` })
              }
              className="relative block w-full overflow-hidden border border-ink-line bg-white/[0.04] transition hover:border-white/40"
              aria-label={`查看 ${name} 的轉帳證明大圖`}
            >
              {!imgLoaded && (
                <span
                  aria-hidden
                  className="absolute inset-0 flex items-center justify-center text-[11px] text-white/40"
                >
                  載入中…
                </span>
              )}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={row.proof_url!}
                alt={`${name} 的轉帳證明`}
                loading="lazy"
                decoding="async"
                onLoad={() => setImgLoaded(true)}
                onError={() => setImgFailed(true)}
                className={`h-24 w-full object-cover transition-opacity sm:h-28 ${
                  imgLoaded ? "opacity-100" : "opacity-0"
                }`}
              />
            </button>
          ) : (
            <div className="flex h-24 w-full items-center justify-center border border-dashed border-white/20 bg-black/30 px-2 text-center text-[11px] leading-relaxed text-white/45 sm:h-28">
              {row.proof_url
                ? "截圖載入失敗，請重新整理"
                : row.proof_purged_at
                  ? "已過保留期，圖片已自動清除"
                  : "未上傳截圖"}
            </div>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 break-words text-sm font-bold text-white/90">
              {name}
            </span>
            <PaymentBadge status={row.payment_status} size="sm" />
          </div>

          {/* 所選方案 + 應付金額（唯讀：金額由報名當下的方案快照決定，
              管理員在這裡不改它，只核對截圖金額是否相符） */}
          {tier && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
              <span className="slab border border-cobalt/50 bg-cobalt/15 px-2 py-0.5 font-bold text-blue-200">
                {tier.label}
              </span>
              {tier.amountCents !== null &&
                (tier.amountCents === 0 ? (
                  <span className="text-white/75">免費</span>
                ) : (
                  <span className="text-white/75">
                    應付{" "}
                    <span className="font-semibold text-white">
                      MOP {mopText(tier.amountCents)}
                    </span>
                  </span>
                ))}
            </div>
          )}

          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-3">
            <Cell k="性別" v={GENDER_LABEL[row.gender ?? ""] ?? "—"} />
            <Cell k="電話" v={row.phone || "—"} mono />
            <Cell
              k="Instagram 帳號"
              v={row.instagram ? `@${row.instagram}` : "—"}
              mono
            />
            <Cell k="報名時間" v={formatDateTime(row.created_at)} />
            <Cell
              k="自填金額"
              v={
                row.payment_amount_cents != null
                  ? `MOP ${(row.payment_amount_cents / 100).toFixed(
                      row.payment_amount_cents % 100 === 0 ? 0 : 2
                    )}`
                  : "—"
              }
            />
          </dl>

          {/* 問卷回答：新版依場次設定逐題動態列出（含新增題、多選題）；
              舊報名沒有 custom_answers → 平滑退回原本的組別／每週運動／最長跑距 */}
          {hasCustomAnswers ? (
            <div className="mt-3 border-t border-[var(--line-fine)] pt-3">
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-white/45">
                表單回答
              </p>
              <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-2">
                {answers.map(([key, entry]) => (
                  <Cell
                    key={key}
                    k={fieldLabels.get(key) ?? entry.label}
                    v={displayAnswer(entry, optionMaps.get(key))}
                  />
                ))}
              </dl>
            </div>
          ) : (
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-3">
              <Cell k="組別" v={groupLabel(row.group_pref)} />
              <Cell k="每週運動" v={row.weekly_freq || "—"} />
              <Cell k="最長跑距" v={row.longest_run || "—"} />
            </dl>
          )}

          {row.admin_note && (
            <p className="mt-3 break-words border-l-2 border-red-500/60 bg-red-500/10 px-3 py-2 text-xs leading-relaxed text-red-200">
              退回原因：{row.admin_note}
            </p>
          )}

          {showPaymentActions && (
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={onConfirm}
              disabled={busy || row.payment_status === "confirmed"}
              className="btn-base btn-vital min-h-11 w-full text-sm sm:w-auto"
            >
              {busy ? (
                <Loader2 size={15} className="animate-spin" />
              ) : (
                <Check size={15} />
              )}
              確認收款
            </button>
            <button
              type="button"
              onClick={onReject}
              disabled={busy}
              className="btn-base btn-ghost min-h-11 w-full text-sm text-red-300 sm:w-auto"
            >
              <X size={15} /> 拒絕
            </button>
          </div>
          )}

          {/* 出席點名（站主：邊個真係嚟到）。390 獨立一行，避免擠爆操作列 */}
          <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-[var(--line-fine)] pt-2">
            {attendanceEnabled === false ? (
              <>
                <button
                  type="button"
                  disabled
                  className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded border border-white/15 bg-white/[0.03] px-4 text-sm text-white/35 sm:w-auto"
                >
                  <UserCheck size={15} />
                  {/* 未啟用時顯示「狀態」不是「動作」：依團隊拍板
                      null 一律寫「未點名」（v1 不區分已標記缺席），與 CSV 同口徑 */}
                  {row.attended_at ? "已出席" : "未點名"}
                </button>
                <span className="text-[11px] text-white/45">出席功能未啟用</span>
              </>
            ) : row.attended_at ? (
              <button
                type="button"
                onClick={onToggleAttendance}
                disabled={attendanceBusy}
                aria-pressed
                aria-label={`取消 ${name} 的出席點名`}
                title="點一下可撤回點名"
                className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded border border-emerald-500/50 bg-emerald-500/15 px-4 text-sm font-bold text-emerald-300 transition hover:bg-emerald-500/25 disabled:opacity-60 sm:w-auto"
              >
                {attendanceBusy ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : (
                  <UserCheck size={15} />
                )}
                已出席
              </button>
            ) : (
              <button
                type="button"
                onClick={onToggleAttendance}
                disabled={attendanceBusy || attendanceEnabled === null}
                aria-label={`為 ${name} 點名出席`}
                className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded border border-white/20 bg-white/[0.03] px-4 text-sm text-white/75 transition hover:border-white/40 hover:text-white disabled:opacity-60 sm:w-auto"
              >
                {attendanceBusy ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : (
                  <UserCheck size={15} />
                )}
                點名
              </button>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}

/** 批量審核逐筆結果彈窗：全部成功／部分完成／沒有項目被更新三分支 */
function PaymentBulkOutcomeModal({
  outcome,
  onClose,
}: {
  outcome: {
    decision: "confirmed" | "rejected";
    results: BulkItemResult[];
    summary: PaymentBulkSummary;
    labels: Record<string, string>;
  };
  onClose: () => void;
}) {
  const { decision, results, summary, labels } = outcome;
  const { total, succeeded, already_reviewed, failed } = summary;
  const allOk = succeeded === total;
  const partial = succeeded > 0 && succeeded < total;
  const title = allOk
    ? decision === "confirmed"
      ? "批量確認完成"
      : "批量拒絕完成"
    : partial
      ? "批量審核結果：部分完成"
      : "批量審核結果：沒有項目被更新";
  const failedItems = results.filter((r) => !r.ok);
  const summaryText =
    `共 ${total} 筆：成功 ${succeeded} 筆、已處理略過 ${already_reviewed} 筆、失敗 ${failed} 筆。`;

  return (
    <AdminModal
      title={title}
      onClose={onClose}
      footer={
        <button
          type="button"
          onClick={onClose}
          className="btn-base btn-cobalt"
        >
          完成
        </button>
      }
    >
      <div className="space-y-3">
        {allOk ? (
          <AdminNotice
            message={
              decision === "confirmed"
                ? `已確認收款共 ${total} 筆。${
                    summary.points_awarded > 0
                      ? `已發放積分合計 ${summary.points_awarded} 分。`
                      : ""
                  }`
                : `已拒絕共 ${total} 筆。`
            }
          />
        ) : partial ? (
          <AdminNotice message={summaryText} />
        ) : (
          <AdminError message={summaryText} />
        )}
        {!allOk && failedItems.length > 0 && (
          <ul className="space-y-1.5">
            {failedItems.map((r) => (
              <li
                key={r.id}
                className="break-words text-xs leading-relaxed text-white/75"
              >
                <span className="font-semibold text-white/90">
                  {labels[r.id] ?? `${r.id.slice(0, 8)}…`}
                </span>
                ：
                <span
                  className={
                    r.code === "ALREADY_REVIEWED"
                      ? "text-amber-300"
                      : "text-red-300"
                  }
                >
                  {r.code === "ALREADY_REVIEWED" ? "已處理，略過" : "失敗"}
                </span>{" "}
                — {r.message}
                {r.code === "ALREADY_REVIEWED" && r.status
                  ? `（目前狀態：${
                      PAYMENT_META[r.status as PaymentStatus]?.label ?? r.status
                    }）`
                  : ""}
              </li>
            ))}
          </ul>
        )}
      </div>
    </AdminModal>
  );
}

function Cell({ k, v, mono = false }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] uppercase tracking-[0.14em] text-white/40">{k}</dt>
      <dd className={`min-w-0 break-words text-white/80 ${mono ? "stat-figure" : ""}`}>
        {v}
      </dd>
    </div>
  );
}
