"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  Diff,
  Eye,
  FlaskConical,
  KeyRound,
  Loader2,
  Mail,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Search,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { formatDate, formatKm } from "@/lib/utils";
import { MemberCreateDialog } from "./MemberCreateDialog";
import { MemberDeleteDialog } from "./MemberDeleteDialog";
import { MemberDrawer } from "./MemberDrawer";
import { MemberEditDialog } from "./MemberEditDialog";
import { MemberKmDialog } from "./MemberKmDialog";
import { MemberPasswordDialog } from "./MemberPasswordDialog";
import { MemberPointsDialog } from "./MemberPointsDialog";
import { MemberVerificationDialog } from "./MemberVerificationDialog";
import { ErrorBanner, Modal, RoleBadge, StatusBadge, TestBadge } from "./ui";
import {
  isOkEnvelope,
  parseError,
  type MemberListData,
  type MemberRole,
  type MemberRow,
  type MemberStatus,
} from "./types";

/**
 * 後台會員管理（完整版）
 *
 * 資料流：一律打 /api/admin/members（後端會再驗一次管理員身分）。
 *  - 列表：GET ?q=&role=&status=&page=&limit=20
 *  - 詳情：抽屜自己打 GET /api/admin/members/[id]
 *  - 編輯：PATCH /api/admin/members
 *  - 更正總里程：PATCH /api/admin/members { total_km, km_reason }（P1-1）
 *  - 新增：POST /api/admin/members（無 service key 時後端回 501 SERVICE_ROLE_REQUIRED）
 *  - 刪除：DELETE /api/admin/members?userId=（無 service key 時為軟刪除＝停用）
 *
 * 深連結（P1-1）：`/admin/members?member=<uuid>&action=correct-km`
 *   從審核頁「更正里程」點進來時，直接打開該會員的抽屜＋更正對話框，
 *   不必先搜尋、再點開、再找按鈕 —— 誤按核准的人當下只想做一件事。
 *   參數由 server 端 page.tsx 讀 searchParams 傳進來（不用 useSearchParams，
 *   避免 client 元件為了讀 URL 而需要 Suspense 邊界）。
 *
 * 設計取捨：
 *  - 搜尋 debounce 300ms，切換條件時 AbortController 中止舊請求，避免舊結果覆蓋新結果
 *  - 所有錯誤都走頁內訊息區（role="alert"），不用 alert()
 *  - ≥768px 用表格；<768px 改卡片列表（P1-07 B）：表格 min-w-[840px] 在
 *    390px 會被裁掉（實測 table.scrollWidth 840 / 容器 348），且需要橫向滾動，
 *    手機改成「4 個關鍵欄位 + 點卡片展開其餘」，整頁不出現橫向滾動
 */

const PAGE_SIZE = 20;

type RoleFilter = "all" | MemberRole;
type StatusFilter = "all" | MemberStatus;

const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: "all", label: "全部狀態" },
  { value: "active", label: "正常" },
  { value: "suspended", label: "停權" },
  { value: "disabled", label: "停用" },
];

function memberName(member: MemberRow): string {
  return member.display_name?.trim() || member.email || "（未具名會員）";
}

/**
 * 管理員級別小標（列表用）。
 *
 * 只在真正有級別時渲染：1 → 第一級、2 → 第二級。
 * `null`（admin 但未設定 / 非管理員）與 `undefined`（migration 未跑）都不渲染——
 * 列表列的空間寶貴，這種異常態在抽屜裡才有足夠位置說明。
 * 站主要的是「一眼看出誰是第二級」，所以用與 TestBadge 同等級的視覺重量。
 */
function AdminLevelBadge({
  role,
  level,
}: {
  role: MemberRole;
  level?: number | null;
}) {
  if (role !== "admin") return null;
  if (level !== 1 && level !== 2) return null;
  return (
    <span
      className={`slab shrink-0 border px-1.5 py-0.5 text-[10px] font-bold leading-none ${
        level === 2
          ? "border-cobalt/50 bg-cobalt/15 text-accent-blue"
          : "border-vital/50 bg-vital/15 text-vital-bright"
      }`}
      aria-label={level === 2 ? "第二級管理員" : "第一級管理員"}
      title={level === 2 ? "第二級管理員" : "第一級管理員"}
    >
      {level === 2 ? "第二級" : "第一級"}
    </span>
  );
}

export function MemberManager({
  initialMemberId = null,
  initialAction = null,
  readOnly = false,
  isSuperAdmin = false,
  currentUserId = "",
  initialHasServiceRole = true,
}: {
  /** 深連結：進來就要打開的會員（來自 /admin/review 的「更正里程」） */
  initialMemberId?: string | null;
  /** 深連結：`"correct-km"` 時連更正對話框一起開 */
  initialAction?: "correct-km" | null;
  /**
   * 第二級管理員的「唯讀」模式（members 模組 = read）。
   * 唯讀時：只保留「檢視」，其餘寫入入口（編輯／積分／密碼／驗證／
   * 停用／測試帳號／刪除／新增會員／級別調整）一律不渲染。
   * 為什麼用「不渲染」而不是 disabled：站主要求「唔好等按落去才 403」，
   * 而且一排灰按鈕在手機上很佔位。
   */
  readOnly?: boolean;
  /** 僅第一級（超管）可管理其他帳號的管理員級別 */
  isSuperAdmin?: boolean;
  /** 目前登入的管理員 UUID（避免在抽屜中取消自己的管理員身分） */
  currentUserId?: string;
  /**
   * ISSUE-45：伺服器端已知道有沒有設 service key，直接當初始值，
   * 避免「新增會員」按鈕先亮後灰的閃爍。
   */
  initialHasServiceRole?: boolean;
} = {}) {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [page, setPage] = useState(1);

  const [members, setMembers] = useState<MemberRow[]>([]);
  const [total, setTotal] = useState(0);
  const [hasServiceRole, setHasServiceRole] = useState(initialHasServiceRole);

  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [drawerMember, setDrawerMember] = useState<MemberRow | null>(null);
  /** 手機卡片：同時只展開一張；換頁／改篩選時收合 */
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editMember, setEditMember] = useState<(MemberRow & { phone?: string | null }) | null>(null);
  const [deleteMember, setDeleteMember] = useState<MemberRow | null>(null);
  const [pointsMember, setPointsMember] = useState<MemberRow | null>(null);
  const [kmMember, setKmMember] = useState<MemberRow | null>(null);
  const [passwordMember, setPasswordMember] = useState<MemberRow | null>(null);
  const [verifyMember, setVerifyMember] = useState<MemberRow | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<
    | { type: "status"; member: MemberRow }
    | { type: "test"; member: MemberRow }
    | null
  >(null);

  const hasFilters = search !== "" || roleFilter !== "all" || statusFilter !== "all";
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  /* ---------- 搜尋 debounce 300ms ---------- */
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(query.trim());
      setPage(1);
      setExpandedId(null);
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  /* ---------- 讀取列表 ---------- */
  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          page: String(page),
          limit: String(PAGE_SIZE),
        });
        if (search) params.set("q", search);
        if (roleFilter !== "all") params.set("role", roleFilter);
        if (statusFilter !== "all") params.set("status", statusFilter);

        const res = await fetch(`/api/admin/members?${params.toString()}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const body: unknown = await res.json();
        if (controller.signal.aborted) return;

        if (!res.ok || !isOkEnvelope<MemberListData>(body)) {
          setMembers([]);
          setTotal(0);
          setError(parseError(body, "讀取會員資料失敗。").error);
          return;
        }

        const data = body.data;
        const list = Array.isArray(data.members) ? data.members : [];
        const nextTotal = Number(data.total) || 0;
        setMembers(list);
        setTotal(nextTotal);
        setHasServiceRole(data.has_service_role !== false);

        const lastPage = Math.max(1, Math.ceil(nextTotal / PAGE_SIZE));
        if (page > lastPage) setPage(lastPage);
      } catch (err) {
        if ((err as { name?: string }).name === "AbortError") return;
        setError("網路錯誤，請稍後再試。");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    void load();
    return () => controller.abort();
  }, [search, roleFilter, statusFilter, page, reloadKey]);

  /* ---------- 深連結：從審核頁「更正里程」直接進到對應會員 ----------
   * 只跑一次（useRef 防重入）：後續使用者自己關掉對話框，不該被 effect 再打開。
   * action=correct-km 時只開更正對話框、不疊抽屜（兩層 overlay 會讓 Esc 一次關兩層）。
   * 會員可能不在當前這一頁的清單裡，所以直接打詳情端點拿完整那一列。
   */
  const deepLinkHandled = useRef(false);
  useEffect(() => {
    if (deepLinkHandled.current || !initialMemberId) return;
    deepLinkHandled.current = true;
    const controller = new AbortController();
    const memberId = initialMemberId;

    async function openFromDeepLink() {
      try {
        const res = await fetch(
          `/api/admin/members/${encodeURIComponent(memberId)}`,
          { cache: "no-store", signal: controller.signal }
        );
        const body: unknown = await res.json();
        if (controller.signal.aborted) return;

        if (!res.ok || !isOkEnvelope<{ member: MemberRow }>(body)) {
          setError(parseError(body, "讀取會員詳情失敗。").error);
          return;
        }
        const member = body.data.member;
        if (!member) {
          setError("找不到這位會員。");
          return;
        }
        if (initialAction === "correct-km") setKmMember(member);
        else setDrawerMember(member);
      } catch (err) {
        if ((err as { name?: string }).name === "AbortError") return;
        setError("網路錯誤，請稍後再試。");
      }
    }

    void openFromDeepLink();
    return () => controller.abort();
  }, [initialMemberId, initialAction]);

  /* ---------- 啟用／停用快捷鍵 ---------- */
  async function toggleStatus(member: MemberRow) {
    const nextStatus: MemberStatus = member.status === "active" ? "suspended" : "active";
    setBusyId(member.member_id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/members", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: member.member_id, status: nextStatus }),
      });
      const body: unknown = await res.json();

      if (!res.ok || !isOkEnvelope<{ member?: MemberRow }>(body)) {
        setError(parseError(body, "更新會員狀態失敗。").error);
        return;
      }

      const updated = body.data.member;
      setMembers((prev) =>
        prev.map((row) =>
          row.member_id === member.member_id
            ? { ...row, ...(updated ?? {}), status: updated?.status ?? nextStatus }
            : row
        )
      );
      setNotice(
        `已將「${memberName(member)}」${nextStatus === "active" ? "啟用" : "停用"}。`
      );
    } catch {
      setError("網路錯誤，請稍後再試。");
    } finally {
      setBusyId(null);
    }
  }

  /* ---------- 測試帳號開關 ----------
   * true = 不計入公開排行榜（view 端過濾，切換後榜單立即少一人）。
   * 走 PATCH /api/admin/members，後端會再驗一次管理員身分並寫 admin_audit_log。
   */
  async function toggleTest(member: MemberRow) {
    const nextTest = member.is_test !== true;
    setBusyId(member.member_id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/members", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: member.member_id, is_test: nextTest }),
      });
      const body: unknown = await res.json();

      if (!res.ok || !isOkEnvelope<{ member?: MemberRow; is_test?: boolean | null }>(body)) {
        setError(parseError(body, "更新測試帳號旗標失敗。").error);
        return;
      }

      const updated = body.data.member;
      // updated 可能為 null（詳情查詢失敗），所以一定要有 ?? nextTest 保險
      const saved = body.data.is_test ?? updated?.is_test ?? nextTest;
      setMembers((prev) =>
        prev.map((row) =>
          row.member_id === member.member_id
            ? { ...row, ...(updated ?? {}), is_test: saved }
            : row
        )
      );
      setNotice(
        saved
          ? `已將「${memberName(member)}」標記為測試帳號，已從公開排行榜移除。`
          : `已取消「${memberName(member)}」的測試帳號標記，已回到公開排行榜。`
      );
    } catch {
      setError("網路錯誤，請稍後再試。");
    } finally {
      setBusyId(null);
    }
  }

  function clearFilters() {
    setQuery("");
    setSearch("");
    setRoleFilter("all");
    setStatusFilter("all");
    setPage(1);
    setExpandedId(null);
  }

  const summary = useMemo(() => {
    if (loading && members.length === 0) return "載入中…";
    if (total === 0) return "沒有符合條件的會員";
    return `共 ${total.toLocaleString()} 位會員`;
  }, [loading, members.length, total]);

  return (
    <div className="min-w-0 space-y-4">
      {/* ===== 頁內訊息區 ===== */}
      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {notice && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-start gap-2.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200"
        >
          <CheckCircle2 size={17} className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="關閉提示訊息"
            className="-mr-1 shrink-0 rounded p-1 text-emerald-200/70 transition hover:text-emerald-100"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* ===== 工具列 ===== */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <div className="relative w-full min-w-0 sm:max-w-xs sm:flex-1">
            <Search
              size={16}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-white/40"
            />
            <input
              type="search"
              className="field pl-9"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜尋名稱或電郵"
              aria-label="搜尋會員名稱或電郵"
            />
          </div>

          <select
            className="field w-auto"
            value={roleFilter}
            aria-label="依角色篩選"
            onChange={(event) => {
              setRoleFilter(event.target.value as RoleFilter);
              setPage(1);
              setExpandedId(null);
            }}
          >
            <option value="all">全部角色</option>
            <option value="admin">管理員</option>
            <option value="member">會員</option>
          </select>

          <select
            className="field w-auto"
            value={statusFilter}
            aria-label="依狀態篩選"
            onChange={(event) => {
              setStatusFilter(event.target.value as StatusFilter);
              setPage(1);
              setExpandedId(null);
            }}
          >
            {STATUS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => {
              setReloadKey((key) => key + 1);
              setExpandedId(null);
            }}
            disabled={loading}
            aria-label="重新整理會員列表"
            className="btn-base btn-ghost px-3 py-2 text-sm"
          >
            {loading ? (
              <Loader2 size={16} className="animate-spin" />
            ) : (
              <RefreshCw size={16} />
            )}
            重新整理
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            disabled={!hasServiceRole || readOnly}
            aria-label={readOnly ? "唯讀權限，無法新增會員" : "新增會員"}
            title={
              readOnly
                ? "唯讀權限，無法新增會員"
                : hasServiceRole
                  ? undefined
                  : "未設定服務金鑰，無法新增帳號"
            }
            aria-describedby={hasServiceRole ? undefined : "service-role-hint"}
            className="btn-base btn-cobalt min-h-11 w-full justify-center px-4 py-2 text-sm sm:w-auto"
          >
            <Plus size={16} /> 新增會員
          </button>
        </div>
      </div>

      {!hasServiceRole && (
        <p
          id="service-role-hint"
          className="flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
        >
          <KeyRound size={14} className="mt-0.5 shrink-0" />
          未設定服務金鑰，無法新增帳號；刪除會員時只會停用。
        </p>
      )}

      {/* ===== 列表：<768px 卡片 / ≥768px 表格 ===== */}

      {/* --- 手機卡片（hidden md:block 的表格不動，這裡是獨立版型） --- */}
      <ul className="space-y-2 md:hidden" aria-busy={loading}>
        {loading && members.length === 0 ? (
          Array.from({ length: 6 }).map((_, index) => (
            <li
              key={`m-skeleton-${index}`}
              className="card-dark animate-pulse p-3.5"
            >
              <span className="block h-4 w-2/3 rounded bg-white/10" />
              <span className="mt-3 flex gap-4">
                <span className="block h-3 w-14 rounded bg-white/10" />
                <span className="block h-3 w-14 rounded bg-white/10" />
              </span>
            </li>
          ))
        ) : members.length === 0 ? (
          <li className="card-dark px-4 py-12 text-center text-sm text-white/60">
            {error ? (
              "暫時無法顯示會員資料。"
            ) : hasFilters ? (
              <div className="space-y-3">
                <p>找不到符合條件的會員。</p>
                <button
                  type="button"
                  onClick={clearFilters}
                  className="btn-base btn-ghost px-4 py-2 text-xs"
                >
                  清除篩選
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                <Users size={22} className="mx-auto text-white/30" />
                <p>尚無會員資料。</p>
              </div>
            )}
          </li>
        ) : (
          members.map((member) => {
            const open = expandedId === member.member_id;
            const panelId = `member-panel-${member.member_id}`;
            const name = memberName(member);
            return (
              <li key={member.member_id} className="card-dark overflow-hidden">
                {/* 折疊態：姓名／狀態／積分／總里程（點擊展開）
                    注意：<button> 只放 phrasing content，所以內層全部用 <span> */}
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={panelId}
                  onClick={() => setExpandedId(open ? null : member.member_id)}
                  className="flex min-h-11 w-full flex-col gap-2 px-3.5 py-3 text-left transition hover:bg-white/5"
                >
                  <span className="flex w-full min-w-0 items-center gap-2">
                    <span
                      className="min-w-0 flex-1 truncate font-semibold"
                      title={name}
                    >
                      {member.display_name?.trim() || "（未具名會員）"}
                    </span>
                    <AdminLevelBadge role={member.role} level={member.admin_level} />
                    {member.is_test === true && <TestBadge />}
                    <StatusBadge status={member.status} />
                    <ChevronDown
                      size={16}
                      aria-hidden
                      className={`shrink-0 text-white/50 transition-transform ${
                        open ? "rotate-180" : ""
                      }`}
                    />
                  </span>
                  <span className="flex w-full min-w-0 items-baseline gap-4">
                    <span className="min-w-0 flex-1">
                      <span className="block text-[11px] text-white/45">
                        積分
                      </span>
                      <span className="block truncate text-sm font-semibold tabular-nums">
                        {Number(member.points ?? 0).toLocaleString()}
                      </span>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[11px] text-white/45">
                        總里程
                      </span>
                      <span className="block truncate text-sm font-semibold tabular-nums">
                        {formatKm(member.total_km)} km
                      </span>
                    </span>
                  </span>
                </button>

                {/* 展開態：其餘欄位 + 全部操作（與表格版行為一致） */}
                {open && (
                  <div
                    id={panelId}
                    className="border-t border-ink-line px-3.5 py-3"
                  >
                    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-xs">
                      <div className="flex min-w-0 items-baseline gap-2">
                        <dt className="shrink-0 text-[11px] text-white/45">
                          電郵
                        </dt>
                        <dd className="min-w-0 break-words text-white/80">
                          {member.email ?? "—"}
                        </dd>
                      </div>
                      <div className="flex min-w-0 items-center gap-2">
                        <dt className="shrink-0 text-[11px] text-white/45">
                          角色
                        </dt>
                        <dd>
                          <RoleBadge role={member.role} />
                        </dd>
                      </div>
                      <div className="flex min-w-0 items-baseline gap-2">
                        <dt className="shrink-0 text-[11px] text-white/45">
                          加入日期
                        </dt>
                        <dd className="min-w-0 break-words text-white/70">
                          {formatDate(member.created_at)}
                        </dd>
                      </div>
                      <div className="flex min-w-0 items-baseline gap-2">
                        <dt className="shrink-0 text-[11px] text-white/45">
                          最後登入
                        </dt>
                        <dd className="min-w-0 break-words text-white/70">
                          {formatDate(member.last_sign_in_at)}
                        </dd>
                      </div>
                    </dl>

                    {member.status_reason && (
                      <p className="mt-2 break-words text-xs text-white/50">
                        停用原因：{member.status_reason}
                      </p>
                    )}

                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <CardAction onClick={() => setDrawerMember(member)}>
                        <Eye size={14} /> 檢視
                      </CardAction>
                      {readOnly ? null : (
                      <>
                      <CardAction onClick={() => setEditMember(member)}>
                        <Pencil size={14} /> 編輯
                      </CardAction>
                      <CardAction onClick={() => setPointsMember(member)}>
                        <Diff size={14} /> 調整積分
                      </CardAction>
                      <CardAction onClick={() => setPasswordMember(member)}>
                        <KeyRound size={14} /> 重設密碼
                      </CardAction>
                      <CardAction onClick={() => setVerifyMember(member)}>
                        <Mail size={14} /> 重寄驗證
                      </CardAction>
                      <CardAction
                        onClick={() => setConfirmAction({ type: "status", member })}
                        disabled={busyId === member.member_id}
                        tone={member.status === "active" ? "warn" : "ok"}
                      >
                        {busyId === member.member_id ? (
                          <Loader2 size={14} className="animate-spin" />
                        ) : (
                          <Power size={14} />
                        )}
                        {member.status === "active" ? "停用" : "啟用"}
                      </CardAction>
                      <CardAction
                        onClick={() => setConfirmAction({ type: "test", member })}
                        disabled={busyId === member.member_id}
                        tone={member.is_test === true ? "ok" : "default"}
                        className="col-span-2"
                      >
                        {busyId === member.member_id ? (
                          <Loader2 size={14} className="animate-spin" />
                        ) : (
                          <FlaskConical size={14} />
                        )}
                        {member.is_test === true ? "取消測試帳號" : "標記為測試帳號"}
                      </CardAction>
                      <CardAction
                        onClick={() => setDeleteMember(member)}
                        tone="danger"
                        className="col-span-2"
                      >
                        <Trash2 size={14} /> 刪除
                      </CardAction>
                      </>
                      )}
                    </div>
                  </div>
                )}
              </li>
            );
          })
        )}
      </ul>

      {/* --- 桌面表格（≥768px；markup 與改動前一致） --- */}
      <div className="hidden min-w-0 overflow-x-auto rounded-xl border border-ink-line md:block" aria-busy={loading}>
        <table className="w-full min-w-[840px] table-fixed text-sm">
          <caption className="sr-only">
            會員列表，共 {total} 位；點擊列可開啟詳情抽屜
          </caption>
          <colgroup>
            {/* 操作欄 22% → 27%：多了「測試帳號」開關後共 8 顆圖示 ≈ 200px，
                22% 在 840px 最小寬度下只有 161px 會擠出格線；其餘欄位各讓 1-2%。 */}
            <col className="w-[16%]" />
            <col className="w-[13%]" />
            <col className="w-[9%]" />
            <col className="w-[8%]" />
            <col className="w-[7%]" />
            <col className="w-[9%]" />
            <col className="w-[11%]" />
            <col className="w-[27%]" />
          </colgroup>
          <thead className="bg-ink-soft text-left text-xs text-white/60">
            <tr>
              <th scope="col" className="whitespace-nowrap px-3 py-3 font-semibold">名稱</th>
              <th scope="col" className="whitespace-nowrap px-3 py-3 font-semibold">電郵</th>
              <th scope="col" className="whitespace-nowrap px-3 py-3 font-semibold">角色</th>
              <th scope="col" className="whitespace-nowrap px-3 py-3 font-semibold">狀態</th>
              <th scope="col" className="whitespace-nowrap px-3 py-3 text-right font-semibold">積分</th>
              <th scope="col" className="whitespace-nowrap px-3 py-3 text-right font-semibold">總里程</th>
              <th scope="col" className="whitespace-nowrap px-3 py-3 font-semibold">加入日期</th>
              <th scope="col" className="sticky right-0 z-10 whitespace-nowrap border-l border-ink-line bg-ink-soft px-3 py-3 text-right font-semibold">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ink-line">
            {loading && members.length === 0 ? (
              Array.from({ length: 6 }).map((_, index) => (
                <tr key={`skeleton-${index}`} className="animate-pulse">
                  {Array.from({ length: 8 }).map((__, cell) => (
                    <td key={cell} className="px-3 py-3.5">
                      <span className="block h-3.5 rounded bg-white/10" />
                    </td>
                  ))}
                </tr>
              ))
            ) : members.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-12 text-center text-sm text-white/60">
                  {error ? (
                    "暫時無法顯示會員資料。"
                  ) : hasFilters ? (
                    <div className="space-y-3">
                      <p>找不到符合條件的會員。</p>
                      <button
                        type="button"
                        onClick={clearFilters}
                        className="btn-base btn-ghost px-4 py-2 text-xs"
                      >
                        清除篩選
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <Users size={22} className="mx-auto text-white/30" />
                      <p>尚無會員資料。</p>
                    </div>
                  )}
                </td>
              </tr>
            ) : (
              members.map((member) => (
                <tr
                  key={member.member_id}
                  onClick={() => setDrawerMember(member)}
                  className="cursor-pointer transition hover:bg-white/5 focus-within:bg-white/5"
                >
                  <td className="px-3 py-3">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="min-w-0 truncate font-semibold" title={memberName(member)}>
                        {member.display_name?.trim() || "（未具名會員）"}
                      </span>
                      <AdminLevelBadge role={member.role} level={member.admin_level} />
                      {member.is_test === true && <TestBadge />}
                    </div>
                    <div className="truncate text-xs text-white/45">
                      最後登入 {formatDate(member.last_sign_in_at)}
                    </div>
                  </td>
                  <td className="max-w-[180px] truncate px-3 py-3 text-white/70" title={member.email ?? undefined}>
                    {member.email ?? "—"}
                  </td>
                  <td className="px-3 py-3">
                    <RoleBadge role={member.role} />
                  </td>
                  <td className="px-3 py-3">
                    <StatusBadge status={member.status} />
                    {member.status_reason && (
                      <span
                        className="mt-1 block max-w-[160px] truncate text-xs text-white/40"
                        title={member.status_reason}
                      >
                        {member.status_reason}
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">
                    {Number(member.points ?? 0).toLocaleString()}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">
                    {formatKm(member.total_km)} km
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-white/70">
                    {formatDate(member.created_at)}
                  </td>
                  <td className="sticky right-0 z-10 whitespace-nowrap border-l border-ink-line bg-ink px-3 py-3">
                    <div className="flex items-center justify-end gap-0">
                      <IconAction
                        label={`檢視 ${memberName(member)} 的詳情`}
                        onClick={() => setDrawerMember(member)}
                      >
                        <Eye size={15} />
                      </IconAction>
                      {readOnly ? null : (
                      <>
                      <IconAction
                        label={`編輯 ${memberName(member)}`}
                        onClick={() => setEditMember(member)}
                      >
                        <Pencil size={15} />
                      </IconAction>
                      <IconAction label="調整積分" onClick={() => setPointsMember(member)}>
                        <Diff size={15} />
                      </IconAction>
                      <IconAction label="重設密碼" onClick={() => setPasswordMember(member)}>
                        <KeyRound size={15} />
                      </IconAction>
                      <IconAction label="重寄驗證信" onClick={() => setVerifyMember(member)}>
                        <Mail size={15} />
                      </IconAction>
                      <IconAction
                        label={
                          member.is_test === true
                            ? `取消「${memberName(member)}」的測試帳號標記`
                            : `將「${memberName(member)}」標記為測試帳號（不計入公開排行榜）`
                        }
                        onClick={() => setConfirmAction({ type: "test", member })}
                        disabled={busyId === member.member_id}
                        tone={member.is_test === true ? "ok" : "default"}
                      >
                        {busyId === member.member_id ? (
                          <Loader2 size={15} className="animate-spin" />
                        ) : (
                          <FlaskConical size={15} />
                        )}
                      </IconAction>
                      <IconAction
                        label={
                          member.status === "active"
                            ? `停用 ${memberName(member)}`
                            : `啟用 ${memberName(member)}`
                        }
                        onClick={() => setConfirmAction({ type: "status", member })}
                        disabled={busyId === member.member_id}
                        tone={member.status === "active" ? "warn" : "ok"}
                      >
                        {busyId === member.member_id ? (
                          <Loader2 size={15} className="animate-spin" />
                        ) : (
                          <Power size={15} />
                        )}
                      </IconAction>
                      <IconAction
                        label={`刪除 ${memberName(member)}`}
                        onClick={() => setDeleteMember(member)}
                        tone="danger"
                      >
                        <Trash2 size={15} />
                      </IconAction>
                      </>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* ===== 分頁 ===== */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-white/60">
        <span>{summary}</span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setPage((current) => Math.max(1, current - 1));
              setExpandedId(null);
            }}
            disabled={page <= 1 || loading}
            aria-label="上一頁"
            className="btn-base btn-ghost px-3 py-1.5 text-xs"
          >
            <ChevronLeft size={15} /> 上一頁
          </button>
          <span aria-live="polite" className="tabular-nums">
            第 {page} / {totalPages} 頁
          </span>
          <button
            type="button"
            onClick={() => {
              setPage((current) => Math.min(totalPages, current + 1));
              setExpandedId(null);
            }}
            disabled={page >= totalPages || loading}
            aria-label="下一頁"
            className="btn-base btn-ghost px-3 py-1.5 text-xs"
          >
            下一頁 <ChevronRight size={15} />
          </button>
        </div>
      </div>

      {/* ===== 抽屜與對話框 ===== */}
      {drawerMember && (
        <MemberDrawer
          key={drawerMember.member_id}
          member={drawerMember}
          readOnly={readOnly}
          canManageAdminLevel={isSuperAdmin}
          currentUserId={currentUserId}
          onAdminLevelChanged={(memberId, level) => {
            /*
             * 即時回寫列表那一列（level 是後端回的 data.admin_level）：
             *   2    → role='admin'、admin_level=2
             *   1    → role='admin'、admin_level=1
             *   null → 取消管理員：role 也會被後端改回 'member'
             * 不再用「送出的請求值」推，避免與後端實際結果不一致。
             */
            setMembers((prev) =>
              prev.map((row) =>
                row.member_id === memberId
                  ? {
                      ...row,
                      role: level === null ? "member" : "admin",
                      admin_level: level,
                    }
                  : row
              )
            );
          }}
          onClose={() => setDrawerMember(null)}
          onEdit={(member) => {
            setDrawerMember(null);
            setEditMember(member);
          }}
          onAdjustPoints={(member) => {
            setDrawerMember(null);
            setPointsMember(member);
          }}
          onCorrectKm={(member) => {
            setDrawerMember(null);
            setKmMember(member);
          }}
          onResetPassword={(member) => {
            setDrawerMember(null);
            setPasswordMember(member);
          }}
        />
      )}

      {kmMember && (
        <MemberKmDialog
          member={kmMember}
          onClose={() => setKmMember(null)}
          onUpdated={(updated, totalKm) => {
            const patched = { ...updated, total_km: totalKm };
            setMembers((prev) =>
              prev.map((row) =>
                row.member_id === updated.member_id
                  ? { ...row, ...patched }
                  : row
              )
            );
            // 抽屜若還開著（從抽屜進來的情況）也要同步，否則會顯示舊里程
            setDrawerMember((current) =>
              current && current.member_id === updated.member_id
                ? { ...current, ...patched }
                : current
            );
            setNotice(
              `已更正「${memberName(updated)}」總里程為 ${formatKm(totalKm)} km。`
            );
          }}
        />
      )}

      {editMember && (
        <MemberEditDialog
          member={editMember}
          onClose={() => setEditMember(null)}
          onSaved={(updated) => {
            setMembers((prev) =>
              prev.map((row) => (row.member_id === updated.member_id ? { ...row, ...updated } : row))
            );
            setNotice(`已更新「${memberName(updated)}」的資料。`);
          }}
        />
      )}

      {pointsMember && (
        <MemberPointsDialog
          member={pointsMember}
          onClose={() => setPointsMember(null)}
          onUpdated={(updated, points) => {
            setMembers((prev) =>
              prev.map((row) =>
                row.member_id === updated.member_id ? { ...row, ...updated, points } : row
              )
            );
            setNotice(`已將「${memberName(updated)}」的積分調整為 ${points.toLocaleString()}。`);
          }}
        />
      )}

      {passwordMember && (
        <MemberPasswordDialog
          member={passwordMember}
          onClose={() => setPasswordMember(null)}
        />
      )}

      {verifyMember && (
        <MemberVerificationDialog
          member={verifyMember}
          onClose={() => setVerifyMember(null)}
        />
      )}

      {createOpen && (
        <MemberCreateDialog
          onClose={() => setCreateOpen(false)}
          onCreated={(name) => {
            setNotice(`已新增會員「${name}」。`);
            setPage(1);
            setReloadKey((key) => key + 1);
          }}
          onServiceRoleRequired={() => setHasServiceRole(false)}
        />
      )}

      {deleteMember && (
        <MemberDeleteDialog
          member={deleteMember}
          onClose={() => setDeleteMember(null)}
          onDeleted={(member, softDeleted) => {
            setNotice(
              softDeleted
                ? `未設定服務金鑰，已改為停用「${memberName(member)}」。`
                : `已刪除「${memberName(member)}」。`
            );
            setReloadKey((key) => key + 1);
          }}
        />
      )}

      {confirmAction && (() => {
        const target = confirmAction.member;
        const targetName = memberName(target);
        const isBusy = busyId === target.member_id;
        const isStatus = confirmAction.type === "status";
        const willSuspend = isStatus && target.status === "active";
        const willMarkTest = !isStatus && target.is_test !== true;

        const title = isStatus
          ? willSuspend
            ? "確認停權會員"
            : "確認啟用會員"
          : willMarkTest
            ? "確認標記為測試帳號"
            : "確認取消測試帳號標記";

        const confirmLabel = isStatus
          ? willSuspend
            ? "確認停權"
            : "確認啟用"
          : willMarkTest
            ? "確認標記"
            : "確認取消標記";

        const body = isStatus ? (
          willSuspend ? (
            <>
              確定要將會員「<span className="font-semibold text-white">{targetName}</span>
              」設為停權嗎？停權後會立即<strong>阻斷該帳號登入</strong>，直到重新啟用。
            </>
          ) : (
            <>
              確定要重新啟用會員「<span className="font-semibold text-white">{targetName}</span>
              」嗎？啟用後該會員將恢復登入權限。
            </>
          )
        ) : willMarkTest ? (
          <>
            確定要將會員「<span className="font-semibold text-white">{targetName}</span>
            」標記為測試帳號嗎？標記後將<strong>自公開排行榜與站統計移除</strong>
            （帳號、積分與里程仍會保留）。
          </>
        ) : (
          <>
            確定要取消會員「<span className="font-semibold text-white">{targetName}</span>
            」的測試帳號標記嗎？取消後將重新回到公開排行榜與站統計。
          </>
        );

        return (
          <Modal
            title={title}
            description={target.email ?? "無電郵"}
            width="max-w-md"
            onClose={() => {
              if (!isBusy) setConfirmAction(null);
            }}
            footer={
              <>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => setConfirmAction(null)}
                  className="btn-base btn-ghost"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={async () => {
                    if (isStatus) await toggleStatus(target);
                    else await toggleTest(target);
                    setConfirmAction(null);
                  }}
                  className={`btn-base ${willSuspend ? "btn-vital" : "btn-cobalt"}`}
                >
                  {isBusy ? <Loader2 size={16} className="animate-spin" /> : null}
                  {confirmLabel}
                </button>
              </>
            }
          >
            <p className="text-sm leading-relaxed text-white/80">{body}</p>
          </Modal>
        );
      })()}
    </div>
  );
}

function IconAction({
  label,
  onClick,
  disabled = false,
  tone = "default",
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  tone?: "default" | "warn" | "ok" | "danger";
  children: ReactNode;
}) {
  const toneClass =
    tone === "danger"
      ? "hover:border-red-500/50 hover:text-red-300"
      : tone === "warn"
        ? "hover:border-amber-500/50 hover:text-amber-300"
        : tone === "ok"
          ? "hover:border-emerald-500/50 hover:text-emerald-300"
          : "hover:border-white/40 hover:text-white";

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className={`rounded-lg border border-white/15 p-1 text-white/65 transition disabled:opacity-50 ${toneClass}`}
    >
      {children}
    </button>
  );
}

/**
 * 手機卡片內的操作按鈕：帶文字、可點區域 44px（純 icon 在觸控上太小）。
 * 不呼叫 stopPropagation —— 卡片 header 才是展開控制，這些按鈕是它的兄弟節點，
 * 不是巢狀在 <button> 裡。
 */
function CardAction({
  onClick,
  disabled = false,
  tone = "default",
  className = "",
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  tone?: "default" | "warn" | "ok" | "danger";
  className?: string;
  children: ReactNode;
}) {
  const toneClass =
    tone === "danger"
      ? "border-red-500/40 text-red-300 hover:bg-red-500/10"
      : tone === "warn"
        ? "border-amber-500/40 text-amber-300 hover:bg-amber-500/10"
        : tone === "ok"
          ? "border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10"
          : "border-white/15 text-white/75 hover:bg-white/5 hover:text-white";

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-semibold transition disabled:opacity-50 ${toneClass} ${className}`}
    >
      {children}
    </button>
  );
}
