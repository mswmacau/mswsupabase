"use client";

/**
 * src/app/dashboard/records/_components/HyroxResultEditDialog.tsx
 *
 * 會員在個人頁修改 HYROX 成績（2026-12-14 站主要求）。
 *
 * 規則：
 *   · 必須重新上傳成績截圖（附圖供管理員核對）
 *   · 已核可（上榜）的成績：修改先存待核，管理員批准前公開榜仍用舊值
 *   · 待審／已拒絕：直接更新並回到待審
 *   · 類別（division）不可改——改組別等於另一筆成績；如要更正請找管理員
 */

import { useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { AlertCircle, CheckCircle2, Loader2, X } from "lucide-react";
import { ProofUploader } from "@/components/hyrox/ProofUploader";
import { TimeMaskInput } from "@/components/hyrox/TimeMaskInput";
import { usePanelOverlay } from "@/components/schedule/use-panel-overlay";
import {
  formatDurationInputValue,
  parseTimeMask,
  timeMaskToClock,
} from "@/lib/time-input-mask";
import { formatDate, todayISO } from "@/lib/utils";
import type { MyHyroxResultRow } from "@/lib/types";

const FINISH_MAX_SECONDS = 86399;
const emptySubscribe = () => () => {};

export function HyroxResultEditDialog({
  row,
  teamSize,
}: {
  row: MyHyroxResultRow;
  /** 類別每隊人數（1 單人 / 2 雙人 / 4 四人） */
  teamSize: number;
}) {
  const router = useRouter();
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const [finish, setFinish] = useState(formatDurationInputValue(row.finish_seconds));
  const [raceName, setRaceName] = useState(row.race_name);
  const [raceDate, setRaceDate] = useState(row.race_date);
  const [teamName, setTeamName] = useState(row.team_name ?? "");
  const [teammates, setTeammates] = useState<string[]>(
    Array.from({ length: Math.max(0, teamSize - 1) }, (_, i) => row.teammates[i] ?? "")
  );
  const [note, setNote] = useState(row.note ?? "");
  const [imagePath, setImagePath] = useState<string | null>(null);

  function openDialog() {
    setFinish(formatDurationInputValue(row.finish_seconds));
    setRaceName(row.race_name);
    setRaceDate(row.race_date);
    setTeamName(row.team_name ?? "");
    setTeammates(
      Array.from({ length: Math.max(0, teamSize - 1) }, (_, i) => row.teammates[i] ?? "")
    );
    setNote(row.note ?? "");
    setImagePath(null);
    setError(null);
    setDone(null);
    setOpen(true);
  }

  function close() {
    if (saving) return;
    setOpen(false);
    setError(null);
    setDone(null);
  }

  usePanelOverlay(open && mounted, dialogRef, close);

  async function submit() {
    if (saving) return;
    setError(null);

    const parsed = parseTimeMask(finish);
    if (parsed.state !== "ok") {
      setError("請填寫完賽時間（分:秒 或 時:分:秒，例：75:30／1:15:30）。");
      return;
    }
    if (parsed.seconds < 60 || parsed.seconds > FINISH_MAX_SECONDS) {
      setError("完賽時間需介乎 1 分鐘至 24 小時。");
      return;
    }
    if (raceName.trim().length < 1) {
      setError("請填寫賽事名稱。");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raceDate)) {
      setError("請填寫有效的比賽日期。");
      return;
    }
    const [y, m, d] = raceDate.split("-").map(Number);
    const checkDate = new Date(Date.UTC(y, m - 1, d));
    if (
      checkDate.getUTCFullYear() !== y ||
      checkDate.getUTCMonth() + 1 !== m ||
      checkDate.getUTCDate() !== d
    ) {
      setError("請填寫有效的比賽日期。");
      return;
    }
    if (raceDate > todayISO()) {
      setError("比賽日期不能晚於今天（澳門時間）。");
      return;
    }
    const needMates = Math.max(0, teamSize - 1);
    const mates = needMates > 0 ? teammates.map((t) => t.trim()) : [];
    if (needMates > 0 && mates.some((m) => m === "")) {
      setError(`此類別需要填寫 ${needMates} 位隊友姓名。`);
      return;
    }
    if (!imagePath) {
      setError("請先上傳成績證明（管理員要對圖核對）。");
      return;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/hyrox/results", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: row.id,
          finish_time: timeMaskToClock(parsed.seconds),
          race_name: raceName.trim(),
          race_date: raceDate,
          team_name: needMates > 0 ? teamName.trim() || null : null,
          teammates: mates,
          note: note.trim() || null,
          image_path: imagePath,
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string; message?: string }
        | null;
      if (!res.ok || !data?.ok) {
        setError(data?.error ?? "儲存失敗，請稍後再試。");
        return;
      }
      setDone(data.message ?? "已提交。");
      setOpen(false);
      router.refresh();
    } catch {
      setError("網路中斷，請檢查連線後再試。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={openDialog}
        className="clip-slab inline-flex min-h-11 items-center border border-white/20 bg-white/5 px-3 text-xs font-semibold text-white/75 transition hover:border-vital/60 hover:text-white"
      >
        編輯成績
      </button>

      {done && !open && (
        <p role="status" className="mt-2 flex items-start gap-1.5 text-xs text-emerald-300">
          <CheckCircle2 size={13} className="mt-0.5 shrink-0" />
          <span className="min-w-0 break-words">{done}</span>
        </p>
      )}

      {open &&
        mounted &&
        createPortal(
          <div
            className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-black/75 p-4 py-10"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !saving) close();
            }}
          >
            <div
              ref={dialogRef}
              role="dialog"
              aria-modal="true"
              aria-label="編輯 HYROX 成績"
              tabIndex={-1}
              className="w-full max-w-2xl border border-white/15 bg-ink-soft p-4 shadow-2xl md:p-6"
            >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-black tracking-tight">編輯成績</h2>
                <p className="mt-1 text-xs leading-relaxed text-white/60">
                  {row.division_label} · {formatDate(row.race_date)}
                  {row.status === "approved"
                    ? "；修改先送管理員核對，批准前榜上仍顯示舊成績。"
                    : "；修改後回到待審核。"}
                </p>
              </div>
              <button
                type="button"
                onClick={close}
                disabled={saving}
                aria-label="關閉"
                className="inline-flex min-h-11 min-w-11 items-center justify-center border border-white/15 text-white/70 hover:text-white disabled:opacity-50"
              >
                <X size={18} />
              </button>
            </div>

            {error && (
              <p role="alert" className="mt-3 flex items-start gap-2 border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
                <AlertCircle size={15} className="mt-0.5 shrink-0" />
                <span className="min-w-0 break-words">{error}</span>
              </p>
            )}

            <div className="mt-4 space-y-4">
              <div className="grid gap-4 sm:grid-cols-3">
                <div className="sm:col-span-1">
                  <label className="label" htmlFor={`edit-finish-${row.id}`}>
                    完賽時間
                  </label>
                  <TimeMaskInput
                    id={`edit-finish-${row.id}`}
                    value={finish}
                    onChange={setFinish}
                    maxDigits={6}
                    allowHours
                    maxSeconds={FINISH_MAX_SECONDS}
                    showConversion
                    className="field w-full"
                    disabled={saving}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="label" htmlFor={`edit-race-${row.id}`}>
                    賽事名稱
                  </label>
                  <input
                    id={`edit-race-${row.id}`}
                    className="field min-h-11 w-full"
                    value={raceName}
                    onChange={(e) => setRaceName(e.target.value)}
                    maxLength={80}
                    disabled={saving}
                  />
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="label" htmlFor={`edit-date-${row.id}`}>
                    比賽日期
                  </label>
                  <input
                    id={`edit-date-${row.id}`}
                    type="date"
                    className="field min-h-11 w-full"
                    value={raceDate}
                    max={todayISO()}
                    onChange={(e) => setRaceDate(e.target.value)}
                    disabled={saving}
                  />
                </div>
                {teamSize > 1 && (
                  <div>
                    <label className="label" htmlFor={`edit-team-${row.id}`}>
                      隊伍名稱（選填）
                    </label>
                    <input
                      id={`edit-team-${row.id}`}
                      className="field min-h-11 w-full"
                      value={teamName}
                      onChange={(e) => setTeamName(e.target.value)}
                      maxLength={60}
                      disabled={saving}
                    />
                  </div>
                )}
              </div>

              {teamSize > 1 && (
                <div className="grid gap-3 sm:grid-cols-2">
                  {Array.from({ length: teamSize - 1 }).map((_, idx) => (
                    <div key={idx}>
                      <label className="label" htmlFor={`edit-mate-${row.id}-${idx}`}>
                        隊友 {idx + 1} 姓名
                      </label>
                      <input
                        id={`edit-mate-${row.id}-${idx}`}
                        className="field min-h-11 w-full"
                        value={teammates[idx] ?? ""}
                        onChange={(e) =>
                          setTeammates((prev) =>
                            Array.from({ length: teamSize - 1 }, (__, i) =>
                              i === idx ? e.target.value : prev[i] ?? ""
                            )
                          )
                        }
                        maxLength={40}
                        disabled={saving}
                      />
                    </div>
                  ))}
                </div>
              )}

              <div>
                <label className="label" htmlFor={`edit-note-${row.id}`}>
                  備註（選填）
                </label>
                <textarea
                  id={`edit-note-${row.id}`}
                  className="field w-full resize-y"
                  rows={2}
                  maxLength={200}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  disabled={saving}
                />
              </div>

              <div>
                <span className="label">成績證明（必填）</span>
                <p className="-mt-1 mb-2 text-xs leading-relaxed text-white/55">
                  每次修改需附成績證明，管理員會核對時間與姓名。
                </p>
                <ProofUploader
                  value={imagePath}
                  onChange={setImagePath}
                  disabled={saving}
                  purpose="result"
                />
              </div>

              <div className="flex flex-wrap gap-2 border-t border-white/10 pt-4">
                <button
                  type="button"
                  onClick={() => void submit()}
                  disabled={saving}
                  className="btn-base btn-vital min-h-11 px-5 text-sm disabled:opacity-60"
                >
                  {saving ? <Loader2 size={15} className="animate-spin" /> : null} 送出修改
                </button>
                <button
                  type="button"
                  onClick={close}
                  disabled={saving}
                  className="btn-base btn-ghost min-h-11 px-4 text-sm disabled:opacity-60"
                >
                  取消
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
