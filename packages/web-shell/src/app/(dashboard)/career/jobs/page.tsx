"use client";

import { useState, useMemo, useCallback } from "react";
import { usePlatformApi } from "@/adapters/platform-api.adapter";
import { useAsyncData } from "@/hooks/use-async-data";
import { AsyncCollection } from "@/components/patterns/async-collection";
import { JobStats } from "./job-stats";
import { JobBoard } from "./job-board";
import { JobList } from "./job-list";
import { AddJobModal } from "./add-job-modal";

interface Job {
  id: string;
  title: string;
  company: string;
  status: "interested" | "applied" | "interviewing" | "offered" | "rejected" | "closed";
  url?: string;
  notes?: string;
  bookmarked: boolean;
  createdAt: string;
}

type ViewMode = "kanban" | "list";

/**
 * Job Tracker page — W5 Career archetype
 * States: N/L/E/X per mockups.md
 * Accessibility: h1, view toggle radio group, list/board structure
 */
export default function JobsPage() {
  const api = usePlatformApi();
  const { data: jobs, status, error, correlationId, retry } = useAsyncData<Job>(
    () => api.get<Job[]>("/jobs")
  );
  const [view, setView] = useState<ViewMode>("kanban");
  const [showAddModal, setShowAddModal] = useState(false);

  const handleStatusChange = useCallback(
    async (id: string, newStatus: Job["status"]) => {
      await api.patch(`/jobs/${id}/status`, { status: newStatus });
      retry();
    },
    [api, retry]
  );

  const handleBookmarkToggle = useCallback(
    async (id: string, bookmarked: boolean) => {
      if (bookmarked) {
        await api.post(`/jobs/${id}/bookmark`);
      } else {
        await api.delete(`/jobs/${id}/bookmark`);
      }
      retry();
    },
    [api, retry]
  );

  return (
    <div>
      {/* Page header */}
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Job Tracker</h1>
        <div className="flex items-center gap-3">
          {/* View toggle */}
          {status === "ready" && jobs.length > 0 && (
            <div className="flex rounded-lg border border-gray-300 bg-white p-0.5" role="radiogroup" aria-label="View mode">
              <button
                onClick={() => setView("kanban")}
                role="radio"
                aria-checked={view === "kanban"}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  view === "kanban"
                    ? "bg-blue-600 text-white"
                    : "text-gray-600 hover:text-gray-900"
                }`}
                aria-label="Kanban board view"
              >
                Board
              </button>
              <button
                onClick={() => setView("list")}
                role="radio"
                aria-checked={view === "list"}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  view === "list"
                    ? "bg-blue-600 text-white"
                    : "text-gray-600 hover:text-gray-900"
                }`}
                aria-label="List view"
              >
                List
              </button>
            </div>
          )}

          <button
            onClick={() => setShowAddModal(true)}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
          >
            + Add Job
          </button>
        </div>
      </div>

      {/* Content */}
      <AsyncCollection<Job>
        status={status}
        items={jobs}
        keyExtractor={(j) => j.id}
        emptyTitle="No jobs tracked yet"
        emptyDescription="Start tracking your job applications by adding your first job."
        emptyAction={
          <button
            onClick={() => setShowAddModal(true)}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            + Add Your First Job
          </button>
        }
        errorMessage={error ?? "Failed to load jobs."}
        onRetry={retry}
        correlationId={correlationId ?? undefined}
        gridCols="space-y-0"
        renderItem={() => <></>}
      />

      {/* Only render views when data is ready */}
      {status === "ready" && jobs.length > 0 && (
        <>
          <JobStats jobs={jobs} />
          {view === "kanban" ? (
            <JobBoard
              jobs={jobs}
              onStatusChange={handleStatusChange}
              onBookmarkToggle={handleBookmarkToggle}
            />
          ) : (
            <JobList
              jobs={jobs}
              onStatusChange={handleStatusChange}
              onBookmarkToggle={handleBookmarkToggle}
            />
          )}
        </>
      )}

      <AddJobModal
        open={showAddModal}
        onClose={() => setShowAddModal(false)}
        onSuccess={() => retry()}
      />
    </div>
  );
}
