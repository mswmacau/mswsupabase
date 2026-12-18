"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  Search,
  XCircle,
} from "lucide-react";
import { FetchError, postJson } from "@/lib/fetch-json";
import { AdminError, AdminNotice, ConfirmDialog } from "@/components/admin/ui";
import { BulkReviewBar } from "@/components/admin/BulkReviewBar";
import {
  BulkResultDialog,
  type BulkResultOutcome,
} from "@/components/admin/BulkResultDialog";
import { useBulkSelection } from "@/components/admin/useBulkSelection";
import type { RedemptionsBulkResponse } from "@/lib/review/bulk-types";
import { daysSince, formatMacau, groupCode, STATUS_LABEL, statusPillClass } from "./format";
import type { RedemptionRow, StatusCounts } from "./types";

/**
 * 兌換管理（client）。
 *
 * 資料由 Server Component 依 ?status= / ?q= 取回後傳入；這裡只負責：
 *  - 篩選（狀態頁籤、券碼／會員名搜尋）→ 改 URL 讓伺服器重新取數
 *  - 批准／拒絕（admin_review_redemption）
 *  - 標記已領取／取消（admin_fulfill_redemption）
 * 危險操作（拒絕、取消）一律二次確認，文案明寫會退分並回庫存。
 */

const TABS = [
  { key: "all", label: "全部" },
  { key: "pending_approval", label: "待審批" },
  { key: "pending", label: "待領取" },
  { key: "completed", label: "已完成" },
  { key: "cancelled", label: "已取消" },
] as const;

const NEW_MEMBER_DAYS = 7;

type ConfirmTarget = { row: RedemptionRow; kind: "reject" | "cancel" };

export function RedemptionsView({
  rows,
  counts,
  status,
  q,
  hideFilters = false,
  canBulkWrite = false,
}: {
  rows: RedemptionRow[];
  counts: StatusCounts;
  status: string;
  q: string;
  /**
   * IA 第二階段：`/admin/review?tab=redemptions` 只列「待審批」，
   * 由伺服器決定資料範圍，狀態頁籤與搜尋在這邊按了也不會有意義
   * （rows 只有待審批那 100 筆），因此藏起來；動作按鈕與二次確認完全保留。
   * 預設 false = /admin/redemptions 行為與 HEAD 一字不差。
   */
  hideFilters?: boolean;
  /**
   * 批量審批（2026-12-18）：只有 `/admin/review?tab=redemptions` 會傳
   * （`access.commerce === "full"`）；`/admin/redemptions` 不傳 → 預設 false，
   * 無 checkbox 欄／卡片 checkbox／操作列／批量彈窗，表格欄位與版面完全不變。
   */
  canBulkWrite?: boolean;
}) {
  const router = useRouter();
  const [query, setQuery] = useState(q);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  /* ---- 批量審批（2026-12-18）：僅 canBulkWrite 時有 UI；狀態本身無害 ---- */
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  const [bulkMode, setBulkMode] = useState<
    null | { kind: "approve" } | { kind: "reject" }
  >(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkPending, setBulkPending] = useState(false);
  const [bulkOutcome, setBulkOutcome] = useState<BulkResultOutcome | null>(
    null
  );
  const headerSelectAllRef = useRef<HTMLInputElement>(null);

  // 已處理（成功／已處理略過）的列即時隱藏；列表、表格、卡片一律用 visibleRows
  const visibleRows = rows.filter((r) => !hiddenIds.has(r.id));
  // 可選列：只有 canBulkWrite 且狀態仍是 pending_approval（tab 內正好全部）
  const selectableRows = canBulkWrite
    ? rows.filter((r) => r.status === "pending_approval")
    : [];
  const visibleSelectable = selectableRows.filter(
    (r) => !hiddenIds.has(r.id)
  );
  const selection = useBulkSelection(
    visibleSelectable.map((r) => r.id),
    bulkPending
  );
  const { pruneTo, someSelected, allSelected } = selection;

  // 名單刷新後只修剪選取（不重設）；無差異時 hook 回傳同一個 Set，不觸發渲染
  useEffect(() => {
    pruneTo(
      rows
        .filter((r) => r.status === "pending_approval")
        .map((r) => r.id)
    );
  }, [rows, pruneTo]);

  // 桌面表頭全選框的 indeterminate（手機卡片沒有全選框；操作列自己處理）
  useEffect(() => {
    if (headerSelectAllRef.current) {
      headerSelectAllRef.current.indeterminate =
        someSelected && !allSelected;
    }
  }, [someSelected, allSelected]);

  function navigate(nextStatus: string, nextQ: string) {
    const params = new URLSearchParams();
    if (nextStatus !== "all") params.set("status", nextStatus);
    if (nextQ.trim()) params.set("q", nextQ.trim());
    const suffix = params.toString();
    router.push(suffix ? `/admin/redemptions?${suffix}` : "/admin/redemptions");
  }

  async function act(row: RedemptionRow, body: Record<string, unknown>, successFallback: string) {
    setRowBusy(row.id);
    setError(null);
    setNotice(null);
    try {
      const data = await postJson<{ message?: string }>("/api/admin/redemptions", {
        ...body,
        id: row.id,
      });
      setNotice(data.message ?? successFallback);
      router.refresh();
      return true;
    } catch (err) {
      const message = err instanceof FetchError ? err.message : "網路錯誤，請稍後再試。";
      setError(message);
      return false;
    } finally {
      setRowBusy(null);
    }
  }

  async function confirmDanger() {
    if (!confirmTarget) return;
    setConfirmError(null);
    const { row, kind } = confirmTarget;
    const ok =
      kind === "reject"
        ? await act(row, { action: "review", decision: "rejected" }, "已拒絕，積分已退回。")
        : await act(row, { action: "fulfill", outcome: "cancelled" }, "已取消，積分已退回。");
    if (ok) setConfirmTarget(null);
    else setConfirmError("操作失敗，請看頁面上方的錯誤訊息。");
  }

  /* ---- 批量審批（2026-12-18） ---- */
  const bulkCount = selection.selected.size;
  const bulkSelectedRows = visibleSelectable.filter((r) =>
    selection.selected.has(r.id)
  );
  const bulkSelectedPoints = bulkSelectedRows.reduce(
    (sum, r) => sum + (Number(r.points_spent) || 0),
    0
  );
  const bulkSummaryText =
    bulkCount === 0
      ? null
      : `合計花費 ${bulkSelectedPoints.toLocaleString()} 分`;

  function openBulkMode(kind: "approve" | "reject") {
    setBulkError(null);
    setBulkMode({ kind });
  }

  function closeBulkDialog() {
    if (bulkPending) return;
    setBulkMode(null);
    setBulkError(null);
  }

  async function submitBulk(kind: "approve" | "reject") {
    if (bulkPending || selection.selected.size === 0) return;
    // 畫面順序、去重（Set）
    const orderedIds = visibleSelectable
      .filter((r) => selection.selected.has(r.id))
      .map((r) => r.id);
    // 送出前快照顯示名（列即將從表格／卡片消失）
    const labels: Record<string, string> = {};
    for (const r of visibleSelectable) {
      labels[r.id] = `${redemptionMemberName(r)} · ${redemptionRewardName(r)}`;
    }

    setBulkPending(true);
    setBulkError(null);

    let data: RedemptionsBulkResponse;
    try {
      data = await postJson<RedemptionsBulkResponse>(
        "/api/admin/redemptions/review/bulk",
        {
          ids: orderedIds,
          decision: kind === "approve" ? "approved" : "rejected",
        }
      );
    } catch (err) {
      // 請求層失敗（403／400／503 SCHEMA_OUTDATED／網路）：留在彈窗顯示，名單與選取不變
      setBulkPending(false);
      setBulkError(
        err instanceof FetchError ? err.message : "網路錯誤，請稍後再試。"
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
    setBulkPending(false);
    setBulkOutcome({
      kind: kind === "approve" ? "approve" : "reject",
      results,
      summary,
      labels,
      statusLabels: STATUS_LABEL,
      doneTitle: kind === "approve" ? "批量批准完成" : "批量拒絕完成",
      doneMessage:
        kind === "approve"
          ? `已批准共 ${summary.total} 筆，已轉為待領取。`
          : `已拒絕共 ${summary.total} 筆，共退回 ${summary.points_refunded.toLocaleString()} 分並回補庫存。`,
    });
    // revalidate 後重取名單與 counts／待辦數字
    router.refresh();
  }

  const total = counts.all ?? rows.length;

  // 批量的確認明細（最多列 10 筆；超過加「…還有 N 筆」）
  const bulkDetailItems =
    bulkSelectedRows.length > 0 ? (
      <>
        {bulkSelectedRows.slice(0, 10).map((row) => (
          <li key={row.id}>
            {redemptionMemberName(row)} · {redemptionRewardName(row)} ·{" "}
            {row.points_spent.toLocaleString()} 分（券碼{" "}
            <span className="font-mono">
              {groupCode(row.pickup_code ?? "")}
            </span>
            ）
          </li>
        ))}
        {bulkCount > 10 && <li>…還有 {bulkCount - 10} 筆</li>}
      </>
    ) : null;

  return (
    <div className="min-w-0 space-y-4">
      {error && <AdminError message={error} onDismiss={() => setError(null)} />}
      {notice && <AdminNotice message={notice} onDismiss={() => setNotice(null)} />}

      {/* 篩選（hideFilters = 待審核中心內嵌，資料範圍已由伺服器限定） */}
      {hideFilters ? null : (
      <div className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {TABS.map((tab) => {
            const active = status === tab.key || (tab.key === "all" && status === "all");
            const n = counts[tab.key] ?? 0;
            return (
              <Link
                key={tab.key}
                href={
                  tab.key === "all"
                    ? q
                      ? `/admin/redemptions?q=${encodeURIComponent(q)}`
                      : "/admin/redemptions"
                    : `/admin/redemptions?status=${tab.key}${q ? `&q=${encodeURIComponent(q)}` : ""}`
                }
                className={`btn-slab border px-3.5 py-1.5 text-xs font-semibold transition ${
                  active
                    ? "border-vital bg-vital text-white"
                    : "border-white/15 text-white/75 hover:border-white/40 hover:text-white"
                }`}
              >
                {tab.label}
                <span className={`ml-1.5 tabular-nums ${active ? "text-white/80" : "text-white/45"}`}>
                  {n}
                </span>
              </Link>
            );
          })}
        </div>

        <form
          className="flex flex-wrap items-center gap-2"
          method="post"
          action="/admin/redemptions"
          onSubmit={(event) => {
            event.preventDefault();
            setPending(true);
            navigate(status, query);
            setTimeout(() => setPending(false), 600);
          }}
        >
          <div className="relative min-w-[200px] flex-1 sm:max-w-sm">
            <Search
              size={16}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-white/40"
            />
            <input
              type="search"
              className="field pl-9"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜尋券碼或會員名"
              aria-label="搜尋券碼或會員名"
            />
          </div>
          <button type="submit" disabled={pending} className="btn-base btn-cobalt px-4 py-2 text-sm">
            {pending ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />} 搜尋
          </button>
          {(q || status !== "all") && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                navigate("all", "");
              }}
              className="btn-base btn-ghost px-3 py-2 text-sm"
            >
              清除篩選
            </button>
          )}
          <button
            type="button"
            onClick={() => router.refresh()}
            className="btn-base btn-ghost px-3 py-2 text-sm"
            aria-label="重新整理兌換列表"
          >
            <RefreshCw size={15} /> 重新整理
          </button>
        </form>
      </div>
      )}

      {visibleRows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/15 px-4 py-14 text-center text-sm text-white/70">
          {q
            ? `找不到符合「${q}」的兌換紀錄。試試完整券碼，或改用會員名搜尋。`
            : status !== "all"
              ? `目前沒有「${STATUS_LABEL[status] ?? status}」的兌換紀錄。`
              : "目前還沒有任何兌換紀錄。會員在禮品頁兌換後，這裡會即時出現。"}
        </div>
      ) : (
        <>
          {/* 桌面表格 */}
          <div className="hidden min-w-0 overflow-x-auto rounded-xl border border-ink-line lg:block">
            <table className="w-full table-fixed text-sm">
              <caption className="sr-only">
                兌換紀錄，目前顯示 {visibleRows.length} 筆（共 {total} 筆）
              </caption>
              <colgroup>
                {canBulkWrite && <col className="w-[4%]" />}
                {canBulkWrite ? (
                  <>
                    <col className="w-[12%]" />
                    <col className="w-[11%]" />
                    <col className="w-[14%]" />
                    <col className="w-[7%]" />
                    <col className="w-[11%]" />
                    <col className="w-[7%]" />
                    <col className="w-[10%]" />
                    <col className="w-[10%]" />
                    <col className="w-[14%]" />
                  </>
                ) : (
                  <>
                    <col className="w-[13%]" />
                    <col className="w-[12%]" />
                    <col className="w-[15%]" />
                    <col className="w-[8%]" />
                    <col className="w-[12%]" />
                    <col className="w-[8%]" />
                    <col className="w-[11%]" />
                    <col className="w-[10%]" />
                    <col className="w-[11%]" />
                  </>
                )}
              </colgroup>
              <thead className="bg-ink-soft text-left text-xs text-white/60">
                <tr>
                  {canBulkWrite && (
                    <th scope="col" className="px-3 py-3">
                      <input
                        ref={headerSelectAllRef}
                        type="checkbox"
                        checked={selection.allSelected}
                        onChange={selection.toggleAll}
                        disabled={bulkPending}
                        aria-label={`全選本頁待批（共 ${visibleSelectable.length} 筆）`}
                        className="h-4 w-4 accent-[var(--color-vital)]"
                      />
                    </th>
                  )}
                  <th scope="col" className="whitespace-nowrap px-3 py-3 font-semibold">券碼</th>
                  <th scope="col" className="whitespace-nowrap px-3 py-3 font-semibold">會員</th>
                  <th scope="col" className="whitespace-nowrap px-3 py-3 font-semibold">禮品</th>
                  <th scope="col" className="whitespace-nowrap px-3 py-3 text-right font-semibold">花費積分</th>
                  <th scope="col" className="whitespace-nowrap px-3 py-3 font-semibold">核銷商戶</th>
                  <th scope="col" className="whitespace-nowrap px-3 py-3 font-semibold">狀態</th>
                  <th scope="col" className="whitespace-nowrap px-3 py-3 font-semibold">建立時間</th>
                  <th scope="col" className="whitespace-nowrap px-3 py-3 font-semibold">領取時間</th>
                  <th scope="col" className="whitespace-nowrap px-3 py-3 text-right font-semibold">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-line">
                {visibleRows.map((row) => (
                  <tr key={row.id} className="align-top">
                    {canBulkWrite && (
                      <td className="px-3 py-3">
                        <input
                          type="checkbox"
                          checked={selection.selected.has(row.id)}
                          onChange={() => selection.toggle(row.id)}
                          disabled={bulkPending}
                          aria-label={`選取 ${redemptionMemberName(row)} 的兌換申請（${groupCode(row.pickup_code ?? "")}）`}
                          className="h-4 w-4 accent-[var(--color-vital)]"
                        />
                      </td>
                    )}
                    <td className="whitespace-nowrap px-3 py-3">
                      <CodeLink code={row.pickup_code} />
                    </td>
                    <td className="px-3 py-3">
                      <div className="font-semibold">
                        {row.user?.display_name?.trim() || "（未具名會員）"}
                      </div>
                      {row.status === "pending_approval" && <MemberAge user={row.user} />}
                    </td>
                    <td className="max-w-[180px] px-3 py-3 text-white/80">
                      <span className="line-clamp-2">{row.reward?.name ?? "（禮品已下架）"}</span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">
                      {row.points_spent.toLocaleString()}
                    </td>
                    <td className="px-3 py-3 text-white/75">
                      {row.merchant?.name ?? "—"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3">
                      <StatusPill status={row.status} />
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-xs text-white/60">
                      {formatMacau(row.created_at)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-xs text-white/60">
                      {formatMacau(row.merchant_verified_at ?? row.decided_at)}
                    </td>
                    <td className="px-3 py-3">
                      <RowActions
                        row={row}
                        busy={rowBusy === row.id}
                        onApprove={() =>
                          void act(
                            row,
                            { action: "review", decision: "approved" },
                            "已批准，券已轉為待領取。"
                          )
                        }
                        onComplete={() =>
                          void act(row, { action: "fulfill", outcome: "completed" }, "已標記為已領取。")
                        }
                        onDanger={(kind) => {
                          setConfirmError(null);
                          setConfirmTarget({ row, kind });
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* 手機卡片 */}
          <ul className="space-y-3 lg:hidden">
            {visibleRows.map((row) => (
              <li key={row.id} className="card-dark p-4">
                <div className="flex items-start justify-between gap-2">
                  {canBulkWrite ? (
                    <div className="flex min-w-0 items-start gap-2">
                      <label className="flex h-5 w-5 shrink-0 items-center justify-center">
                        <input
                          type="checkbox"
                          checked={selection.selected.has(row.id)}
                          onChange={() => selection.toggle(row.id)}
                          disabled={bulkPending}
                          aria-label={`選取 ${redemptionMemberName(row)} 的兌換申請`}
                          className="h-4 w-4 accent-[var(--color-vital)]"
                        />
                        <span className="sr-only">
                          選取 {redemptionMemberName(row)}
                        </span>
                      </label>
                      <CodeLink code={row.pickup_code} />
                    </div>
                  ) : (
                    <CodeLink code={row.pickup_code} />
                  )}
                  <StatusPill status={row.status} />
                </div>
                <p className="mt-2 text-sm font-semibold">
                  {row.reward?.name ?? "（禮品已下架）"}
                  <span className="ml-2 text-xs font-normal text-white/60">
                    {row.points_spent.toLocaleString()} 分
                  </span>
                </p>
                <p className="mt-1 text-xs text-white/60">
                  {row.user?.display_name?.trim() || "（未具名會員）"} · {row.merchant?.name ?? "—"}
                </p>
                {row.status === "pending_approval" && <MemberAge user={row.user} />}
                <p className="mt-1 text-xs text-white/45">
                  建立 {formatMacau(row.created_at)}
                  {row.merchant_verified_at || row.decided_at
                    ? ` · 領取 ${formatMacau(row.merchant_verified_at ?? row.decided_at)}`
                    : ""}
                </p>
                <div className="mt-3">
                  <RowActions
                    row={row}
                    busy={rowBusy === row.id}
                    mobile
                    onApprove={() =>
                      void act(
                        row,
                        { action: "review", decision: "approved" },
                        "已批准，券已轉為待領取。"
                      )
                    }
                    onComplete={() =>
                      void act(row, { action: "fulfill", outcome: "completed" }, "已標記為已領取。")
                    }
                    onDanger={(kind) => {
                      setConfirmError(null);
                      setConfirmTarget({ row, kind });
                    }}
                  />
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      {/* 批量審批 sticky 操作列（只有 review?tab=redemptions 且 canBulkWrite、有待審列時渲染） */}
      {canBulkWrite && rows.length > 0 && (
        <BulkReviewBar
          selectableCount={visibleSelectable.length}
          selectedCount={selection.selected.size}
          allSelected={selection.allSelected}
          someSelected={selection.someSelected}
          onToggleAll={selection.toggleAll}
          summaryText={bulkSummaryText}
          primaryLabel={`批量批准（${selection.selected.size}）`}
          dangerLabel={`批量拒絕（${selection.selected.size}）`}
          onPrimary={() => openBulkMode("approve")}
          onDanger={() => openBulkMode("reject")}
          pending={bulkPending}
          hint={selection.hint}
        />
      )}

      <p className="text-xs leading-relaxed text-white/50">
        領取時間：店員核銷後為「核銷時間」，管理員在後台標記則為「審批時間」，兩者都代表這張券已被使用。
        券碼可點擊，會以新視窗開啟店員核銷頁，方便現場測試。
      </p>

      {/* 批量批准：二次確認（無 requireCheck；取消保留已勾選） */}
      {canBulkWrite && bulkMode?.kind === "approve" && (
        <ConfirmDialog
          title={`批准這 ${bulkCount} 筆兌換申請？`}
          confirmLabel={`批准 ${bulkCount} 筆`}
          pending={bulkPending}
          error={bulkError}
          onCancel={closeBulkDialog}
          onConfirm={() => void submitBulk("approve")}
          description={
            <div className="space-y-2">
              <p>
                將批准 <strong>{bulkCount}</strong>{" "}
                筆兌換申請，會員的電子券會立即轉為「待領取」，可到商戶核銷。
              </p>
              <p>
                合計花費積分：
                <strong>{bulkSelectedPoints.toLocaleString()} 分</strong>
                （批准不退分、不動庫存；庫存已於會員兌換時扣除）。
              </p>
              <ul className="list-disc space-y-1 pl-5 text-white/70">
                {bulkDetailItems}
              </ul>
              <p className="text-xs text-white/55">
                若別的管理員已先處理過，該筆會標示「已處理，略過」。
              </p>
            </div>
          }
        />
      )}

      {/* 批量拒絕：二次確認＋requireCheck（與單筆拒絕同字；會退分並回補庫存） */}
      {canBulkWrite && bulkMode?.kind === "reject" && (
        <ConfirmDialog
          title={`拒絕這 ${bulkCount} 筆兌換申請？`}
          confirmLabel="確認拒絕並退分"
          requireCheck="我了解這會退回積分並回補庫存，且無法復原。"
          pending={bulkPending}
          error={bulkError}
          onCancel={closeBulkDialog}
          onConfirm={() => void submitBulk("reject")}
          description={
            <div className="space-y-2">
              <p>
                共 <strong>{bulkCount}</strong> 筆，合計會退回{" "}
                <strong>{bulkSelectedPoints.toLocaleString()} 分</strong>{" "}
                到各會員的積分結餘，並回補禮品庫存。
              </p>
              <ul className="list-disc space-y-1 pl-5 text-white/70">
                <li>每筆會把該券花費的積分全數退回該會員。</li>
                <li>每筆禮品庫存 +1（不限量的禮品不變）。</li>
                <li>這些券會立即失效，會員無法再用它領取禮品。</li>
              </ul>
              <ul className="list-disc space-y-1 pl-5 text-white/70">
                {bulkDetailItems}
              </ul>
              <p className="text-xs text-white/55">
                若別的管理員已先處理過，該筆會標示「已處理，略過」。
              </p>
            </div>
          }
        />
      )}

      {/* 批量逐筆結果（全部成功／部分完成／沒有項目被更新）；不經 notice／error 顯示 */}
      {canBulkWrite && bulkOutcome && (
        <BulkResultDialog
          outcome={bulkOutcome}
          onClose={() => setBulkOutcome(null)}
        />
      )}

      {confirmTarget && (
        <ConfirmDialog
          title={confirmTarget.kind === "reject" ? "拒絕這筆兌換申請" : "取消這張電子券"}
          confirmLabel={confirmTarget.kind === "reject" ? "確認拒絕並退分" : "確認取消並退分"}
          pending={rowBusy === confirmTarget.row.id}
          error={confirmError}
          requireCheck="我了解這會退回積分並回補庫存，且無法復原。"
          description={
            <div className="space-y-2">
              <p>
                券碼{" "}
                <span className="font-mono text-white">
                  {groupCode(confirmTarget.row.pickup_code)}
                </span>
                （{confirmTarget.row.reward?.name ?? "禮品"}，
                {confirmTarget.row.points_spent.toLocaleString()} 分）
              </p>
              <ul className="list-disc space-y-1 pl-5 text-white/70">
                <li>
                  系統會把 <strong className="text-white">{confirmTarget.row.points_spent.toLocaleString()} 分</strong>
                  退回該會員的積分結餘。
                </li>
                <li>禮品庫存會 +1（不限量的禮品不變）。</li>
                <li>這張券會立即失效，會員無法再用它領取禮品。</li>
              </ul>
            </div>
          }
          onCancel={() => setConfirmTarget(null)}
          onConfirm={() => void confirmDanger()}
        />
      )}
    </div>
  );
}

function redemptionMemberName(row: RedemptionRow): string {
  return row.user?.display_name?.trim() || "（未具名會員）";
}

function redemptionRewardName(row: RedemptionRow): string {
  return row.reward?.name ?? "（禮品已下架）";
}

function RowActions({
  row,
  busy,
  mobile = false,
  onApprove,
  onComplete,
  onDanger,
}: {
  row: RedemptionRow;
  busy: boolean;
  mobile?: boolean;
  onApprove: () => void;
  onComplete: () => void;
  onDanger: (kind: "reject" | "cancel") => void;
}) {
  const base = mobile
    ? "inline-flex min-h-11 flex-1 items-center justify-center gap-1 rounded-lg border px-3 text-xs font-semibold disabled:opacity-50"
    : "inline-flex items-center justify-center rounded-lg border p-1.5 text-xs font-semibold disabled:opacity-50";

  if (row.status === "pending_approval") {
    return (
      <div className={`flex gap-1.5 ${mobile ? "w-full" : "justify-end"}`}>
        <button
          type="button"
          disabled={busy}
          onClick={onApprove}
          aria-label="批准這筆兌換"
          title="批准這筆兌換"
          className={`${base} border-emerald-500/45 text-emerald-200 hover:bg-emerald-500/10`}
        >
          {busy ? (
            <Loader2 size={14} className="animate-spin" />
          ) : (
            <CheckCircle2 size={14} />
          )}
          {mobile && "批准"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onDanger("reject")}
          aria-label="拒絕這筆兌換（會退分並回庫存）"
          title="拒絕這筆兌換（會退分並回庫存）"
          className={`${base} border-red-500/45 text-red-300 hover:bg-red-500/10`}
        >
          <XCircle size={14} />
          {mobile && "拒絕"}
        </button>
      </div>
    );
  }

  if (row.status === "pending") {
    return (
      <div className={`flex gap-1.5 ${mobile ? "w-full" : "justify-end"}`}>
        <button
          type="button"
          disabled={busy}
          onClick={onComplete}
          aria-label="標記為已領取"
          title="標記為已領取"
          className={`${base} border-emerald-500/45 text-emerald-200 hover:bg-emerald-500/10`}
        >
          {busy ? (
            <Loader2 size={14} className="animate-spin" />
          ) : (
            <CheckCircle2 size={14} />
          )}
          {mobile && "標記已領取"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onDanger("cancel")}
          aria-label="取消這張券（會退分並回庫存）"
          title="取消這張券（會退分並回庫存）"
          className={`${base} border-red-500/45 text-red-300 hover:bg-red-500/10`}
        >
          <XCircle size={14} />
          {mobile && "取消"}
        </button>
      </div>
    );
  }

  return (
    <span className={`block text-xs text-white/40 ${mobile ? "" : "text-right"}`}>
      {row.status === "completed" ? (mobile ? "已核銷，無需操作" : "已核銷") : "已取消"}
    </span>
  );
}

function CodeLink({ code }: { code: string | null }) {
  if (!code) return <span className="text-xs text-white/40">（未產生）</span>;
  return (
    <a
      href={`/v/${encodeURIComponent(code)}`}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 whitespace-nowrap font-mono text-xs font-semibold text-sky-300 underline-offset-4 hover:underline"
      title="以新視窗開啟店員核銷頁（測試用）"
    >
      {groupCode(code)}
      <ExternalLink size={11} aria-hidden />
    </a>
  );
}

function MemberAge({ user }: { user: RedemptionRow["user"] }) {
  const days = daysSince(user?.created_at);
  if (days === null) return null;
  const isNew = days < NEW_MEMBER_DAYS;
  return (
    <span
      className={`mt-1 inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
        isNew
          ? "border-amber-500/45 bg-amber-500/10 text-amber-200"
          : "border-white/15 bg-white/5 text-white/55"
      }`}
      title={`註冊於 ${formatMacau(user?.created_at)}`}
    >
      註冊 {days} 天
      {isNew ? "（新會員）" : ""}
    </span>
  );
}

function StatusPill({ status }: { status: string }) {
  return (
    <span
      className={`inline-flex whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusPillClass(
        status
      )}`}
    >
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}
