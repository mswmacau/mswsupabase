"use client";

/**
 * src/components/hyrox/ResultsReview.tsx — 完賽成績審核（F-05 的 client 半）
 *
 * 端點（契約 §1.5-③④）：
 *   GET  /api/admin/hyrox/results?status=pending|approved|rejected
 *   POST /api/admin/hyrox/results/review { id, action, admin_note? }
 *
 * 互動模式逐段複製 PaymentReview（同一套視覺與守衛）：
 *   · seq 守衛防快速切換時舊回應蓋新名單；>3 秒給文字說明
 *   · busyId 防同列連點；AdminModal 拒絕原因（必填，Esc／焦點鎖）
 *   · 核可／拒絕成功訊息 = §5-11 凍結文案（已確認。／已拒絕。）
 *
 * 判重輔助（R-03：v1 不做自動判重，但把「相近成績」排在一起＋標提示）：
 * API 已按 division_code → race_date → finish_seconds 排序；前端再對
 * 「同類別同日、時間差 ≤ 5 秒」的相鄰列標「相近」小標，核可時人工只過一筆。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  Check,
  ChevronDown,
  Download,
  Loader2,
  Pencil,
  RefreshCw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import {
  AdminError,
  AdminModal,
  AdminNotice,
  ConfirmDialog,
  Field,
} from "@/components/admin/ui";
import {
  ImageLightbox,
  type LightboxItem,
} from "@/components/admin/ImageLightbox";
import { patchHyrox, postHyrox, type HyroxApiResult } from "@/components/hyrox/api";
import {
  BULK_MAX_IDS,
  BULK_NOTE_MAX,
  BULK_NOTE_MIN,
  type BulkItemResult,
  type ResultsBulkResponse,
  type ResultsBulkSummary,
} from "@/lib/hyrox/bulk-types";
import { divisionEn } from "@/lib/hyrox-division-en";
import { formatAgeGroupInput, normalizeAgeGroup } from "@/lib/hyrox-age-group";
import { formatDate } from "@/lib/utils";
import {
  RUN_SPLIT_CODES,
  RUN_SPLIT_LABELS,
  countFilledRuns,
  formatRunTime,
  normalizeAvgRun,
  normalizeRunSplits,
  RUN_MAX_SECONDS,
} from "@/lib/hyrox-runs";
import {
  HYROX_STATIONS,
  STATION_MAX_SECONDS,
  countFilledStations,
  formatStationTime,
  normalizeStationSplits,
  parseStationTime,
} from "@/lib/hyrox-stations";
import { formatFinish } from "@/lib/hyrox-format";
import {
  EXTRA_METRIC_KEYS,
  EXTRA_METRIC_LABELS,
  countFilledMetrics,
  type ExtraMetricKey,
} from "@/lib/hyrox-extra-metrics";
import {
  EXTRA_METRIC_HINTS,
  EXTRA_METRIC_PLACEHOLDERS,
  extraMetricsToDraft,
  formatDurationInput,
  formatPaceInput,
  parseDurationInput,
  parseExtraMetricsDraft,
  parsePaceInput,
  parseRankInput,
} from "@/lib/hyrox-extra-metrics-input";
import { TimeMaskInput } from "@/components/hyrox/TimeMaskInput";
import {
  DURATION_MAX_SECONDS,
  clockToDurationInput,
  isIncompleteMaskedValue,
  parseTimeMask,
  timeMaskToClock,
} from "@/lib/time-input-mask";

/**
 * 後台修改完賽時間的合理範圍：10 分鐘–24 小時。
 * 低於 10 分鐘通常是手誤（例如只打了秒）；上限與會員提交、
 * API／DB 同一個數字（86399 秒＝23:59:59），否則會員收得、後台改不了。
 */
const FINISH_MIN_SECONDS = 10 * 60;
const FINISH_MAX_SECONDS = DURATION_MAX_SECONDS;

/** 管理端一列完賽提交（契約 §1.5-③；finish_label 已由 server 格式化） */
export interface AdminResultRow {
  id: string;
  display_name: string | null;
  /** B-19：提交者是否為測試帳號（核可後不計入公開完賽榜） */
  is_test?: boolean;
  division_code: string;
  division_label: string;
  race_name: string;
  race_date: string;
  finish_seconds: number;
  finish_label: string;
  team_name: string | null;
  teammates: string[];
  note: string | null;
  status: "pending" | "approved" | "rejected";
  admin_note: string | null;
  created_at: string;
  proof_url: string;
  /** 第二張圖（項目時間證明）的 signed URL；DB 未貼欄位時為 undefined */
  split_proof_url?: string | null;
  /** 該列原本有沒有第二張截圖（split_image_path 非空）；清除後仍可判斷是否顯示「第二張已清除」 */
  has_split_proof?: boolean;
  /**
   * 2026-12-19 保留期清理：完賽證明（主圖＋第二張）已由 Storage 移除的時間（ISO）。
   * 有值而 proof_url／split_proof_url 為 null ＝ 圖片已過保留期自動清除（不是漏交）。
   */
  proof_purged_at?: string | null;
  /** 8 站分段（選填）：{ code: seconds }；未填或 migration 未貼時為 null */
  station_splits?: Record<string, number> | null;
  /** 8 段跑步（選填）：{ run1…run8: 秒 }；未填或欄位未建時為 null */
  run_splits?: Record<string, number> | null;
  /** Avg Run（秒） */
  avg_run_seconds?: number | null;
  /** 年齡組別（ISSUE-88；DB 未貼時 undefined） */
  age_group?: string | null;
  /** 運動員姓名（ISSUE-85） */
  athlete_name?: string | null;
  /** 完賽數據（ISSUE-86）：排名／時間構成／配速；未填或 migration 未貼時為 null */
  extra_metrics?: Record<string, number> | null;
}

type StatusFilter = "pending" | "approved" | "rejected";

const STATUS_TABS: { key: StatusFilter; label: string }[] = [
  { key: "pending", label: "待審核" },
  { key: "approved", label: "已確認" },
  { key: "rejected", label: "已拒絕" },
];

/** 相近成績判定門檻（秒）：同類別同日、相鄰兩列時間差 ≤ 此值 → 標「相近」 */
const NEAR_SECONDS = 5;

/** 與前一列「同類別、同日、時間相近」→ 核可時人工判重用 */
function isNear(prev: AdminResultRow, cur: AdminResultRow): boolean {
  return (
    prev.division_code === cur.division_code &&
    prev.race_date === cur.race_date &&
    Math.abs(prev.finish_seconds - cur.finish_seconds) <= NEAR_SECONDS
  );
}

/**
 * 證明截圖縮圖（ISSUE-34 延伸）。
 *
 * 原本是純 <img> + bg-black/40：signed URL 還沒回來時整塊是純黑，
 * 看起來像「圖壞了」。這裡補載入骨架與失敗退回，行為與付款審核卡一致。
 */
function ProofThumb({
  url,
  label,
  alt,
  ariaLabel,
  caption,
  purged = false,
  onOpen,
}: {
  url: string | null | undefined;
  label: string;
  alt: string;
  ariaLabel: string;
  caption?: string;
  /**
   * 2026-12-19 保留期清理：該張圖已過保留期被自動清除（url 為 null）。
   * 有值時改用細灰框講明「已清除」，不要再靜默消失令管理員誤會會員漏交。
   */
  purged?: boolean;
  onOpen: (v: { url: string; label: string }) => void;
}) {
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading");
  if (!url) {
    if (!purged) return null;
    return (
      <div className="slab flex aspect-[16/9] w-full flex-none items-center justify-center rounded-xl border border-dashed border-white/15 bg-white/[0.03] px-2 text-center text-[11px] leading-snug text-white/45 md:w-32">
        證明圖片已過保留期清除
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onOpen({ url, label })}
      className="slab group relative w-full flex-none overflow-hidden rounded-xl border border-white/15 bg-white/[0.04] md:w-32"
      aria-label={ariaLabel}
    >
      {state !== "ok" && (
        <span
          aria-hidden
          className="absolute inset-0 z-10 flex items-center justify-center text-[10px] text-white/40"
        >
          {state === "failed" ? "載入失敗" : "載入中…"}
        </span>
      )}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={url}
        alt={alt}
        loading="lazy"
        onLoad={() => setState("ok")}
        onError={() => setState("failed")}
        className={`aspect-[16/9] w-full object-contain transition-opacity ${
          state === "ok" ? "opacity-100" : "opacity-0"
        }`}
      />
      {caption && (
        <span className="block border-t border-white/10 bg-black/50 px-2 py-0.5 text-center text-[10px] font-semibold text-white/70">
          {caption}
        </span>
      )}
    </button>
  );
}

/** 直接 fetch 名單（getHyrox 只包 GET，夠用） */
async function fetchList(
  status: StatusFilter
): Promise<HyroxApiResult<{ results?: AdminResultRow[] }>> {
  try {
    const res = await fetch(
      `/api/admin/hyrox/results?status=${status}`,
      { headers: { "Content-Type": "application/json" } }
    );
    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("application/json")) {
      return {
        ok: false,
        code: "BAD_RESPONSE",
        error: `伺服器回應異常（HTTP ${res.status}），請稍後再試。`,
      };
    }
    const data = (await res.json().catch(() => null)) as
      | ({ ok?: boolean; error?: string; results?: AdminResultRow[] } & Record<string, unknown>)
      | null;
    if (!data || typeof data !== "object") {
      return { ok: false, code: "BAD_RESPONSE", error: "伺服器回應異常，請稍後再試。" };
    }
    if (data.ok === false) {
      return {
        ok: false,
        code: String(data.code ?? "ERROR"),
        error: typeof data.error === "string" ? data.error : "讀取失敗，請稍後再試。",
      };
    }
    return { ok: true, results: Array.isArray(data.results) ? data.results : [] };
  } catch {
    return { ok: false, code: "NETWORK", error: "網路中斷，請檢查連線後再試。" };
  }
}

/**
 * canExport／canWrite 預設 **false**（fail closed）：忘了傳 prop 時寧可少一顆
 * 按鈕／少一批勾選框，也不要多出「按下去必定 403」的 UI。
 *   · 唯一帶 canExport 的呼叫點 src/app/admin/review/tabs/hyrox-results.tsx 明確傳
 *     `access.review === "full"`；該頁現在同時傳 `canWrite`（同值）。
 *   · 舊入口 /admin/hyrox-divisions 不傳 canWrite → 完全不渲染批量 UI
 *     （勾選框、sticky 操作列、批量彈窗），其餘行為不變。
 */
export function ResultsReview({
  canExport = false,
  canWrite = false,
  initialStatus = "pending",
}: {
  canExport?: boolean;
  canWrite?: boolean;
  initialStatus?: StatusFilter;
}) {
  const router = useRouter();

  const [status, setStatus] = useState<StatusFilter>(initialStatus);
  const [rows, setRows] = useState<AdminResultRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  /** 看圖序列：每列先主圖（完賽證明）、有 split_proof_url 再第二張（項目時間截圖） */
  const [lightbox, setLightbox] = useState<{
    items: LightboxItem[];
    index: number;
  } | null>(null);
  const [rejectTarget, setRejectTarget] = useState<AdminResultRow | null>(null);
  const [rejectNote, setRejectNote] = useState("");
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [rejectPending, setRejectPending] = useState(false);

  /* ---- 批量審核狀態（2026-12-17；僅 canWrite 且待審分頁有 UI） ---- */
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkMode, setBulkMode] = useState<
    null | { kind: "approve" } | { kind: "reject" }
  >(null);
  const [bulkNote, setBulkNote] = useState("");
  const [bulkNoteError, setBulkNoteError] = useState<string | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkPending, setBulkPending] = useState(false);
  const [bulkHint, setBulkHint] = useState<string | null>(null);
  const [bulkOutcome, setBulkOutcome] = useState<null | {
    action: "approve" | "reject";
    results: BulkItemResult[];
    summary: ResultsBulkSummary;
    labels: Record<string, string>;
  }>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);

  /* 刪除（2026-12-01）：後台要能清掉誤提交的成績，不再只能靠 SQL。
     deleteUnavailable 一旦為 true（端點未部署）→ 所有刪除按鈕停用，
     避免管理員以為刪掉了、其實每次都 404。 */
  const [deleteTarget, setDeleteTarget] = useState<AdminResultRow | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteUnavailable, setDeleteUnavailable] = useState(false);

  /* 編輯基本資料（2026-12-04）：管理員可修正已確認／待審／已拒絕完賽榜資料 */
  type DivisionOption = { code: string; label: string; team_size: number };
  const [divisions, setDivisions] = useState<DivisionOption[]>([]);
  const [editTarget, setEditTarget] = useState<AdminResultRow | null>(null);
  const [editDraft, setEditDraft] = useState<{
    division_code: string;
    finish_time: string;
    race_name: string;
    race_date: string;
    athlete_name: string;
    age_group: string;
    team_name: string;
    teammates: string[];
    note: string;
    status: StatusFilter;
    admin_note: string;
  } | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  async function ensureDivisions() {
    if (divisions.length > 0) return;
    try {
      const res = await fetch("/api/admin/hyrox/divisions", { cache: "no-store" });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; divisions?: DivisionOption[] }
        | null;
      if (res.ok && data?.ok && Array.isArray(data.divisions)) {
        setDivisions(data.divisions);
      }
    } catch {
      /* 讀不到類別清單時仍可編輯其他欄位 */
    }
  }

  function openEdit(row: AdminResultRow) {
    void ensureDivisions();
    setEditTarget(row);
    setEditError(null);
    setEditDraft({
      division_code: row.division_code,
      // 顯示既有完賽時間時換成「分:秒」（01:15:30 → 75:30）；解析失敗就原樣顯示
      finish_time: clockToDurationInput(row.finish_label),
      race_name: row.race_name,
      race_date: row.race_date,
      athlete_name: row.athlete_name ?? "",
      age_group: row.age_group ?? "",
      team_name: row.team_name ?? "",
      teammates: [...(row.teammates ?? [])],
      note: row.note ?? "",
      status: row.status,
      admin_note: row.admin_note ?? "",
    });
  }

  const selectedEditDivision = editDraft
    ? divisions.find((d) => d.code === editDraft.division_code) ?? null
    : null;
  const editTeamSize = selectedEditDivision
    ? selectedEditDivision.team_size
    : editDraft && editDraft.division_code.includes("relay")
      ? 4
      : editDraft && editDraft.division_code.includes("double")
        ? 2
        : 1;

  async function saveEdit() {
    if (!editTarget || !editDraft || editSaving) return;
    setEditError(null);

    // 完賽總時間在後台編輯同樣是必填：empty → 請填寫；invalid → 格式錯誤
    const finishParsed = parseTimeMask(editDraft.finish_time);
    if (finishParsed.state !== "ok") {
      setEditError(
        finishParsed.state === "invalid"
          ? finishParsed.error
          : "請填寫完賽時間（分:秒 或 時:分:秒，例：75:30／1:15:30）。"
      );
      return;
    }
    if (
      finishParsed.seconds < FINISH_MIN_SECONDS ||
      finishParsed.seconds > FINISH_MAX_SECONDS
    ) {
      setEditError("完賽時間需介乎 10 分鐘至 24 小時（例：75:30／1:15:30）。");
      return;
    }
    const finishTime = timeMaskToClock(finishParsed.seconds);
    const raceName = editDraft.race_name.trim();
    if (raceName.length < 1 || raceName.length > 80) {
      setEditError("請填寫賽事名稱（1–80 字）。");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(editDraft.race_date.trim())) {
      setEditError("請填寫有效的比賽日期。");
      return;
    }
    const needMates = Math.max(0, editTeamSize - 1);
    const mates =
      needMates > 0
        ? Array.from({ length: needMates }, (_, i) => (editDraft.teammates[i] ?? "").trim())
        : [];
    // 與會員表單同一套：3539 → 35-39、u40 → U40，並用同一支驗證器擋亂填
    const ageGroup = normalizeAgeGroup(formatAgeGroupInput(editDraft.age_group));
    if (!ageGroup.ok) {
      setEditError(ageGroup.error);
      return;
    }
    const ageGroupValue = ageGroup.value;
    if (needMates > 0 && mates.some((m) => m === "")) {
      setEditError(`此類別需要填寫 ${needMates} 位隊友姓名。`);
      return;
    }
    if (editDraft.status === "rejected" && editDraft.admin_note.trim().length < 2) {
      setEditError("狀態改為「已拒絕」時請填寫拒絕原因（至少 2 個字）。");
      return;
    }

    setEditSaving(true);
    const res = await patchHyrox<{
      message?: string;
      division_code?: string;
      division_label?: string;
      finish_seconds?: number;
      finish_label?: string;
      race_name?: string;
      race_date?: string;
      age_group?: string | null;
      athlete_name?: string | null;
      team_name?: string | null;
      teammates?: string[];
      note?: string | null;
      status?: StatusFilter;
      admin_note?: string | null;
    }>("/api/admin/hyrox/results", {
      id: editTarget.id,
      division_code: editDraft.division_code,
      finish_time: finishTime,
      race_name: raceName,
      race_date: editDraft.race_date.trim(),
      athlete_name: editDraft.athlete_name.trim() === "" ? null : editDraft.athlete_name.trim(),
      age_group: ageGroupValue,
      team_name:
        editTeamSize > 1 && editDraft.team_name.trim() !== ""
          ? editDraft.team_name.trim()
          : null,
      teammates: mates,
      note: editDraft.note.trim() === "" ? null : editDraft.note.trim(),
      status: editDraft.status,
      admin_note: editDraft.admin_note.trim() === "" ? null : editDraft.admin_note.trim(),
    });
    setEditSaving(false);

    if (!res.ok) {
      setEditError(res.error);
      return;
    }

    const updatedStatus = res.status ?? editDraft.status;
    if (updatedStatus !== status) {
      setRows((prev) => prev.filter((r) => r.id !== editTarget.id));
      dropFromSelection(editTarget.id);
    } else {
      setRows((prev) =>
        prev.map((r) =>
          r.id === editTarget.id
            ? {
                ...r,
                division_code: res.division_code ?? editDraft.division_code,
                division_label: res.division_label ?? r.division_label,
                finish_seconds: res.finish_seconds ?? r.finish_seconds,
                finish_label: res.finish_label ?? finishTime,
                race_name: res.race_name ?? raceName,
                race_date: res.race_date ?? editDraft.race_date.trim(),
                athlete_name:
                  res.athlete_name !== undefined
                    ? res.athlete_name
                    : editDraft.athlete_name.trim() || null,
                age_group:
                  res.age_group !== undefined
                    ? res.age_group
                    : editDraft.age_group.trim() || null,
                team_name: res.team_name !== undefined ? res.team_name : r.team_name,
                teammates: res.teammates ?? mates,
                note: res.note !== undefined ? res.note : editDraft.note.trim() || null,
                status: updatedStatus,
                admin_note:
                  res.admin_note !== undefined
                    ? res.admin_note
                    : editDraft.admin_note.trim() || null,
              }
            : r
        )
      );
    }
    setEditTarget(null);
    setEditDraft(null);
    setNotice(res.message ?? "已儲存。");
    router.refresh();
  }

  /* 8 站分段（2026-11-29）：一次只展開一列，草稿存「使用者打的字」 */
  const [stationOpenId, setStationOpenId] = useState<string | null>(null);
  const [stationDraft, setStationDraft] = useState<Record<string, string>>({});
  const [stationSaving, setStationSaving] = useState(false);
  const [stationError, setStationError] = useState<string | null>(null);

  /* 05 跑步分段（2026-12-01）：與 8 站同一套展開式編輯，一次只開一列 */
  const [runOpenId, setRunOpenId] = useState<string | null>(null);
  const [runDraft, setRunDraft] = useState<Record<string, string>>({});
  const [avgDraft, setAvgDraft] = useState("");
  const [runSaving, setRunSaving] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);

  /* 完賽數據（ISSUE-86）：排名／時間構成／配速，與上兩塊同一套「一次只開一列」 */
  const [metricsOpenId, setMetricsOpenId] = useState<string | null>(null);
  const [metricsDraft, setMetricsDraft] = useState<Record<ExtraMetricKey, string>>(
    extraMetricsToDraft(null)
  );
  const [metricsSaving, setMetricsSaving] = useState(false);
  const [metricsError, setMetricsError] = useState<string | null>(null);

  /** 展開某一列的完賽數據（秒數 → 52:03／4:51 回填） */
  function openMetrics(row: AdminResultRow) {
    setMetricsDraft(extraMetricsToDraft(row.extra_metrics));
    setMetricsError(null);
    setMetricsOpenId(row.id);
  }

  /**
   * 存檔：PATCH /api/admin/hyrox/results（白名單含 extra_metrics）。
   * 驗證走會員端同一支 parseExtraMetricsDraft（內部再呼叫 normalizeExtraMetrics），
   * 所以前後台的值域與錯誤句完全一致；六欄全清空＝送 null（DB 存 NULL）。
   */
  async function saveMetrics(row: AdminResultRow) {
    const parsed = parseExtraMetricsDraft(metricsDraft);
    const badKey = EXTRA_METRIC_KEYS.find((k) => parsed.errors[k]);
    if (badKey) {
      setMetricsError(parsed.errors[badKey] ?? "完賽數據格式錯誤，請檢查。");
      return;
    }
    setMetricsSaving(true);
    setMetricsError(null);
    const res = await patchHyrox<{
      message?: string;
      extra_metrics?: Record<string, number> | null;
      dropped?: string[];
    }>("/api/admin/hyrox/results", { id: row.id, extra_metrics: parsed.value });
    setMetricsSaving(false);
    if (!res.ok) {
      setMetricsError(res.error);
      return;
    }
    setRows((prev) =>
      prev.map((r) =>
        r.id === row.id
          ? {
              ...r,
              extra_metrics:
                res.extra_metrics !== undefined ? res.extra_metrics : parsed.value,
            }
          : r
      )
    );
    setMetricsOpenId(null);
    setNotice(res.message ?? "已儲存。");
  }

  /** 完賽數據輸入的失焦正規化（`3123` → `52:03`、配速 `291` → `4:51`） */
  function normalizeMetricsField(key: ExtraMetricKey) {
    const raw = metricsDraft[key] ?? "";
    if (key === "ov_rank" || key === "ag_rank") {
      const parsed = parseRankInput(raw);
      if (parsed.state === "ok") {
        setMetricsDraft((prev) => ({ ...prev, [key]: String(parsed.seconds) }));
      }
      return;
    }
    // 退格殘留（冇冒號）唔可以當秒數改寫
    if (isIncompleteMaskedValue(raw)) return;
    const parsed = key === "avg_pace_seconds_per_km" ? parsePaceInput(raw) : parseDurationInput(raw);
    if (parsed.state !== "ok") return;
    if (parseExtraMetricsDraft({ [key]: raw }).errors[key]) return;
    setMetricsDraft((prev) => ({
      ...prev,
      [key]:
        key === "avg_pace_seconds_per_km"
          ? formatPaceInput(parsed.seconds)
          : formatDurationInput(parsed.seconds),
    }));
  }

  /** 展開某一列的分段輸入（把已存的秒數轉成 4:21 回填） */
  function openStation(row: AdminResultRow) {
    const draft: Record<string, string> = {};
    for (const s of HYROX_STATIONS) {
      const secs = row.station_splits?.[s.code];
      draft[s.code] = typeof secs === "number" ? formatStationTime(secs) : "";
    }
    setStationDraft(draft);
    setStationError(null);
    setStationOpenId(row.id);
  }

  /** 存檔：PATCH /api/admin/hyrox/results（白名單只有 station_splits） */
  async function saveStation(row: AdminResultRow) {
    const secs: Record<string, number> = {};
    let badFormat = false;
    for (const s of HYROX_STATIONS) {
      const raw = (stationDraft[s.code] ?? "").trim();
      // 純數字＝退格殘留，當格式錯誤（唔可以靜默當秒數）
      if (isIncompleteMaskedValue(raw)) {
        badFormat = true;
        continue;
      }
      const parsed = parseStationTime(raw);
      if (parsed.state === "ok") secs[s.code] = parsed.seconds;
      else if (parsed.state === "invalid") badFormat = true;
    }
    if (badFormat) {
      setStationError("站點時間格式錯誤：請按 分:秒 填寫（例：4:21），秒數 00–59。");
      return;
    }

    // 與會員端提交同一個口徑（30–2400 秒、合計 < 該筆完賽時間、全空存 NULL）
    const normalized = normalizeStationSplits(
      Object.keys(secs).length > 0 ? secs : null,
      row.finish_seconds
    );
    if (!normalized.ok) {
      setStationError(normalized.error);
      return;
    }

    setStationSaving(true);
    setStationError(null);
    const res = await patchHyrox<{ message?: string; station_splits?: Record<string, number> | null }>(
      "/api/admin/hyrox/results",
      { id: row.id, station_splits: normalized.value }
    );
    setStationSaving(false);
    if (!res.ok) {
      setStationError(res.error);
      return;
    }
    // 就地更新該列（不重抓整份名單：其他列的截圖 signed URL 沒必要重簽）
    setRows((prev) =>
      prev.map((r) => (r.id === row.id ? { ...r, station_splits: res.station_splits ?? null } : r))
    );
    setStationOpenId(null);
    setNotice(res.message ?? "已儲存。");
  }

  /** 展開某一列的跑步分段（秒數 → 4:15） */
  function openRun(row: AdminResultRow) {
    const draft: Record<string, string> = {};
    for (const code of RUN_SPLIT_CODES) {
      const secs = row.run_splits?.[code];
      draft[code] = typeof secs === "number" ? formatRunTime(secs) : "";
    }
    setRunDraft(draft);
    setAvgDraft(
      typeof row.avg_run_seconds === "number" ? formatRunTime(row.avg_run_seconds) : ""
    );
    setRunError(null);
    setRunOpenId(row.id);
  }

  /** 存檔：PATCH /api/admin/hyrox/results（run_splits + avg_run_seconds） */
  async function saveRun(row: AdminResultRow) {
    const secs: Record<string, number> = {};
    for (const code of RUN_SPLIT_CODES) {
      const raw = (runDraft[code] ?? "").trim();
      if (isIncompleteMaskedValue(raw)) {
        setRunError("跑步段格式錯誤：請按 分:秒 填寫（例：4:15），秒數 00–59。");
        return;
      }
      const parsed = parseStationTime(raw);
      if (parsed.state === "ok") secs[code] = parsed.seconds;
      else if (parsed.state === "invalid") {
        setRunError("跑步段格式錯誤：請按 分:秒 填寫（例：4:15），秒數 00–59。");
        return;
      }
    }
    const splits = normalizeRunSplits(
      Object.keys(secs).length > 0 ? secs : null,
      row.finish_seconds
    );
    if (!splits.ok) {
      setRunError(splits.error);
      return;
    }
    let avg: number | null = null;
    if (avgDraft.trim() !== "") {
      const parsedAvg = isIncompleteMaskedValue(avgDraft)
        ? ({ state: "invalid" } as const)
        : parseStationTime(avgDraft);
      if (parsedAvg.state !== "ok") {
        setRunError("平均跑段格式錯誤：請按 分:秒 填寫（例：4:15）。");
        return;
      }
      const a = normalizeAvgRun(parsedAvg.seconds);
      if (!a.ok) {
        setRunError(a.error);
        return;
      }
      avg = a.value;
    }

    setRunSaving(true);
    setRunError(null);
    const res = await patchHyrox<{
      message?: string;
      run_splits?: Record<string, number> | null;
      avg_run_seconds?: number | null;
      dropped?: string[];
    }>("/api/admin/hyrox/results", {
      id: row.id,
      run_splits: splits.value,
      avg_run_seconds: avg,
    });
    setRunSaving(false);
    if (!res.ok) {
      setRunError(res.error);
      return;
    }
    setRows((prev) =>
      prev.map((r) =>
        r.id === row.id
          ? {
              ...r,
              run_splits: res.run_splits ?? splits.value,
              avg_run_seconds:
                res.avg_run_seconds !== undefined ? res.avg_run_seconds : avg,
            }
          : r
      )
    );
    setRunOpenId(null);
    setNotice(res.message ?? "已儲存。");
  }

  /** seq 守衛：快速切狀態時，較慢回來的舊請求不會蓋掉新名單 */
  const seqRef = useRef(0);
  const fetchRows = useCallback(async (s: StatusFilter) => {
    const seq = ++seqRef.current;
    setLoading(true);
    setSlow(false);
    setError(null);
    const res = await fetchList(s);
    if (seq !== seqRef.current) return;
    if (res.ok) {
      const fresh = res.results ?? [];
      setRows(fresh);
      // 批量審核：刷新後只保留仍在待審清單的已選 id
      setSelected((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set<string>();
        for (const id of prev) {
          if (fresh.some((r) => r.id === id && r.status === "pending")) {
            next.add(id);
          }
        }
        return next;
      });
    } else {
      setRows([]);
      setError(res.error);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    async function run() {
      await fetchRows(status);
    }
    void run();
  }, [status, fetchRows]);


  // 超過 3 秒給文字說明，而不是只有轉圈
  useEffect(() => {
    if (!loading) return;
    const t = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(t);
  }, [loading]);

  /** 某列被單筆動作移出／改狀態後，從批量選取剔除（避免操作列計數含已處理列） */
  function dropFromSelection(id: string) {
    setSelected((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }

  async function approve(row: AdminResultRow) {
    setBusyId(row.id);
    setActionError(null);
    const res = await postHyrox<{ message?: string }>(
      "/api/admin/hyrox/results/review",
      { id: row.id, action: "approve" }
    );
    setBusyId(null);
    if (!res.ok) {
      setActionError(res.error);
      return;
    }
    // §5-11 凍結文案
    setNotice("已確認。");
    setRows((prev) => prev.filter((r) => r.id !== row.id));
    dropFromSelection(row.id);
    router.refresh();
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
    const res = await postHyrox<{ message?: string }>(
      "/api/admin/hyrox/results/review",
      { id: rejectTarget.id, action: "reject", admin_note: note }
    );
    setRejectPending(false);
    if (!res.ok) {
      setActionError(res.error);
      setRejectTarget(null);
      return;
    }
    // §5-11 凍結文案
    setNotice("已拒絕。");
    setRows((prev) => prev.filter((r) => r.id !== rejectTarget.id));
    dropFromSelection(rejectTarget.id);
    setRejectTarget(null);
    setRejectNote("");
    router.refresh();
  }

  /**
   * 刪除一筆成績（DELETE /api/admin/hyrox/results?id=…）。
   *
   * 降級判斷刻意分兩種 404：
   *   · 405，或 404 而且回應不是 JSON → 端點未部署 → 「此功能尚未開放。」＋停用
   *   · 404 而且是 JSON 錯誤信封 → 真的是「找不到」（可能別人已刪）→ 顯示伺服器句子
   * 這樣才不會把「這筆已不存在」誤判成「功能沒上線」，也不會反過來。
   */
  async function confirmDelete() {
    const target = deleteTarget;
    if (!target || deletePending) return;
    setDeletePending(true);
    setDeleteError(null);
    try {
      const res = await fetch(
        `/api/admin/hyrox/results?id=${encodeURIComponent(target.id)}`,
        { method: "DELETE", headers: { "Content-Type": "application/json" } }
      );
      const contentType = res.headers.get("content-type") ?? "";
      const isJson = contentType.includes("application/json");

      if (res.status === 405 || (res.status === 404 && !isJson)) {
        setDeleteError("此功能尚未開放。");
        setDeleteUnavailable(true);
        return;
      }
      if (!isJson) {
        setDeleteError(`伺服器回應異常（HTTP ${res.status}），請稍後再試。`);
        return;
      }
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string; deleted?: string }
        | null;
      if (!data || data.ok !== true) {
        setDeleteError(
          typeof data?.error === "string" ? data.error : "刪除失敗，請稍後再試。"
        );
        return;
      }
      // 成功：先把卡片移掉（不必重抓整份名單，其他列的簽名網址無需重簽）
      setRows((prev) => prev.filter((r) => r.id !== target.id));
      dropFromSelection(target.id);
      setDeleteTarget(null);
      setNotice("已刪除。");
      router.refresh();
    } catch {
      setDeleteError("網路中斷，請檢查連線後再試。");
    } finally {
      setDeletePending(false);
    }
  }

  const shownError = actionError ?? error;

  /* =============================================================
   * 批量審核（2026-12-17）：勾選、sticky 操作列、批量核可／拒絕、逐筆結果
   * ============================================================= */

  /** 可選取集合：只在「待審核」分頁，且列本身仍是 pending（其他分頁永不渲染勾選框） */
  const selectableRows =
    status === "pending" ? rows.filter((r) => r.status === "pending") : [];
  const selectedRows = selectableRows.filter((r) => selected.has(r.id));
  const allSelected =
    selectableRows.length > 0 &&
    selectableRows.every((r) => selected.has(r.id));
  const someSelected = selectableRows.some((r) => selected.has(r.id));

  // 全選框的 indeterminate（部分選取）
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someSelected && !allSelected;
    }
  }, [someSelected, allSelected]);

  // 批量核可摘要（全部由已載入的已選列計算；「相近」以完整 rows 的相鄰列判定）
  const raceNames: string[] = [];
  const divisionCounts = new Map<string, number>();
  let nearCount = 0;
  let testCount = 0;
  for (const row of selectedRows) {
    if (!raceNames.includes(row.race_name)) raceNames.push(row.race_name);
    const divLabel = row.division_label || row.division_code;
    divisionCounts.set(divLabel, (divisionCounts.get(divLabel) ?? 0) + 1);
    const idx = rows.findIndex((r) => r.id === row.id);
    if (idx > 0 && isNear(rows[idx - 1], rows[idx])) nearCount += 1;
    if (row.is_test) testCount += 1;
  }
  const raceText =
    raceNames.length <= 3
      ? raceNames.join("、")
      : `${raceNames.slice(0, 3).join("、")} 等 ${raceNames.length} 場`;
  const divisionEntries = Array.from(divisionCounts.entries());
  const divisionText =
    divisionEntries.length <= 4
      ? divisionEntries.map(([label, count]) => `${label} ${count}`).join("、")
      : `${divisionEntries
          .slice(0, 4)
          .map(([label, count]) => `${label} ${count}`)
          .join("、")} 等`;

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
      for (const r of selectableRows) next.delete(r.id);
      setSelected(next);
      setBulkHint(null);
      return;
    }
    setSelected(
      new Set(selectableRows.slice(0, BULK_MAX_IDS).map((r) => r.id))
    );
    setBulkHint(
      selectableRows.length > BULK_MAX_IDS
        ? "全選已達單次上限 50 筆，其餘請分批處理。"
        : null
    );
  }

  function openBulkMode(kind: "approve" | "reject") {
    setBulkMode({ kind });
    setBulkNote("");
    setBulkNoteError(null);
    setBulkError(null);
  }

  /** 切狀態分頁：清空選取、上限提示與批量彈窗（已確認／已拒絕分頁沒有批量 UI） */
  function resetBulkSelection() {
    setSelected(new Set());
    setBulkHint(null);
    setBulkMode(null);
    setBulkNote("");
    setBulkNoteError(null);
    setBulkError(null);
  }

  /** 關閉批量彈窗（取消／Esc／X）：只收彈窗與草稿，**保留已勾選取**（與付款頁一致） */
  function closeBulkModal() {
    if (bulkPending) return;
    setBulkMode(null);
    setBulkNote("");
    setBulkNoteError(null);
    setBulkError(null);
    setBulkHint(null);
  }

  /**
   * 看圖序列：每列先主圖（完賽證明），有 split_proof_url 再第二張（項目時間截圖）；
   * 同列兩張 label 不同，可與 ProofThumb 傳來的 {url,label} 對回正確 index。
   */
  function buildLightboxItems(list: AdminResultRow[]): LightboxItem[] {
    const items: LightboxItem[] = [];
    for (const row of list) {
      const name = row.display_name ?? "會員";
      if (row.proof_url) {
        items.push({
          url: row.proof_url,
          label: `${name} 的完賽證明`,
          alt: `${name}的完賽證明截圖`,
        });
      }
      if (row.split_proof_url) {
        items.push({
          url: row.split_proof_url,
          label: `${name} 的項目時間截圖`,
          alt: `${name}的項目時間截圖`,
        });
      }
    }
    return items;
  }

  function openLightbox(v: { url: string; label: string }) {
    const items = buildLightboxItems(rows);
    const i = items.findIndex(
      (it) => it.url === v.url && it.label === v.label
    );
    setLightbox({ items, index: i >= 0 ? i : 0 });
  }

  async function submitBulk(action: "approve" | "reject") {
    if (bulkPending || selected.size === 0) return;
    const trimmedNote = bulkNote.trim();
    if (action === "reject") {
      const chars = Array.from(trimmedNote).length;
      if (chars < BULK_NOTE_MIN || chars > BULK_NOTE_MAX) {
        setBulkNoteError("請填寫拒絕原因（2–500 字），會員會看到這段文字。");
        return;
      }
    }
    setBulkPending(true);
    setBulkError(null);
    setBulkNoteError(null);

    // 依畫面順序送出去重後的 id
    const orderedIds = selectableRows
      .filter((r) => selected.has(r.id))
      .map((r) => r.id);
    const res = await postHyrox<ResultsBulkResponse>(
      "/api/admin/hyrox/results/review/bulk",
      action === "approve"
        ? { ids: orderedIds, action }
        : { ids: orderedIds, action, admin_note: trimmedNote }
    );

    if (!res.ok) {
      // 請求層失敗：留在原彈窗可直接重試；選取、rows 不變
      setBulkPending(false);
      setBulkError(res.error);
      return;
    }

    // 先快照名稱（列即將被移除／刷新）
    const labels: Record<string, string> = {};
    for (const row of selectableRows) {
      labels[row.id] = row.team_name || row.display_name || "會員";
    }
    const results = res.results ?? [];
    const summary = res.summary;
    // 成功與「已處理，略過」一律移出待審清單；失敗列留在原位
    const resolvedIds = new Set(
      results
        .filter((r) => r.ok || r.code === "ALREADY_REVIEWED")
        .map((r) => r.id)
    );
    const failedIds = new Set(
      results
        .filter((r) => !r.ok && r.code !== "ALREADY_REVIEWED")
        .map((r) => r.id)
    );

    setBulkPending(false);
    setBulkMode(null);
    setBulkNote("");
    setRows((prev) => prev.filter((r) => !resolvedIds.has(r.id)));
    setSelected(new Set(orderedIds.filter((id) => failedIds.has(id))));
    setBulkOutcome({ action, results, summary, labels });

    void fetchRows(status);
    if (summary.succeeded > 0) router.refresh();
  }

  return (
    <div className="min-w-0 space-y-4">
      {shownError && (
        <AdminError
          message={shownError}
          onDismiss={() => {
            setActionError(null);
            setError(null);
          }}
        />
      )}
      {notice && <AdminNotice message={notice} onDismiss={() => setNotice(null)} />}

      {/* 狀態過濾 chips ＋ 重新整理 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label="狀態"
          className="flex flex-wrap gap-2"
        >
          {STATUS_TABS.map((tab) => {
            const active = status === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  if (tab.key === status) return;
                  setStatus(tab.key);
                  resetBulkSelection();
                }}
                className={`min-h-11 px-4 py-2 text-sm transition ${
                  active
                    ? "slab bg-vital font-bold text-white"
                    : "border border-white/15 bg-white/[0.03] text-white/70 hover:text-white"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <button
            type="button"
            onClick={() => void fetchRows(status)}
            disabled={loading}
            aria-busy={loading}
            className="btn-base btn-ghost min-h-11 flex-1 px-3 py-2 text-sm disabled:opacity-60 sm:flex-none"
          >
            {loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
            重新整理
          </button>
          {/* §5-12 匯出 CSV（管理端完賽榜）。純 <a download>，不經 fetch+blob
              （iOS Safari 會吃掉 blob 下載）；不受目前狀態篩選影響，一律匯出全部。
              只有 review=full 才渲染：匯出端點的守衛與本頁同屬 review 模組，
              read / none 時按下去必定 403，所以直接不顯示（不留灰按鈕）。 */}
          {canExport ? (
            <a
              href="/api/admin/hyrox/results/export?type=board"
              download
              className="btn-base btn-ghost min-h-11 flex-1 px-3 py-2 text-sm sm:flex-none"
            >
              <Download size={16} /> 匯出 CSV
            </a>
          ) : null}
        </div>
      </div>

      <p className="text-xs leading-relaxed text-white/60">
        名單按「類別 → 比賽日 → 完賽時間」排序，時間相近的列會標「相近」——
        同隊兩人都提交時，核可其中一筆、另一筆拒絕即可（系統不做自動判重）。
      </p>

      {/* 載入 */}
      {loading && (
        <div role="status" aria-live="polite" className="card-dark px-4 py-10 text-center">
          <Loader2 size={22} className="mx-auto animate-spin text-white/60" />
          <p className="mt-3 text-sm text-white/70">正在讀取名單…</p>
          {slow && (
            <p className="mt-1 text-xs text-white/50">比平常慢，可以按「重新整理」再試一次。</p>
          )}
        </div>
      )}

      {/* 錯誤 → 可重試 */}
      {!loading && error && (
        <div className="card-dark px-4 py-10 text-center">
          <AlertCircle size={24} className="mx-auto text-red-300" />
          <p className="mt-3 break-words text-sm text-white/75">讀不到名單。</p>
          <button
            type="button"
            onClick={() => void fetchRows(status)}
            className="btn-base btn-ghost mt-4 min-h-11 px-4 py-2 text-sm"
          >
            <RefreshCw size={15} /> 重試
          </button>
        </div>
      )}

      {/* 空狀態 */}
      {!loading && !error && rows.length === 0 && (
        <div className="card-dark px-4 py-14 text-center">
          <p className="text-sm text-white/75">
            {status === "pending"
              ? "目前沒有待審核的完賽成績。"
              : status === "approved"
                ? "目前沒有已確認的完賽成績。"
                : "目前沒有已拒絕的完賽成績。"}
          </p>
          <p className="mt-1 text-xs text-white/50">
            {status === "pending"
              ? "會員提交完賽截圖後會出現在這裡。"
              : "切換上方狀態可看其他名單。"}
          </p>
        </div>
      )}

      {/* 名單卡 */}
      {!loading && !error && rows.length > 0 && (
        <ul className="space-y-3">
          {rows.map((row, i) => {
            const near = i > 0 && isNear(rows[i - 1], row);
            /* 批量審核：只在待審分頁、可寫權限、列本身 pending 時才渲染勾選框 */
            const selectable =
              canWrite && status === "pending" && row.status === "pending";
            const rowWho = row.team_name || row.display_name || "會員";
            const stationCount = countFilledStations(row.station_splits);
            const stationEditing = stationOpenId === row.id;
            const runCount = countFilledRuns(row.run_splits);
            const runEditing = runOpenId === row.id;
            const metricCount = countFilledMetrics(row.extra_metrics);
            const metricsEditing = metricsOpenId === row.id;
            /* 逐欄錯誤只在展開的那一列才算（草稿是全頁共用的一份） */
            const metricsDraftErrors = metricsEditing
              ? parseExtraMetricsDraft(metricsDraft).errors
              : {};
            return (
              <li key={row.id} className="card-dark min-h-[72px] p-4">
                <div className="flex flex-col gap-4 md:flex-row">
                  {selectable && (
                    <label className="flex shrink-0 items-center gap-2 md:pt-1">
                      <input
                        type="checkbox"
                        checked={selected.has(row.id)}
                        onChange={() => toggleSelect(row.id)}
                        disabled={bulkPending}
                        aria-label={`選取 ${rowWho} 的完賽成績`}
                        className="h-4 w-4 accent-[var(--color-vital)]"
                      />
                      <span className="sr-only">選取 {rowWho}</span>
                    </label>
                  )}
                  {/* 證明截圖（signed URL，1 小時）；已過保留期清除 → 灰框說明 */}
                  <ProofThumb
                    url={row.proof_url}
                    purged={Boolean(row.proof_purged_at)}
                    label={`${row.display_name ?? "會員"} 的完賽證明`}
                    alt={`${row.display_name ?? "會員"}的完賽證明截圖`}
                    ariaLabel="查看完賽證明截圖大圖"
                    onOpen={openLightbox}
                  />

                  {/* 第二張圖：項目時間證明（有才顯示，不放假圖）；
                      已過保留期清除 → 保留灰框說明，不靜默消失 */}
                  {(row.split_proof_url || (Boolean(row.proof_purged_at) && row.has_split_proof === true)) && (
                    <ProofThumb
                      url={row.split_proof_url}
                      purged={Boolean(row.proof_purged_at)}
                      label={`${row.display_name ?? "會員"} 的項目時間截圖`}
                      alt={`${row.display_name ?? "會員"}的項目時間截圖`}
                      ariaLabel="查看項目時間截圖大圖"
                      caption="項目時間截圖"
                      onOpen={openLightbox}
                    />
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="slab inline-flex flex-col items-start border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-bold text-white/75">
                        <span>{row.division_label}</span>
                        {divisionEn(row.division_code, row.division_label) && (
                          <span className="text-[10px] font-semibold text-white/40">
                            {divisionEn(row.division_code, row.division_label)}
                          </span>
                        )}
                      </span>
                      {(row.age_group || row.athlete_name) && (
                        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-white/50">
                          {row.athlete_name && <span>運動員 {row.athlete_name}</span>}
                          {row.age_group && <span className="tnum">年齡組別 {row.age_group}</span>}
                        </span>
                      )}

                      {row.is_test && (
                        <span
                          className="slab inline-flex items-center border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold text-amber-200"
                          title="此提交者為測試帳號，核可後不會顯示在公開完賽排行榜"
                        >
                          測試帳號（核可後不列公開榜）
                        </span>
                      )}

                      {near && (
                        <span
                          className="slab inline-flex items-center border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-300"
                          title="與上一筆同類別同日、完賽時間相近"
                        >
                          相近
                        </span>
                      )}
                    </div>

                    {/* 完賽數據摘要（ISSUE-86）：總排名／組別排名／配速；有秒數一併顯示。
                        沒有資料就整列不渲染（不留空白區塊）。獨立成一行，
                        避免長 chips 擠壓上方「姓名」那條 flex（見 ef02f61）。 */}
                    {metricCount > 0 && (
                      <div className="mt-1.5 flex basis-full flex-wrap items-center gap-1.5">
                        {row.extra_metrics?.ov_rank ? (
                          <span className="slab inline-flex items-center border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] tnum text-white/70">
                            總排名 {row.extra_metrics.ov_rank}
                          </span>
                        ) : null}
                        {row.extra_metrics?.ag_rank ? (
                          <span className="slab inline-flex items-center border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] tnum text-white/70">
                            組別排名 {row.extra_metrics.ag_rank}
                          </span>
                        ) : null}
                        {row.extra_metrics?.avg_pace_seconds_per_km ? (
                          <span className="slab inline-flex items-center border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] tnum text-white/70">
                            配速 {formatPaceInput(row.extra_metrics.avg_pace_seconds_per_km)}/km
                          </span>
                        ) : null}
                        {row.extra_metrics?.running_seconds ? (
                          <span className="slab inline-flex items-center border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] tnum text-white/70">
                            跑步 {formatFinish(row.extra_metrics.running_seconds)}
                          </span>
                        ) : null}
                        {row.extra_metrics?.functional_seconds ? (
                          <span className="slab inline-flex items-center border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] tnum text-white/70">
                            站點 {formatFinish(row.extra_metrics.functional_seconds)}
                          </span>
                        ) : null}
                        {row.extra_metrics?.roxzone_seconds ? (
                          <span className="slab inline-flex items-center border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] tnum text-white/70">
                            Roxzone {formatFinish(row.extra_metrics.roxzone_seconds)}
                          </span>
                        ) : null}
                      </div>
                    )}

                    <p className="mt-2 min-w-0 break-words text-sm font-bold text-white/90">
                      {row.team_name ? row.team_name : row.display_name ?? "會員"}
                    </p>
                    {(row.team_name || row.teammates.length > 0) && (
                      <p className="mt-0.5 min-w-0 break-words text-xs text-white/55">
                        提交者：{row.display_name ?? "會員"}
                        {row.teammates.length > 0 ? ` · 隊友：${row.teammates.join("・")}` : ""}
                      </p>
                    )}

                    <dl className="mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs text-white/55">
                      <div className="min-w-0">
                        <dt className="inline text-white/40">時間 </dt>
                        <dd className="stat-figure tnum inline font-bold text-white">
                          {row.finish_label}
                        </dd>
                      </div>
                      <span className="min-w-0 truncate" title={`${row.race_name} · ${row.race_date}`}>
                        {row.race_name} · {formatDate(row.race_date)}
                      </span>
                    </dl>

                    {/* 8 站分段（選填）：顯示「項目時間 N / 8」，點開可補填／修正。
                        摺疊標籤本身就是工單 §五-8 的凍結字串，不另立按鈕文字。 */}
                    <div className="mt-2 min-w-0">
                      <button
                        type="button"
                        onClick={() =>
                          stationEditing ? setStationOpenId(null) : openStation(row)
                        }
                        aria-expanded={stationEditing}
                        className="inline-flex min-h-11 items-center gap-1.5 text-xs font-semibold text-white/70 transition hover:text-white"
                      >
                        <ChevronDown
                          size={14}
                          aria-hidden
                          className={`transition-transform ${stationEditing ? "rotate-180" : ""}`}
                        />
                        {stationCount > 0 ? `項目時間 ${stationCount} / 8` : "未填"}
                      </button>

                      {/* 收起時用一行小字把 8 站攤平（管理員判重用，不必展開） */}
                      {!stationEditing && stationCount > 0 && (
                        <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] leading-relaxed text-white/55">
                          {HYROX_STATIONS.filter((s) => row.station_splits?.[s.code]).map((s) => (
                            <li key={s.code} className="min-w-0">
                              <span className="text-white/40">{s.en}</span>{" "}
                              <span className="tnum font-bold text-white/80">
                                {formatStationTime(row.station_splits?.[s.code] ?? 0)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}

                      {stationEditing && (
                        <div className="mt-2 space-y-2 border border-[var(--line-fine)] bg-black/20 p-2.5">
                          <div className="grid gap-2 xl:grid-cols-2">
                            {HYROX_STATIONS.map((s) => (
                              <div key={s.code} className="flex min-w-0 items-center gap-2">
                                <span className="min-w-0 flex-1">
                                  <span className="block break-words text-[12px] font-semibold leading-snug text-white/85">
                                    {s.en}
                                  </span>
                                  <span className="block break-words text-[10px] leading-snug text-white/45">
                                    {s.zh}
                                  </span>
                                </span>
                                <label className="sr-only" htmlFor={`admin-station-${row.id}-${s.code}`}>
                                  {s.en}（{s.zh}）時間
                                </label>
                                <TimeMaskInput
                                  id={`admin-station-${row.id}-${s.code}`}
                                  value={stationDraft[s.code] ?? ""}
                                  onChange={(v) =>
                                    setStationDraft((prev) => ({
                                      ...prev,
                                      [s.code]: v,
                                    }))
                                  }
                                  onBlur={() => {
                                    // 失焦正規化：261 → 4:21；退格殘留（冇冒號）唔改寫
                                    if (isIncompleteMaskedValue(stationDraft[s.code] ?? "")) return;
                                    const parsed = parseStationTime(stationDraft[s.code] ?? "");
                                    if (parsed.state === "ok") {
                                      setStationDraft((prev) => ({
                                        ...prev,
                                        [s.code]: formatStationTime(parsed.seconds),
                                      }));
                                    }
                                  }}
                                  maxDigits={6}
                                  maxSeconds={STATION_MAX_SECONDS}
                                  className="field h-10 w-[78px] flex-none px-2 text-sm"
                                />
                              </div>
                            ))}
                          </div>
                          {stationError && (
                            <p className="break-words text-xs text-red-300">{stationError}</p>
                          )}
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void saveStation(row)}
                              disabled={stationSaving}
                              className="btn-base btn-cobalt min-h-11 px-3 py-2 text-sm disabled:opacity-60"
                            >
                              {stationSaving ? (
                                <Loader2 size={15} className="animate-spin" />
                              ) : (
                                <Save size={15} />
                              )}
                              儲存變更
                            </button>
                            <button
                              type="button"
                              onClick={() => setStationOpenId(null)}
                              disabled={stationSaving}
                              className="btn-base btn-ghost min-h-11 px-3 py-2 text-sm disabled:opacity-60"
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    {row.note && (
                      <p className="mt-1.5 min-w-0 break-words text-xs text-white/50">
                        備註：{row.note}
                      </p>
                    )}
                    {row.status === "rejected" && row.admin_note && (
                      <p className="mt-1.5 min-w-0 break-words text-xs text-red-300/80">
                        拒絕原因：{row.admin_note}
                      </p>
                    )}

                    {/* 05 跑步分段：顯示「跑步分段 N / 8」與最快段，點開可補填／修正 */}
                    <div className="mt-1 min-w-0">
                      <button
                        type="button"
                        onClick={() => (runEditing ? setRunOpenId(null) : openRun(row))}
                        aria-expanded={runEditing}
                        className="inline-flex min-h-11 items-center gap-1.5 text-xs font-semibold text-white/70 transition hover:text-white"
                      >
                        <ChevronDown
                          size={14}
                          aria-hidden
                          className={`transition-transform ${runEditing ? "rotate-180" : ""}`}
                        />
                        {runCount > 0 ? `跑步分段 ${runCount} / 8` : "跑步分段未填"}
                      </button>

                      {!runEditing && runCount > 0 && (
                        <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] leading-relaxed text-white/55">
                          {RUN_SPLIT_CODES.filter((c) => row.run_splits?.[c]).map((c) => (
                            <li key={c} className="min-w-0">
                              <span className="text-white/40">
                                {RUN_SPLIT_LABELS[c]?.en ?? c}
                              </span>{" "}
                              <span className="tnum font-bold text-white/80">
                                {formatRunTime(row.run_splits?.[c] ?? 0)}
                              </span>
                            </li>
                          ))}
                          {typeof row.avg_run_seconds === "number" && (
                            <li className="min-w-0">
                              <span className="text-white/40">Avg Run</span>{" "}
                              <span className="tnum font-bold text-white/80">
                                {formatRunTime(row.avg_run_seconds)}
                              </span>
                            </li>
                          )}
                        </ul>
                      )}

                      {runEditing && (
                        <div className="mt-2 space-y-2 border border-[var(--line-fine)] bg-black/20 p-2.5">
                          <div className="grid gap-2 xl:grid-cols-2">
                            <div className="flex min-w-0 items-center gap-2 xl:col-span-2">
                              <span className="min-w-0 flex-1">
                                <span className="block break-words text-[12px] font-semibold leading-snug text-white/85">
                                  Avg Run
                                </span>
                                <span className="block break-words text-[10px] leading-snug text-white/45">
                                  平均跑段
                                </span>
                              </span>
                              <label className="sr-only" htmlFor={`admin-avgrun-${row.id}`}>
                                Avg Run 時間
                              </label>
                              <TimeMaskInput
                                id={`admin-avgrun-${row.id}`}
                                value={avgDraft}
                                onChange={setAvgDraft}
                                onBlur={() => {
                                  if (isIncompleteMaskedValue(avgDraft)) return;
                                  const parsed = parseStationTime(avgDraft);
                                  if (parsed.state === "ok") {
                                    setAvgDraft(formatRunTime(parsed.seconds));
                                  }
                                }}
                                maxDigits={6}
                                maxSeconds={RUN_MAX_SECONDS}
                                className="field h-9 w-[86px] flex-none px-2 text-xs"
                              />
                            </div>

                            {RUN_SPLIT_CODES.map((code) => (
                              <div key={code} className="flex min-w-0 items-center gap-2">
                                <span className="min-w-0 flex-1">
                                  <span className="block break-words text-[12px] font-semibold leading-snug text-white/85">
                                    {RUN_SPLIT_LABELS[code]?.en ?? code}
                                  </span>
                                  <span className="block break-words text-[10px] leading-snug text-white/45">
                                    {RUN_SPLIT_LABELS[code]?.zh ?? ""}
                                  </span>
                                </span>
                                <label className="sr-only" htmlFor={`admin-run-${row.id}-${code}`}>
                                  {RUN_SPLIT_LABELS[code]?.en ?? code} 時間
                                </label>
                                <TimeMaskInput
                                  id={`admin-run-${row.id}-${code}`}
                                  value={runDraft[code] ?? ""}
                                  onChange={(v) =>
                                    setRunDraft((prev) => ({ ...prev, [code]: v }))
                                  }
                                  onBlur={() => {
                                    if (isIncompleteMaskedValue(runDraft[code] ?? "")) return;
                                    const parsed = parseStationTime(runDraft[code] ?? "");
                                    if (parsed.state === "ok") {
                                      setRunDraft((prev) => ({
                                        ...prev,
                                        [code]: formatRunTime(parsed.seconds),
                                      }));
                                    }
                                  }}
                                  maxDigits={6}
                                  maxSeconds={RUN_MAX_SECONDS}
                                  className="field h-9 w-[86px] flex-none px-2 text-xs"
                                />
                              </div>
                            ))}
                          </div>

                          {runCount === RUN_SPLIT_CODES.length && (() => {
                            const entries = RUN_SPLIT_CODES
                              .map((c) => ({ c, v: row.run_splits?.[c] }))
                              .filter((x): x is { c: string; v: number } => typeof x.v === "number");
                            if (entries.length !== RUN_SPLIT_CODES.length) return null;
                            const fastest = entries.reduce((a, b) => (b.v < a.v ? b : a));
                            return (
                              <p className="text-[11px] text-white/55">
                                最快：{RUN_SPLIT_LABELS[fastest.c]?.en ?? fastest.c}
                                （{formatRunTime(fastest.v)}）
                              </p>
                            );
                          })()}

                          {runError && <AdminError message={runError} />}

                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => void saveRun(row)}
                              disabled={runSaving}
                              className="btn-base btn-cobalt min-h-9 px-3 text-xs disabled:opacity-60"
                            >
                              {runSaving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                              儲存變更
                            </button>
                            <button
                              type="button"
                              onClick={() => setRunOpenId(null)}
                              disabled={runSaving}
                              className="btn-base btn-ghost min-h-9 px-3 text-xs disabled:opacity-60"
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* 完賽數據（ISSUE-86）：顯示「完賽數據 N / 6」，點開可補填／修正。
                        排名只有管理員能填（OCR 抽不到），時間構成可對照截圖的
                        RUNNING／FUNCTIONAL／ROXZONE 三列核實。 */}
                    <div className="mt-1 min-w-0">
                      <button
                        type="button"
                        onClick={() => (metricsEditing ? setMetricsOpenId(null) : openMetrics(row))}
                        aria-expanded={metricsEditing}
                        className="inline-flex min-h-11 items-center gap-1.5 text-xs font-semibold text-white/70 transition hover:text-white"
                      >
                        <ChevronDown
                          size={14}
                          aria-hidden
                          className={`transition-transform ${metricsEditing ? "rotate-180" : ""}`}
                        />
                        {metricCount > 0
                          ? `完賽數據 ${metricCount} / ${EXTRA_METRIC_KEYS.length}`
                          : "完賽數據未填"}
                      </button>

                      {metricsEditing && (
                        <div className="mt-2 space-y-2 border border-[var(--line-fine)] bg-black/20 p-2.5">
                          <div className="grid gap-2 xl:grid-cols-2">
                            {EXTRA_METRIC_KEYS.map((key) => {
                              const err = metricsDraftErrors[key];
                              const isRank = key === "ov_rank" || key === "ag_rank";
                              return (
                                <div key={key} className="flex min-w-0 flex-col gap-0.5">
                                  <div className="flex min-w-0 items-center gap-2">
                                    <label
                                      htmlFor={`admin-metric-${row.id}-${key}`}
                                      className="min-w-0 flex-1 break-words text-[12px] font-semibold leading-snug text-white/85"
                                    >
                                      {EXTRA_METRIC_LABELS[key]}
                                    </label>
                                    {isRank ? (
                                      <input
                                        id={`admin-metric-${row.id}-${key}`}
                                        type="text"
                                        inputMode="numeric"
                                        autoComplete="off"
                                        value={metricsDraft[key] ?? ""}
                                        onChange={(e) =>
                                          setMetricsDraft((prev) => ({
                                            ...prev,
                                            [key]: e.target.value,
                                          }))
                                        }
                                        onBlur={() => normalizeMetricsField(key)}
                                        placeholder={EXTRA_METRIC_PLACEHOLDERS[key]}
                                        maxLength={6}
                                        aria-invalid={err ? true : undefined}
                                        className={`field tnum h-9 w-[88px] flex-none px-2 text-center text-xs ${err ? "border-vital" : ""}`}
                                      />
                                    ) : (
                                      <TimeMaskInput
                                        id={`admin-metric-${row.id}-${key}`}
                                        value={metricsDraft[key] ?? ""}
                                        onChange={(v) =>
                                          setMetricsDraft((prev) => ({
                                            ...prev,
                                            [key]: v,
                                          }))
                                        }
                                        onBlur={() => normalizeMetricsField(key)}
                                        invalid={!!err}
                                        maxDigits={key === "avg_pace_seconds_per_km" ? 4 : 6}
                                        maxSeconds={key === "avg_pace_seconds_per_km" ? 3600 : DURATION_MAX_SECONDS}
                                        className={`field h-9 w-[88px] flex-none px-2 text-xs ${err ? "border-vital" : ""}`}
                                      />
                                    )}
                                  </div>
                                  {/* 逐欄錯誤：TimeMaskInput 在 invalid=true 時會收起自己的
                                      提示（避免與外層重複），所以外層必須真的把 err 印出來，
                                      否則整段「完賽數據」只標紅框、冇任何文字。 */}
                                  {err && (
                                    <p
                                      role="alert"
                                      className="break-words text-[10px] leading-snug text-red-300"
                                    >
                                      {err}
                                    </p>
                                  )}
                                  <p className="break-words text-[10px] leading-snug text-white/40">
                                    {EXTRA_METRIC_HINTS[key]}
                                  </p>
                                </div>
                              );
                            })}
                          </div>

                          {metricsError && <AdminError message={metricsError} />}

                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => void saveMetrics(row)}
                              disabled={metricsSaving}
                              className="btn-base btn-cobalt min-h-9 px-3 text-xs disabled:opacity-60"
                            >
                              {metricsSaving ? (
                                <Loader2 size={14} className="animate-spin" />
                              ) : (
                                <Save size={14} />
                              )}
                              儲存變更
                            </button>
                            <button
                              type="button"
                              onClick={() => setMetricsOpenId(null)}
                              disabled={metricsSaving}
                              className="btn-base btn-ghost min-h-9 px-3 text-xs disabled:opacity-60"
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 動作：核可／拒絕只對 pending；刪除對任何狀態都可（誤提交要清得掉） */}
                  <div className="flex flex-none flex-wrap items-center gap-2 md:flex-col md:items-stretch">
                    {row.status === "pending" && (
                      <>
                      <button
                        type="button"
                        onClick={() => void approve(row)}
                        disabled={busyId === row.id}
                        className="btn-base btn-cobalt min-h-11 flex-1 px-4 py-2 text-sm disabled:opacity-60"
                      >
                        {busyId === row.id ? (
                          <Loader2 size={15} className="animate-spin" />
                        ) : (
                          <Check size={15} />
                        )}
                        核可
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRejectTarget(row);
                          setRejectNote("");
                          setRejectError(null);
                        }}
                        disabled={busyId === row.id}
                        className="btn-base btn-ghost min-h-11 flex-1 px-4 py-2 text-sm disabled:opacity-60"
                      >
                        <X size={15} /> 拒絕
                      </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => openEdit(row)}
                      disabled={busyId === row.id}
                      className="btn-base btn-ghost min-h-11 flex-1 px-4 py-2 text-sm disabled:opacity-60"
                    >
                      <Pencil size={15} /> 編輯
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteTarget(row);
                        setDeleteError(null);
                      }}
                      disabled={busyId === row.id || deleteUnavailable}
                      className="btn-base btn-ghost min-h-11 flex-1 px-4 py-2 text-sm text-vital disabled:opacity-60"
                    >
                      <Trash2 size={15} /> 刪除
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* 批量審核 sticky 操作列（僅 canWrite、待審分頁且有可選列時渲染） */}
      {canWrite && !loading && !error && selectableRows.length > 0 && (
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
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={() => openBulkMode("approve")}
                disabled={selected.size === 0 || bulkPending}
                className="btn-base btn-cobalt min-h-11 w-full px-4 text-sm sm:w-auto"
              >
                <Check size={15} /> 批量核可（{selected.size}）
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

      {/* 編輯基本資料（任何狀態都可修正，包含已確認上榜的錯漏資料） */}
      {editTarget && editDraft && (
        <AdminModal
          title="編輯完賽榜資料"
          description="修改完賽成績的基本資料或審核狀態；儲存後前台完賽排行榜會即時同步。"
          onClose={() => {
            if (!editSaving) {
              setEditTarget(null);
              setEditDraft(null);
            }
          }}
          dismissible={!editSaving}
          width="max-w-2xl"
          footer={
            <>
              <button
                type="button"
                onClick={() => {
                  setEditTarget(null);
                  setEditDraft(null);
                }}
                disabled={editSaving}
                className="btn-base btn-ghost min-h-11 px-4 text-sm disabled:opacity-60"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void saveEdit()}
                disabled={editSaving}
                className="btn-base btn-vital min-h-11 px-4 text-sm disabled:opacity-60"
              >
                {editSaving ? (
                  <>
                    <Loader2 size={15} className="animate-spin" /> 儲存中…
                  </>
                ) : (
                  <>
                    <Save size={15} /> 儲存變更
                  </>
                )}
              </button>
            </>
          }
        >
          <div className="space-y-4">
            {editError && <AdminError message={editError} />}

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="審核狀態" htmlFor="edit-result-status">
                <select
                  id="edit-result-status"
                  className="field"
                  value={editDraft.status}
                  onChange={(e) =>
                    setEditDraft((prev) =>
                      prev ? { ...prev, status: e.target.value as StatusFilter } : prev
                    )
                  }
                >
                  <option value="approved">已確認（顯示於完賽榜）</option>
                  <option value="pending">待審核（暫離公開榜）</option>
                  <option value="rejected">已拒絕（不列公開榜）</option>
                </select>
              </Field>

              <Field label="比賽類別" htmlFor="edit-result-division">
                <select
                  id="edit-result-division"
                  className="field"
                  value={editDraft.division_code}
                  onChange={(e) => {
                    const nextCode = e.target.value;
                    const div = divisions.find((d) => d.code === nextCode);
                    const nextSize = div?.team_size ?? 1;
                    setEditDraft((prev) => {
                      if (!prev) return prev;
                      const need = Math.max(0, nextSize - 1);
                      const nextMates = Array.from(
                        { length: need },
                        (_, idx) => prev.teammates[idx] ?? ""
                      );
                      return {
                        ...prev,
                        division_code: nextCode,
                        team_name: nextSize === 1 ? "" : prev.team_name,
                        teammates: nextMates,
                      };
                    });
                  }}
                >
                  {(divisions.length > 0
                    ? divisions
                    : [
                        {
                          code: editTarget.division_code,
                          label: editTarget.division_label,
                          team_size: editTeamSize,
                        },
                      ]
                  ).map((d) => (
                    <option key={d.code} value={d.code}>
                      {d.label}
                      {divisionEn(d.code, d.label) ? ` (${divisionEn(d.code, d.label)})` : ""}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            {editDraft.status === "rejected" && (
              <Field label="拒絕原因（改為已拒絕時必填）" htmlFor="edit-result-admin-note">
                <textarea
                  id="edit-result-admin-note"
                  rows={2}
                  maxLength={500}
                  className="field w-full resize-y"
                  value={editDraft.admin_note}
                  onChange={(e) =>
                    setEditDraft((prev) => (prev ? { ...prev, admin_note: e.target.value } : prev))
                  }
                />
              </Field>
            )}

            <div className="grid gap-4 sm:grid-cols-3">
              <Field
                label="完賽時間（分:秒 或 時:分:秒）"
                htmlFor="edit-result-finish"
                hint="只填數字，冒號自動加入；例：75:30 或 1:15:30（同一個時間）；上限 24 小時"
              >
                <TimeMaskInput
                  id="edit-result-finish"
                  value={editDraft.finish_time}
                  onChange={(v) =>
                    setEditDraft((prev) => (prev ? { ...prev, finish_time: v } : prev))
                  }
                  maxDigits={6}
                  allowHours
                  maxSeconds={FINISH_MAX_SECONDS}
                  showConversion
                  className="field w-full"
                />
              </Field>

              <Field label="賽事名稱" htmlFor="edit-result-race">
                <input
                  id="edit-result-race"
                  className="field"
                  value={editDraft.race_name}
                  onChange={(e) =>
                    setEditDraft((prev) => (prev ? { ...prev, race_name: e.target.value } : prev))
                  }
                  maxLength={80}
                />
              </Field>

              <Field label="比賽日期" htmlFor="edit-result-date">
                <input
                  id="edit-result-date"
                  type="date"
                  className="field"
                  value={editDraft.race_date}
                  onChange={(e) =>
                    setEditDraft((prev) => (prev ? { ...prev, race_date: e.target.value } : prev))
                  }
                />
              </Field>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="運動員姓名" htmlFor="edit-result-athlete">
                <input
                  id="edit-result-athlete"
                  className="field"
                  value={editDraft.athlete_name}
                  onChange={(e) =>
                    setEditDraft((prev) =>
                      prev ? { ...prev, athlete_name: e.target.value } : prev
                    )
                  }
                  maxLength={40}
                />
              </Field>

              <Field
                label="年齡組別（選填）"
                htmlFor="edit-result-age"
                hint="例：35-39、U40 或 40+"
              >
                <input
                  id="edit-result-age"
                  className="field"
                  value={editDraft.age_group}
                  onChange={(e) =>
                    setEditDraft((prev) => (prev ? { ...prev, age_group: e.target.value } : prev))
                  }
                  onBlur={() => {
                    const formatted = formatAgeGroupInput(editDraft.age_group);
                    if (formatted !== editDraft.age_group) {
                      setEditDraft((prev) =>
                        prev ? { ...prev, age_group: formatted } : prev
                      );
                    }
                  }}
                  placeholder="例：35-39、U40、40+"
                />
              </Field>
            </div>

            {editTeamSize > 1 && (
              <div className="space-y-3 border-t border-white/10 pt-3">
                <Field label="隊伍名稱（選填）" htmlFor="edit-result-team-name">
                  <input
                    id="edit-result-team-name"
                    className="field"
                    value={editDraft.team_name}
                    onChange={(e) =>
                      setEditDraft((prev) =>
                        prev ? { ...prev, team_name: e.target.value } : prev
                      )
                    }
                    maxLength={40}
                  />
                </Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  {Array.from({ length: editTeamSize - 1 }).map((_, idx) => (
                    <Field
                      key={idx}
                      label={`隊友 ${idx + 1} 姓名 *`}
                      htmlFor={`edit-result-mate-${idx}`}
                    >
                      <input
                        id={`edit-result-mate-${idx}`}
                        className="field"
                        value={editDraft.teammates[idx] ?? ""}
                        onChange={(e) => {
                          const val = e.target.value;
                          setEditDraft((prev) => {
                            if (!prev) return prev;
                            const next = Array.from(
                              { length: editTeamSize - 1 },
                              (__, i) => (i === idx ? val : prev.teammates[i] ?? "")
                            );
                            return { ...prev, teammates: next };
                          });
                        }}
                        maxLength={40}
                      />
                    </Field>
                  ))}
                </div>
              </div>
            )}

            <Field label="備註（選填）" htmlFor="edit-result-note">
              <textarea
                id="edit-result-note"
                rows={2}
                maxLength={300}
                className="field w-full resize-y"
                value={editDraft.note}
                onChange={(e) =>
                  setEditDraft((prev) => (prev ? { ...prev, note: e.target.value } : prev))
                }
              />
            </Field>
          </div>
        </AdminModal>
      )}

      {/* 大圖：共用 ImageLightbox（序列＝各列主圖＋有 split 圖時緊接其後；←／→ 循環） */}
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

      {/* 批量核可：二次確認＋摘要（賽事／類別分佈／相近／測試帳號／無積分＋60 秒更新提醒） */}
      {canWrite && bulkMode?.kind === "approve" && (
        <ConfirmDialog
          title={`核可 ${selected.size} 筆完賽成績？`}
          description={
            <div className="space-y-2">
              <p>
                將核可 <strong>{selected.size}</strong>{" "}
                筆完賽成績，核可後即時上榜（公開完賽排行榜 60 秒內更新）。
              </p>
              <p>賽事：{raceText}</p>
              <p>類別分佈：{divisionText}</p>
              {nearCount > 0 && (
                <p>
                  當中有 {nearCount}{" "}
                  筆與上一列完賽時間相近（同類別同日 ±5 秒），請確認不是重複提交。
                </p>
              )}
              {testCount > 0 && (
                <p>當中有 {testCount} 筆為測試帳號（核可後不列公開榜）。</p>
              )}
              <p className="text-xs text-white/55">
                完賽成績核可不發放積分；操作送出後不可在頁面一鍵復原。若別的管理員已先審過，該筆會標示「已處理，略過」。
              </p>
            </div>
          }
          confirmLabel={`核可 ${selected.size} 筆`}
          tone="danger"
          pending={bulkPending}
          error={bulkError}
          onCancel={closeBulkModal}
          onConfirm={() => void submitBulk("approve")}
        />
      )}

      {/* 批量拒絕：同一個原因寫入這 N 筆（會員可見，必填 2–500 字） */}
      {canWrite && bulkMode?.kind === "reject" && (
        <AdminModal
          title={`拒絕這 ${selected.size} 筆完賽成績`}
          description={`同一個原因會寫入這 ${selected.size} 筆的拒絕原因，會員都會看到。`}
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
                onClick={() => void submitBulk("reject")}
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
            <label className="label" htmlFor="bulk-result-reject-note">
              拒絕原因（會員可見，必填 2–500 字）
            </label>
            <textarea
              id="bulk-result-reject-note"
              className="field min-h-24"
              maxLength={BULK_NOTE_MAX}
              rows={3}
              value={bulkNote}
              onChange={(e) => {
                setBulkNote(e.target.value);
                if (
                  Array.from(e.target.value.trim()).length >= BULK_NOTE_MIN
                ) {
                  setBulkNoteError(null);
                }
              }}
              placeholder="例：截圖看不到完賽時間，請補一張含時間的畫面。"
            />
            <p className="text-xs text-white/50">
              {Array.from(bulkNote.trim()).length} / 500
            </p>
          </div>
        </AdminModal>
      )}

      {/* 批量逐筆結果（全部成功／部分完成／沒有項目被更新） */}
      {bulkOutcome && (
        <ResultsBulkOutcomeModal
          outcome={bulkOutcome}
          onClose={() => setBulkOutcome(null)}
        />
      )}

      {/* 拒絕原因（§5-11 凍結文案欄位名） */}
      {/* 刪除確認（凍結文案；未按「確認刪除」前不會發出任何請求） */}
      {deleteTarget && (
        <AdminModal
          title="刪除此筆成績？"
          description="刪除後無法復原；截圖若沒有其他紀錄引用，會一併移除。"
          onClose={() => {
            if (!deletePending) setDeleteTarget(null);
          }}
          dismissible={!deletePending}
          footer={
            <>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={deletePending}
                className="btn-base btn-ghost min-h-11 px-4 text-sm disabled:opacity-60"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void confirmDelete()}
                disabled={deletePending || deleteUnavailable}
                className="btn-base btn-vital min-h-11 px-4 text-sm disabled:opacity-60"
              >
                {deletePending ? <Loader2 size={15} className="animate-spin" /> : "確認刪除"}
              </button>
            </>
          }
        >
          {deleteError ? <AdminError message={deleteError} /> : <span />}
        </AdminModal>
      )}

      {rejectTarget && (
        <AdminModal
          title="拒絕這筆完賽成績"
          description="原因會顯示給會員，請寫清楚問題所在（例如截圖看不到完賽時間）。"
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
            <label className="label" htmlFor="result-reject-note">
              拒絕原因（必填）
            </label>
            <textarea
              id="result-reject-note"
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
              rows={3}
              maxLength={200}
              placeholder="例：截圖看不到完賽時間，請補一張含時間的畫面。"
              className="field w-full resize-y"
            />
          </div>
        </AdminModal>
      )}
    </div>
  );
}

/** 批量審核逐筆結果彈窗：全部成功／部分完成／沒有項目被更新三分支（成績版） */
function ResultsBulkOutcomeModal({
  outcome,
  onClose,
}: {
  outcome: {
    action: "approve" | "reject";
    results: BulkItemResult[];
    summary: ResultsBulkSummary;
    labels: Record<string, string>;
  };
  onClose: () => void;
}) {
  const { action, results, summary, labels } = outcome;
  const { total, succeeded, already_reviewed, failed } = summary;
  const allOk = succeeded === total;
  const partial = succeeded > 0 && succeeded < total;
  const title = allOk
    ? action === "approve"
      ? "批量核可完成"
      : "批量拒絕完成"
    : partial
      ? "批量審核結果：部分完成"
      : "批量審核結果：沒有項目被更新";
  const failedItems = results.filter((r) => !r.ok);
  const summaryText = `共 ${total} 筆：成功 ${succeeded} 筆、已處理略過 ${already_reviewed} 筆、失敗 ${failed} 筆。`;
  const statusLabel = (s: string) =>
    s === "approved" ? "已確認" : s === "rejected" ? "已拒絕" : "待審核";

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
            message={`已${action === "approve" ? "核可" : "拒絕"}共 ${total} 筆。`}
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
                {r.status ? `（目前狀態：${statusLabel(r.status)}）` : ""}
              </li>
            ))}
          </ul>
        )}
      </div>
    </AdminModal>
  );
}
