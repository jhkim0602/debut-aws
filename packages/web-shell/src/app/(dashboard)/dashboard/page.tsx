"use client";

import { useMemo } from "react";
import Link from "next/link";
import { usePlatformApi } from "@/adapters/platform-api.adapter";
import { useAsyncData } from "@/hooks/use-async-data";

interface DashboardStats {
  resumes: number;
  activeApplications: number;
  upcomingInterviews: number;
  notifications: number;
}

/**
 * Dashboard page — W1 GlobalShell main content area
 * States: N/L/X per mockups.md
 * Accessibility: h1, card links with descriptive labels
 */
export default function DashboardPage() {
  const api = usePlatformApi();

  // Fetch all data for dashboard stats
  const { data: resumes, status: resumeStatus } = useAsyncData(
    () => api.get<unknown[]>("/resumes").catch(() => [])
  );
  const { data: jobs, status: jobStatus } = useAsyncData(
    () => api.get<Array<{ status: string }>>("/jobs").catch(() => [])
  );
  const { data: interviews, status: interviewStatus } = useAsyncData(
    () => api.get<Array<{ status: string }>>("/interviews").catch(() => [])
  );

  const isLoading = resumeStatus === "loading" || jobStatus === "loading" || interviewStatus === "loading";

  const stats: DashboardStats = useMemo(() => ({
    resumes: resumes.length,
    activeApplications: jobs.filter(
      (j) => j.status === "applied" || j.status === "interviewing"
    ).length,
    upcomingInterviews: interviews.filter((i) => i.status === "scheduled").length,
    notifications: 0,
  }), [resumes, jobs, interviews]);

  const cards = [
    { label: "Resumes", value: stats.resumes, href: "/career/resumes" },
    { label: "Active Applications", value: stats.activeApplications, href: "/career/jobs" },
    { label: "Upcoming Interviews", value: stats.upcomingInterviews, href: "/interview" },
    { label: "Notifications", value: stats.notifications, href: "/settings" },
  ];

  if (isLoading) {
    return (
      <div aria-busy="true" aria-label="Loading dashboard">
        <h1 className="mb-6 text-2xl font-bold text-gray-900">Dashboard</h1>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="animate-pulse rounded-xl bg-white p-6 shadow-sm">
              <div className="h-4 w-24 rounded bg-gray-200" />
              <div className="mt-4 h-8 w-16 rounded bg-gray-200" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div>
      <h1 className="mb-6 text-2xl font-bold text-gray-900">Dashboard</h1>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" role="list" aria-label="Quick stats">
        {cards.map((card) => (
          <Link
            key={card.label}
            href={card.href}
            className="rounded-xl bg-white p-6 shadow-sm transition-shadow hover:shadow-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
            role="listitem"
            aria-label={`${card.label}: ${card.value}`}
          >
            <p className="text-sm font-medium text-gray-500">{card.label}</p>
            <p className="mt-2 text-3xl font-bold text-gray-900">{card.value}</p>
          </Link>
        ))}
      </div>
    </div>
  );
}
