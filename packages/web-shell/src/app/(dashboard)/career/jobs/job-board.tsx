"use client";

import { useState, useCallback } from "react";
import Link from "next/link";
import type { Job } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { useApiMutation } from "@/hooks/use-api-mutation";
import { apiClient } from "@/lib/api-client";

interface JobBoardProps {
  jobs: Job[];
  onStatusChange: (id: string, status: Job["status"]) => void;
  onBookmarkToggle: (id: string, bookmarked: boolean) => void;
}

const columns: { status: Job["status"]; label: string }[] = [
  { status: "interested", label: "Interested" },
  { status: "applied", label: "Applied" },
  { status: "interviewing", label: "Interviewing" },
  { status: "offered", label: "Offered" },
];

const allStatuses: { value: Job["status"]; label: string }[] = [
  { value: "interested", label: "Interested" },
  { value: "applied", label: "Applied" },
  { value: "interviewing", label: "Interviewing" },
  { value: "offered", label: "Offered" },
  { value: "rejected", label: "Rejected" },
  { value: "closed", label: "Closed" },
];

function isStale(createdAt: string, status: Job["status"]): boolean {
  if (status !== "applied") return false;
  const created = new Date(createdAt);
  const now = new Date();
  const daysDiff = (now.getTime() - created.getTime()) / (1000 * 60 * 60 * 24);
  return daysDiff > 30;
}

export function JobBoard({ jobs, onStatusChange, onBookmarkToggle }: JobBoardProps) {
  const [showArchived, setShowArchived] = useState(false);
  const [openDropdown, setOpenDropdown] = useState<string | null>(null);

  const statusMutation = useApiMutation<Job, { id: string; status: Job["status"] }>(
    useCallback(
      ({ id, status }: { id: string; status: Job["status"] }) =>
        apiClient<Job>(`/jobs/${id}/status`, {
          method: "PATCH",
          body: JSON.stringify({ status }),
        }),
      []
    )
  );

  const bookmarkMutation = useApiMutation<void, { id: string; bookmarked: boolean }>(
    useCallback(
      ({ id, bookmarked }: { id: string; bookmarked: boolean }) =>
        apiClient<void>(`/jobs/${id}/bookmark`, {
          method: bookmarked ? "DELETE" : "POST",
        }),
      []
    )
  );

  async function handleStatusChange(jobId: string, newStatus: Job["status"]) {
    setOpenDropdown(null);
    try {
      await statusMutation.mutate({ id: jobId, status: newStatus });
      onStatusChange(jobId, newStatus);
    } catch {
      // handled by hook
    }
  }

  async function handleBookmarkToggle(jobId: string, currentlyBookmarked: boolean) {
    try {
      await bookmarkMutation.mutate({ id: jobId, bookmarked: currentlyBookmarked });
      onBookmarkToggle(jobId, !currentlyBookmarked);
    } catch {
      // handled by hook
    }
  }

  const grouped = columns.map((col) => ({
    ...col,
    jobs: jobs.filter((j) => j.status === col.status),
  }));

  const archivedJobs = jobs.filter((j) => j.status === "rejected" || j.status === "closed");

  return (
    <div>
      <div className="grid gap-4 lg:grid-cols-4">
        {grouped.map((col) => (
          <div key={col.status} className="rounded-xl bg-gray-100 p-4">
            <h2 className="mb-3 text-sm font-semibold text-gray-600">
              {col.label} ({col.jobs.length})
            </h2>
            <div className="space-y-2">
              {col.jobs.map((job) => (
                <div
                  key={job.id}
                  className="relative rounded-lg bg-white p-3 shadow-sm hover:shadow-md"
                >
                  {isStale(job.createdAt, job.status) && (
                    <div className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-orange-500 text-[10px] text-white" title="Over 30 days since applied">
                      !
                    </div>
                  )}
                  <Link href={`/career/jobs/${job.id}`} className="block">
                    <p className="text-sm font-medium text-gray-900">{job.title}</p>
                    <p className="text-xs text-gray-500">{job.company}</p>
                    <p className="mt-1 text-[10px] text-gray-400">
                      {new Date(job.createdAt).toLocaleDateString()}
                    </p>
                  </Link>

                  <div className="mt-2 flex items-center justify-between">
                    <button
                      onClick={() => handleBookmarkToggle(job.id, job.bookmarked)}
                      className="text-gray-400 hover:text-yellow-500"
                      aria-label={job.bookmarked ? "Remove bookmark" : "Add bookmark"}
                    >
                      <svg
                        className={`h-4 w-4 ${job.bookmarked ? "fill-yellow-400 text-yellow-400" : ""}`}
                        fill="none"
                        viewBox="0 0 24 24"
                        strokeWidth={1.5}
                        stroke="currentColor"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0 1 11.186 0Z"
                        />
                      </svg>
                    </button>

                    <div className="relative">
                      <button
                        onClick={() => setOpenDropdown(openDropdown === job.id ? null : job.id)}
                        className="rounded px-1.5 py-0.5 text-[10px] text-gray-500 hover:bg-gray-100"
                      >
                        Status
                      </button>
                      {openDropdown === job.id && (
                        <div className="absolute right-0 top-6 z-10 w-36 rounded-lg border border-gray-200 bg-white py-1 shadow-lg">
                          {allStatuses
                            .filter((s) => s.value !== job.status)
                            .map((s) => (
                              <button
                                key={s.value}
                                onClick={() => handleStatusChange(job.id, s.value)}
                                className="block w-full px-3 py-1.5 text-left text-xs text-gray-700 hover:bg-gray-50"
                              >
                                {s.label}
                              </button>
                            ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
              {col.jobs.length === 0 && (
                <p className="py-4 text-center text-xs text-gray-400">No jobs</p>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Archived section */}
      {archivedJobs.length > 0 && (
        <div className="mt-6">
          <button
            onClick={() => setShowArchived(!showArchived)}
            className="flex items-center gap-2 text-sm font-medium text-gray-500 hover:text-gray-700"
          >
            <svg
              className={`h-4 w-4 transition-transform ${showArchived ? "rotate-90" : ""}`}
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="m8.25 4.5 7.5 7.5-7.5 7.5" />
            </svg>
            Rejected / Closed ({archivedJobs.length})
          </button>
          {showArchived && (
            <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {archivedJobs.map((job) => (
                <Link
                  key={job.id}
                  href={`/career/jobs/${job.id}`}
                  className="rounded-lg border border-gray-200 bg-gray-50 p-3 opacity-70 hover:opacity-100"
                >
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-medium text-gray-700">{job.title}</p>
                    <Badge variant={job.status === "rejected" ? "error" : "default"}>
                      {job.status}
                    </Badge>
                  </div>
                  <p className="text-xs text-gray-500">{job.company}</p>
                </Link>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
