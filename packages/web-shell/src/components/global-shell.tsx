"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode } from "react";
import { NotificationBell } from "./notification-bell";

/**
 * GlobalShell — per interaction-spec.md W1 archetype
 * States: session-loading | anonymous | authenticated | session-expired | standalone
 * Layout: skip-link -> header(56px, logo + nav + alerts + user menu) -> main -> footer
 * Accessibility: named landmarks, skip link, predictable keyboard order
 */

const NAV_ITEMS = [
  { label: "Dashboard", href: "/dashboard" },
  { label: "Career", href: "/career/resumes" },
  { label: "Interview", href: "/interview" },
  { label: "Community", href: "/community" },
  { label: "Workspace", href: "/workspace" },
];

interface GlobalShellProps {
  children: ReactNode;
  userName?: string;
  avatarUrl?: string;
  notificationCount?: number;
}

export function GlobalShell({
  children,
  userName,
  notificationCount = 0,
}: GlobalShellProps) {
  const pathname = usePathname();

  return (
    <div className="flex h-screen flex-col">
      {/* Skip link for keyboard users */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-blue-600 focus:px-4 focus:py-2 focus:text-white focus:outline-none"
      >
        Skip to main content
      </a>

      {/* Header — 56px per W1 */}
      <header
        className="flex h-14 shrink-0 items-center border-b border-gray-200 bg-white px-4 lg:px-6"
        role="banner"
      >
        {/* Logo */}
        <Link
          href="/dashboard"
          className="mr-6 text-lg font-bold text-gray-900"
          aria-label="AWS Debut Home"
        >
          AWS Debut
        </Link>

        {/* Primary navigation */}
        <nav className="hidden md:flex md:items-center md:gap-1" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const isActive =
              pathname === item.href || pathname.startsWith(item.href + "/");
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                  isActive
                    ? "bg-blue-50 text-blue-700"
                    : "text-gray-600 hover:bg-gray-100 hover:text-gray-900"
                }`}
                aria-current={isActive ? "page" : undefined}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        {/* Spacer */}
        <div className="flex-1" />

        {/* Alerts and user controls */}
        <div className="flex items-center gap-3">
          <NotificationBell initialCount={notificationCount} />

          {/* User menu */}
          {userName && (
            <Link
              href="/profile"
              className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-gray-700 hover:bg-gray-100"
              aria-label={`Profile: ${userName}`}
            >
              <div className="flex h-7 w-7 items-center justify-center rounded-full bg-blue-100 text-xs font-medium text-blue-700">
                {userName.charAt(0).toUpperCase()}
              </div>
              <span className="hidden lg:inline">{userName}</span>
            </Link>
          )}
        </div>
      </header>

      {/* Main content area */}
      <main id="main-content" className="flex-1 overflow-y-auto bg-gray-50" role="main" tabIndex={-1}>
        {children}
      </main>

      {/* Footer */}
      <footer className="shrink-0 border-t border-gray-200 bg-white px-6 py-3" role="contentinfo">
        <p className="text-center text-xs text-gray-400">
          AWS Debut Platform
        </p>
      </footer>
    </div>
  );
}
