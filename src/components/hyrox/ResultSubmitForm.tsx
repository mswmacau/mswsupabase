"use client";

/**
 * src/components/hyrox/ResultSubmitForm.tsx — HYROX 完賽成績提交（F-02）
 *
 * 骨架：逐段複製 src/app/run/RunUploadForm.tsx 的兩段 Stage
 * （idle → upload → submit）：選圖後 canvas 壓縮直傳 run-screenshots，
 * 只把 image_path 以 JSON POST /api/hyrox/results（契約 §1.5-①）。
 *
 * 上傳 kind 用既有的 "payment"：src/lib/upload.ts 的 payment 分支
 * ＝私有桶 run-screenshots ＋ `{uid}/` 路徑前綴，與方案 P-5「重用
 * run-screenshots、目錄＝auth.uid()」完全同一套；upload.ts 在
 * src/lib/（後端檔案範圍），不為此加新 kind。
 *
 * 欄位與錯誤文案全部來自方案 §5 凍結清單（逐字，不得改寫）。
 * 欄位級錯誤一次收集 → 顯示在對應欄位下 → 自動滾到第一個錯誤；
 * API 端的欄位級錯誤（錯誤信封 fields）也走同一套顯示與滾動。
 *
 * Hydration：比賽日期的 max 屬性在 useEffect 補（server / client
 * 首次 render 都不含 max，不會 mismatch）。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ImagePlus,
  Loader2,
  UploadCloud,
  X,
} from "lucide-react";
import { RULES } from "@/lib/config";
import { todayISO } from "@/lib/utils";
import { UPLOAD_LIMIT_HINT, uploadImageFile } from "@/lib/upload";
import { ImgError } from "@/lib/image-compress";
import { divisionEn } from "@/lib/hyrox-division-en";
import { formatAgeGroupInput, normalizeAgeGroup } from "@/lib/hyrox-age-group";
import { createClient } from "@/lib/supabase/client";
import type { OcrOutcome } from "@/lib/hyrox/ocr";
import { FetchError, postJson, requestJson } from "@/lib/fetch-json";
import {
  RUN_SPLIT_CODES,
  RUN_SPLIT_LABELS,
  RUN_MIN_SECONDS,
  RUN_MAX_SECONDS,
  normalizeAvgRun,
  normalizeRunSplits,
  formatRunTime,
} from "@/lib/hyrox-runs";
import {
  HYROX_STATIONS,
  STATION_MAX_SECONDS,
  STATION_MIN_SECONDS,
  formatStationTime,
  normalizeStationSplits,
  parseStationTime,
} from "@/lib/hyrox-stations";
import { EXTRA_METRIC_KEYS, EXTRA_METRIC_LABELS, type ExtraMetricKey } from "@/lib/hyrox-extra-metrics";
import {
  EXTRA_METRIC_HINTS,
  EXTRA_METRIC_PLACEHOLDERS,
  formatDurationInput,
  parseDurationInput,
  parseExtraMetricsDraft,
  parsePaceInput,
  formatPaceInput,
  parseRankInput,
} from "@/lib/hyrox-extra-metrics-input";
import { TimeMaskInput } from "@/components/hyrox/TimeMaskInput";
import {
  DURATION_MAX_SECONDS,
  formatDurationInputValue,
  isIncompleteMaskedValue,
  parseTimeMask,
  timeMaskToClock,
} from "@/lib/time-input-mask";

/**
 * 類別選項的最小形狀。本檔自帶（不 import @/lib/types）：
 * 白客 B-03 的 HyroxDivision 是這個形狀的超集，結構相容可直接傳入，
 * 元件本身對後端 commit 順序零依賴。
 */
export interface ResultDivisionOption {
  code: string;
  label: string;
  /** 每隊人數：1 單人 / 2 雙人 / 4 四人 */
  team_size: number;
}

/**
 * 賽事下拉的選項（GET /api/hyrox/races 的 races[]）。
 * 本檔自帶最小形狀，與 API 契約一字對應；後端日後加欄位不影響這裡。
 */
interface RaceOption {
  id: string;
  name: string;
  city?: string | null;
  held_on?: string | null;
  held_until?: string | null;
  season?: string | null;
}

/** 上傳階段（同 RunUploadForm：讓進度有層次，不是只有轉圈） */
type Stage = "idle" | "upload" | "submit";

const STAGE_TEXT: Record<Exclude<Stage, "idle">, { step: string; title: string }> = {
  upload: { step: "Step 01 / 02", title: "壓縮並上傳截圖" },
  submit: { step: "Step 02 / 02", title: "送出成績至後台" },
};

/** 欄位級錯誤的鍵（也決定「滾到第一個錯誤」的順序，與頁面欄位順序一致） */
type FieldKey =
  | "division_code"
  | "athlete_name"
  | "finish_time"
  | "race_name"
  | "race_date"
  | "age_group"
  | "station_splits"
  | "run_splits"
  | "extra_metrics"
  | "team_name"
  | "teammates"
  | "image_path";

const FIELD_ORDER: FieldKey[] = [
  "division_code",
  "athlete_name",
  "finish_time",
  "race_name",
  "race_date",
  "age_group",
  "station_splits",
  "run_splits",
  "extra_metrics",
  "team_name",
  "teammates",
  "image_path",
];

/**
 * 刪掉「本次剛上傳、但沒入庫」的截圖（2026-12-01）。
 *
 * 成因：流程是「先直傳 Storage → 再 POST」。POST 被擋（最常見是 409 重複提交）
 * 時這張圖就永遠留在桶裡，成為抓不到引用的孤兒檔。
 *
 * 安全邊界（刻意寫死，不要放寬）：
 *   · 只刪呼叫端傳進來的那一個 key（`${uid}/${ts}-${rand}.ext`），
 *   · 不 list、不按目錄批量刪、不碰使用者之前上傳的檔；
 *   · 刪除失敗只 console.warn，不影響原本要顯示的錯誤訊息。
 * RLS 已限「第一層資料夾 = auth.uid()」，所以就算 path 被篡改也刪不到別人的。
 */
async function discardUploadedShot(path: string): Promise<void> {
  try {
    const supabase = createClient();
    if (!supabase) return;
    const { error } = await supabase.storage
      .from("run-screenshots")
      .remove([path]);
    if (error) {
      console.warn("[hyrox/results] 未入庫截圖刪除失敗：", error.message);
    }
  } catch (e) {
    console.warn("[hyrox/results] 未入庫截圖刪除例外：", e);
  }
}

/** 完賽時間邊界（與 API／DB check 同口徑：60–86399 秒） */
const MIN_SECONDS = 60;
const MAX_SECONDS = 86399;

/** 區塊豎線：3px cobalt 靠左（本元件六個區塊共用） */
const BLOCK_CLASS = "border-l-[3px] border-cobalt pl-3 md:pl-4";

/**
 * 欄位標籤樣式：只在「本元件」的 label 上套用，
 * 刻意不改 globals.css 的 .label 全域樣式（避免波及其他表單）。
 */
const LABEL_CLASS =
  "label flex items-center gap-2 text-xs uppercase tracking-[0.2em] text-white/50";

/** 步驟編號方塊（01–05）：純裝飾，序號不重複進讀屏輸出 */
function StepNo({ n }: { n: string }) {
  return (
    <span
      aria-hidden
      className="inline-flex h-6 w-6 flex-none items-center justify-center rounded-[4px] bg-cobalt text-[11px] font-black tracking-normal text-white"
    >
      {n}
    </span>
  );
}

export function ResultSubmitForm({
  divisions,
}: {
  divisions: ResultDivisionOption[];
}) {
  const router = useRouter();

  const [division, setDivision] = useState<ResultDivisionOption | null>(null);
  /** 完賽時間：固定分:秒（使用者只打數字，冒號自動插入；送出時轉 HH:MM:SS） */
  const [finishInput, setFinishInput] = useState("");
  const [raceName, setRaceName] = useState("");
  const [raceDate, setRaceDate] = useState("");
  /** 年齡組別（選填）：OCR 也會預填；格式 NN-NN，驗證走白客的 normalizeAgeGroup */
  const [ageGroup, setAgeGroup] = useState("");
  /**
   * 賽事下拉（需求 2）。
   *  · `races === null` → 載入中（下拉 disabled）
   *  · `races !== null` → 有資料，顯示下拉
   *  · `racesUnavailable` → 降級：退回原本的自由文字輸入（保留已輸入內容）
   */
  const [races, setRaces] = useState<RaceOption[] | null>(null);
  const [racesUnavailable, setRacesUnavailable] = useState(false);
  const [raceId, setRaceId] = useState("");
  const [teamName, setTeamName] = useState("");
  /**
   * 運動員姓名（ISSUE-85）：長度跟隨所選類別的 team_size。
   * 單人 = [運動員姓名]；雙人 = [1, 2]；接力 = [1..4]。切換類別時重設。
   */
  const [athleteNames, setAthleteNames] = useState<string[]>([""]);

  /* 8 站分段（選填）：輸入框固定分:秒，只存顯示字串（例：4:21），送出前才解析成秒數；
     摺疊預設收起（工單 §四-1），不展開完全不影響提交 */
  const [stationOpen, setStationOpen] = useState(false);
  const [stationInput, setStationInput] = useState<Record<string, string>>({});

  /* 05 跑步分段（選填，2026-12-01）：Avg Run + Run 1–8，摺疊預設收起 */
  const [runOpen, setRunOpen] = useState(false);
  const [runInput, setRunInput] = useState<Record<string, string>>({});
  const [avgRunInput, setAvgRunInput] = useState("");
  /** 後端回報「因 DB 沒有欄位而被剝掉」時顯示（文案待批准，見檔尾常數） */
  const [droppedRuns, setDroppedRuns] = useState(false);

  /* 完賽數據（選填，ISSUE-86）：排名／時間構成／配速。
     時間欄固定分:秒（只填數字，冒號自動加入），送出前才解析成秒數；
     摺疊預設收起，不展開完全不影響提交。 */
  const [metricsOpen, setMetricsOpen] = useState(false);
  const [metricInput, setMetricInput] = useState<Record<string, string>>({});
  /** 後端回報 extra_metrics 被剝掉（migration 未貼）時提示 */
  const [droppedMetrics, setDroppedMetrics] = useState(false);

  const [pending, setPending] = useState(false);
  const [stage, setStage] = useState<Stage>("idle");
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [success, setSuccess] = useState<string | null>(null);

  /**
   * OCR 自動辨識（2026-12-01／2026-12-03 P3-5 雙面板獨立狀態）：
   * proof（完賽證明）與 split（項目時間）各自保留辨識結果與階段，互不覆蓋。
   * tesseract.js 只在按下按鈕時才 dynamic import，first-load 不含它。
   */
  type OcrPhase = "idle" | "running" | "done" | "confirm" | "fail";
  const [ocrPhaseByScope, setOcrPhaseByScope] = useState<{
    proof: OcrPhase;
    split: OcrPhase;
  }>({ proof: "idle", split: "idle" });
  const [ocrByScope, setOcrByScope] = useState<{
    proof: OcrOutcome | null;
    split: OcrOutcome | null;
  }>({ proof: null, split: null });
  const ocrRunning =
    ocrPhaseByScope.proof === "running" || ocrPhaseByScope.split === "running";
  /**
   * 面板操作回饋（2026-12-03 站主回報「三顆按鈕點了沒反應」）：
   * 按鈕本身一直有 firing（實測 pointerdown/click 都落在 button 上），
   * 但套用後只有上方欄位變、面板本身零變化；值已經填過時更是完全看不出動靜，
   * 於是「按了有效」與「按了壞掉」在畫面上長得一模一樣。
   * 這裡補一行 role="status" 的文字＋短暫高亮，讓每一次點擊都有可觀察結果。
   */
  const [ocrNote, setOcrNote] = useState<{
    scope: "proof" | "split";
    kind: "ok" | "empty" | "warn";
    text: string;
  } | null>(null);
  /** 每次點擊 +1，用 key 讓同一句提示也會重新掛載（連按看得出變化） */
  const [ocrNoteSeq, setOcrNoteSeq] = useState(0);
  /** 提示條短暫亮一下：連按同一顆、文字一樣時也有肉眼可見的反應 */
  const [ocrNotePulse, setOcrNotePulse] = useState(false);
  const ocrNoteTimer = useRef<number | null>(null);
  const flashNote = () => {
    setOcrNoteSeq((n) => n + 1);
    setOcrNotePulse(true);
    if (ocrNoteTimer.current !== null) window.clearTimeout(ocrNoteTimer.current);
    ocrNoteTimer.current = window.setTimeout(() => setOcrNotePulse(false), 900);
  };

  const [ocrUseFinish, setOcrUseFinish] = useState(true);
  const [ocrUseStations, setOcrUseStations] = useState(true);
  const [ocrUseRuns, setOcrUseRuns] = useState(true);
  /** 頁首四欄的採用開關（站主 2026-12-02 批准的四列預填） */
  /** OCR 地點模糊比對到的賽事（ISSUE-80）；null = 沒對到，走手動值 */
  const [raceMatch, setRaceMatch] = useState<{ id: string; name: string } | null>(null);
  const [ocrUseHeader, setOcrUseHeader] = useState({
    place: true,
    division: true,
    age: true,
    date: true,
  });

  const [preview, setPreview] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  /* 第二張圖：項目時間截圖（選填，2026-12-01 A2）——與完賽證明同一個上傳器 */
  const [splitFile, setSplitFile] = useState<File | null>(null);
  const [splitPreview, setSplitPreview] = useState<string | null>(null);
  const [splitFileName, setSplitFileName] = useState("");
  const splitRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const dateInputRef = useRef<HTMLInputElement>(null);

  // 比賽日期上限（不可晚於今天）在 effect 補 DOM 屬性：server / client
  // 首次 render 都不含 max → 無 hydration mismatch；驗證時在事件處理器
  // 另以 todayISO() 即時計（同 API 口徑，澳門時區）。
  useEffect(() => {
    dateInputRef.current?.setAttribute("max", todayISO());
  }, []);

  /**
   * 取賽事清單（只取一次）。
   *
   * 降級條件（工單 5）：404／500／非 JSON／回空陣列 → 一律退回自由文字輸入。
   * 理由：賽事名單是後加的 migration，站主未貼之前這支 API 不存在；
   * 若讓表單卡在「空下拉」，等於整個完賽提交不能用。
   * 錯誤一律不顯示（不新增文案），使用者只會見到原本的文字輸入框。
   */
  useEffect(() => {
    let alive = true;
    requestJson<{ races?: RaceOption[] }>("/api/hyrox/races", { method: "GET" })
      .then((data) => {
        if (!alive) return;
        const list = Array.isArray(data.races) ? data.races : [];
        if (list.length === 0) {
          // 空清單＝後台還沒建任何賽事 → 自由文字仍可交，不擋人
          setRacesUnavailable(true);
          setRaces(null);
          return;
        }
        setRaces(list);
      })
      .catch(() => {
        if (!alive) return;
        setRacesUnavailable(true);
        setRaces(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  const teamSize = division?.team_size ?? 1;
  const isTeam = teamSize > 1;

  /**
   * 8 站輸入的即時解析（給摺疊列的「已填 N / 8」與送出用）。
   * 只把「落在 30–2400 秒」的值算成已填——打了 4 位數字卻超界的，
   * 不該在標題上假裝已填好。
   */
  const stationState = useMemo(() => {
    const secs: Record<string, number> = {};
    let invalid = false;
    for (const s of HYROX_STATIONS) {
      const raw = (stationInput[s.code] ?? "").trim();
      // 純數字＝退格殘留（遮罩一定插冒號），唔可以當秒數
      if (isIncompleteMaskedValue(raw)) {
        invalid = true;
        continue;
      }
      const parsed = parseStationTime(raw);
      if (parsed.state === "ok") {
        if (parsed.seconds >= STATION_MIN_SECONDS && parsed.seconds <= STATION_MAX_SECONDS) {
          secs[s.code] = parsed.seconds;
        } else {
          invalid = true;
        }
      } else if (parsed.state === "invalid") {
        invalid = true;
      }
    }
    return { secs, invalid, count: Object.keys(secs).length };
  }, [stationInput]);

  /** 目前完賽時間（秒）；格式未填好時回 NaN，交由各驗證器報錯 */
  function finishSecondsValue(): number {
    const parsed = parseTimeMask(finishInput);
    return parsed.state === "ok" ? parsed.seconds : Number.NaN;
  }

  /** 送出用的 8 站物件：全空 → null（DB 存 NULL，不存 {}） */
  function stationSplitsValue(): Record<string, number> | null {
    const normalized = normalizeStationSplits(stationState.secs, finishSecondsValue());
    return normalized.ok ? normalized.value : null;
  }

  /** 8 段跑步的即時解析（給摺疊列「已填 N/8」與最快段用） */
  const runState = useMemo(() => {
    const secs: Record<string, number> = {};
    let invalid = false;
    for (const code of RUN_SPLIT_CODES) {
      const raw = (runInput[code] ?? "").trim();
      if (isIncompleteMaskedValue(raw)) {
        invalid = true;
        continue;
      }
      const parsed = parseStationTime(raw);
      if (parsed.state === "ok") {
        if (parsed.seconds >= RUN_MIN_SECONDS && parsed.seconds <= RUN_MAX_SECONDS) {
          secs[code] = parsed.seconds;
        } else {
          invalid = true;
        }
      } else if (parsed.state === "invalid") {
        invalid = true;
      }
    }
    const count = Object.keys(secs).length;
    // 最快段只在 8/8 齊全時才有意義（只填 3 段說「最快」會誤導）
    let fastest: { code: string; seconds: number } | null = null;
    if (count === RUN_SPLIT_CODES.length) {
      for (const [code, seconds] of Object.entries(secs)) {
        if (!fastest || seconds < fastest.seconds) fastest = { code, seconds };
      }
    }
    return { secs, invalid, count, fastest };
  }, [runInput]);

  /** 失焦正規化：`261` → `4:21`（工單 §四-1）；不合法就原樣留著，提交時報錯 */
  function normalizeStationField(code: string) {
    const raw = stationInput[code] ?? "";
    // 退格殘留（冇冒號的 `42`）唔可以當 42 秒改寫，留原樣等報錯
    if (isIncompleteMaskedValue(raw)) return;
    const parsed = parseStationTime(raw);
    if (parsed.state !== "ok") return;
    if (parsed.seconds < STATION_MIN_SECONDS || parsed.seconds > STATION_MAX_SECONDS) return;
    setStationInput((prev) => ({ ...prev, [code]: formatStationTime(parsed.seconds) }));
  }

  /** 跑步分段輸入的失焦正規化（`255` → `4:15`） */
  function normalizeRunField(code: string) {
    const raw = runInput[code] ?? "";
    if (isIncompleteMaskedValue(raw)) return;
    const parsed = parseStationTime(raw);
    if (parsed.state !== "ok") return;
    if (parsed.seconds < RUN_MIN_SECONDS || parsed.seconds > RUN_MAX_SECONDS) return;
    setRunInput((prev) => ({ ...prev, [code]: formatStationTime(parsed.seconds) }));
  }

  /**
   * 完賽數據的即時解析（ISSUE-86）：摺疊標題的「已填 N / 6」、
   * 逐欄錯誤、以及送出值全部來自這一個結果，口徑與後端 normalizeExtraMetrics 相同。
   */
  const metricState = useMemo(() => parseExtraMetricsDraft(metricInput), [metricInput]);

  /** 完賽數據輸入的失焦正規化：`3123` → `52:03`、`4500` → `1:15:00`、配速 `291` → `4:51` */
  function normalizeMetricField(key: ExtraMetricKey) {
    const raw = metricInput[key] ?? "";
    if (key === "ov_rank" || key === "ag_rank") {
      const parsed = parseRankInput(raw);
      if (parsed.state === "ok") setMetricInput((prev) => ({ ...prev, [key]: String(parsed.seconds) }));
      return;
    }
    // 退格殘留（冇冒號）唔可以當秒數改寫
    if (isIncompleteMaskedValue(raw)) return;
    const parsed = key === "avg_pace_seconds_per_km" ? parsePaceInput(raw) : parseDurationInput(raw);
    if (parsed.state !== "ok") return;
    // 超界的值不美化（留原樣，讓錯誤訊息指出問題）
    if (metricState.errors[key]) return;
    setMetricInput((prev) => ({
      ...prev,
      [key]:
        key === "avg_pace_seconds_per_km"
          ? formatPaceInput(parsed.seconds)
          : formatDurationInput(parsed.seconds),
    }));
  }

  // 釋放 preview 與 splitPreview 的 object URL（P3-2 避免記憶體洩漏）
  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [preview]);

  useEffect(() => {
    return () => {
      if (splitPreview) URL.revokeObjectURL(splitPreview);
    };
  }, [splitPreview]);

  // 清理 OCR 提示脈衝計時器（QA21-3：避免卸載後觸發 setState）
  useEffect(() => {
    return () => {
      if (ocrNoteTimer.current !== null) window.clearTimeout(ocrNoteTimer.current);
    };
  }, []);

  // 超過 3 秒改給文字說明（同 RunUploadForm）
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(t);
  }, [pending]);

  /** 每個欄位容器的錨點 id（滾到第一個錯誤用；不用 useRef map，
      事件處理器直接以 id 取元素，避開 render 期間讀 ref） */
  const anchorId = (key: FieldKey) => `result-field-${key}`;

  /** 選類別：隊伍欄位依 team_size 重建；單人把殘留值清掉 */
  function pickDivision(d: ResultDivisionOption) {
    setDivision(d);
    // 運動員姓名一律依新類別重建（題目要求：切換類別時清空不適用的欄位）
    setAthleteNames(Array.from({ length: d.team_size }, () => ""));
    if (d.team_size === 1) setTeamName("");
    setFieldErrors((prev) => ({ ...prev, division_code: undefined }));
  }

  /**
   * 選賽事：同步 race_name（送出仍會帶，舊後端照樣收得到）＋自動帶出比賽日期。
   * 日期仍然可以改（同一賽事可能分兩天舉行）。
   */
  function pickRace(id: string) {
    setRaceId(id);
    const picked = races?.find((r) => r.id === id) ?? null;
    // 「其他（自行輸入）」→ 清空交給使用者打；此時 race_id 不送
    setRaceName(picked ? picked.name : "");
    /*
     * ISSUE-82：只有日期還空著才自動填。使用者已手填的日期不能被選賽事覆寫
     * （同一賽事可能分兩天，手填值才是真的）。
     */
    if (picked?.held_on && raceDate.trim() === "") setRaceDate(picked.held_on);
    setFieldErrors((prev) => ({ ...prev, race_name: undefined }));
  }

  /** 把錯誤顯示到對應欄位，並滾到第一個錯誤（§1.6：錯誤自動滾到第一個） */
  function showFieldErrors(next: Partial<Record<FieldKey, string>>) {
    setFieldErrors(next);
    // 8 站分段／跑步分段／完賽數據預設收起：有錯就自動展開（P3-2 補 run_splits）
    if (next.station_splits) setStationOpen(true);
    if (next.run_splits) setRunOpen(true);
    if (next.extra_metrics) setMetricsOpen(true);
    const first = FIELD_ORDER.find((k) => typeof next[k] === "string");
    if (!first) return;
    const el = document.getElementById(anchorId(first));
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
    // 焦點移到欄位內第一個可 focus 元素，鍵盤／讀屏使用者不用再找
    el?.querySelector<HTMLElement>("input,select,button")?.focus({ preventScroll: true });
  }

  /** 前端先驗一次（凍結文案 §5-6）；API 端照樣再驗（契約行為不變） */
  function validate(): Partial<Record<FieldKey, string>> {
    const errs: Partial<Record<FieldKey, string>> = {};
    if (!division) errs.division_code = "請選擇比賽類別。";

    /*
     * 完賽總時間是**必填**：留空（parseTimeMask → empty）要報「請填寫」，
     * 但「有填且格式錯」只回該格式的錯誤，兩者不可混為一談。
     * 其他時間欄（8 站／跑步／完賽數據）全部選填，留空一律當沒填、不報錯。
     */
    const finishParsed = parseTimeMask(finishInput);
    const seconds = finishParsed.state === "ok" ? finishParsed.seconds : Number.NaN;
    const timeOk =
      finishParsed.state === "ok" && seconds >= MIN_SECONDS && seconds <= MAX_SECONDS;
    if (finishParsed.state === "empty") {
      errs.finish_time = "請填寫完賽時間（分:秒 或 時:分:秒，例：75:30／1:15:30）。";
    } else if (finishParsed.state === "invalid") {
      errs.finish_time = finishParsed.error;
    } else if (!timeOk) {
      errs.finish_time = "請填寫有效的完賽時間（最少 1:00，上限 24 小時）。";
    }

    const rn = raceName.trim();
    if (rn.length < 1 || rn.length > 80) errs.race_name = "請填寫賽事名稱。";

    if (!/^\d{4}-\d{2}-\d{2}$/.test(raceDate) || raceDate > todayISO()) {
      errs.race_date = "請填寫有效的比賽日期。";
    }

    // 8 站分段（選填）：沒填就不驗；有填就要合法，且合計 < 完賽時間
    if (stationState.invalid) {
      errs.station_splits = `站點時間必須是 ${STATION_MIN_SECONDS}–${STATION_MAX_SECONDS} 秒（分:秒，例：4:21）。`;
    } else if (stationState.count > 0) {
      const normalized = normalizeStationSplits(stationState.secs, timeOk ? seconds : null);
      if (!normalized.ok) errs.station_splits = normalized.error;
    }

    // 05 跑步分段（選填，P3-2 補驗 runState.invalid 避免畸形輸入被靜默丟棄）
    if (runState.invalid) {
      errs.run_splits = "跑步分段時間格式錯誤：請按 分:秒 填寫（例：4:15），秒數 00–59。";
    } else if (runState.count > 0) {
      const n = normalizeRunSplits(runState.secs, timeOk ? seconds : null);
      if (!n.ok) errs.run_splits = n.error;
    }
    if (avgRunInput.trim() !== "") {
      // 冇冒號＝退格殘留，報格式錯誤（唔好靜默當秒數）
      const parsedAvg = isIncompleteMaskedValue(avgRunInput)
        ? ({ state: "invalid" } as const)
        : parseStationTime(avgRunInput);
      if (parsedAvg.state !== "ok") {
        errs.run_splits = "平均跑段格式錯誤：請按 分:秒 填寫（例：4:15）。";
      } else {
        const a = normalizeAvgRun(parsedAvg.seconds);
        if (!a.ok) errs.run_splits = a.error;
      }
    }

    // 完賽數據（選填，ISSUE-86）：逐欄錯誤已在 metricState.errors，
    // 這裡只在「有任何一欄不合法」時掛一個區塊級錯誤，讓它自動展開＋滾到區塊
    if (Object.keys(metricState.errors).length > 0) {
      errs.extra_metrics = "請修正完賽數據的格式（見下方各欄說明）。";
    }

    // 運動員姓名：單人 1 個、雙人 2 個、接力 4 個，全部必填
    const needAthletes = division?.team_size ?? 1;
    const athleteFilled = athleteNames.slice(0, needAthletes).filter((n) => n.trim() !== "");
    if (athleteFilled.length !== needAthletes) {
      errs.athlete_name = "請填寫運動員姓名。";
    }

    if (ageGroup.trim() !== "") {
      // 先自動收斂（3539→35-39、u40→U40），再交給唯一驗證口徑
      const a = normalizeAgeGroup(formatAgeGroupInput(ageGroup));
      if (!a.ok) errs.age_group = a.error;
    }

    if (!selectedFile) errs.image_path = "請重新上傳完賽證明截圖。";

    return errs;
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return; // 防重

    setError(null);
    setSuccess(null);

    // 使用者可能直接按提交、未觸發 blur；先把年齡組別收斂成合法寫法。
    const normalizedAge = formatAgeGroupInput(ageGroup);
    if (normalizedAge !== ageGroup) setAgeGroup(normalizedAge);

    const errs = validate();
    if (Object.keys(errs).length > 0) {
      showFieldErrors(errs);
      return;
    }
    setFieldErrors({});

    setPending(true);
    setSlow(false);
    setStage("upload");
    /** 本次請求剛上傳的 key；沒有上傳成功就維持 null */
    let uploadedPath: string | null = null;
    let uploadedSplitPath: string | null = null;
    /** POST 是否已成功（成功就絕不刪檔） */
    let committed = false;
    try {
      // 1) 壓縮 → 直傳 Storage，回傳 image_path（同 RunUploadForm）
      const imagePath = await uploadImageFile(selectedFile!, "payment");
      uploadedPath = imagePath;

      // 第二張（選填）：同一套壓縮＋同一個桶，路徑同樣是 {uid}/…
      let splitPath: string | null = null;
      if (splitFile) {
        splitPath = await uploadImageFile(splitFile, "payment");
        uploadedSplitPath = splitPath;
      }

      // 2) 只把資料以 JSON 送 API（契約 §1.5-① 欄位名逐字）
      setStage("submit");
      const res = await postJson<{
        ok: true;
        message?: string;
        dropped?: string[];
      }>("/api/hyrox/results", {
        division_code: division!.code,
        finish_time: timeMaskToClock(finishSecondsValue()),
        race_name: raceName.trim(),
        // 有選賽事才會帶；舊後端忽略未知欄位，仍以 race_name 為準
        race_id: raceId === "" || raceId === "__manual__" ? null : raceId,
        race_date: raceDate,
        age_group: normalizedAge === "" ? null : normalizedAge,
        athlete_name: athleteNames[0]?.trim() || null,
        team_name: isTeam ? teamName.trim() : null,
        // 隊友沿用既有 teammates 欄位，但內容改由運動員 2..N 帶入（ISSUE-85）
        teammates: isTeam ? athleteNames.slice(1).map((n) => n.trim()).filter(Boolean) : [],
        image_path: imagePath,
        // 8 站分段（選填）：全空送 null，API 存 NULL；未貼 migration 時 API 會剝掉
        station_splits: stationSplitsValue(),
        split_image_path: splitPath,
        /*
         * 05 跑步分段（選填，2026-12-01）：允許「部分填寫」——只中 3 段就送 3 段，
         * 後端只驗每段 30–3600 與合計 < 完賽時間。Avg Run 為 null 時不送值。
         */
        run_splits:
          runState.count > 0
            ? (() => {
                const n = normalizeRunSplits(
                  runState.secs,
                  finishSecondsValue()
                );
                return n.ok ? n.value : null;
              })()
            : null,
        avg_run_seconds:
          avgRunInput.trim() === "" || isIncompleteMaskedValue(avgRunInput)
            ? null
            : (() => {
                const parsed = parseStationTime(avgRunInput);
                if (parsed.state !== "ok") return null;
                const a = normalizeAvgRun(parsed.seconds);
                return a.ok ? a.value : null;
              })(),
        /*
         * 完賽數據（選填，ISSUE-86）：六欄全空時**不帶這個 key**（不要送 {}），
         * 有填才送只含有值 key 的物件。值域已在 validate() 用同一支
         * normalizeExtraMetrics 驗過，這裡只取解析結果。
         */
        ...(metricState.value ? { extra_metrics: metricState.value } : {}),
      });
      committed = true;
      /*
       * 後端「因 DB 沒有欄位而剝掉」時回 dropped（有值才出現這個 key）。
       * 跑步兩欄被剝掉就在 05 區塊下方提示；文案是常數（待批准）。
       */
      const hasDroppedRuns =
        Array.isArray(res.dropped) &&
        res.dropped.some((d) => d === "run_splits" || d === "avg_run_seconds");
      const hasDroppedMetrics =
        Array.isArray(res.dropped) && res.dropped.includes("extra_metrics");
      setDroppedRuns(hasDroppedRuns);
      // 完賽數據被剝掉（migration-20261202-extra-metrics.sql 未貼）→ 同一套提示機制
      setDroppedMetrics(hasDroppedMetrics);

      /*
       * QA12-3：有欄位被剝掉時暫留原頁顯示警告橫幅與「查看完賽成績榜」按鈕，
       * 不立即 resetForm() 清空警告狀態並強制跳轉。
       */
      if (hasDroppedRuns || hasDroppedMetrics) {
        setSuccess(res.message || "已提交，等待後台確認。");
        if (typeof window !== "undefined") {
          window.scrollTo({ top: 0, behavior: "smooth" });
        }
        return;
      }

      /*
       * 2026-12-02：提交表單已搬到 /hyrox/submit，成功後導回排行榜並帶 ?ok=1，
       * 由排行榜頁顯示既有那句「已提交，等待後台確認。」（不在此頁新增文案）。
       */
      resetForm();
      router.push("/hyrox/results?ok=1");
      router.refresh();
    } catch (err) {
      /*
       * 沒入庫就把剛上傳的圖刪掉（409／400／401／422／5xx 都是）。
       * 唯一不刪的情況是「網路中斷」——那時無法判斷伺服器是否其實已寫入，
       * 刪了可能讓一筆存在的成績變成破圖；寧可留一張孤兒，也不要弄壞真資料。
       */
      const networkFailure =
        err instanceof FetchError && /網路中斷/.test(err.message);
      if (uploadedPath && !committed && !networkFailure) {
        void discardUploadedShot(uploadedPath);
      }
      if (uploadedSplitPath && !committed && !networkFailure) {
        void discardUploadedShot(uploadedSplitPath);
      }

      /*
       * 上傳層的錯誤（含大小上限）是 ImgError，不是 FetchError；
       * 不特別處理就會掉到最下面的通用句，使用者看不到「超過 12 MB」那句（D-04）。
       */
      if (err instanceof ImgError) {
        setError(err.message);
        return;
      }

      if (err instanceof FetchError) {
        // 欄位級錯誤（API 錯誤信封 fields）→ 顯示到欄位下並滾到第一個
        if (err.fields && Object.keys(err.fields).length > 0) {
          const api: Partial<Record<FieldKey, string>> = {};
          for (const k of FIELD_ORDER) {
            if (typeof err.fields[k] === "string") {
              api[k] = err.fields[k] as string;
            }
          }
          if (Object.keys(api).length > 0) {
            showFieldErrors(api);
            return;
          }
        }
        // 其他（409 重複／401 未登入／400 尚未開放…）→ 頂部橫幅
        setError(err.message);
      } else {
        setError("提交失敗，請稍後再試。");
      }
    } finally {
      setPending(false);
      setSlow(false);
      setStage("idle");
    }
  }

  /**
  /**
   * 把辨識到的值寫進表單（只寫不送出；使用者仍要自己按提交）。
   * B-02：明確接收 targetOcr 與 targetRaceMatch 參數，不再讀閉包內舊 state。
   * scope = "split"（只辨第二張圖）時絕不碰完賽時間與頁首四欄。
   */
  function applyOcrValues(
    targetOcr: OcrOutcome | null,
    useFinish: boolean,
    useStations: boolean,
    useRuns: boolean = true,
    scope: "proof" | "split" = "proof",
    /** 「全部採用」：忽略逐項開關，直接用全部有值的項目（仍受 scope 限制） */
    takeAll: boolean = false,
    targetRaceMatch: { id: string; name: string } | null = raceMatch
  ): { finish: boolean; header: number; stations: number; runs: number; metrics: number } {
    const wrote = { finish: false, header: 0, stations: 0, runs: 0, metrics: 0 };
    if (!targetOcr) return wrote;
    const isProof = scope === "proof";
    const takeFinish = takeAll ? isProof : useFinish;
    const takeStations = takeAll ? true : useStations;
    const takeRuns = takeAll ? true : useRuns;
    /** 頁首四欄的採用開關（takeAll 時全開；split 時整段不執行） */
    const hdr = takeAll
      ? { place: true, division: true, age: true, date: true }
      : ocrUseHeader;
    if (isProof && takeFinish && targetOcr.finishSeconds !== null) {
      setFinishInput(formatDurationInputValue(targetOcr.finishSeconds));
      setFieldErrors((prev) => ({ ...prev, finish_time: undefined }));
      wrote.finish = true;
    }
    // 頁首四欄：只在使用者勾「採用」時寫入對應欄位（僅完賽證明圖有這些資訊）
    const h = isProof ? targetOcr.header : null;
    if (h) {
      if (hdr.place && h.place) {
        const matched = targetRaceMatch
          ? (races ?? []).find((r) => r.id === targetRaceMatch.id) ?? null
          : (races ?? []).find((r) => r.name === h.place);
        if (matched) {
          pickRace(matched.id);
        } else {
          // 沒有對應賽事 → 走「其他（自行輸入）」，race_id 不送
          setRaceId("__manual__");
          setRaceName(h.place);
        }
        wrote.header += 1;
      }
      if (hdr.division && h.divisionCode) {
        const dv = divisions.find((d) => d.code === h.divisionCode);
        if (dv) {
          pickDivision(dv);
          wrote.header += 1;
        }
      }
      if (hdr.age && h.ageGroup) {
        setAgeGroup(h.ageGroup);
        wrote.header += 1;
      }
      if (hdr.date && h.dateISO) {
        setRaceDate(h.dateISO);
        wrote.header += 1;
      }
    }

    // B-02：使用保留槽位的 runSlots（run1..run8），漏段時不位移後續編號
    const runEntries =
      targetOcr.runSlots && Object.keys(targetOcr.runSlots).length > 0
        ? Object.entries(targetOcr.runSlots)
        : targetOcr.runs.map((secs, idx) => [RUN_SPLIT_CODES[idx], secs] as const);

    if (takeRuns && (runEntries.length > 0 || targetOcr.avgRun !== null)) {
      if (runEntries.length > 0) {
        setRunInput((prev) => {
          const next = { ...prev };
          for (const [code, secs] of runEntries) {
            if (code) next[code] = formatStationTime(secs);
          }
          return next;
        });
        wrote.runs = runEntries.length;
      }
      if (targetOcr.avgRun !== null) setAvgRunInput(formatStationTime(targetOcr.avgRun));
      setRunOpen(true);
      setFieldErrors((prev) => ({ ...prev, run_splits: undefined }));
    } else if (isProof && takeFinish && targetOcr.avgRun !== null) {
      setAvgRunInput((prev) => (prev.trim() ? prev : formatStationTime(targetOcr.avgRun!)));
      setRunOpen(true);
    }

    if (takeStations && Object.keys(targetOcr.stations).length > 0) {
      setStationInput((prev) => {
        const next = { ...prev };
        for (const [code, secs] of Object.entries(targetOcr.stations)) {
          next[code] = formatStationTime(secs);
        }
        return next;
      });
      setStationOpen(true);
      setFieldErrors((prev) => ({ ...prev, station_splits: undefined }));
      wrote.stations = Object.keys(targetOcr.stations).length;
    }

    /*
     * B-01：完賽數據（6 欄：OV／AG／RUNNING／FUNCTIONAL／ROXZONE／AVG PACE）。
     * 僅在相關採用開關開啟時預填（避免全部關閉仍靜默寫入）；
     * 且 roxzone_seconds 優先讀完賽頁的 roxTargetSeconds 再退回分段表的 roxzone。
     */
    const shouldPrefillMetrics = takeAll || (isProof ? takeFinish : takeStations || takeRuns);
    if (shouldPrefillMetrics) {
      const asSeconds = (v: unknown): number | null => {
        if (typeof v === "number" && Number.isFinite(v)) return v;
        if (typeof v === "string") {
          const n = Number(v);
          if (Number.isFinite(n) && n > 0) return n;
          const p = parseDurationInput(v);
          if (p.state === "ok") return p.seconds;
        }
        return null;
      };
      const metricCandidates: [ExtraMetricKey, string | null][] = [
        [
          "ov_rank",
          isProof && typeof targetOcr.ovRank === "number" && targetOcr.ovRank >= 1
            ? String(Math.round(targetOcr.ovRank))
            : null,
        ],
        [
          "ag_rank",
          isProof && typeof targetOcr.agRank === "number" && targetOcr.agRank >= 1
            ? String(Math.round(targetOcr.agRank))
            : null,
        ],
        [
          "running_seconds",
          (() => {
            const s = isProof ? asSeconds(targetOcr.runningSeconds) : null;
            return s !== null && s >= 1 ? formatDurationInput(s) : null;
          })(),
        ],
        [
          "functional_seconds",
          (() => {
            const s = isProof ? asSeconds(targetOcr.functionalSeconds) : null;
            return s !== null && s >= 1 ? formatDurationInput(s) : null;
          })(),
        ],
        [
          "roxzone_seconds",
          (() => {
            const s = asSeconds(
              isProof
                ? (targetOcr.roxTargetSeconds ?? targetOcr.roxzone)
                : targetOcr.roxzone
            );
            return s !== null && s >= 1 ? formatDurationInput(s) : null;
          })(),
        ],
        [
          "avg_pace_seconds_per_km",
          (() => {
            const s = isProof ? asSeconds(targetOcr.avgPaceSeconds) : null;
            return s !== null && s >= 60 ? formatPaceInput(s) : null;
          })(),
        ],
      ];
      const available = metricCandidates.filter(([, val]) => val !== null);
      if (available.length > 0) {
        setMetricInput((prev) => {
          const next = { ...prev };
          for (const [key, val] of available) {
            if (!val) continue;
            if ((next[key] ?? "").trim() !== "") continue;
            next[key] = val;
          }
          return next;
        });
        setMetricsOpen(true);
        setFieldErrors((prev) => ({ ...prev, extra_metrics: undefined }));
        wrote.metrics = available.length;
      }
    }

    return wrote;
  }

  /**
   * 面板「套用／全部採用」的共用入口：套用後一定回一行可觀察的文字。
   */
  function applyOcrFromPanel(scope: "proof" | "split", takeAll: boolean) {
    const targetOcr = ocrByScope[scope];
    flashNote();
    if (!targetOcr) {
      setOcrNote({ scope, kind: "empty", text: "尚未辨識：請先按上方的「自動辨識」。" });
      return;
    }
    const wrote = applyOcrValues(
      targetOcr,
      takeAll ? scope === "proof" : ocrUseFinish,
      takeAll ? true : ocrUseStations,
      takeAll ? true : ocrUseRuns,
      scope,
      takeAll,
      raceMatch
    );
    const parts: string[] = [];
    if (wrote.finish) parts.push("完賽時間");
    if (wrote.header > 0) parts.push(`賽事資料 ${wrote.header} 項`);
    if (wrote.stations > 0) parts.push(`8 站 ${wrote.stations} 項`);
    if (wrote.runs > 0) parts.push(`跑步分段 ${wrote.runs} 段`);
    if (wrote.metrics > 0) parts.push(`完賽數據 ${wrote.metrics} 項`);
    if (parts.length === 0) {
      setOcrNote({
        scope,
        kind: "empty",
        text: takeAll
          ? "沒有可套用的項目：這張圖沒有辨識到數值，請重新上傳清晰一點的截圖或手動填寫。"
          : "沒有可套用的項目：請先把要用的項目按「採用」，或這張圖沒有辨識到該項數值。",
      });
      return;
    }
    setOcrNote({
      scope,
      kind: "ok",
      text: `已套用：${parts.join("、")}。欄位在面板上方，請往上捲確認。`,
    });
  }

  /**
   * 地點字串 → 現有賽事（ISSUE-80）：去空白／標點、大小寫不敏感、雙向包含。
   * 例如 OCR 的 `Guangzhou` 要對到「2026 HYROX 廣州站」——
   * 中文名不含英文，所以另外比對「賽事名含常見譯名」不現實，改為比對
   * 賽事名的英文別名欄位不存在時，退而用「地點與賽事名任一方包含對方」。
   */
  /*
   * OCR 抽到的是英文城市（Guangzhou），後台賽事名多半是中文（2026 HYROX 廣州站），
   * 正規化比對永遠對不上。所以先做一層常見城市對照，再走包含比對。
   */
  const CITY_ALIAS: Record<string, string[]> = {
    guangzhou: ["廣州", "广州"],
    shenzhen: ["深圳"],
    hongkong: ["香港"],
    macau: ["澳門", "澳门"],
    zhuhai: ["珠海"],
    bangkok: ["曼谷"],
    singapore: ["新加坡"],
    taipei: ["台北"],
    shanghai: ["上海"],
    beijing: ["北京"],
  };

  function matchRaceByPlace(place: string | null, list: RaceOption[] | null) {
    if (!place || !list || list.length === 0) return null;
    const norm = (v: string) => v.toLowerCase().replace(/[\s·•‧・.,，\-—_/()（）]/g, "");
    const p = norm(place);
    if (p.length < 3) return null;

    // 先試城市別名：賽事名含中文城市名即視為同一個地點
    const aliases = CITY_ALIAS[p] ?? [];
    if (aliases.length > 0) {
      const byCity = list.filter((r) => aliases.some((a) => r.name.includes(a)));
      if (byCity.length > 0) return byCity.sort((a, b) => b.name.length - a.name.length)[0];
    }
    // 先找完全相同的正規化名稱，再找包含關係（取最長匹配）
    const exact = list.find((r) => norm(r.name) === p);
    if (exact) return exact;
    const hits = list.filter((r) => {
      const n = norm(r.name);
      return n.includes(p) || p.includes(n);
    });
    if (hits.length === 0) return null;
    return hits.sort((a, b) => b.name.length - a.name.length)[0];
  }

  /**
   * 按「自動辨識」：動態載入 tesseract（首次才下載約 6MB 資產）。
   *
   * scope（2026-12-03）：兩張圖各自一顆按鈕——
   *   "proof" → runOcr(selectedFile, null)，只辨完賽證明
   *   "split" → runOcr(null, splitFile)，只辨項目時間截圖
   * 只傳一張的原因：使用者要能單獨重辨某一張；兩張一起送時，
   * 第二張的結果會把第一張的完賽時間／賽事欄位一起洗掉。
   */
  async function runOcrNow(scope: "proof" | "split" = "proof") {
    const source = scope === "proof" ? selectedFile : splitFile;
    /*
     * 以前這裡是靜默 return：檔名被移除、或前一輪還在跑時按下去，
     * 畫面完全不動，看起來就是「按鈕壞了」。現在一律留下文字。
     */
    if (!source) {
      setOcrNote({
        scope,
        kind: "empty",
        text: scope === "proof" ? "請先上傳完賽證明截圖。" : "請先上傳項目時間截圖。",
      });
      flashNote();
      return;
    }
    if (ocrRunning) {
      setOcrNote({ scope, kind: "warn", text: "正在辨識上一張，請等它完成。" });
      flashNote();
      return;
    }
    setOcrPhaseByScope((prev) => ({ ...prev, [scope]: "running" }));
    setOcrByScope((prev) => ({ ...prev, [scope]: null }));
    setOcrNote(null);
    try {
      const mod = await import("@/lib/hyrox/ocr");
      if (!mod.supportsWasmSimd()) {
        setOcrPhaseByScope((prev) => ({ ...prev, [scope]: "fail" }));
        setOcrNote({
          scope,
          kind: "empty",
          text: "這個瀏覽器不支援 WASM SIMD，無法自動辨識，請手動填寫。",
        });
        flashNote();
        return;
      }
      const runOnce = () =>
        scope === "proof"
          ? mod.runOcr(selectedFile, null)
          : mod.runOcr(null, splitFile);
      let result = await runOnce();
      if (result.status === "failed" && result.reason !== "no-simd") {
        result = await runOnce();
      }
      if (result.status === "failed") {
        setOcrPhaseByScope((prev) => ({ ...prev, [scope]: "fail" }));
        setOcrByScope((prev) => ({ ...prev, [scope]: result }));
        setOcrNote({ scope, kind: "empty", text: "無法辨識這張圖，請改上傳清晰一點的截圖，或手動填寫。" });
        flashNote();
        return;
      }
      setOcrByScope((prev) => ({ ...prev, [scope]: result }));

      let matchedRace: { id: string; name: string } | null = raceMatch;
      if (scope === "proof") {
        const hit = matchRaceByPlace(result.header?.place ?? null, races);
        matchedRace = hit ? { id: hit.id, name: hit.name } : null;
        setRaceMatch(matchedRace);
        if (hit) {
          setRaceId(hit.id);
          setRaceName(hit.name);
          if (hit.held_on && raceDate.trim() === "") setRaceDate(hit.held_on);
        }
      }
      setOcrUseFinish(scope === "proof" && result.finishSeconds !== null);
      setOcrUseStations(Object.keys(result.stations).length > 0);
      setOcrUseRuns(result.runs.length > 0);
      setOcrPhaseByScope((prev) => ({
        ...prev,
        [scope]: result.status === "ok" ? "done" : "confirm",
      }));
      // B-02：直接把 result 與 matchedRace 傳進 applyOcrValues，徹底消除 stale closure；
      // 兩張圖流程下，第二張「項目時間截圖」辨識完成後亦自動填入 8 站／8 跑段（絕不動完賽時間與賽事頁首）
      const hasStations = Object.keys(result.stations).length > 0;
      const hasRuns = result.runs.length > 0;
      if (result.status === "ok") {
        applyOcrValues(result, scope === "proof", true, true, scope, false, matchedRace);
      } else if (scope === "proof" && result.finishSeconds !== null) {
        applyOcrValues(result, true, false, false, scope, false, matchedRace);
      } else if (scope === "split" && (hasStations || hasRuns)) {
        applyOcrValues(result, false, hasStations, hasRuns, "split", false, matchedRace);
      }

      const got: string[] = [];
      if (scope === "proof" && result.finishSeconds !== null) got.push("完賽時間");
      if (Object.keys(result.stations).length > 0) got.push(`8 站 ${Object.keys(result.stations).length} 項`);
      if (result.runs.length > 0) got.push(`跑步分段 ${result.runs.length} 段`);
      if (
        scope === "proof" &&
        (result.ovRank !== null ||
          result.agRank !== null ||
          result.runningSeconds !== null ||
          result.functionalSeconds !== null ||
          result.roxTargetSeconds !== null ||
          result.avgPaceSeconds !== null)
      ) {
        got.push("完賽數據");
      }
      setOcrNote({
        scope,
        kind: got.length > 0 ? "ok" : "empty",
        text:
          got.length > 0
            ? result.status === "ok"
              ? `辨識完成（已自動填入）：${got.join("、")}。`
              : `辨識完成（需確認，請逐項核對）：${got.join("、")}。`
            : "辨識完成，但沒有讀到可用的數值；請確認截圖是否清楚，或改用手動填寫。",
      });
      flashNote();
    } catch (e) {
      console.warn("[ocr] 失敗", e);
      setOcrPhaseByScope((prev) => ({ ...prev, [scope]: "fail" }));
    }
  }

  function resetForm() {
    setDivision(null);
    setFinishInput("");
    setRaceName("");
    setRaceDate("");
    setAgeGroup("");
    setRaceId("");
    setTeamName("");
    setAthleteNames([""]);
    setStationInput({});
    setStationOpen(false);
    setRunInput({});
    setAvgRunInput("");
    setRunOpen(false);
    setMetricInput({});
    setMetricsOpen(false);
    setDroppedMetrics(false);
    setPreview(null);
    setFileName("");
    setSelectedFile(null);
    setSplitFile(null);
    setSplitPreview(null);
    setSplitFileName("");
    if (fileRef.current) fileRef.current.value = "";
    if (splitRef.current) splitRef.current.value = "";
  }

  /**
   * OCR 結果面板（2026-12-03）：依 scope 分辨來源，兩個區塊各自渲染自己的面板。
   *   proof → 完賽時間／賽事／類別／年齡組／日期＋分段
   *   split → 只有分段（Avg Run／8 站／Roxzone／8 段跑步）
   * 第二張圖沒有完賽時間與頁首四欄，所以 split 面板**不顯示**那幾列，
   * 套用時也絕不寫入 finishSeconds／race／division／age。
   */
  function renderOcrPanel(scope: "proof" | "split") {
    const ocr = ocrByScope[scope];
    const phase = ocrPhaseByScope[scope];
    if (!ocr) return null;
    if (phase !== "done" && phase !== "confirm") return null;
    return (
              <div className="slab border border-cobalt/30 bg-cobalt/[0.04] p-3">
                <p className="text-xs leading-relaxed text-white/75">
                  {phase === "done"
                    ? scope === "proof"
                      ? "已填入以下項目，請逐項確認：完賽時間／Avg Run／8 站／8 段跑步"
                      : "已填入以下項目，請逐項確認：Avg Run／8 站／8 段跑步"
                    : "需確認"}
                </p>

                <ul className="mt-2 space-y-2">
                  {/* 完賽時間（只在真的偵測到時顯示，不留空殼） */}
                  {scope === "proof" && ocr.finish !== null && (
                  <li className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2">
                    <span className="min-w-0 break-words text-xs text-white/70">
                      完賽時間＝{ocr.finish ?? "—"}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setOcrUseFinish((v) => !v)}
                        aria-pressed={ocrUseFinish}
                        className={`clip-slab min-h-9 border px-2.5 text-[11px] ${ocrUseFinish ? "border-cobalt bg-cobalt/20 text-white" : "border-white/20 text-white/60"}`}
                      >
                        採用
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          document.getElementById("finish-time")?.focus();
                        }}
                        className="clip-slab min-h-9 border border-white/20 px-2.5 text-[11px] text-white/70"
                      >
                        修改
                      </button>
                    </span>
                  </li>
                  )}

                  {/* Avg Run（只有偵測到才顯示） */}
                  {ocr.avgRun !== null && (
                  <li className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2">
                    <span className="min-w-0 break-words text-xs text-white/70">
                      Avg Run＝{ocr.avgRun !== null ? formatStationTime(ocr.avgRun) : "—"}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setRunOpen(true);
                          requestAnimationFrame(() => {
                            const el =
                              document.getElementById("avg-run") ??
                              document.getElementById("run-splits-panel");
                            el?.scrollIntoView({ behavior: "smooth", block: "center" });
                            el?.focus();
                          });
                        }}
                        className="clip-slab min-h-9 border border-white/20 px-2.5 text-[11px] text-white/70"
                      >
                        修改
                      </button>
                    </span>
                  </li>
                  )}

                  {/* 8 站（只有偵測到才顯示） */}
                  {Object.keys(ocr.stations).length > 0 && (
                  <li className="flex flex-wrap items-start justify-between gap-2 border-t border-white/10 pt-2">
                    <span className="min-w-0 flex-1 break-words text-xs leading-relaxed text-white/70">
                      8 站＝
                      {Object.keys(ocr.stations).length === 0
                        ? "—"
                        : HYROX_STATIONS.filter((st) => ocr.stations[st.code] !== undefined)
                            .map((st) => `${st.en} ${formatStationTime(ocr.stations[st.code])}`)
                            .join("・")}
                    </span>
                    <span className="flex items-center gap-1.5">
                      {ocr.checks.stations.state !== "unknown" && (
                        <span
                          className={`text-[10px] font-semibold ${ocr.checks.stations.state === "ok" ? "text-emerald-300" : "text-amber-300"}`}
                        >
                          {ocr.checks.stations.state === "ok"
                            ? "可採用"
                            : `需確認（尚差 ${Math.abs(ocr.checks.stations.diff ?? 0)} 秒）`}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setOcrUseStations((v) => !v)}
                        aria-pressed={ocrUseStations}
                        className={`clip-slab min-h-9 border px-2.5 text-[11px] ${ocrUseStations ? "border-cobalt bg-cobalt/20 text-white" : "border-white/20 text-white/60"}`}
                      >
                        採用
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setStationOpen(true);
                          document.getElementById("station-splits-panel")?.scrollIntoView({ block: "center" });
                        }}
                        className="clip-slab min-h-9 border border-white/20 px-2.5 text-[11px] text-white/70"
                      >
                        修改
                      </button>
                    </span>
                  </li>
                  )}

                  {/* Roxzone（只在偵測到時顯示；與 ROXZONE 分項比對） */}
                  {ocr.roxzone !== null && (
                  <li className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2">
                    <span className="min-w-0 break-words text-xs text-white/70">
                      Roxzone＝{formatStationTime(ocr.roxzone)}
                    </span>
                    <span className="flex items-center gap-1.5">
                      {ocr.checks.roxzone.state !== "unknown" && (
                        <span
                          className={`text-[10px] font-semibold ${ocr.checks.roxzone.state === "ok" ? "text-emerald-300" : "text-amber-300"}`}
                        >
                          {ocr.checks.roxzone.state === "ok"
                            ? "可採用"
                            : `需確認（尚差 ${Math.abs(ocr.checks.roxzone.diff ?? 0)} 秒）`}
                        </span>
                      )}
                    </span>
                  </li>
                  )}

                  {/* 頁首四欄預填（站主 2026-12-02 批准）：只預填＋需按套用 */}
                  {scope === "proof" && ocr.header?.place && (
                    <li className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2">
                      <span className="min-w-0 break-words text-xs text-white/70">
                        {raceMatch ? `已對應賽事：${raceMatch.name}` : `賽事名稱＝${ocr.header.place}`}
                      </span>
                      <span className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setOcrUseHeader((v) => ({ ...v, place: !v.place }))}
                          aria-pressed={ocrUseHeader.place}
                          className={`clip-slab min-h-9 border px-2.5 text-[11px] ${ocrUseHeader.place ? "border-cobalt bg-cobalt/20 text-white" : "border-white/20 text-white/60"}`}
                        >
                          採用
                        </button>
                        <button
                          type="button"
                          onClick={() => document.getElementById("race_name")?.focus()}
                          className="clip-slab min-h-9 border border-white/20 px-2.5 text-[11px] text-white/70"
                        >
                          修改
                        </button>
                      </span>
                    </li>
                  )}

                  {scope === "proof" && ocr.header?.divisionText && (
                    <li className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2">
                      <span className="min-w-0 break-words text-xs text-white/70">
                        比賽類別＝{ocr.header.divisionText}
                        {ocr.header.divisionCode ? "" : "（需確認）"}
                      </span>
                      <span className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setOcrUseHeader((v) => ({ ...v, division: !v.division }))}
                          aria-pressed={ocrUseHeader.division}
                          disabled={!ocr.header.divisionCode}
                          className={`clip-slab min-h-9 border px-2.5 text-[11px] disabled:opacity-40 ${ocrUseHeader.division ? "border-cobalt bg-cobalt/20 text-white" : "border-white/20 text-white/60"}`}
                        >
                          採用
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const el =
                              document.getElementById("division-" + (ocr.header?.divisionCode ?? "")) ??
                              document.getElementById(anchorId("division_code"));
                            el?.scrollIntoView({ behavior: "smooth", block: "center" });
                            el?.focus();
                          }}
                          className="clip-slab min-h-9 border border-white/20 px-2.5 text-[11px] text-white/70"
                        >
                          修改
                        </button>
                      </span>
                    </li>
                  )}

                  {scope === "proof" && ocr.header?.ageGroup && (
                    <li className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2">
                      <span className="min-w-0 break-words text-xs text-white/70">
                        年齡組別＝{ocr.header.ageGroup}
                      </span>
                      <span className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setOcrUseHeader((v) => ({ ...v, age: !v.age }))}
                          aria-pressed={ocrUseHeader.age}
                          className={`clip-slab min-h-9 border px-2.5 text-[11px] ${ocrUseHeader.age ? "border-cobalt bg-cobalt/20 text-white" : "border-white/20 text-white/60"}`}
                        >
                          採用
                        </button>
                        <button
                          type="button"
                          onClick={() => document.getElementById("age_group")?.focus()}
                          className="clip-slab min-h-9 border border-white/20 px-2.5 text-[11px] text-white/70"
                        >
                          修改
                        </button>
                      </span>
                    </li>
                  )}

                  {scope === "proof" && ocr.header?.dateISO && (
                    <li className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2">
                      <span className="min-w-0 break-words text-xs text-white/70">
                        比賽日期＝{ocr.header.dateISO}
                      </span>
                      <span className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setOcrUseHeader((v) => ({ ...v, date: !v.date }))}
                          aria-pressed={ocrUseHeader.date}
                          className={`clip-slab min-h-9 border px-2.5 text-[11px] ${ocrUseHeader.date ? "border-cobalt bg-cobalt/20 text-white" : "border-white/20 text-white/60"}`}
                        >
                          採用
                        </button>
                        <button
                          type="button"
                          onClick={() => document.getElementById("race_date")?.focus()}
                          className="clip-slab min-h-9 border border-white/20 px-2.5 text-[11px] text-white/70"
                        >
                          修改
                        </button>
                      </span>
                    </li>
                  )}

                  {/* 8 段跑步（只有偵測到才顯示；B-02 優先用 runSlots 顯示正確圈號） */}
                  {(Object.keys(ocr.runSlots ?? {}).length > 0 || ocr.runs.length > 0) && (
                  <li className="flex flex-wrap items-start justify-between gap-2 border-t border-white/10 pt-2">
                    <span className="min-w-0 flex-1 break-words text-xs leading-relaxed text-white/70">
                      8 段跑步＝
                      {Object.keys(ocr.runSlots ?? {}).length > 0
                        ? RUN_SPLIT_CODES.filter((code) => ocr.runSlots?.[code] !== undefined)
                            .map((code) => `${RUN_SPLIT_LABELS[code]?.en ?? code} ${formatRunTime(ocr.runSlots[code])}`)
                            .join("・")
                        : ocr.runs
                            .map(
                              (v, i) =>
                                `${RUN_SPLIT_LABELS[RUN_SPLIT_CODES[i]]?.en ?? `Run ${i + 1}`} ${formatRunTime(v)}`
                            )
                            .join("・")}
                    </span>
                    <span className="flex items-center gap-1.5">
                      {ocr.checks.runs.state !== "unknown" && (
                        <span
                          className={`text-[10px] font-semibold ${ocr.checks.runs.state === "ok" ? "text-emerald-300" : "text-amber-300"}`}
                        >
                          {ocr.checks.runs.state === "ok"
                            ? "可採用"
                            : `需確認（尚差 ${Math.abs(ocr.checks.runs.diff ?? 0)} 秒）`}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setOcrUseRuns((v) => !v)}
                        aria-pressed={ocrUseRuns}
                        className={`clip-slab min-h-9 border px-2.5 text-[11px] ${ocrUseRuns ? "border-cobalt bg-cobalt/20 text-white" : "border-white/20 text-white/60"}`}
                      >
                        採用
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRunOpen(true);
                          document.getElementById("run-splits-panel")?.scrollIntoView({ block: "center" });
                        }}
                        className="clip-slab min-h-9 border border-white/20 px-2.5 text-[11px] text-white/70"
                      >
                        修改
                      </button>
                    </span>
                  </li>
                  )}
                </ul>

                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => applyOcrFromPanel(scope, false)}
                    className="clip-slab inline-flex min-h-10 items-center border border-cobalt/55 bg-cobalt/15 px-3 text-xs font-semibold text-white/85"
                  >
                    套用
                  </button>
                  {/* 全部採用：忽略逐項開關，把這張圖能給的欄位一次寫入。
                      split 時不會碰到完賽時間／賽事／類別／年齡組。 */}
                  <button
                    type="button"
                    onClick={() => {
                      setOcrUseFinish(scope === "proof");
                      setOcrUseStations(true);
                      setOcrUseRuns(true);
                      if (scope === "proof") {
                        setOcrUseHeader({ place: true, division: true, age: true, date: true });
                      }
                      applyOcrFromPanel(scope, true);
                    }}
                    className="clip-slab inline-flex min-h-10 items-center border border-cobalt/55 bg-cobalt/15 px-3 text-xs font-semibold text-white/85"
                  >
                    全部採用
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOcrNote({ scope, kind: "warn", text: "重新辨識中…完成後面板會更新。" });
                      flashNote();
                      void runOcrNow(scope);
                    }}
                    className="clip-slab inline-flex min-h-10 items-center gap-1.5 border border-white/20 px-3 text-xs text-white/70"
                  >
                    {/* 面板在 running 時會整體收起（區塊那邊顯示「辨識中…」），
                        所以這裡不放 spinner，只保留文字按鈕。 */}
                    重新辨識
                  </button>
                </div>

                {/* 操作回饋：每一次點擊都要留下一句話（role=status 給讀屏，
                    key 用遞增序號，連按同一顆也會重新掛載、看得出有反應）。 */}
                {ocrNote && ocrNote.scope === scope && (
                  <p
                    key={ocrNoteSeq}
                    role="status"
                    aria-live="polite"
                    className={`mt-2 border-l-2 pl-2 text-xs leading-relaxed transition-colors duration-500 ${
                      ocrNotePulse ? "bg-cobalt/20" : "bg-transparent"
                    } ${
                      ocrNote.kind === "empty"
                        ? "border-amber-300/70 text-amber-200"
                        : ocrNote.kind === "warn"
                          ? "border-cobalt/60 text-white/75"
                          : "border-emerald-400/70 text-emerald-200"
                    }`}
                  >
                    {ocrNote.text}
                  </p>
                )}
              </div>
    );
  }

  const soloDivisions = divisions.filter((d) => d.team_size === 1);
  const teamDivisions = divisions.filter((d) => d.team_size > 1);

  // 類別完全沒上架（migration 未跑／參考表空）→ 不渲染半殘表單
  if (divisions.length === 0) {
    return (
      <div
        role="status"
        className="slab border border-white/15 bg-white/[0.03] px-4 py-6 text-center text-sm text-white/70"
      >
        完賽排行榜尚未開放，請稍後再試。
      </div>
    );
  }

  return (
    <form
      onSubmit={onSubmit}
      className="slab space-y-6 border border-[var(--line-fine)] bg-black/20 p-5 md:p-7"
      noValidate
    >
      {/* 頂部錯誤（欄位級以外的：409／401／400 尚未開放…） */}
      {error && (
        <div
          role="alert"
          aria-live="polite"
          className="slab border border-vital/50 bg-vital/10 px-4 py-3"
        >
          <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-red-300">
            <AlertCircle size={14} /> 提交失敗
          </div>
          <p className="mt-2 text-sm leading-relaxed text-red-200">{error}</p>
          <p className="mt-2 text-xs text-red-200/70">
            請修正後重新提交；若持續失敗請稍後再試。
          </p>
        </div>
      )}

      {/* 成功（凍結文案 §5-5） */}
      {success && (
        <div
          role="status"
          aria-live="polite"
          className="slab border border-emerald-500/40 bg-emerald-500/10 px-4 py-3"
        >
          <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-emerald-300">
            <CheckCircle2 size={14} /> 已送出
          </div>
          <p className="mt-2 text-sm leading-relaxed text-emerald-200">{success}</p>
          {(droppedRuns || droppedMetrics) && (
            <div className="mt-3 space-y-2 border-t border-amber-500/35 pt-3">
              <div className="space-y-1 text-xs leading-relaxed text-amber-200">
                {droppedRuns && <p>{DROPPED_RUNS_HINT}</p>}
                {droppedMetrics && <p>{DROPPED_METRICS_HINT}</p>}
              </div>
              <button
                type="button"
                onClick={() => {
                  router.push("/hyrox/results?ok=1");
                  router.refresh();
                }}
                className="btn-base btn-vital btn-slab min-h-11 text-sm"
              >
                查看完賽成績榜
              </button>
            </div>
          )}
          <div className="mt-3 flex items-baseline justify-between gap-3 border-t border-emerald-500/25 pt-2 text-xs text-emerald-200/80">
            <span>目前狀態</span>
            <span className="stat-figure text-xs">待後台確認</span>
          </div>
        </div>
      )}

      {/* 載入：階段式進度（同 RunUploadForm） */}
      {pending && (
        <div
          role="status"
          aria-live="polite"
          className="slab border border-cobalt/40 bg-cobalt/10 px-4 py-3"
        >
          <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-blue-200">
            <Loader2 size={14} className="animate-spin" />
            {stage === "idle" ? "準備中" : STAGE_TEXT[stage].step}
          </div>
          <div className="mt-2 text-sm text-blue-100">
            {stage === "idle" ? "正在準備檔案…" : STAGE_TEXT[stage].title}
          </div>
          <div className="meter mt-3">
            <div
              className="meter-fill"
              style={{ width: stage === "submit" ? "88%" : "45%" }}
            />
          </div>
          {slow && (
            <p className="mt-2 text-xs text-blue-200/80">
              照片較大或網路較慢時會需要多一點時間，請保持頁面開啟不要關閉。
            </p>
          )}
        </div>
      )}

      {/* ===== 01 項目：比賽類別（選擇卡 2 欄；單人／隊伍分組） ===== */}
      <div id={anchorId("division_code")} className={BLOCK_CLASS}>
        <p className={LABEL_CLASS} id="division-group-label">
          <StepNo n="01" />
          <span className="min-w-0 break-words">比賽類別</span>
        </p>
        <div
          role="group"
          aria-labelledby="division-group-label"
          className="mt-2 space-y-4"
        >
          {soloDivisions.length > 0 && (
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-white/40">
                單人
              </p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {soloDivisions.map((d) => (
                  <DivisionCard
                    key={d.code}
                    division={d}
                    active={division?.code === d.code}
                    invalid={!!fieldErrors.division_code}
                    onClick={() => pickDivision(d)}
                  />
                ))}
              </div>
            </div>
          )}
          {teamDivisions.length > 0 && (
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-white/40">
                隊伍
              </p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {teamDivisions.map((d) => (
                  <DivisionCard
                    key={d.code}
                    division={d}
                    active={division?.code === d.code}
                    invalid={!!fieldErrors.division_code}
                    onClick={() => pickDivision(d)}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
        <FieldError message={fieldErrors.division_code} id="err-division_code" />
      </div>

      {/* ===== 01.5 運動員姓名（ISSUE-85） =====
          位置：01 項目之後、02 完賽時間之前。
          欄數跟隨 team_size（1／2／4），切換類別時由 pickDivision 重設。 */}
      <div id={anchorId("athlete_name")} className={BLOCK_CLASS}>
        <label className={LABEL_CLASS} htmlFor="athlete-0">
          <span className="min-w-0 break-words">
            {athleteNames.length > 1 ? "運動員 1 姓名" : "運動員姓名"}
          </span>
        </label>
        <div className="mt-2 space-y-2">
          {athleteNames.map((name, i) => (
            <div key={`athlete-${i}`}>
              {(athleteNames.length > 1 || i > 0) && (
                <label className="sr-only" htmlFor={`athlete-${i}`}>
                  {`運動員 ${i + 1} 姓名`}
                </label>
              )}
              <input
                id={`athlete-${i}`}
                name={`athlete-${i}`}
                type="text"
                value={name}
                onChange={(e) => {
                  const next = [...athleteNames];
                  next[i] = e.target.value;
                  setAthleteNames(next);
                }}
                maxLength={40}
                required
                placeholder={athleteNames.length > 1 ? `運動員 ${i + 1} 姓名` : ""}
                aria-invalid={!!fieldErrors.athlete_name}
                aria-describedby={fieldErrors.athlete_name ? "err-athlete_name" : undefined}
                className={`field min-h-11 ${fieldErrors.athlete_name ? "border-vital" : ""}`}
              />
            </div>
          ))}
        </div>
        <FieldError message={fieldErrors.athlete_name} id="err-athlete_name" />
      </div>

      {/* ===== 02 完賽時間：固定分:秒（只填數字，冒號自動插入）
          例：1 小時 15 分 30 秒 → 75:30；手機與桌面同一個欄位，不再拆 時／分／秒。 */}
      <div id={anchorId("finish_time")} className={BLOCK_CLASS}>
        <label className={LABEL_CLASS} htmlFor="finish-time">
          <StepNo n="02" />
          <span className="min-w-0 break-words">完賽時間</span>
        </label>
        <div className="mt-2 max-w-[240px]">
          <TimeMaskInput
            id="finish-time"
            name="finish-time"
            value={finishInput}
            onChange={(v) => {
              setFinishInput(v);
              // 一改完賽時間就清掉上一次的欄位錯誤，否則改對了紅字仍然掛住
              setFieldErrors((prev) =>
                prev.finish_time ? { ...prev, finish_time: undefined } : prev
              );
            }}
            invalid={!!fieldErrors.finish_time}
            maxDigits={6}
            allowHours
            maxSeconds={DURATION_MAX_SECONDS}
            showConversion
            ariaDescribedBy={fieldErrors.finish_time ? "err-finish_time" : undefined}
            className={`field h-12 w-full px-3 text-[22px] md:text-2xl ${
              fieldErrors.finish_time ? "border-vital" : ""
            }`}
          />
        </div>
        <FieldError message={fieldErrors.finish_time} id="err-finish_time" />
        <p className="mt-1.5 text-xs text-white/60">
          可填「分:秒」（例：75:30）或「時:分:秒」（例：1:15:30），只填數字、冒號會自動加入；
          上限 24 小時（23:59:59）。
        </p>
      </div>

      {/* ===== 03 賽事＋日期 ===== */}
      <div className={BLOCK_CLASS}>
        <div className="grid gap-5 sm:grid-cols-2">
          <div id={anchorId("race_name")}>
            <label className={LABEL_CLASS} htmlFor="race_name">
              <StepNo n="03" />
              <span className="min-w-0 break-words">賽事名稱</span>
            </label>
            {racesUnavailable ? (
              /* 降級：賽事名單未就緒（API 404／500／空清單）→ 原本的自由文字輸入，
                 已輸入的內容原樣保留，不讓表單卡死 */
              <input
                id="race_name"
                name="race_name"
                type="text"
                value={raceName}
                onChange={(e) => setRaceName(e.target.value)}
                maxLength={80}
                required
                placeholder="例：2026 HYROX 廣州站"
                aria-invalid={!!fieldErrors.race_name}
                aria-describedby={fieldErrors.race_name ? "err-race_name" : undefined}
                className={`field min-h-11 ${fieldErrors.race_name ? "border-vital" : ""}`}
              />
            ) : (
              <>
                <select
                  id="race_name"
                  name="race_name"
                  value={raceId}
                  onChange={(e) => pickRace(e.target.value)}
                  required
                  /* 載入中 disabled（不新增 spinner 文案）；有資料才可選 */
                  disabled={races === null}
                  aria-invalid={!!fieldErrors.race_name}
                  aria-describedby={
                    fieldErrors.race_name ? "err-race_name" : undefined
                  }
                  className={`field min-h-11 ${fieldErrors.race_name ? "border-vital" : ""}`}
                >
                  <option value="">—</option>
                  {(races ?? []).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                  {/* D：名單沒有這場賽事時可自行輸入（此時不送 race_id） */}
                  <option value="__manual__">其他（自行輸入）</option>
                </select>

                {raceId === "__manual__" && (
                  <>
                    <label className="label mt-2" htmlFor="race_name_manual">
                      自行輸入賽事名稱
                    </label>
                    <input
                      id="race_name_manual"
                      name="race_name_manual"
                      type="text"
                      value={raceName}
                      onChange={(e) => setRaceName(e.target.value)}
                      maxLength={80}
                      required
                      placeholder="例：2026 HYROX 廣州站"
                      aria-invalid={!!fieldErrors.race_name}
                      aria-describedby={fieldErrors.race_name ? "err-race_name" : undefined}
                      className={`field min-h-11 ${fieldErrors.race_name ? "border-vital" : ""}`}
                    />
                  </>
                )}
                <p className="mt-1.5 text-xs text-white/60">
                  找不到你的賽事？請聯絡管理員
                </p>
              </>
            )}
            <FieldError message={fieldErrors.race_name} id="err-race_name" />
          </div>

          <div id={anchorId("race_date")}>
            <label className={LABEL_CLASS} htmlFor="race_date">
              <span className="min-w-0 break-words">比賽日期</span>
            </label>
            <input
              id="race_date"
              name="race_date"
              type="date"
              value={raceDate}
              ref={dateInputRef}
              onChange={(e) => setRaceDate(e.target.value)}
              required
              aria-invalid={!!fieldErrors.race_date}
              aria-describedby={fieldErrors.race_date ? "err-race_date" : undefined}
              className={`field min-h-11 ${fieldErrors.race_date ? "border-vital" : ""}`}
            />
            <FieldError message={fieldErrors.race_date} id="err-race_date" />
          </div>

          {/* 年齡組別（選填）：站主 2026-12-02 指定，格式 NN-NN */}
          <div id={anchorId("age_group")}>
            <label className={LABEL_CLASS} htmlFor="age_group">
              <span className="min-w-0 break-words">年齡組別（選填）</span>
            </label>
            <input
              id="age_group"
              name="age_group"
              type="text"
              /* 格式需要 "-"、"+"、"U"：不能用 numeric，否則手機數字鍵盤打不出來。 */
              inputMode="text"
              autoComplete="off"
              value={ageGroup}
              onChange={(e) => setAgeGroup(e.target.value)}
              onBlur={() => {
                // 3539 → 35-39、u40 → U40；其餘原樣留給驗證器報人話錯誤
                const formatted = formatAgeGroupInput(ageGroup);
                if (formatted !== ageGroup) setAgeGroup(formatted);
              }}
              placeholder="例：35-39、U40、40+"
              aria-invalid={!!fieldErrors.age_group}
              aria-describedby={fieldErrors.age_group ? "err-age_group" : undefined}
              className={`field min-h-11 ${fieldErrors.age_group ? "border-vital" : ""}`}
            />
            <FieldError message={fieldErrors.age_group} id="err-age_group" />
          </div>
        </div>
      </div>

      {/* ===== 04 8 站分段（選填）：摺疊預設收起 =====
          工單 §四-1：位置固定在「03 賽事＋日期」之後、「截圖」之前；
          不展開完全不影響提交（選填）。展開後桌面兩欄、手機單欄，
          每列＝序號＋英文站名（主）＋中文小字＋固定寬度時間輸入框。 */}
      <div id={anchorId("station_splits")} className={BLOCK_CLASS}>
        <button
          type="button"
          onClick={() => setStationOpen((v) => !v)}
          aria-expanded={stationOpen}
          aria-controls="station-splits-panel"
          className="flex w-full min-h-11 items-center justify-between gap-3 text-left transition hover:opacity-90"
        >
          <span className="flex min-w-0 items-start gap-2">
            <StepNo n="04" />
            <span className="min-w-0">
              <span className="block break-words text-sm font-bold text-white/85">
                {stationState.count > 0
                  ? `8 站分段：已填 ${stationState.count} / 8`
                  : "8 站分段（選填）"}
              </span>
              {stationState.count === 0 && (
                <span className="mt-0.5 block break-words text-xs text-white/50">
                  未填（可留空）
                </span>
              )}
            </span>
          </span>
          <ChevronDown
            size={18}
            aria-hidden
            className={`flex-none text-white/50 transition-transform ${stationOpen ? "rotate-180" : ""}`}
          />
        </button>

        {stationOpen && (
          <div
            id="station-splits-panel"
            className="mt-3 grid gap-2 sm:grid-cols-2"
          >
            {HYROX_STATIONS.map((s) => (
              <div
                key={s.code}
                className="flex min-w-0 items-center gap-2 border border-[var(--line-fine)] bg-black/20 px-2 py-1.5"
              >
                <span
                  aria-hidden
                  className="tnum w-5 flex-none text-[11px] font-bold text-white/35"
                >
                  {String(s.order).padStart(2, "0")}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-[13px] font-semibold leading-snug text-white/85">
                    {s.en}
                  </span>
                  <span className="block break-words text-[11px] leading-snug text-white/45">
                    {s.zh}
                  </span>
                </span>
                <label className="sr-only" htmlFor={`station-${s.code}`}>
                  {s.en}（{s.zh}）時間
                </label>
                <TimeMaskInput
                  id={`station-${s.code}`}
                  name={`station-${s.code}`}
                  value={stationInput[s.code] ?? ""}
                  onChange={(v) =>
                    setStationInput((prev) => ({ ...prev, [s.code]: v }))
                  }
                  onBlur={() => normalizeStationField(s.code)}
                  maxSeconds={STATION_MAX_SECONDS}
                  className="field h-11 w-[86px] flex-none px-2 text-sm"
                />
              </div>
            ))}
          </div>
        )}

        {stationOpen && (
          <p className="mt-2 text-xs leading-relaxed text-white/55">
            固定「分:秒」：只填數字，冒號自動加入（例：6:30）；秒數須 00–59，
            單站上限 40:00，超出即時擋下、不會留在框內。
          </p>
        )}

        <FieldError message={fieldErrors.station_splits} id="err-station_splits" />
      </div>

      {/* ===== 05 跑步分段（選填，2026-12-01）：Avg Run ＋ Run 1–8 =====
          與 04 8 站同一套摺疊樣式與解析（parseStationTime / formatStationTime），
          桌面兩欄、手機單欄；未填完全不影響提交。 */}
      <div id={anchorId("run_splits")} className={BLOCK_CLASS}>
        <button
          type="button"
          onClick={() => setRunOpen((v) => !v)}
          aria-expanded={runOpen}
          aria-controls="run-splits-panel"
          className="flex w-full min-h-11 items-center justify-between gap-3 text-left transition hover:opacity-90"
        >
          <span className="flex min-w-0 items-start gap-2">
            <StepNo n="05" />
            <span className="min-w-0">
              <span className="block break-words text-sm font-bold text-white/85">
                {runState.count > 0
                  ? `跑步分段：已填 ${runState.count} / 8`
                  : "跑步分段（選填）"}
              </span>
              {runState.count === 0 && (
                <span className="mt-0.5 block break-words text-xs text-white/50">
                  未填（可留空）
                </span>
              )}
            </span>
          </span>
          <ChevronDown
            size={18}
            aria-hidden
            className={`flex-none text-white/50 transition-transform ${runOpen ? "rotate-180" : ""}`}
          />
        </button>

        {runOpen && (
          <div id="run-splits-panel" className="mt-3 grid gap-2 sm:grid-cols-2">
            {/* Avg Run：跨兩欄，放在 8 段之前 */}
            <div className="flex min-w-0 items-center gap-2 border border-[var(--line-fine)] bg-black/20 px-2 py-1.5 sm:col-span-2">
              <span aria-hidden className="tnum w-5 flex-none text-[11px] font-bold text-white/35">
                00
              </span>
              <span className="min-w-0 flex-1">
                <span className="block break-words text-[13px] font-semibold leading-snug text-white/85">
                  Avg Run
                </span>
                <span className="block break-words text-[11px] leading-snug text-white/45">
                  平均跑段
                </span>
              </span>
              <label className="sr-only" htmlFor="avg-run">
                Avg Run（平均跑段）時間
              </label>
              <TimeMaskInput
                id="avg-run"
                name="avg-run"
                value={avgRunInput}
                onChange={setAvgRunInput}
                onBlur={() => {
                  if (isIncompleteMaskedValue(avgRunInput)) return;
                  const parsed = parseStationTime(avgRunInput);
                  if (parsed.state !== "ok") return;
                  if (parsed.seconds < RUN_MIN_SECONDS || parsed.seconds > RUN_MAX_SECONDS) return;
                  setAvgRunInput(formatStationTime(parsed.seconds));
                }}
                maxSeconds={RUN_MAX_SECONDS}
                className="field h-11 w-[86px] flex-none px-2 text-sm"
              />
            </div>

            {RUN_SPLIT_CODES.map((code, i) => {
              const label = RUN_SPLIT_LABELS[code];
              return (
                <div
                  key={code}
                  className="flex min-w-0 items-center gap-2 border border-[var(--line-fine)] bg-black/20 px-2 py-1.5"
                >
                  <span aria-hidden className="tnum w-5 flex-none text-[11px] font-bold text-white/35">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-[13px] font-semibold leading-snug text-white/85">
                      {label?.en ?? code}
                    </span>
                    <span className="block break-words text-[11px] leading-snug text-white/45">
                      {label?.zh ?? ""}
                    </span>
                  </span>
                  <label className="sr-only" htmlFor={`run-${code}`}>
                    {label?.en ?? code} 時間
                  </label>
                  <TimeMaskInput
                    id={`run-${code}`}
                    name={`run-${code}`}
                    value={runInput[code] ?? ""}
                    onChange={(v) =>
                      setRunInput((prev) => ({ ...prev, [code]: v }))
                    }
                    onBlur={() => normalizeRunField(code)}
                    maxSeconds={RUN_MAX_SECONDS}
                    className="field h-11 w-[86px] flex-none px-2 text-sm"
                  />
                </div>
              );
            })}
          </div>
        )}

        {runOpen && (
          <p className="mt-2 text-xs leading-relaxed text-white/55">
            固定「分:秒」：只填數字，冒號自動加入（例：4:15）；秒數須 00–59。
          </p>
        )}

        {/* 最快：只在 8/8 齊全時顯示（只填 3 段說「最快」會誤導） */}
        {runState.count === RUN_SPLIT_CODES.length && runState.fastest && (
          <p className="mt-2 text-xs text-white/60">
            最快：{RUN_SPLIT_LABELS[runState.fastest.code]?.en ?? runState.fastest.code}
            （{formatRunTime(runState.fastest.seconds)}）
          </p>
        )}

        <FieldError message={fieldErrors.run_splits} id="err-run_splits" />

        {/* 後端回報「DB 還沒有跑步欄位」時提示（文案常數，待批准） */}
        {droppedRuns && (
          <p className="mt-1.5 text-xs text-amber-300/80">{DROPPED_RUNS_HINT}</p>
        )}
      </div>

      {/* ===== 完賽數據（選填，ISSUE-86）：排名／時間構成／配速 =====
          與 04／05 同一套摺疊樣式；六欄全空完全不影響提交（不送 extra_metrics）。
          排名只有 OCR 抽不到 → 一律手動；時間構成可由 OCR 預填（可改）。 */}
      <div id={anchorId("extra_metrics")} className={BLOCK_CLASS}>
        <button
          type="button"
          onClick={() => setMetricsOpen((v) => !v)}
          aria-expanded={metricsOpen}
          aria-controls="extra-metrics-panel"
          className="flex w-full min-h-11 items-center justify-between gap-3 text-left transition hover:opacity-90"
        >
          <span className="min-w-0">
            {/* 編號跟實際渲染的區塊走（隊伍組多一個隊伍區塊），與截圖區同一套規則 */}
            <StepNo n={isTeam ? "07" : "06"} />
            <span className="block break-words text-sm font-bold text-white/85">
              {metricState.filled > 0
                ? `完賽數據：已填 ${metricState.filled} / ${EXTRA_METRIC_KEYS.length}`
                : "完賽數據（選填）"}
            </span>
            {metricState.filled === 0 && (
              <span className="mt-0.5 block break-words text-xs text-white/50">
                排名・跑步／站點／Roxzone・平均配速（可留空）
              </span>
            )}
          </span>
          <ChevronDown
            size={18}
            aria-hidden
            className={`flex-none text-white/50 transition-transform ${metricsOpen ? "rotate-180" : ""}`}
          />
        </button>

        {metricsOpen && (
          <div id="extra-metrics-panel" className="mt-3 grid gap-2 sm:grid-cols-2">
            {EXTRA_METRIC_KEYS.map((key) => {
              const isRank = key === "ov_rank" || key === "ag_rank";
              const err = metricState.errors[key];
              return (
                <div
                  key={key}
                  className="flex min-w-0 flex-col gap-1 border border-[var(--line-fine)] bg-black/20 px-2.5 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <label
                      className="min-w-0 flex-1 break-words text-[12px] font-semibold leading-snug text-white/85"
                      htmlFor={`metric-${key}`}
                    >
                      {EXTRA_METRIC_LABELS[key]}
                    </label>
                    {isRank ? (
                      <input
                        id={`metric-${key}`}
                        name={`metric-${key}`}
                        type="text"
                        inputMode="numeric"
                        autoComplete="off"
                        value={metricInput[key] ?? ""}
                        onChange={(e) =>
                          setMetricInput((prev) => ({ ...prev, [key]: e.target.value }))
                        }
                        onBlur={() => normalizeMetricField(key)}
                        placeholder={EXTRA_METRIC_PLACEHOLDERS[key]}
                        maxLength={6}
                        aria-invalid={err ? true : undefined}
                        aria-describedby={err ? `err-metric-${key}` : undefined}
                        className={`field tnum h-10 w-[104px] flex-none px-2 text-center text-sm ${err ? "border-vital" : ""}`}
                      />
                    ) : (
                      <TimeMaskInput
                        id={`metric-${key}`}
                        name={`metric-${key}`}
                        value={metricInput[key] ?? ""}
                        onChange={(v) =>
                          setMetricInput((prev) => ({ ...prev, [key]: v }))
                        }
                        onBlur={() => normalizeMetricField(key)}
                        invalid={!!err}
                        maxDigits={key === "avg_pace_seconds_per_km" ? 4 : 6}
                        maxSeconds={key === "avg_pace_seconds_per_km" ? 3600 : DURATION_MAX_SECONDS}
                        ariaDescribedBy={err ? `err-metric-${key}` : undefined}
                        className={`field h-10 w-[104px] flex-none px-2 text-sm ${err ? "border-vital" : ""}`}
                      />
                    )}
                  </div>
                  <p className="break-words text-[10px] leading-snug text-white/40">
                    {EXTRA_METRIC_HINTS[key]}
                  </p>
                  {err && (
                    <p id={`err-metric-${key}`} role="alert" className="break-words text-[11px] text-red-300">
                      {err}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <FieldError message={fieldErrors.extra_metrics} id="err-extra_metrics" />

        {/* 後端回報「DB 還沒有完賽數據欄位」時提示（同一套 dropped 機制） */}
        {droppedMetrics && (
          <p className="mt-1.5 text-xs text-amber-300/80">{DROPPED_METRICS_HINT}</p>
        )}
      </div>

      {/* ===== 06 截圖＋備註（同 /run 的選圖 → 預覽 → 壓縮上傳） =====
          編號跟著「實際渲染的區塊」走：單人組沒有隊伍區塊，截圖就是 05，
          否則畫面會出現 01／02／03／04／06 跳號，看起來像漏了一個必填區塊。 */}
      <div className={`${BLOCK_CLASS} space-y-5`}>
        <div id={anchorId("image_path")}>
          <label className={LABEL_CLASS} htmlFor="result-screenshot">
            <StepNo n={isTeam ? "08" : "07"} />
            <span className="min-w-0 break-words">完賽證明截圖</span>
          </label>

          <input
            ref={fileRef}
            id="result-screenshot"
            name="result-screenshot"
            type="file"
            accept={RULES.ALLOWED_IMAGE_TYPES.join(",")}
            required
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) {
                setSelectedFile(null);
                setPreview(null);
                setFileName("");
                return;
              }
              setSelectedFile(f);
              setFileName(f.name);
              setPreview(URL.createObjectURL(f));
              setFieldErrors((prev) => ({ ...prev, image_path: undefined }));
            }}
          />

          {preview ? (
            <div className="slab overflow-hidden border border-[var(--line-fine)] bg-black/30">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={preview}
                alt="截圖預覽"
                className="max-h-64 w-full object-contain"
              />
              <div className="flex items-center justify-between gap-3 border-t border-[var(--line-fine)] px-3 py-2">
                <span className="min-w-0 truncate text-xs text-white/70">
                  {fileName}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setPreview(null);
                    setSelectedFile(null);
                    setFileName("");
                    if (fileRef.current) fileRef.current.value = "";
                  }}
                  className="clip-slab inline-flex min-h-11 flex-none items-center gap-1 border border-cobalt/40 bg-white/5 px-3 text-xs text-white/80 transition hover:border-cobalt hover:bg-white/10"
                  aria-label="移除圖片"
                >
                  <X size={14} /> 移除
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              aria-describedby={fieldErrors.image_path ? "err-image_path" : undefined}
              className={`slab flex w-full flex-col items-center gap-2 border border-dashed px-4 py-9 text-center transition hover:border-cobalt-bright hover:bg-black/40 ${
                fieldErrors.image_path
                  ? "border-vital bg-vital/[0.04]"
                  : "border-white/25 bg-black/20"
              }`}
            >
              <ImagePlus size={28} className="text-white/70" />
              <span className="text-sm font-semibold text-white/75">
                點擊上傳完賽證明截圖
              </span>
              <span className="text-xs text-white/60">
                {UPLOAD_LIMIT_HINT}
              </span>
            </button>
          )}
          <FieldError message={fieldErrors.image_path} id="err-image_path" />
        </div>


        {/* ===== OCR 自動辨識：完賽證明（2026-12-01／2026-12-03 拆成兩顆按鈕） =====
            圖片完全不外傳：tesseract.js 在瀏覽器內用 WASM 跑，
            資產自架在 /public/tesseract。按鈕只在「已選完賽證明」後出現；
            這顆只送第一張（runOcr(selectedFile, null)），不會碰到項目時間截圖。 */}
        {selectedFile && (
          <div className="mt-3 space-y-3">
            <button
              type="button"
              onClick={() => void runOcrNow("proof")}
              disabled={ocrRunning}
              aria-label="自動辨識完賽證明截圖：完賽時間、賽事、類別、年齡組與分段"
              className="clip-slab inline-flex min-h-11 items-center gap-2 border border-cobalt/45 bg-cobalt/[0.06] px-4 text-sm font-semibold text-white/85 transition hover:border-cobalt hover:bg-cobalt/15 disabled:opacity-60"
            >
              {ocrPhaseByScope.proof === "running" ? (
                <Loader2 size={15} className="animate-spin" />
              ) : null}
              自動辨識（完賽時間）
            </button>

            {ocrPhaseByScope.proof === "running" && (
              <p className="text-xs text-white/60">
                辨識中…（首次需下載約 6MB，之後會快取）
              </p>
            )}

            {ocrPhaseByScope.proof === "fail" && (
              <p className="text-xs text-white/60">無法辨識，請手動填寫</p>
            )}

            {renderOcrPanel("proof")}
          </div>
        )}

        {/* 第二張圖：項目時間截圖（選填，2026-12-01 A2）
            與完賽證明同一個上傳器、同一個私有桶；用途是讓管理員核對分段原圖，
            同時餵 OCR 的 Pass B（表格）。按鈕文字直接沿用已批准的標籤，
            不另外造新句。 */}
        <div id="result-field-split_image_path" className="mt-4">
          <label className={LABEL_CLASS} htmlFor="result-split-screenshot">
            <span className="min-w-0 break-words">項目時間截圖（選填）</span>
          </label>

          <input
            ref={splitRef}
            id="result-split-screenshot"
            name="result-split-screenshot"
            type="file"
            accept={RULES.ALLOWED_IMAGE_TYPES.join(",")}
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) {
                setSplitFile(null);
                setSplitPreview(null);
                setSplitFileName("");
                return;
              }
              setSplitFile(f);
              setSplitFileName(f.name);
              setSplitPreview(URL.createObjectURL(f));
            }}
          />

          {splitPreview ? (
            <div className="slab mt-2 overflow-hidden border border-[var(--line-fine)] bg-black/30">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={splitPreview}
                alt="項目時間截圖預覽"
                className="max-h-64 w-full object-contain"
              />
              <div className="flex items-center justify-between gap-3 border-t border-[var(--line-fine)] px-3 py-2">
                <span className="min-w-0 truncate text-xs text-white/70">{splitFileName}</span>
                <button
                  type="button"
                  onClick={() => {
                    setSplitPreview(null);
                    setSplitFile(null);
                    setSplitFileName("");
                    if (splitRef.current) splitRef.current.value = "";
                  }}
                  className="clip-slab inline-flex min-h-11 flex-none items-center gap-1 border border-cobalt/40 bg-white/5 px-3 text-xs text-white/80 transition hover:border-cobalt hover:bg-white/10"
                  aria-label="移除圖片"
                >
                  <X size={14} /> 移除
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => splitRef.current?.click()}
              className="slab mt-2 flex w-full flex-col items-center gap-2 border border-dashed border-white/25 bg-black/20 px-4 py-6 text-center transition hover:border-cobalt-bright hover:bg-black/40"
            >
              <ImagePlus size={22} className="text-white/70" />
              <span className="text-sm font-semibold text-white/75">項目時間截圖（選填）</span>
              <span className="text-xs text-white/60">{UPLOAD_LIMIT_HINT}</span>
            </button>
          )}
          {/* ===== OCR 自動辨識：項目時間截圖（2026-12-03 新增） =====
              只送第二張（runOcr(null, splitFile)）：只寫分段相關欄位，
              不會覆寫完賽證明那顆辨識到的完賽時間／賽事／類別／年齡組。 */}
          {splitFile && (
            <div className="mt-3 space-y-3">
              <button
                type="button"
                onClick={() => void runOcrNow("split")}
                disabled={ocrRunning}
                aria-label="自動辨識項目時間截圖：均速、8 站分段、Roxzone 與 8 段跑步"
                className="clip-slab inline-flex min-h-11 items-center gap-2 border border-cobalt/45 bg-cobalt/[0.06] px-4 text-sm font-semibold text-white/85 transition hover:border-cobalt hover:bg-cobalt/15 disabled:opacity-60"
              >
                {ocrPhaseByScope.split === "running" ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : null}
                自動辨識（項目時間與分段）
              </button>

              {ocrPhaseByScope.split === "running" && (
                <p className="text-xs text-white/60">
                  辨識中…（首次需下載約 6MB，之後會快取）
                </p>
              )}

              {ocrPhaseByScope.split === "fail" && (
                <p className="text-xs text-white/60">無法辨識，請手動填寫</p>
              )}

              {renderOcrPanel("split")}
            </div>
          )}

        </div>

      {/* 隊伍＋隊友（team_size>1 才渲染）：站主指定搬到 06 截圖區塊內、
          項目時間截圖之下；所有欄位一律選填，不再擋提交。 */}
      {isTeam && (
        <div className="mt-5 space-y-5 border-t border-[var(--line-fine)] pt-5">
          <div id={anchorId("team_name")}>
            <label className={LABEL_CLASS} htmlFor="team_name">
              <span className="min-w-0 break-words">隊伍名稱</span>
            </label>
            <input
              id="team_name"
              name="team_name"
              type="text"
              value={teamName}
              onChange={(e) => setTeamName(e.target.value)}
              maxLength={60}
              placeholder="例：MSW A 隊"
              aria-invalid={!!fieldErrors.team_name}
              aria-describedby={fieldErrors.team_name ? "err-team_name" : undefined}
              className={`field min-h-11 ${fieldErrors.team_name ? "border-vital" : ""}`}
            />
            <FieldError message={fieldErrors.team_name} id="err-team_name" />
          </div>

        </div>
      )}

      </div>

      {/* 送出（凍結文案 §5-5：提交按鈕） */}
      <button
        type="submit"
        disabled={pending}
        className="btn-base btn-vital btn-slab min-h-11 w-full"
      >
        {pending ? (
          <>
            <Loader2 size={17} className="animate-spin" /> 提交中…
          </>
        ) : (
          <>
            <UploadCloud size={17} /> 提交完賽成績
          </>
        )}
      </button>

      <p className="border-t border-[var(--line-fine)] pt-4 text-xs leading-relaxed text-white/60">
        提交後狀態為「待確認」，由管理員核對截圖與成績；確認後就會出現在完賽排行榜。
      </p>
    </form>
  );
}

/** 類別選擇卡（2 欄 grid 的一格；點選即高亮，§1.6） */
function DivisionCard({
  division,
  active,
  invalid,
  onClick,
}: {
  division: ResultDivisionOption;
  active: boolean;
  invalid: boolean;
  onClick: () => void;
}) {
  return (
    <button
      id={`division-${division.code}`}
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`slab min-h-11 w-full border px-3 py-2.5 text-left text-sm transition ${
        active
          ? "border-cobalt bg-cobalt/15 font-bold text-white"
          : invalid
            ? "border-vital/70 bg-white/[0.03] text-white/75 hover:border-white/30"
            : "border-white/15 bg-white/[0.03] text-white/75 hover:border-white/30"
      }`}
    >
      <span className="block break-words leading-snug">{division.label}</span>
      {divisionEn(division.code, division.label) && (
        <span className="mt-0.5 block text-[10px] leading-tight text-white/45">
          {divisionEn(division.code, division.label)}
        </span>
      )}
      <span
        aria-hidden
        className={`mt-1 block text-[10px] font-semibold uppercase tracking-[0.14em] ${
          active ? "text-accent-blue" : "text-white/40"
        }`}
      >
        {division.team_size === 1 ? "單人" : `${division.team_size} 人組`}
      </span>
    </button>
  );
}

/** 欄位級錯誤（§5-6 凍結訊息；紅字顯示在欄位下方） */
function FieldError({ message, id }: { message?: string; id: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="mt-1.5 text-xs text-red-300">
      {message}
    </p>
  );
}

/**
 * 05 區塊的「後端把跑步欄位剝掉」提示。
 * 文案由 team-lead 指定方向、尚未逐字批准，先做成常數方便一次改。
 */
const DROPPED_RUNS_HINT = "跑步分段暫未開放儲存（資料庫尚未更新）";

/**
 * 完賽數據（ISSUE-86）被後端剝掉時的提示。
 * 與上面同一套 dropped 機制，只多這一句；文案待 team-lead 逐字批准。
 */
const DROPPED_METRICS_HINT = "完賽數據暫未開放儲存（資料庫尚未更新）";
