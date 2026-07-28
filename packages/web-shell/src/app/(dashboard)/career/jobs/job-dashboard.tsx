"use client";

import { useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import type { Job } from "@/lib/api";
import { EmptyState } from "@/components/ui/empty-state";
import { JobStats } from "./job-stats";
import { JobBoard } from "./job-board";
import { JobList } from "./job-list";
import { AddJobModal } from "./add-job-modal";

type ViewMode = "kanban" | "list";

interface JobDashboardProps {
  jobs: Job[];
}

export function JobDashboard({ jobs: initialJobs }: JobDashboardProps) {
  const router = useRouter();
  const [jobs, setJobs] = useState<Job[]>(initialJobs);
  const [view, setView] = useState<ViewMode>("kanban");
  const [showAddModal, setShowAddModal] = useState(false);

  const handleStatusChange = useCallback((id: string, newStatus: Job["status"]) => {
    setJobs((prev) =>
      prev.map((j) => (j.id === id ? { ...j, status: newStatus } : j))
    );
  }, []);

  const handleBookmarkToggle = useCallback((id: string, bookmarked: boolean) => {
    setJobs((prev) =>
      prev.map((j) => (j.id === id ? { ...j, bookmarked } : j))
    );
  }, []);

  const handleJobAdded = useCallback(
    (job: Job) => {
      setJobs((prev) => [job, ...prev]);
      router.refresh();
    },
    [router]
  );

  return (
    <div>
      {/* Header */}
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Job Tracker</h1>
        <div className="flex items-center gap-3">
          {/* View toggle */}
          <div className="flex rounded-lg border border-gray-300 bg-white p-0.5">
            <button
              onClick={() => setView("kanban")}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                view === "kanban"
                  ? "bg-blue-600 text-white"
                  : "text-gray-600 hover:text-gray-900"
              }`}
              aria-label="Kanban view"
            >
              <svg className="inline h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6A2.25 2.25 0 0 1 6 3.75h2.25A2.25 2.25 0 0 1 10.5 6v2.25a2.25 2.25 0 0 1-2.25 2.25H6a2.25 2.25 0 0 1-2.25-2.25V6ZM3.75 15.75A2.25 2.25 0 0 1 6 13.5h2.25a2.25 2.25 0 0 1 2.25 2.25V18a2.25 2.25 0 0 1-2.25 2.25H6A2.25 2.25 0 0 1 3.75 18v-2.25ZM13.5 6a2.25 2.25 0 0 1 2.25-2.25H18A2.25 2.25 0 0 1 20.25 6v2.25A2.25 2.25 0 0 1 18 10.5h-2.25a2.25 2.25 0 0 1-2.25-2.25V6ZM13.5 15.75a2.25 2.25 0 0 1 2.25-2.25H18a2.25 2.25 0 0 1 2.25 2.25V18A2.25 2.25 0 0 1 18 20.25h-2.25A2.25 2.25 0 0 1 13.5 18v-2.25Z" />
              </svg>
              {" "}Board
            </button>
            <button
              onClick={() => setView("list")}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                view === "list"
                  ? "bg-blue-600 text-white"
                  : "text-gray-600 hover:text-gray-900"
              }`}
              aria-label="List view"
            >
              <svg className="inline h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 6.75h12M8.25 12h12m-12 5.25h12M3.75 6.75h.007v.008H3.75V6.75Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0ZM3.75 12h.007v.008H3.75V12Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm-.375 5.25h.007v.008H3.75v-.008Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Z" />
              </svg>
              {" "}List
            </button>
          </div>

          {/* Add Job button */}
          <button
            onClick={() => setShowAddModal(true)}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            + Add Job
          </button>
        </div>
      </div>

      {/* Content */}
      {jobs.length === 0 ? (
        <EmptyState
          title="No jobs tracked yet"
          description="Start tracking your job applications by adding your first job."
          action={
            <button
              onClick={() => setShowAddModal(true)}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              + Add Your First Job
            </button>
          }
        />
      ) : (
        <>
          {/* Stats */}
          <JobStats jobs={jobs} />

          {/* View */}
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

      {/* Add Job Modal */}
      <AddJobModal
        open={showAddModal}
        onClose={() => setShowAddModal(false)}
        onSuccess={handleJobAdded}
      />
    </div>
  );
}
