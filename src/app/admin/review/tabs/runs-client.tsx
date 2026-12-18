"use client";

/**
 * src/app/admin/review/tabs/runs-client.tsx — 待審核中心「跑步」分頁的批量審核 Client 殼
 *
 * 規格：docs/plan-20261218-bulk-review-extend.md §4.1
 *
 *  - Server（runs.tsx）負責取數與權限，把 items／pointsPerKm／monthlyGoalKm／
 *    monthlyBonus／canWrite 傳入；本檔只做勾選、sticky 操作列、二次確認、
 *    駁回原因、逐筆結果與即時隱藏已處理列。
 *  - 批量端點：POST /api/admin/review-run/bulk（postJson；請求層失敗留原彈窗）。
 *  - 單筆「通過／駁回」仍由卡片內的 RunReviewActions 負責，本檔不改其行為。
 *  - canWrite=false（read／none）→ 不渲染 checkbox、操作列與任何批量彈窗，
 *    畫面與改動前完全相同。
 */

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/admin/ui";
import { BulkReasonDialog } from "@/components/admin/BulkReasonDialog";
import {
  BulkResultDialog,
  type BulkResultOutcome,
} from "@/components/admin/BulkResultDialog";
import { BulkReviewBar } from "@/components/admin/BulkReviewBar";
import { useBulkSelection } from "@/components/admin/useBulkSelection";
import { RunReviewCard } from "@/app/admin/_components/RunReviewCard";
import { FetchError, postJson } from "@/lib/fetch-json";
import { formatKm } from "@/lib/utils";
import {
  REVIEW_BULK_NOTE_MAX,
  REVIEW_BULK_NOTE_MIN,
  type RunsBulkResponse,
} from "@/lib/review/bulk-types";
import type { RunSubmission } from "@/lib/types";

const RUN_STATUS_LABELS: Record<string, string> = {
  pending: "待審核",
  approved: "已核准",
  rejected: "已駁回",
};

export function RunsBulkReview({
  items,
  pointsPerKm,
  monthlyGoalKm,
  monthlyBonus,
  canWrite,
}: {
  items: RunSubmission[];
  pointsPerKm: number;
  monthlyGoalKm: number;
  monthlyBonus: number;
  canWrite: boolean;
}) {
  const router = useRouter();

  /* 已處理（成功／已處理略過）的列：即時隱藏，不必等 router.refresh() */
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

  // getSubmissionsByStatus("pending") 已只回 pending；防禦再濾一次
  const pendingItems = items.filter((s) => s.status === "pending");
  const visibleItems = pendingItems.filter((s) => !hiddenIds.has(s.id));
  const selectorIds = visibleItems.map((s) => s.id);
  const selection = useBulkSelection(selectorIds, bulkPending);
  const { pruneTo } = selection;

  // 名單刷新後只修剪選取（不重設），讓失敗列保持勾選、已消失的自動剔除
  useEffect(() => {
    pruneTo(items.filter((s) => s.status === "pending").map((s) => s.id));
  }, [items, pruneTo]);

  const n = selection.selected.size;
  const selectedRows = visibleItems.filter((s) => selection.selected.has(s.id));
  const selectedKm = selectedRows.reduce(
    (sum, s) => sum + (Number(s.km) || 0),
    0
  );
  const estPoints = selectedRows.reduce(
    (sum, s) => sum + Math.round(Number(s.km) * pointsPerKm),
    0
  );
  const summaryText =
    n === 0
      ? null
      : `合計 ${formatKm(selectedKm)} km · 每公里 ${pointsPerKm} 分 · 里程積分估算 +${estPoints} 分`;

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
    // 畫面順序、去重（Set）
    const orderedIds = visibleItems
      .filter((s) => selection.selected.has(s.id))
      .map((s) => s.id);
    // 送出前快照顯示名（列即將被隱藏／刷新）
    const labels: Record<string, string> = {};
    for (const s of visibleItems) {
      labels[s.id] = s.profile?.display_name ?? "（未具名會員）";
    }

    setBulkPending(true);
    setBulkError(null);
    setBulkNoteError(null);

    let data: RunsBulkResponse;
    try {
      data = await postJson<RunsBulkResponse>(
        "/api/admin/review-run/bulk",
        approve
          ? { ids: orderedIds, approve: true }
          : { ids: orderedIds, approve: false, admin_note: trimmed }
      );
    } catch (e) {
      // 請求層失敗（4xx／網路）：留在原彈窗可直接重送；選取與名單不變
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

    // 成功與「已處理，略過」即時消失；失敗列留在原處並保留勾選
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
      statusLabels: RUN_STATUS_LABELS,
      doneTitle: approve ? "批量核准完成" : "批量駁回完成",
      doneMessage: approve
        ? `已核准共 ${summary.total} 筆，合計加總 ${formatKm(summary.km_approved)} km${
            summary.monthly_awarded_count > 0
              ? `，其中 ${summary.monthly_awarded_count} 筆觸發月度達標獎勵`
              : ""
          }。`
        : `已駁回共 ${summary.total} 筆。`,
    });
    // Server Component 重取 pending 名單、待辦數字、最近已核准清單
    router.refresh();
  }

  return (
    <>
      {visibleItems.length > 0 ? (
        <div className="space-y-4">
          {visibleItems.map((s) => (
            <RunReviewCard
              key={s.id}
              submission={s}
              pointsPerKm={pointsPerKm}
              selectable={canWrite}
              checked={selection.selected.has(s.id)}
              onToggleSelect={() => selection.toggle(s.id)}
              selectDisabled={bulkPending}
            />
          ))}
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-white/15 px-4 py-14 text-center">
          <p className="text-sm font-semibold text-white/75">
            目前沒有待確認的跑步紀錄
          </p>
          <p className="mt-1 text-xs text-white/50">
            會員提交截圖後會出現在這裡。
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
          primaryLabel={`批量核准（${selection.selected.size}）`}
          dangerLabel={`批量駁回（${selection.selected.size}）`}
          onPrimary={openApproveDialog}
          onDanger={openRejectDialog}
          pending={bulkPending}
          hint={selection.hint}
        />
      )}

      {/* 批量核准：二次確認（取消鍵預設焦點；取消保留已勾選） */}
      {canWrite && bulkMode?.kind === "approve" && (
        <ConfirmDialog
          title={`核准這 ${n} 筆跑步紀錄？`}
          confirmLabel={`核准 ${n} 筆`}
          pending={bulkPending}
          error={bulkError}
          onCancel={closeBulkDialog}
          onConfirm={() => void submit(true)}
          description={
            <div className="space-y-2">
              <p>
                將核准 <strong>{n}</strong>{" "}
                筆跑步紀錄；里程會立即計入各會員的總里程並發放積分。
              </p>
              <p>
                合計里程：<strong>{formatKm(selectedKm)} km</strong>；每公里{" "}
                <strong>{pointsPerKm}</strong> 分 → 里程積分合計約{" "}
                <strong className="text-blue-300">+{estPoints} 分</strong>。
              </p>
              <p>
                每筆成功核准另可能獲得「運動打卡獎」（依積分規則，每週有上限）與月度達標獎（該月累計滿{" "}
                <strong>{monthlyGoalKm}</strong> 公里再加{" "}
                <strong>{monthlyBonus}</strong>{" "}
                分並發券），由系統逐筆判定；
                <strong>實際分數與是否達標以送出後的結果與積分紀錄為準</strong>。
              </p>
              <p className="text-xs text-white/55">
                核准無法在頁面一鍵復原（需到會員管理更正總里程）；若別的管理員已先審過，該筆會標示「已處理，略過」。
              </p>
            </div>
          }
        />
      )}

      {/* 批量駁回：共用原因（會員可見，必填 2–500 字；駁回不改里程、不加分） */}
      {canWrite && bulkMode?.kind === "reject" && (
        <BulkReasonDialog
          title={`駁回這 ${n} 筆跑步紀錄`}
          description={`同一個原因會寫入這 ${n} 筆的管理員備註，會員都會看到；駁回不改里程、不加分。`}
          placeholder="例如：截圖看不到距離或時間，請重新上傳完整截圖。"
          textareaId="bulk-run-reject-note"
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
