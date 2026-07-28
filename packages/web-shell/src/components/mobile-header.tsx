"use client";

import { useSidebar } from "@/providers/sidebar-provider";
import { NotificationBell } from "./notification-bell";

export function MobileHeader() {
  const { toggle } = useSidebar();

  return (
    <header className="flex h-14 items-center justify-between border-b border-gray-200 bg-white px-4 md:hidden">
      <button
        onClick={toggle}
        className="rounded-md p-2 text-gray-600 hover:bg-gray-100 hover:text-gray-900"
        aria-label="Toggle navigation menu"
      >
        <svg
          className="h-6 w-6"
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth={1.5}
          stroke="currentColor"
          aria-hidden="true"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5"
          />
        </svg>
      </button>

      <span className="text-lg font-bold text-gray-900">AWS Debut</span>

      <NotificationBell />
    </header>
  );
}
