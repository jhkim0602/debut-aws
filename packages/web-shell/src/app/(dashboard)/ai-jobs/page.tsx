"use client";

import { useState, useEffect, useMemo } from "react";
import { apiClient } from "@/lib/api-client";
import type { AIJob } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";

type StatusFilter = "all" | AIJob["status"];

const STATUS_BADGE_MAP: Record<AIJob["status"], "default" | "success" | "warning" | "error" | "info"> = {
  queued: "info",
  running: "warning",
  completed: "success",
  failed: "error",
  cancelled: "default",
};

function formatDuration(start: string, end?: string): string {
  const startTime = new Date(start).getTime();
  const endTime = end ? new Date(end).getTime() : Date.now();
  const diff = endTime - startTime;
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

export default function AIJobsPage() {
  const [jobs, setJobs] = useState<AIJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [sortDesc, setSortDesc] = useState(true);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  async function loadJobs() {
    try {
      const data = await apiClient<AIJob[]>("/ai-jobs");
      setJobs(data);
    } catch {
      setJobs([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadJobs();
  }, []);

  async function handleRefresh() {
    setRefreshing(true);
    await loadJobs();
    setRefreshing(false);
  }

  async function handleCancel(id: string) {
    setCancelling(id);
    try {
      const updated = await apiClient<AIJob>(`/ai-jobs/${id}/cancel`, {
        method: "PATCH",
      });
      setJobs((prev) => prev.map((j) => (j.id === id ? updated : j)));
    } catch {
      // silent failure
    } finally {
      setCancelling(null);
    }
  }

  const filtered = useMemo(() => {
    let result = jobs;
    if (filter !== "all") {
      result = result.filter((j) => j.status === filter);
    }
    return result.sort((a, b) => {
      const timeA = new Date(a.createdAt).getTime();
      const timeB = new Date(b.createdAt).getTime();
      return sortDesc ? timeB - timeA : timeA - timeB;
    });
  }, [jobs, filter, sortDesc]);

  const runningJobs = jobs.filter(
    (j) => j.status === "running" || j.status === "queued"
  );

  if (loading) {
    return (
      <div>
        <div className="mb-6 h-8 w-48 animate-pulse rounded-md bg-gray-200" />
        <div className="space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="rounded-xl bg-white p-5 shadow-sm">
              <div className="h-5 w-2/3 animate-pulse rounded bg-gray-200" />
              <div className="mt-2 h-4 w-1/3 animate-pulse rounded bg-gray-200" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">AI Jobs</h1>
        <button
          onClick={handleRefresh}
          disabled={refreshing}
          className="flex items-center gap-2 rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          <svg
            className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`}
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={1.5}
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99"
            />
          </svg>
          {refreshing ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {/* Active Jobs */}
      {runningJobs.length > 0 && (
        <div className="mb-6 rounded-xl border border-blue-100 bg-blue-50 p-4">
          <h2 className="text-sm font-semibold text-blue-900">
            Active Jobs ({runningJobs.length})
          </h2>
          <div className="mt-2 space-y-2">
            {runningJobs.map((job) => (
              <div
                key={job.id}
                className="flex items-center justify-between rounded-lg bg-white p-3"
              >
                <div className="flex items-center gap-3">
                  {job.status === "running" && (
                    <div className="h-2 w-2 animate-pulse rounded-full bg-yellow-500" />
                  )}
                  {job.status === "queued" && (
                    <div className="h-2 w-2 rounded-full bg-blue-500" />
                  )}
                  <span className="text-sm font-medium text-gray-900">
                    {job.type}
                  </span>
                  <Badge variant={STATUS_BADGE_MAP[job.status]}>
                    {job.status}
                  </Badge>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-xs text-gray-500">
                    {formatDuration(job.createdAt)}
                  </span>
                  <button
                    onClick={() => handleCancel(job.id)}
                    disabled={cancelling === job.id}
                    className="rounded-md border border-red-200 px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-50"
                  >
                    {cancelling === job.id ? "..." : "Cancel"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="mb-4 flex items-center gap-3">
        <select
          value={filter}
          onChange={(e) => setFilter(e.target.value as StatusFilter)}
          className="rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-700 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
        >
          <option value="all">All statuses</option>
          <option value="queued">Queued</option>
          <option value="running">Running</option>
          <option value="completed">Completed</option>
          <option value="failed">Failed</option>
          <option value="cancelled">Cancelled</option>
        </select>
        <button
          onClick={() => setSortDesc((prev) => !prev)}
          className="rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50"
        >
          {sortDesc ? "Newest first" : "Oldest first"}
        </button>
      </div>

      {/* Job History Table */}
      {filtered.length === 0 ? (
        <EmptyState
          title="No jobs found"
          description={
            filter === "all"
              ? "No AI jobs have been created yet."
              : `No jobs with status "${filter}".`
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl bg-white shadow-sm">
          <table className="w-full">
            <thead>
              <tr className="border-b border-gray-200 bg-gray-50">
                <th className="px-4 py-3 text-left text-xs font-medium uppercase text-gray-500">
                  Type
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium uppercase text-gray-500">
                  Status
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium uppercase text-gray-500">
                  Started
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium uppercase text-gray-500">
                  Completed
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium uppercase text-gray-500">
                  Duration
                </th>
                <th className="px-4 py-3 text-right text-xs font-medium uppercase text-gray-500">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filtered.map((job) => (
                <tr key={job.id} className="hover:bg-gray-50">
                  <td className="px-4 py-3 text-sm font-medium text-gray-900">
                    {job.type}
                  </td>
                  <td className="px-4 py-3">
                    <Badge variant={STATUS_BADGE_MAP[job.status]}>
                      {job.status}
                    </Badge>
                  </td>
                  <td className="px-4 py-3 text-sm text-gray-500">
                    {new Date(job.createdAt).toLocaleString()}
                  </td>
                  <td className="px-4 py-3 text-sm text-gray-500">
                    {job.completedAt
                      ? new Date(job.completedAt).toLocaleString()
                      : "-"}
                  </td>
                  <td className="px-4 py-3 text-sm text-gray-500">
                    {formatDuration(job.createdAt, job.completedAt)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {(job.status === "queued" || job.status === "running") && (
                      <button
                        onClick={() => handleCancel(job.id)}
                        disabled={cancelling === job.id}
                        className="rounded-md border border-red-200 px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-50"
                      >
                        {cancelling === job.id ? "..." : "Cancel"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
