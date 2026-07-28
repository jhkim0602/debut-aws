"use client";

import { useState, useMemo, useCallback } from "react";
import { usePlatformApi } from "@/adapters/platform-api.adapter";
import { useAsyncData } from "@/hooks/use-async-data";
import { AsyncCollection } from "@/components/patterns/async-collection";
import { TabsAndFilters } from "@/components/patterns/tabs-and-filters";
import { DestructiveConfirmation } from "@/components/patterns/destructive-confirmation";
import { Badge } from "@/components/ui/badge";

interface AIJob {
  id: string;
  type: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  createdAt: string;
  completedAt?: string;
}

type StatusFilter = "all" | AIJob["status"];

const STATUS_BADGE_MAP: Record<AIJob["status"], "default" | "success" | "warning" | "error" | "info"> = {
  queued: "info",
  running: "warning",
  completed: "success",
  failed: "error",
  cancelled: "default",
};

const FILTER_ITEMS = [
  { id: "all", label: "All" },
  { id: "running", label: "Running" },
  { id: "completed", label: "Completed" },
  { id: "failed", label: "Failed" },
];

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

/**
 * AI Jobs page — Background processing monitor
 * States: N/L/E/X per mockups.md
 * Accessibility: h1, table with headers, status announcements
 */
export default function AIJobsPage() {
  const api = usePlatformApi();
  const { data: jobs, status, error, correlationId, retry } = useAsyncData<AIJob>(
    () => api.get<AIJob[]>("/ai-jobs")
  );
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [cancelTarget, setCancelTarget] = useState<AIJob | null>(null);

  const filtered = useMemo(() => {
    let result = jobs;
    if (filter !== "all") {
      result = result.filter((j) => j.status === filter);
    }
    return [...result].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }, [jobs, filter]);

  const runningJobs = useMemo(
    () => jobs.filter((j) => j.status === "running" || j.status === "queued"),
    [jobs]
  );

  const handleCancelJob = useCallback(async () => {
    if (!cancelTarget) return;
    await api.patch(`/ai-jobs/${cancelTarget.id}/cancel`);
    retry();
  }, [api, cancelTarget, retry]);

  const collectionStatus = status === "ready" && filtered.length === 0 ? "empty" : status;

  return (
    <div>
      {/* Page header */}
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">AI Jobs</h1>
        <button
          onClick={retry}
          className="flex items-center gap-2 rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-gray-500 focus:ring-offset-2"
          aria-label="Refresh job list"
        >
          <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99" />
          </svg>
          Refresh
        </button>
      </div>

      {/* Active jobs banner */}
      {status === "ready" && runningJobs.length > 0 && (
        <div className="mb-6 rounded-xl border border-blue-100 bg-blue-50 p-4" role="status" aria-live="polite">
          <h2 className="text-sm font-semibold text-blue-900">
            Active Jobs ({runningJobs.length})
          </h2>
          <div className="mt-2 space-y-2">
            {runningJobs.map((job) => (
              <div key={job.id} className="flex items-center justify-between rounded-lg bg-white p-3">
                <div className="flex items-center gap-3">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      job.status === "running" ? "animate-pulse bg-yellow-500" : "bg-blue-500"
                    }`}
                    aria-hidden="true"
                  />
                  <span className="text-sm font-medium text-gray-900">{job.type}</span>
                  <Badge variant={STATUS_BADGE_MAP[job.status]}>{job.status}</Badge>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-xs text-gray-500">{formatDuration(job.createdAt)}</span>
                  <button
                    onClick={() => setCancelTarget(job)}
                    className="rounded-md border border-red-200 px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50 focus:outline-none focus:ring-2 focus:ring-red-500 focus:ring-offset-2"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Filters */}
      {status === "ready" && (
        <div className="mb-4">
          <TabsAndFilters
            items={FILTER_ITEMS}
            selected={filter}
            onChange={(id) => setFilter(id as StatusFilter)}
            mode="filters"
          />
        </div>
      )}

      {/* Jobs table */}
      <AsyncCollection<AIJob>
        status={collectionStatus}
        items={filtered}
        keyExtractor={(j) => j.id}
        emptyTitle="No jobs found"
        emptyDescription={
          filter === "all"
            ? "No AI jobs have been created yet."
            : `No jobs with status "${filter}".`
        }
        errorMessage={error ?? "Failed to load AI jobs."}
        onRetry={retry}
        correlationId={correlationId ?? undefined}
        gridCols="space-y-0"
        renderItem={(job) => (
          <div className="flex items-center justify-between border-b border-gray-100 bg-white px-4 py-3 first:rounded-t-xl last:rounded-b-xl last:border-b-0">
            <div className="flex items-center gap-4">
              <span className="text-sm font-medium text-gray-900">{job.type}</span>
              <Badge variant={STATUS_BADGE_MAP[job.status]}>{job.status}</Badge>
            </div>
            <div className="flex items-center gap-4">
              <span className="text-xs text-gray-500">
                {new Date(job.createdAt).toLocaleString()}
              </span>
              <span className="text-xs text-gray-500">
                {formatDuration(job.createdAt, job.completedAt)}
              </span>
              {(job.status === "queued" || job.status === "running") && (
                <button
                  onClick={() => setCancelTarget(job)}
                  className="rounded-md border border-red-200 px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50 focus:outline-none focus:ring-2 focus:ring-red-500 focus:ring-offset-2"
                >
                  Cancel
                </button>
              )}
            </div>
          </div>
        )}
      />

      {/* Cancel confirmation dialog */}
      <DestructiveConfirmation
        open={cancelTarget !== null}
        targetName={cancelTarget ? `"${cancelTarget.type}" job` : "this job"}
        consequence="This will stop the job immediately. Any partial results will be lost."
        confirmLabel="Cancel Job"
        onConfirm={handleCancelJob}
        onClose={() => setCancelTarget(null)}
      />
    </div>
  );
}
