"use client";

import type { CSSProperties } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, Gift, Shield, Ticket, User } from "lucide-react";
import { BRAND } from "@/lib/config";
import { DEFAULT_NAV, type NavLink } from "@/lib/content";
import { useSmartNav } from "./fx/useSmartNav";
import { MobileNav } from "./MobileNav";
import { LogoutButton } from "./LogoutButton";

interface Props {
  isLoggedIn: boolean;
  isAdmin: boolean;
  displayName: string | null;
  points: number;
  logoUrl?: string | null;
  brandName?: string;
  brandNameEn?: string;
  /** 導覽選單（site_nav；由 layout 以 getSiteNav() 讀出後傳入） */
  navLinks?: NavLink[];
  /** app_settings.rewards_enabled；false 時隱藏禮品換領入口 */
  rewardsEnabled?: boolean;
}

/** 斜切角尺寸：小元件用較小的切角，避免切掉過多面積 */
const CUT_SM = { "--cut": "8px" } as CSSProperties;
const CUT_MD = { "--cut": "14px" } as CSSProperties;

/** 選單項目是否處於「當前頁」：本身或其子項命中即算（子項在子選單內仍要標示父項） */
function isNavActive(link: NavLink, pathname: string): boolean {
  // 2026-12-21 §2.1：HYROX 分頁拆成 /hyrox（訓練）＋ /races（比賽場次）兩條 URL，
  // /races 前綴一律當 /hyrox 計，令「活動 → HYROX」子項在賽事列表／詳情／報名頁都高亮。
  const path =
    pathname === "/races" || pathname.startsWith("/races/")
      ? "/hyrox"
      : pathname;
  const hit = (href: string) => {
    // /hyrox/results 屬獨立「完賽榜」導覽項，不可同時命中「活動 → HYROX（/hyrox）」
    if (
      href === "/hyrox" &&
      (pathname === "/hyrox/results" || pathname.startsWith("/hyrox/results/"))
    ) {
      return false;
    }
    return path === href || path.startsWith(`${href}/`);
  };
  if (hit(link.href)) return true;
  return (link.children ?? []).some((c) => hit(c.href));
}

/**
 * 桌面導覽的單一項目。
 *
 * 有子項時＝「父項連結 + 展開鈕 + 下拉」：
 *  - 父項 Link 照舊導航到父頁（「活動」→ /events），不因為有子選單而失去入口
 *  - 展開鈕獨立存在，aria-haspopup / aria-expanded / aria-controls 掛在它身上
 *  - 滑鼠 hover 展開、鍵盤 focus 到父項或展開鈕時展開、Esc 收起並把焦點還給展開鈕
 *  - 下拉與觸發鈕之間用外層容器的 pt-2 內距相接（不是下拉的 mt-2），
 *    這樣滑鼠橫越中間空白時 hover 不會中斷（紅色要求：hover 留白不能消失）
 */
function DesktopNavItem({
  link,
  pathname,
}: {
  link: NavLink;
  pathname: string;
}) {
  const rawId = useId();
  const panelId = `navsub-${rawId.replace(/[^a-zA-Z0-9-]/g, "")}`;
  const [open, setOpen] = useState(false);
  /*
   * 滑鼠懸停與點擊衝突（ISSUE-08 的殘留）：
   *   桌機把指標移到「活動」→ onMouseEnter 已展開 → 使用者「點一下」想確認，
   *   但 onClick 的 toggle 立刻把它關掉，看起來就是「點了沒反應」。
   * 解法：記錄這次展開是否由 hover 造成；若是，第一次點擊只「確認保持展開」，
   * 第二次點擊才收合。觸控裝置沒有 hover，行為維持單純 toggle。
   */
  const openedByHoverRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  /**
   * Esc 收起後會把焦點送回展開鈕，但展開鈕的 onFocus 又會把它打開——
   * 用一個一次性旗標吃掉那次 focus，才不會「按 Esc 反而彈更開」。
   */
  const skipFocusOpenRef = useRef(false);
  const children = link.children ?? [];
  const hasChildren = children.length > 0;
  const active = isNavActive(link, pathname);

  const itemClass = `group relative isolate inline-flex min-h-11 items-center whitespace-nowrap px-4 text-sm font-semibold transition-colors duration-300 ${
    active ? "text-white" : "text-white/70 hover:text-white"
  }`;

  if (!hasChildren) {
    return (
      <Link
        href={link.href}
        aria-current={active ? "page" : undefined}
        className={itemClass}
      >
        <NavItemDecor active={active} />
        {link.label}
      </Link>
    );
  }

  return (
    <div
      className="relative flex items-center"
      onMouseEnter={() => {
        openedByHoverRef.current = true;
        setOpen(true);
      }}
      onMouseLeave={() => {
        openedByHoverRef.current = false;
        setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          skipFocusOpenRef.current = true;
          setOpen(false);
          triggerRef.current?.focus();
        }
      }}
      onBlur={(e) => {
        // 焦點離開整個項目（含下拉）才收起
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setOpen(false);
        }
      }}
    >
      <Link
        href={link.href}
        aria-current={active ? "page" : undefined}
        onFocus={() => setOpen(true)}
        className={`${itemClass} pr-1`}
      >
        <NavItemDecor active={active} />
        {link.label}
      </Link>

      {/*
        觸控目標 44×44：原本 w-7（28px 寬），實測 768/1440 都量到 28×44，
        未達 44px 觸控標準（WCAG 2.5.5）；改 w-11 後與其他導覽項一致，
        外層容器仍有餘裕（1440 量到 nav 432px / 可用 ~1200px）。
      */}
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`展開「${link.label}」子選單`}
        onFocus={() => {
          if (skipFocusOpenRef.current) {
            skipFocusOpenRef.current = false;
            return;
          }
          setOpen(true);
        }}
        onClick={() => {
          if (openedByHoverRef.current) {
            // hover 已展開：第一次點擊視為「就是要開」，不關
            openedByHoverRef.current = false;
            setOpen(true);
            return;
          }
          setOpen((v) => !v);
        }}
        className="inline-flex h-11 w-11 flex-none items-center justify-center text-white/60 transition-colors hover:text-white"
      >
        <ChevronDown
          size={14}
          aria-hidden
          className={`transition-transform duration-300 ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div id={panelId} className="absolute left-0 top-full z-50 pt-2">
          <ul
            style={CUT_MD}
            className="clip-notch-br min-w-52 border border-ink-line bg-ink-soft py-1.5 shadow-2xl backdrop-blur-xl"
          >
            {children.map((c) => {
              /* 重用 isNavActive（含 /races → /hyrox 映射），桌面下拉子項同父項同一套判定 */
              const childActive = isNavActive(
                { href: c.href, label: c.label, visible: true },
                pathname
              );
              return (
                <li key={c.href}>
                  <Link
                    href={c.href}
                    aria-current={childActive ? "page" : undefined}
                    className={`flex min-h-11 items-center whitespace-nowrap px-4 text-sm transition-colors ${
                      childActive
                        ? "bg-white/[0.06] text-vital-bright"
                        : "text-white/85 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    {c.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

/** 當前項的斜切 slab 底 + 底部實線（父項與單層項目共用，避免樣式漂移） */
function NavItemDecor({ active }: { active: boolean }) {
  return (
    <>
      <span
        aria-hidden
        className={`clip-slab absolute inset-0 -z-10 transition-opacity duration-300 ${
          active
            ? "bg-white/10 opacity-100"
            : "bg-white/[0.06] opacity-0 group-hover:opacity-100"
        }`}
      />
      <span
        aria-hidden
        className={`absolute inset-x-0 bottom-0 h-[2px] transition-opacity duration-300 ${
          active ? "bg-vital-bright opacity-100" : "opacity-0"
        }`}
      />
    </>
  );
}

export function Nav({
  isLoggedIn,
  isAdmin,
  displayName,
  points,
  logoUrl,
  brandName = BRAND.name,
  brandNameEn = BRAND.nameEn,
  navLinks,
  rewardsEnabled = true,
}: Props) {
  const [scrolled, setScrolled] = useState(false);
  /*
   * ISSUE-33：logo 圖存在 Supabase Storage，取不到時（Storage 故障／圖被刪）
   * 原本會是破圖 + alt 文字撐開版面。加一層失敗兜底：改用既有的 MSW 字標。
   */
  const [logoFailed, setLogoFailed] = useState(false);
  // F-G1：向下碌收起、向上碌／碌返頂部重現（reduced-motion 時恆為 false）
  const hidden = useSmartNav();
  // 以「開啟時的路徑」推導選單狀態：換頁後自動關閉，不需要在 effect 裡 setState
  const [menuOpenPath, setMenuOpenPath] = useState<string | null>(null);
  const pathname = usePathname();
  const menuOpen = menuOpenPath !== null && menuOpenPath === pathname;
  /*
   * ISSUE-12：用戶選單原本只靠一層 fixed overlay 關閉，
   * 實測 Escape 與「點主內容」都關不掉（overlay 被 header 的 stacking context 影響）。
   * 改成 JS 層監聽：Escape 關閉、點擊容器外關閉，不再依賴 overlay 的層級。
   */
  const userMenuRef = useRef<HTMLDivElement>(null);
  const userMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const userMenuId = `usermenu-${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;

  // 2026-11-28 站主決定：導覽列不再放註冊 CTA（/signup）——
  // 註冊入口留在 hero 與 /login 頁的「立即註冊」，導覽列右側只留「會員登入」。
  // 原本只為那顆按鈕存在的 dimNavCta 已一併移除。

  useEffect(() => {
    if (!menuOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setMenuOpenPath(null);
        userMenuTriggerRef.current?.focus();
      }
    }
    function onPointerDown(e: MouseEvent | TouchEvent) {
      const el = userMenuRef.current;
      if (el && e.target instanceof Node && !el.contains(e.target)) {
        setMenuOpenPath(null);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // T-6：選單改讀 site_nav（layout 傳入）；未傳入時回落 DEFAULT_NAV
  // （不再回落 config 的 NAV_LINKS——那是收斂前的 7 項平級結構）。
  // visible=false 的項目保留在資料中但不顯示（桌面與手機選單同步），
  // 子項也做同樣的過濾；過濾後沒有子項的父項不再帶 children（避免空下拉）。
  // 2026 導覽收斂：/hyrox 已是 site_nav 的正式子項，元件層不再注入。
  const source: NavLink[] = navLinks ?? DEFAULT_NAV.links;
  const links: NavLink[] = source
    .filter((l) => l.visible)
    .map((l) => {
      const children = (l.children ?? [])
        .filter((c) => c.visible)
        .map((c) => ({ href: c.href, label: c.label, visible: true }));
      return children.length > 0
        ? { href: l.href, label: l.label, visible: true, children }
        : { href: l.href, label: l.label, visible: true };
    });

  return (
    <header
      className={`fixed inset-x-0 top-0 z-50 border-b transition-all duration-300 ${
        hidden ? "-translate-y-full" : "translate-y-0"
      } ${
        scrolled
          ? "glass"
          : "border-b-transparent bg-gradient-to-b from-black/70 to-transparent backdrop-blur-[14px] backdrop-saturate-[130%]"
      }`}
    >
      <div className="container-msw flex h-14 items-center justify-between gap-4 md:h-20">
        {/* min-h-11 min-w-11：LOGO 圖本身是 36–40px，但整塊連結的可點區域要墊到
            44×44（WCAG 2.5.8 / Apple HIG）。手機頂欄收斂至 56px（App 級精簡感）。 */}
        <Link href="/" className="group flex min-h-11 min-w-11 items-center gap-2.5 md:gap-3">
          {logoUrl && !logoFailed ? (
            // width/height = 原圖 1015×1024 的固有尺寸：載入前就讓瀏覽器
            // 推出正確寬高比，避免 CLS；手機 34px、桌面 40px 高。
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={logoUrl}
              alt={brandName}
              width={1015}
              height={1024}
              decoding="async"
              fetchPriority="high"
              onError={() => setLogoFailed(true)}
              className="h-[34px] w-auto md:h-10"
            />
          ) : (
            <span
              style={CUT_SM}
              className="clip-notch flex h-9 w-9 flex-none items-center justify-center bg-vital text-sm font-black tracking-tight text-white md:h-10 md:w-10"
            >
              MSW
            </span>
          )}
          <span className="flex flex-col leading-tight">
            <span className="text-[14px] font-extrabold tracking-wide md:text-[15px]">
              {brandName}
            </span>
            <span className="hidden text-[10px] font-medium uppercase tracking-[0.22em] text-white/70 sm:block">
              {brandNameEn}
            </span>
          </span>
        </Link>

        {/* 去膠囊化：當前項用斜切 slab + 底部實線標示，不再是圓角填充 */}
        <nav className="hidden items-center gap-1 lg:flex">
          {links.map((l) => (
            <DesktopNavItem key={l.href} link={l} pathname={pathname} />
          ))}
        </nav>

        <div className="flex items-center gap-2 lg:gap-3">
          {isLoggedIn ? (
            <div ref={userMenuRef} className="relative hidden lg:block">
              <button
                ref={userMenuTriggerRef}
                type="button"
                aria-haspopup="menu"
                aria-controls={userMenuId}
                aria-expanded={menuOpen}
                onClick={() => setMenuOpenPath((prev) => (prev === pathname ? null : pathname))}
                className="clip-slab flex min-h-11 items-center gap-2 border border-white/15 bg-white/5 pl-2 pr-3 text-sm font-semibold transition hover:border-white/40"
              >
                <span
                  style={CUT_SM}
                  className="clip-notch flex h-7 w-7 flex-none items-center justify-center bg-cobalt text-xs font-bold"
                >
                  {(displayName ?? "M").slice(0, 1).toUpperCase()}
                </span>
                <span className="max-w-[110px] truncate">
                  {displayName ?? "會員"}
                </span>
                <span className="stat-figure text-[11px] font-bold text-vital-bright">
                  {points} pt
                </span>
                <ChevronDown size={14} className="text-white/75" />
              </button>

              {menuOpen && (
                <div
                  id={userMenuId}
                  role="menu"
                  style={CUT_MD}
                  className="clip-notch-br absolute right-0 z-50 mt-2 w-52 border border-ink-line bg-ink-soft py-1.5 shadow-2xl backdrop-blur-xl"
                >
                  <Link
                    href="/dashboard"
                    role="menuitem"
                    onClick={() => setMenuOpenPath(null)}
                    className="flex min-h-11 items-center gap-2 whitespace-nowrap px-4 text-sm text-white/85 hover:bg-white/10"
                  >
                    <User size={15} /> 我的帳戶
                  </Link>
                  <Link
                    href="/dashboard/coupons"
                    role="menuitem"
                    onClick={() => setMenuOpenPath(null)}
                    className="flex min-h-11 items-center gap-2 whitespace-nowrap px-4 text-sm text-white/85 hover:bg-white/10"
                  >
                    <Ticket size={15} /> 我的優惠券
                  </Link>
                  {rewardsEnabled && (
                    <Link
                      href="/dashboard/rewards"
                      role="menuitem"
                      onClick={() => setMenuOpenPath(null)}
                      className="flex min-h-11 items-center gap-2 whitespace-nowrap px-4 text-sm text-white/85 hover:bg-white/10"
                    >
                      <Gift size={15} /> 禮品換領
                    </Link>
                  )}
                  {isAdmin && (
                    <Link
                      href="/admin"
                      role="menuitem"
                      onClick={() => setMenuOpenPath(null)}
                      className="flex min-h-11 items-center gap-2 whitespace-nowrap px-4 text-sm text-white/85 hover:bg-white/10"
                    >
                      <Shield size={15} /> 後台管理
                    </Link>
                  )}
                  <LogoutButton className="px-4 py-2.5" />
                </div>
              )}
            </div>
          ) : (
            /* 未登入：只有「會員登入」。原註冊 CTA（/signup）已於
               2026-11-28 由站主決定下架，這裡不留空洞、不留多餘間距
               （父容器 gap 只作用在實際存在的子項之間）。
               `hidden lg:inline-flex` 與 MobileNav 的 `lg:hidden` 同步：
               <1024px 由 MobileNav 承接登入入口，不在 header 擠第二顆。 */
            <Link
              href="/login"
              className="group relative isolate hidden min-h-11 items-center whitespace-nowrap px-4 text-sm font-semibold text-white/80 transition-colors hover:text-white lg:inline-flex"
            >
              <span
                aria-hidden
                className="clip-slab absolute inset-0 -z-10 bg-white/[0.06] opacity-0 transition-opacity duration-300 group-hover:opacity-100"
              />
              會員登入
            </Link>
          )}

          <MobileNav
            links={links}
            isLoggedIn={isLoggedIn}
            isAdmin={isAdmin}
            displayName={displayName}
            points={points}
            brandName={brandName}
            brandNameEn={brandNameEn}
            rewardsEnabled={rewardsEnabled}
          />
        </div>
      </div>
    </header>
  );
}
