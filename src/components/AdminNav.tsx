"use client";

import { Suspense, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  BarChart3,
  Bug,
  CalendarDays,
  CalendarRange,
  ClipboardCheck,
  Dumbbell,
  FileText,
  Flag,
  Gift,
  Images,
  LayoutDashboard,
  Menu,
  Package,
  Palette,
  ScrollText,
  TicketCheck,
  Trophy,
  Users,
  X,
  type LucideIcon,
  ListOrdered,
} from "lucide-react";
import { useOverlay } from "@/app/admin/members/useOverlay";

/**
 * 後台選單（P1-07 A / P1-09；IA 重整 第一階段 20261114、**第二階段 20261114**）
 *
 * 兩種呈現，共用同一份 GROUPS 資料（避免兩份清單不同步）：
 *  - <768px：頂部 56px 列「後台 + 選單」＋ 全屏抽屜（分組、每項 44px）。
 *  - ≥768px：垂直側欄，同樣渲染 6 個分組標題。
 *
 * ── 第二階段：20 項 → 14 項（6 組），合併 6 個入口 ──────────────────────
 * 合併的是「入口」，不是功能；被合併的路由**全部保留**（可能有人 bookmark），
 * 舊頁頂部改放 `MovedNotice` 導引橫幅到新位置：
 *   1. 訓練場次 /admin/sessions   → 班表 /admin/schedule（該頁第一階段已改唯讀）
 *   2. HYROX 場次 /admin/hyrox    → 活動 /admin/events?tab=hyrox
 *   3. 簽到確認 /admin/checkins   ┐
 *   4. 跑步紀錄 /admin/runs       ┴→ 待審核 /admin/review（4 個分頁）
 *      ＋兌換待審批、HYROX 付款待確認也收進同一頁的另外兩個分頁
 *   5. 積分 /admin/point-rules    ┐
 *   6. 月度名單 /admin/monthly    ├→ 積分與發券 /admin/points（3–4 個分頁）
 *   7. 優惠券 /admin/coupons      ┘
 *   8. 商戶管理 /admin/merchants  → 兌換與商戶 /admin/redemptions?tab=merchants
 * （淨減 6 項 = 20 − 14：sessions、hyrox、runs+checkins 兩項併一項、
 *   point-rules／monthly／coupons 三項併一項、merchants。）
 *
 * ── 為什麼桌面前一版會「看不到最後一項」──────────────────────────────
 * 舊版桌面把分組攤平成 FLAT_LINKS，分組標題只存在於手機抽屜，於是 1440×900
 * 看到的是一條 20 項長清單。第一階段已改為桌面也渲染 GROUPS（34px 列高）。
 * 現在 18 項／7 組（2026-12-02 加「活動名單」；2026-12-11 加「錯誤記錄」；
 * 原註解的 15 項已過時——ISSUE-46）：
 * 18×34 + 7×~19 + padding ≈ 754px，
 * 容器可用高度 820px，**不需要內部滾動**（驗算見下方常數註解）。
 * 舊版 14 項時為 606px；加一項只多 34px，仍在預算內。
 *
 * ── 待辦數字（第二階段 C）──────────────────────────────────────────
 * `pendingTotal` 由 `src/app/admin/layout.tsx`（Server）用 `getAdminTodoCounts()`
 * 算好傳入（4 支 head:true count 查詢）。顯示紀律：
 *   null（查詢失敗／未連接 DB）→ 顯示「—」，**不顯示 0**。
 *   把失敗畫成 0，等於告訴管理員「今天沒事」，比留白更危險。
 *
 * 抽屜的三個坑（與 src/components/MobileNav.tsx 一致的做法）：
 *  1. 遮罩用 createPortal 掛到 <body>：祖先若有 backdrop-filter / transform
 *     會成為 position:fixed 的 containing block，留在原處會塌成 56px 高。
 *  2. 開關狀態用「開啟當下的 pathname」推導（openPath），換頁自動收起，
 *     不需要在 effect 裡 setState（會觸發 react-hooks/set-state-in-effect）。
 *  3. mounted 用 useSyncExternalStore 取得，保證 SSR / 首屏 hydration 輸出一致。
 *
 * Esc 關閉、Tab focus 循環、鎖背景滾動、焦點還原都交給 useOverlay
 * （src/app/admin/members/useOverlay.ts）。
 */

import {
  FULL_ACCESS,
  PATH_MODULE,
  canView,
  isReadOnly,
  type AdminAccess,
} from "./adminModules";

interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  exact?: boolean;
  /** 低頻項視覺弱化：對比降低，但仍可讀、可點、可 focus，不隱藏 */
  muted?: boolean;
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

/**
 * 18 項 / 7 組。圖示互不重複（S3-1：先前 ClipboardCheck 同時用在
 * 簽到與跑步、Gift 同時用在發券與禮品、TicketCheck 同時用在兌換與優惠券）。
 */
const GROUPS: NavGroup[] = [
  {
    title: "今日",
    items: [
      { href: "/admin", label: "今日工作台", icon: LayoutDashboard, exact: true },
      // 每月才看一次 → 視覺弱化（不隱藏）
      { href: "/admin/analytics", label: "數據分析", icon: BarChart3, muted: true },
    ],
  },
  {
    title: "開課",
    items: [
      // 班表是排課唯一入口（吸收訓練場次：按月檢視、逐場編輯、複製上月、一次發布）
      { href: "/admin/schedule", label: "班表", icon: CalendarRange },
      // 活動分三個分頁（一般活動 / HYROX / 賽事）
      { href: "/admin/events", label: "活動", icon: CalendarDays },
      // 直達賽事報名與攝影服務統計（免再由活動頁點進賽事分頁）
      { href: "/admin/events?tab=races", label: "賽事報名統計", icon: Flag },
      { href: "/admin/races", label: "完賽榜賽事名", icon: Trophy },
      // 活動名單：活動報名與班表報名合併成同一份（2026-12-02）
      { href: "/admin/event-roster", label: "活動名單", icon: Users },
    ],
  },
  {
    // 完賽榜類別管理：先只有 HYROX 一項，之後可能再加（例如跑步榜類別）
    title: "完賽榜類別管理",
    items: [
      { href: "/admin/hyrox-divisions", label: "HYROX 完賽榜", icon: ListOrdered },
    ],
  },
  {
    title: "會員",
    items: [
      { href: "/admin/members", label: "會員", icon: Users },
      // 此項右側顯示總待處理數（見 pendingTotal）
      { href: "/admin/review", label: "待審核", icon: ClipboardCheck },
      // 規則／補發獎勵／月度達標／優惠券 四個分頁
      { href: "/admin/points", label: "積分與發券", icon: Gift },
    ],
  },
  {
    title: "兌換",
    items: [
      { href: "/admin/rewards", label: "禮品", icon: Package },
      // 兌換紀錄／商戶 PIN 兩個分頁
      { href: "/admin/redemptions", label: "兌換與商戶", icon: TicketCheck },
    ],
  },
  {
    title: "網站",
    items: [
      { href: "/admin/content", label: "網站內容", icon: FileText },
      { href: "/admin/slides", label: "首頁輪播", icon: Images },
      { href: "/admin/coaches", label: "教練", icon: Dumbbell },
      { href: "/admin/site-settings", label: "外觀設定", icon: Palette },
    ],
  },
  {
    title: "系統",
    items: [
      // 只在追查問題時看 → 視覺弱化（不隱藏）
      { href: "/admin/audit-log", label: "操作紀錄", icon: ScrollText, muted: true },
      // 錯誤紀錄（20261211）：與操作紀錄同屬「出事了來這裡查」，
      // 所以放同一組、不另開群組。**不加 muted**：它是「有事要看」，
      // 弱化會讓人忽略；第二級管理員（read）也看得到（後端 GET 對 read 開放，
      // PATH_MODULE 已有 /admin/errors → errors，canView 對 read 回 true）。
      { href: "/admin/errors", label: "錯誤記錄", icon: Bug },
    ],
  },
];

/**
 * 桌面側欄的列高與分組標題間距（像素）。
 *
 * 這兩個數字是「14 項在 1440×900 不需滾動」的唯一來源，改動前請重算：
 *   14 × 34 + 6 × (~19) + 容器上下 padding 16 ≈ 606px
 *   容器 `md:max-h-[calc(100dvh-5rem)]`（900vh → 820px）→ 不觸發內部滾動；
 *   自然位置（admin/layout.tsx 的 md:pt-[5.5rem] = 88px）下最後一項
 *   bottom ≈ 700 < 900。
 */
const ITEM_H = "h-[34px]";
const GROUP_TITLE_BASE =
  "px-3 pb-0.5 text-[11px] font-bold leading-none tracking-[0.14em] text-white/45";

/** 待審核項的數字徽章：查詢失敗 → 「—」，不假裝 0 */
function PendingBadge({
  value,
  active,
}: {
  value: number | null;
  active: boolean;
}) {
  const text = value === null ? "—" : String(value);
  const tone =
    value === null
      ? "bg-white/5 text-white/45"
      : value > 0
        ? active
          ? "bg-white/25 text-white"
          : "bg-vital-bright/15 text-vital-bright"
        : active
          ? "bg-white/15 text-white/70"
          : "bg-white/5 text-white/45";
  return (
    <span
      className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums leading-none ${tone}`}
      aria-label={value === null ? "待處理件數讀取失敗" : `待處理 ${value} 件`}
    >
      {text}
    </span>
  );
}

/**
 * 唯讀模組的小標：看得到、進得去，但改不了。
 * 刻意比「待審核」的數字徽章低調 —— 它是一個長期狀態，不是待辦。
 */
function ReadOnlyChip() {
  return (
    <span
      className="shrink-0 rounded-full border border-white/15 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white/45"
      aria-label="唯讀權限：可查看但不能修改"
      title="唯讀權限：可查看但不能修改"
    >
      唯讀
    </span>
  );
}

function modulePathOf(href: string): string {
  const idx = href.indexOf("?");
  return idx === -1 ? href : href.slice(0, idx);
}

function isActive(
  item: NavItem,
  pathname: string,
  currentTab: string | null
): boolean {
  if (item.href === "/admin/events?tab=races") {
    return pathname === "/admin/events" && currentTab === "races";
  }
  if (item.href === "/admin/events") {
    return pathname === "/admin/events" && currentTab !== "races";
  }
  return item.exact
    ? pathname === item.href
    : pathname === item.href || pathname.startsWith(item.href + "/");
}

const subscribeNoop = () => () => {};

function AdminNavInner({
  pendingTotal = null,
  access = FULL_ACCESS,
  currentTab = null,
}: {
  pendingTotal?: number | null;
  access?: AdminAccess;
  currentTab?: string | null;
}) {
  const pathname = usePathname();
  const navKey = `${pathname}?${currentTab ?? ""}`;
  const [openPath, setOpenPath] = useState<string | null>(null);
  const open = openPath !== null && openPath === navKey;

  const drawerRef = useRef<HTMLDivElement>(null);
  const drawerId = "admin-nav-drawer";

  // client mount 後才為 true：SSR 與首屏 hydration 都輸出 false，避免不一致
  const mounted = useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false
  );

  useOverlay(open && mounted, drawerRef, () => setOpenPath(null));

  /**
   * 依權限過濾後的側欄分組。
   *
   * 規則：PATH_MODULE 裡查不到模組的項目（例如「今日工作台 /admin」）
   * 一律保留 —— 它是登入後的落地頁，沒有任何寫入操作，隱藏它等於讓
   * 第二級管理員登入後沒有首頁可看。
   * 整組都被隱藏時，連分組標題一起收掉，免得留下空標題。
   */
  const groups = GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => {
      const mod = PATH_MODULE[modulePathOf(item.href)];
      // 不屬任何模組的項目（今日工作台）一律保留；其餘走同一個 fail-closed 判斷
      return !mod || canView(access, mod);
    }),
  })).filter((group) => group.items.length > 0);

  /** 唯讀模組的項目要加小標 */
  const readOnlyFor = (item: NavItem): boolean => {
    const mod = PATH_MODULE[modulePathOf(item.href)];
    return Boolean(mod) && isReadOnly(access, mod!);
  };

  /** 「待審核」項要顯示數字；其他項不顯示 */
  const pendingFor = (item: NavItem): number | null | undefined =>
    item.href === "/admin/review" ? pendingTotal : undefined;

  return (
    <>
      {/* ===== 手機：56px 列（不佔首屏），點選單開抽屜 ===== */}
      <div className="flex h-14 items-center justify-between gap-3 px-3 md:hidden">
        <span className="min-w-0 truncate text-base font-black tracking-tight">
          後台
        </span>
        <button
          type="button"
          aria-label="開啟後台選單"
          aria-expanded={open}
          aria-controls={drawerId}
          onClick={() => setOpenPath(navKey)}
          className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 text-sm font-semibold text-white/85 transition hover:bg-white/10"
        >
          {/* 站點導覽列上方也有一顆漢堡；這裡帶「選單」二字與它區分，避免誤點 */}
          <Menu size={20} />
          選單
        </button>
      </div>

      {/* ===== 手機抽屜：分組、44px 項目、點項目即關閉 ===== */}
      {open && mounted
        ? createPortal(
            <div
              id={drawerId}
              ref={drawerRef}
              role="dialog"
              aria-modal="true"
              aria-label="後台選單"
              tabIndex={-1}
              className="fixed inset-0 z-[70] overflow-y-auto bg-ink/95 backdrop-blur-xl md:hidden"
            >
              <div className="sticky top-0 z-10 flex h-14 items-center justify-between border-b border-white/10 bg-ink/95 px-3 backdrop-blur">
                <span className="min-w-0 truncate text-base font-black tracking-tight">
                  後台
                </span>
                <button
                  type="button"
                  data-autofocus
                  aria-label="關閉後台選單"
                  onClick={() => setOpenPath(null)}
                  className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-white/5 text-white/85 transition hover:bg-white/10"
                >
                  <X size={22} />
                </button>
              </div>

              <nav aria-label="後台選單" className="px-3 pb-10">
                {groups.map((group) => (
                  <div key={group.title}>
                    {/* 14 項 × 44px + 6 個標題 ≈ 810px：分組標題收成 pt-3 pb-1，
                        令 390×844 只需極短滾動（20 項時代要滑 1.5 屏） */}
                    <p className="px-3 pt-3 pb-1 text-[11px] font-bold uppercase tracking-[0.14em] text-white/45">
                      {group.title}
                    </p>
                    <ul>
                      {group.items.map((item) => {
                        const active = isActive(item, pathname, currentTab);
                        const Icon = item.icon;
                        const badge = pendingFor(item);
                        return (
                          <li key={item.href}>
                            <Link
                              href={item.href}
                              onClick={() => setOpenPath(null)}
                              aria-current={active ? "page" : undefined}
                              className={`flex min-h-11 items-center gap-2.5 rounded-xl px-3 text-sm font-semibold transition ${
                                active
                                  ? "bg-vital text-white"
                                  : item.muted
                                    ? "text-white/55 hover:bg-white/5 hover:text-white"
                                    : "text-white/75 hover:bg-white/5 hover:text-white"
                              }`}
                            >
                              <Icon size={17} className="shrink-0" />
                              <span className="min-w-0 flex-1 truncate">
                                {item.label}
                              </span>
                              {readOnlyFor(item) ? <ReadOnlyChip /> : null}
                              {badge !== undefined ? (
                                <PendingBadge value={badge} active={active} />
                              ) : null}
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </nav>
            </div>,
            document.body
          )
        : null}

      {/* ===== ≥768px：垂直側欄，與手機抽屜共用同一份 GROUPS（含 6 個分組標題） ===== */}
      <nav aria-label="後台選單" className="hidden md:block">
        {groups.map((group, index) => (
          <div key={group.title}>
            <p
              className={`${GROUP_TITLE_BASE} ${index === 0 ? "" : "pt-1.5"}`}
            >
              {group.title}
            </p>
            <ul>
              {group.items.map((item) => {
                const active = isActive(item, pathname, currentTab);
                const Icon = item.icon;
                const badge = pendingFor(item);
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      className={`flex ${ITEM_H} items-center gap-2.5 rounded-lg px-3 text-sm font-semibold transition ${
                        active
                          ? "bg-vital text-white"
                          : item.muted
                            ? "text-white/55 hover:bg-white/5 hover:text-white"
                            : "text-white/75 hover:bg-white/5 hover:text-white"
                      }`}
                    >
                      <Icon size={16} className="shrink-0" />
                      <span className="min-w-0 flex-1 truncate">
                        {item.label}
                      </span>
                      {readOnlyFor(item) ? <ReadOnlyChip /> : null}
                      {badge !== undefined ? (
                        <PendingBadge value={badge} active={active} />
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
    </>
  );
}

function AdminNavWithParams({
  pendingTotal,
  access,
}: {
  pendingTotal?: number | null;
  access?: AdminAccess;
}) {
  const searchParams = useSearchParams();
  return (
    <AdminNavInner
      pendingTotal={pendingTotal}
      access={access}
      currentTab={searchParams.get("tab")}
    />
  );
}

export function AdminNav({
  pendingTotal = null,
  access = FULL_ACCESS,
}: {
  /**
   * 「待審核」的總待處理數（五類相加：跑步／簽到／兌換／賽事付款／HYROX 成績）。
   * null = 任一分項查詢失敗或未連接 DB → 顯示「—」。
   */
  pendingTotal?: number | null;
  /**
   * 兩級管理員的模組權限（getAdminAccess）。預設全 full：
   * 既有呼叫端（含故事書／測試）不傳也不會壞。
   * none → 該項目整個不渲染；read → 保留但加「唯讀」小標。
   */
  access?: AdminAccess;
}) {
  return (
    <Suspense
      fallback={
        <AdminNavInner
          pendingTotal={pendingTotal}
          access={access}
          currentTab={null}
        />
      }
    >
      <AdminNavWithParams pendingTotal={pendingTotal} access={access} />
    </Suspense>
  );
}
