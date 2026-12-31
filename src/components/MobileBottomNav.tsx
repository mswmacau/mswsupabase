"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CalendarDays, Flag, Home, Trophy, User } from "lucide-react";

/**
 * App 級手機底部 5 鍵固定導覽列（僅 < 1024px 顯示）。
 *
 * 讓手機單手拇指 1 秒切換全站 5 大核心功能：
 *   主頁（/）· 活動班表（/events）· 賽事（/races）· 排行榜（/hyrox/results）· 會員（/dashboard 或 /login）
 *
 * 自動在後台（/admin/*）與登入／註冊頁隱藏，避免遮擋後台操作列或鍵盤表單。
 */
export function MobileBottomNav({ isLoggedIn }: { isLoggedIn: boolean }) {
  const pathname = usePathname();

  if (
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/login" ||
    pathname === "/signup" ||
    pathname.startsWith("/auth/") ||
    pathname === "/complete-profile"
  ) {
    return null;
  }

  const tabs = [
    {
      id: "home",
      label: "主頁",
      href: "/",
      active: pathname === "/",
      icon: Home,
    },
    {
      id: "events",
      label: "活動班表",
      href: "/events",
      active:
        pathname === "/events" ||
        pathname.startsWith("/events/") ||
        pathname === "/training" ||
        pathname.startsWith("/training/") ||
        pathname === "/hyrox" ||
        (pathname.startsWith("/hyrox/") &&
          !pathname.startsWith("/hyrox/results")),
      icon: CalendarDays,
    },
    {
      id: "races",
      label: "賽事",
      href: "/races",
      active: pathname === "/races" || pathname.startsWith("/races/"),
      icon: Flag,
    },
    {
      id: "leaderboard",
      label: "排行榜",
      href: "/hyrox/results",
      active:
        pathname === "/hyrox/results" ||
        pathname.startsWith("/hyrox/results/") ||
        pathname === "/leaderboard",
      icon: Trophy,
    },
    {
      id: "member",
      label: isLoggedIn ? "會員" : "登入",
      href: isLoggedIn ? "/dashboard" : "/login",
      active:
        pathname === "/dashboard" ||
        pathname.startsWith("/dashboard/") ||
        pathname === "/run",
      icon: User,
    },
  ];

  return (
    <nav
      aria-label="手機底部導覽"
      className="msw-bottom-nav"
      data-component="mobile-bottom-nav"
    >
      {tabs.map((tab) => {
        const Icon = tab.icon;
        return (
          <Link
            key={tab.id}
            href={tab.href}
            aria-current={tab.active ? "page" : undefined}
            className={`msw-bottom-tab ${tab.active ? "is-active" : ""}`}
          >
            <Icon size={20} strokeWidth={2.1} aria-hidden />
            <span className="leading-none">{tab.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
