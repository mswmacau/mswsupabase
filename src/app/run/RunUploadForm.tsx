"use client";

/**
 * src/app/run/RunUploadForm.tsx — 跑步紀錄上傳（需求 D 根因修復，FE-18）
 *
 * 改造重點（SPEC-R6.md §2.8、§3.2）：
 *  - 選圖後「瀏覽器壓縮 → 直傳 Supabase Storage → 只把 image_path 以 JSON POST /api/runs」
 *  - 檔案位元組不再經過 Vercel（4.5MB 限制徹底失效）
 *  - Storage 上傳失敗顯示 Supabase 的中文錯誤（不是「網路錯誤」）
 *  - 收到非 JSON 回應顯示「伺服器回應異常（HTTP {status}），請稍後再試。」
 *  - HEIC 直接顯示指定提示
 */

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  ImagePlus,
  Loader2,
  UploadCloud,
  X,
} from "lucide-react";
import { RULES } from "@/lib/config";
import { DEFAULT_PAGES, type SitePageRun } from "@/lib/content";
import { currentMonth, monthLabel, recentMonths } from "@/lib/utils";
import { uploadImageFile } from "@/lib/upload";
import { postJson } from "@/lib/fetch-json";

/** 上傳階段：讓進度有層次，而不是只有一個轉圈 */
type Stage = "idle" | "upload" | "submit";

const STAGE_TEXT: Record<Exclude<Stage, "idle">, { step: string; title: string }> = {
  upload: { step: "Step 01 / 02", title: "壓縮並上傳截圖" },
  submit: { step: "Step 02 / 02", title: "送出紀錄至後台" },
};

export function RunUploadForm({
  labels = DEFAULT_PAGES.run,
}: {
  labels?: SitePageRun;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [stage, setStage] = useState<Stage>("idle");
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // ISSUE-71：錯誤區塊在表單頂部，使用者在底部按提交時看不到 → 自動捲回並聚焦
  const errorRef = useRef<HTMLDivElement | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ km?: string; note?: string }>({});
  const [preview, setPreview] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string>("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  // 釋放 preview 的 object URL，避免記憶體洩漏
  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [preview]);

  // 超過 3 秒改給文字說明，而不是讓使用者只看轉圈（重設在事件處理器裡做）
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(t);
  }, [pending]);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    const kmRaw = (e.currentTarget.elements.namedItem("km") as HTMLInputElement)?.value;
    const periodMonth = (e.currentTarget.elements.namedItem("period_month") as HTMLSelectElement)?.value;
    const noteRaw = (e.currentTarget.elements.namedItem("note") as HTMLInputElement)?.value;

    /*
     * 表單加了 noValidate：不再讓瀏覽器用（可能是英文的）原生氣泡擋提交，
     * 公里數與備註一律由這裡用繁中逐欄錯誤處理。
     * 公里數口徑與 DB numeric(8,2)、API 上限一致：0.01–200，最多兩位小數。
     */
    const nextErrors: { km?: string; note?: string } = {};
    const kmText = String(kmRaw ?? "").trim();
    let km = Number.NaN;
    if (kmText === "") {
      nextErrors.km = "請填寫公里數。";
    } else if (!/^\d+(\.\d{1,2})?$/.test(kmText)) {
      nextErrors.km = "公里數只可填數字，最多兩位小數（例：5.25）。";
    } else {
      km = Number(kmText);
      if (km < 0.01 || km > RULES.MAX_KM_PER_SUBMISSION) {
        nextErrors.km = `公里數需介於 0.01–${RULES.MAX_KM_PER_SUBMISSION}。`;
      }
    }

    const note = String(noteRaw ?? "").trim();
    if (note.length > 200) {
      nextErrors.note = "備註最多 200 個字。";
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      setError("請先修正以下欄位。");
      return;
    }
    setFieldErrors({});

    if (!selectedFile) {
      setError("請先上傳跑步紀錄截圖。");
      return;
    }

    setPending(true);
    setSlow(false);
    setStage("upload");
    try {
      // 1) 壓縮 → 直傳 Storage，回傳 image_path（失敗會拋出中文錯誤）
      const imagePath = await uploadImageFile(selectedFile, "run");

      // 2) 只把 path 以 JSON 送 API（不再送整張圖）
      setStage("submit");
      const res = await postJson<{ ok: true; message?: string }>("/api/runs", {
        km,
        period_month: periodMonth,
        image_path: imagePath,
        note: note === "" ? null : note,
      });

      setSuccess(res.message ?? "已提交，等待後台確認。");
      formRef.current?.reset();
      setPreview(null);
      setFileName("");
      setSelectedFile(null);
      setFieldErrors({});
      if (fileRef.current) fileRef.current.value = "";
      router.refresh();
    } catch (err) {
      // Storage 失敗 / 非 JSON 回應 / HEIC：錯誤訊息已由 upload 與 fetch-json 中文化
      setError(err instanceof Error ? err.message : "提交失敗，請稍後再試。");
    } finally {
      setPending(false);
      setSlow(false);
      setStage("idle");
    }
  }

  const months = recentMonths(3);
  const thisMonth = currentMonth();

  useEffect(() => {
    if (!error) return;
    const el = errorRef.current;
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.focus({ preventScroll: true });
  }, [error]);

  return (
    <form ref={formRef} onSubmit={onSubmit} method="post" action="/run" noValidate className="space-y-5">
      {/* 錯誤：斜切徽章標頭 + 訊息，層次分明 */}
      {error && (
        <div
          ref={errorRef}
          tabIndex={-1}
          role="alert"
          aria-live="assertive"
          className="slab border border-red-500/40 bg-red-500/10 px-4 py-3 outline-none"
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

      {/* 成功：斜切徽章標頭 + ledger 狀態列 */}
      {success && (
        <div
          role="status"
          aria-live="polite"
          className="slab border border-emerald-500/40 bg-emerald-500/10 px-4 py-3"
        >
          <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-emerald-300">
            <CheckCircle2 size={14} /> 已送出
          </div>
          <p className="mt-2 text-sm leading-relaxed text-emerald-200">
            {success}
          </p>
          <div className="mt-3 flex items-baseline justify-between gap-3 border-t border-emerald-500/25 pt-2 text-xs text-emerald-200/80">
            <span>目前狀態</span>
            <span className="stat-figure text-xs">待後台確認</span>
          </div>
        </div>
      )}

      {/* 載入：階段式進度，附文字說明 */}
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

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="km">
            {labels.km_label}
          </label>
          <input
            id="km"
            name="km"
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0.01"
            max={RULES.MAX_KM_PER_SUBMISSION}
            required
            placeholder={labels.km_placeholder}
            className="field"
            aria-invalid={fieldErrors.km ? true : undefined}
            aria-describedby={fieldErrors.km ? "km-err" : undefined}
          />
          {fieldErrors.km && (
            <p id="km-err" role="alert" className="mt-1 text-xs text-red-300">
              {fieldErrors.km}
            </p>
          )}
        </div>

        <div>
          <label className="label" htmlFor="period_month">
            {labels.month_label}
          </label>
          <select
            id="period_month"
            name="period_month"
            defaultValue={thisMonth}
            className="field"
          >
            {months.map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <label className="label" htmlFor="screenshot">
          {labels.screenshot_label}
        </label>

        <input
          ref={fileRef}
          id="screenshot"
          name="screenshot"
          type="file"
          accept={RULES.ALLOWED_IMAGE_TYPES.filter((t) => t !== "image/heic").join(",")}
          /*
            ISSUE-71 的真正原因：這個 input 是 hidden，卻又掛了 required。
            瀏覽器驗證失敗時要對它顯示提示氣泡，但 hidden 元素無法聚焦，
            於是整個提交被靜默擋住（console 只留 "An invalid form control with
            name='screenshot' is not focusable."），使用者什麼都看不到。
            移除 required，改由 onSubmit 內的 JS 驗證負責（會顯示並捲入視野）。
          */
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
                className="clip-slab inline-flex min-h-11 flex-none items-center gap-1 bg-white/5 px-3 text-xs text-white/80 transition hover:bg-white/10"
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
            className="slab flex w-full flex-col items-center gap-2 border border-dashed border-white/25 bg-black/20 px-4 py-9 text-center transition hover:border-cobalt-bright hover:bg-black/40"
          >
            <ImagePlus size={28} className="text-white/70" />
            <span className="text-sm font-semibold text-white/75">
              點擊上傳跑步 app 截圖
            </span>
            <span className="text-xs text-white/60">
              支援 JPG / PNG / WEBP，長邊超過 1600px 會自動壓縮；不支援 iPhone HEIC
            </span>
          </button>
        )}
      </div>

      <div>
        <label className="label" htmlFor="note">
          {labels.note_label}
        </label>
        <input
          id="note"
          name="note"
          type="text"
          maxLength={200}
          placeholder={labels.note_placeholder}
          className="field"
          aria-invalid={fieldErrors.note ? true : undefined}
          aria-describedby={fieldErrors.note ? "note-err" : undefined}
        />
        {fieldErrors.note && (
          <p id="note-err" role="alert" className="mt-1 text-xs text-red-300">
            {fieldErrors.note}
          </p>
        )}
      </div>

      <button
        type="submit"
        disabled={pending}
        className="btn-base btn-vital btn-slab min-h-11 w-full"
      >
        {pending ? (
          <>
            <Loader2 size={17} className="animate-spin" /> {labels.pending_label}
          </>
        ) : (
          <>
            <UploadCloud size={17} /> {labels.submit_label}
          </>
        )}
      </button>

      <p className="border-t border-[var(--line-fine)] pt-4 text-xs leading-relaxed text-white/60">
        提交後狀態為「待確認」，由管理員核對截圖與里程。確認後才會計入當月累積里程，
        每公里可獲得 {RULES.POINTS_PER_KM} 積分。
      </p>
    </form>
  );
}
