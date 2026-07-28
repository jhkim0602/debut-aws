"use client";

import { useState, useMemo, useCallback } from "react";
import Link from "next/link";
import type { Job } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { useApiMutation } from "@/hooks/use-api-mutation";
import { apiClient } from "@/lib/api-client";

interface JobListProps {
  jobs: Job[];
  onStatusChange: (id: string, status: Job["status"]) => void;
  onBookmarkToggle: (id: string, bookmarked: boolean) => void;
}

type SortField = "title" | "company" | "status" | "createdAt" | "bookmarked";
type SortDir = "asc" | "desc";

const statusVariant: Record<Job["status"], "default" | "success" | "warning" | "error" | "info"> = {
  interested: "info",
  applied: "warning",
  interviewing: "default",
  offered: "success",
  rejected: "error",
  closed: "default",
};

const allStatuses: { value: Job["status"]; label: string }[] = [
  { value: "interested", label: "Interested" },
  { value: "applied", label: "Applied" },
  { value: "interviewing", label: "Interviewing" },
  { value: "offered", label: "Offered" },
  { value: "rejected", label: "Rejected" },
  { value: "closed", label: "Closed" },
];

export function JobList({ jobs, onStatusChange, onBookmarkToggle }: JobListProps) {
  const [sortField, setSortField] = useState<SortField>("createdAt");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [filterStatus, setFilterStatus] = useState<Job["status"] | "all">("all");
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

  const filteredAndSorted = useMemo(() => {
    let result = filterStatus === "all" ? jobs : jobs.filter((j) => j.status === filterStatus);

    result = [...result].sort((a, b) => {
      let cmp = 0;
      switch (sortField) {
        case "title":
          cmp = a.title.localeCompare(b.title);
          break;
        case "company":
          cmp = a.company.localeCompare(b.company);
          break;
        case "status":
          cmp = a.status.localeCompare(b.status);
          break;
        case "createdAt":
          cmp = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
          break;
        case "bookmarked":
          cmp = Number(a.bookmarked) - Number(b.bookmarked);
          break;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });

    return result;
  }, [jobs, filterStatus, sortField, sortDir]);

  function handleSort(field: SortField) {
    if (sortField === field) {
      setSortDir(sortDir === "asc" ? "desc" : "asc");
    } else {
      setSortField(field);
      setSortDir("asc");
    }
  }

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

  function SortIndicator({ field }: { field: SortField }) {
    if (sortField !== field) return <span className="ml-1 text-gray-300">&#8597;</span>;
    return <span className="ml-1">{sortDir === "asc" ? "↑" : "↓"}</span>;
  }

  return (
    <div>
      {/* Filter */}
      <div className="mb-4 flex items-center gap-3">
        <label htmlFor="status-filter" className="text-sm text-gray-500">Filter:</label>
        <select
          id="status-filter"
          value={filterStatus}
          onChange={(e) => setFilterStatus(e.target.value as Job["status"] | "all")}
          className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
        >
          <option value="all">All statuses</option>
          {allStatuses.map((s) => (
            <option key={s.value} value={s.value}>{s.label}</option>
          ))}
        </select>
        <span className="text-xs text-gray-400">
          {filteredAndSorted.length} job{filteredAndSorted.length !== 1 ? "s" : ""}
        </span>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-xl bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-gray-200 bg-gray-50">
            <tr>
              <th className="px-4 py-3">
                <button onClick={() => handleSort("title")} className="font-semibold text-gray-600 hover:text-gray-900">
                  Title <SortIndicator field="title" />
                </button>
              </th>
              <th className="px-4 py-3">
                <button onClick={() => handleSort("company")} className="font-semibold text-gray-600 hover:text-gray-900">
                  Company <SortIndicator field="company" />
                </button>
              </th>
              <th className="px-4 py-3">
                <button onClick={() => handleSort("status")} className="font-semibold text-gray-600 hover:text-gray-900">
                  Status <SortIndicator field="status" />
                </button>
              </th>
              <th className="px-4 py-3">
                <button onClick={() => handleSort("createdAt")} className="font-semibold text-gray-600 hover:text-gray-900">
                  Date <SortIndicator field="createdAt" />
                </button>
              </th>
              <th className="px-4 py-3">
                <button onClick={() => handleSort("bookmarked")} className="font-semibold text-gray-600 hover:text-gray-900">
                  <svg className="inline h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0 1 11.186 0Z" />
                  </svg>
                  <SortIndicator field="bookmarked" />
                </button>
              </th>
              <th className="px-4 py-3 text-right font-semibold text-gray-600">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {filteredAndSorted.map((job) => (
              <tr key={job.id} className="hover:bg-gray-50">
                <td className="px-4 py-3">
                  <Link href={`/career/jobs/${job.id}`} className="font-medium text-gray-900 hover:text-blue-600">
                    {job.title}
                  </Link>
                </td>
                <td className="px-4 py-3 text-gray-600">{job.company}</td>
                <td className="px-4 py-3">
                  <Badge variant={statusVariant[job.status]}>{job.status}</Badge>
                </td>
                <td className="px-4 py-3 text-gray-500">
                  {new Date(job.createdAt).toLocaleDateString()}
                </td>
                <td className="px-4 py-3 text-center">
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
                      <path strokeLinecap="round" strokeLinejoin="round" d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0 1 11.186 0Z" />
                    </svg>
                  </button>
                </td>
                <td className="px-4 py-3 text-right">
                  <div className="relative inline-block">
                    <button
                      onClick={() => setOpenDropdown(openDropdown === job.id ? null : job.id)}
                      className="rounded-md border border-gray-300 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50"
                    >
                      Change status
                    </button>
                    {openDropdown === job.id && (
                      <div className="absolute right-0 top-8 z-10 w-36 rounded-lg border border-gray-200 bg-white py-1 shadow-lg">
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
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {filteredAndSorted.length === 0 && (
          <div className="py-8 text-center text-sm text-gray-400">No jobs match the filter.</div>
        )}
      </div>
    </div>
  );
}
