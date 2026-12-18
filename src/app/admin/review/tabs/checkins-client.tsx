"use client";

/**
 * src/app/admin/review/tabs/checkins-client.tsx — 待審核中心「簽到」分頁的批量審核 Client 殼
 *
 * 規格：docs/plan-20261218-bulk-review-extend.md §4.2
 *
 *  - Server（checkins.tsx）取數與權限，傳 items／checkinPoints／eventBonus／canWrite。
 *  - 批量端點：POST /api/admin/review-checkin/bulk（postJson）。
 *  - 未來場次預判（isFuture）與後端 ISSUE-70 同一條規則，只作事前提示（badge／
 *    操作列摘要／確認彈窗黃色警示）；後端才是執法者：逐筆回 SESSION_NOT_HELD
 *    → 結果彈窗紅色「失敗 — 場次尚未舉行，無法核可簽到。」，該列留名單並保持勾選。
 *  - 不從全選排除未來場次（批量駁回不受日期限制）。
 *  - canWrite=false → 不渲染 checkbox／badge／操作列／批量彈窗，與現況相同。
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/admin/ui";
import { BulkReasonDialog } from "@/components/admin/BulkReasonDialog";
import {
  BulkResultDialog,
  type BulkResultOutcome,
} from "@/components/admin/BulkResultDialog";
import { BulkReviewBar } from "@/components/admin/BulkReviewBar";
import { useBulkSelection } from "@/components/admin/useBulkSelection";
import { CheckinCard } from "@/app/admin/_components/CheckinCard";
import { FetchError, postJson } from "@/lib/fetch-json";
import { todayISO } from "@/lib/utils";
import {
  REVIEW_BULK_NOTE_MAX,
  REVIEW_BULK_NOTE_MIN,
  type CheckinsBulkResponse,
} from "@/lib/review/bulk-types";
import type { TrainingCheckin } from "@/lib/types";

const CHECKIN_STATUS_LABELS: Record<string, string> = {
  pending: "待審核",
  approved: "已確認",
  rejected: "已駁回",
  cancel_requested: "申請取消中",
  cancelled: "已取消",
};

/** 與後端 ISSUE-70 同一條規則（澳門時間 YYYY-MM-DD 比大小）；只作提示 */
function isFutureCheckin(c: TrainingCheckin): boolean {
  const ds = c.session?.session_date;
  return (
    typeof ds === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(ds) &&
    ds > todayISO()
  );
}

export function CheckinsBulkReview({
  items,
  checkinPoints,
  eventBonus,
  canWrite,
}: {
  items: TrainingCheckin[];
  checkinPoints: number;
  eventBonus: number;
  canWrite: boolean;
}) {
  const router = useRouter();

  /* 已處理（成功／已處理略過）的列：即時隱藏 */
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  const [bulkMode, setBulkMode] = useState<
    null | { kind: "approve" } | { kind: "reject" }
  >(null);
  const [bulkNote, setBulkNote] = useState("");
  const [bulkNoteError, setBulkNoteError] = useState<string | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkPending, setBulkPending] = useState(false);
  const [bulkOutcome, setBulkOutcome] = useState<BulkResultOutcome | null>(
    null
  );

  // getPendingCheckins() 已只回 pending；防禦再濾一次
  const pendingItems = items.filter((c) => c.status === "pending");
  const visibleItems = pendingItems.filter((c) => !hiddenIds.has(c.id));
  const selectorIds = visibleItems.map((c) => c.id);
  const selection = useBulkSelection(selectorIds, bulkPending);
  const { pruneTo } = selection;

  // 名單刷新後只修剪選取（不重設），失敗列保持勾選
  useEffect(() => {
    pruneTo(items.filter((c) => c.status === "pending").map((c) => c.id));
  }, [items, pruneTo]);

  const n = selection.selected.size;
  const selectedRows = visibleItems.filter((c) =>
    selection.selected.has(c.id)
  );
  const perItem = checkinPoints + eventBonus;
  const futureCount = selectedRows.filter(isFutureCheckin).length;
  const today = todayISO();
  const summaryText =
    n === 0
      ? null
      : `每筆確認 +${perItem} 分（簽到 ${checkinPoints}＋出席 ${eventBonus}）· 合計估算 +${
          n * perItem
        } 分${
          futureCount > 0 ? ` · 其中 ${futureCount} 筆場次未舉行` : ""
        }`;

  function openApproveDialog() {
    setBulkError(null);
    setBulkMode({ kind: "approve" });
  }

  function openRejectDialog() {
    setBulkNote("");
    setBulkNoteError(null);
    setBulkError(null);
    setBulkMode({ kind: "reject" });
  }

  function closeBulkDialog() {
    if (bulkPending) return;
    setBulkMode(null);
    setBulkNote("");
    setBulkNoteError(null);
    setBulkError(null);
  }

  async function submit(approve: boolean) {
    if (bulkPending || selection.selected.size === 0) return;
    const trimmed = bulkNote.trim();
    if (!approve) {
      const chars = Array.from(trimmed).length;
      if (chars < REVIEW_BULK_NOTE_MIN || chars > REVIEW_BULK_NOTE_MAX) {
        setBulkNoteError("請填寫駁回原因（2–500 字），會員會看到這段文字。");
        return;
      }
    }
    const orderedIds = visibleItems
      .filter((c) => selection.selected.has(c.id))
      .map((c) => c.id);
    const labels: Record<string, string> = {};
    for (const c of visibleItems) {
      labels[c.id] = c.profile?.display_name ?? "（未具名會員）";
    }

    setBulkPending(true);
    setBulkError(null);
    setBulkNoteError(null);

    let data: CheckinsBulkResponse;
    try {
      data = await postJson<CheckinsBulkResponse>(
        "/api/admin/review-checkin/bulk",
        approve
          ? { ids: orderedIds, approve: true }
          : { ids: orderedIds, approve: false, admin_note: trimmed }
      );
    } catch (e) {
      setBulkPending(false);
      setBulkError(
        e instanceof FetchError ? e.message : "網路錯誤，請稍後再試。"
      );
      return;
    }

    const results = data.results ?? [];
    const summary = data.summary;
    const resolved = results
      .filter((r) => r.ok || r.code === "ALREADY_REVIEWED")
      .map((r) => r.id);
    const failed = results
      .filter((r) => !r.ok && r.code !== "ALREADY_REVIEWED")
      .map((r) => r.id);

    // 成功／已處理略過即時消失；失敗（含 SESSION_NOT_HELD）留原處並保留勾選
    setHiddenIds((prev) => {
      const next = new Set(prev);
      for (const id of resolved) next.add(id);
      return next;
    });
    selection.retainOnly(failed);
    setBulkMode(null);
    setBulkNote("");
    setBulkPending(false);
    setBulkOutcome({
      kind: approve ? "approve" : "reject",
      results,
      summary,
      labels,
      statusLabels: CHECKIN_STATUS_LABELS,
      doneTitle: approve ? "批量確認完成" : "批量駁回完成",
      doneMessage: approve
        ? `已確認簽到共 ${summary.total} 筆（簽到分與活動出席分由系統即時入帳）。`
        : `已駁回簽到共 ${summary.total} 筆。`,
    });
    router.refresh();
  }

  return (
    <>
      {visibleItems.length > 0 ? (
        <div className="space-y-3">
          {visibleItems.map((c) => (
            <CheckinCard
              key={c.id}
              checkin={c}
              selectable={canWrite}
              checked={selection.selected.has(c.id)}
              onToggleSelect={() => selection.toggle(c.id)}
              selectDisabled={bulkPending}
              badge={
                canWrite && c.status === "pending" && isFutureCheckin(c) ? (
                  <span
                    className="inline-flex shrink-0 items-center rounded-full border border-amber-500/45 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-200"
                    title="場次尚未舉行：批量確認時此筆會失敗（可改為駁回）。"
                  >
                    場次未舉行
                  </span>
                ) : undefined
              }
            />
          ))}
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-white/15 px-4 py-14 text-center">
          <p className="text-sm font-semibold text-white/75">
            目前沒有待確認的簽到
          </p>
          <p className="mt-1 text-xs text-white/50">
            會員在班表報名並現場簽到後，會出現在這裡。
          </p>
          <p className="mt-3 text-xs text-white/55">
            已確認過的報名不會消失——
            <Link
              href="/admin/schedule/roster"
              className="font-semibold text-blue-200 underline decoration-white/25 underline-offset-2 hover:text-blue-100"
            >
              到「班表 → 報名名單」
            </Link>
            查看全部（可匯出 CSV）。
          </p>
        </div>
      )}

      {/* 批量審核 sticky 操作列（只在有寫權限且有可選列時渲染） */}
      {canWrite && visibleItems.length > 0 && (
        <BulkReviewBar
          selectableCount={visibleItems.length}
          selectedCount={selection.selected.size}
          allSelected={selection.allSelected}
          someSelected={selection.someSelected}
          onToggleAll={selection.toggleAll}
          summaryText={summaryText}
          primaryLabel={`批量確認（${selection.selected.size}）`}
          dangerLabel={`批量駁回（${selection.selected.size}）`}
          onPrimary={openApproveDialog}
          onDanger={openRejectDialog}
          pending={bulkPending}
          hint={selection.hint}
        />
      )}

      {/* 批量確認：二次確認（不設 requireCheck；未來場次黃色警示） */}
      {canWrite && bulkMode?.kind === "approve" && (
        <ConfirmDialog
          title={`確認簽到 ${n} 筆？`}
          confirmLabel={`確認 ${n} 筆簽到`}
          pending={bulkPending}
          error={bulkError}
          onCancel={closeBulkDialog}
          onConfirm={() => void submit(true)}
          description={
            <div className="space-y-2">
              <p>
                將確認 <strong>{n}</strong>{" "}
                筆訓練簽到；每筆會員可獲簽到{" "}
                <strong>{checkinPoints}</strong> 分＋活動出席{" "}
                <strong>{eventBonus}</strong> 分（合共{" "}
                <strong>{perItem}</strong> 分），合計約{" "}
                <strong className="text-blue-300">
                  +{n * perItem} 分
                </strong>
                （實際以積分紀錄為準，已發過者不重複發放）。
              </p>
              {futureCount > 0 && (
                <p className="text-amber-300">
                  當中有 <strong>{futureCount}</strong> 筆的場次尚未舉行（場次日期晚於今日，澳門時間 {today}），核可時會逐筆失敗並標示「失敗 — 場次尚未舉行，無法核可簽到。」；其餘筆照常處理。如要處理未舉行的場次，請關閉後改用「批量駁回」。
                </p>
              )}
              <p className="text-xs text-white/55">
                確認後學員即獲積分；操作送出後不可在頁面一鍵復原；若別的管理員已先審過，該筆會標示「已處理，略過」。
              </p>
            </div>
          }
        />
      )}

      {/* 批量駁回：共用原因（會員可見，必填 2–500 字；不發分、不受場次日期限制） */}
      {canWrite && bulkMode?.kind === "reject" && (
        <BulkReasonDialog
          title={`駁回這 ${n} 筆簽到`}
          description={`同一個原因會寫入這 ${n} 筆的管理員備註，會員都會看到；駁回不發分、不受場次日期限制。`}
          placeholder="例如：當日沒有出席紀錄，請聯絡教練確認。"
          textareaId="bulk-checkin-reject-note"
          note={bulkNote}
          onNoteChange={(v) => {
            setBulkNote(v);
            if (Array.from(v.trim()).length >= REVIEW_BULK_NOTE_MIN) {
              setBulkNoteError(null);
            }
          }}
          noteError={bulkNoteError}
          requestError={bulkError}
          pending={bulkPending}
          confirmLabel={`確定駁回 ${n} 筆`}
          onCancel={closeBulkDialog}
          onConfirm={() => void submit(false)}
        />
      )}

      {/* 逐筆結果（全部成功／部分完成／沒有項目被更新） */}
      {canWrite && bulkOutcome && (
        <BulkResultDialog
          outcome={bulkOutcome}
          onClose={() => setBulkOutcome(null)}
        />
      )}
    </>
  );
}
