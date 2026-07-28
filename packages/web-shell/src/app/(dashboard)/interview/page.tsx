"use client";

import { useState, useEffect, useMemo } from "react";
import Link from "next/link";
import { apiClient } from "@/lib/api-client";
import { Badge } from "@/components/ui/badge";
import { Tabs } from "@/components/ui/tabs";
import { EmptyState } from "@/components/ui/empty-state";
import { NewSessionModal } from "./new-session-modal";

interface Interview {
  id: string;
  title: string;
  type: "behavioral" | "technical" | "system-design";
  status: "scheduled" | "in-progress" | "completed" | "cancelled";
  scheduledAt?: string;
  createdAt: string;
}

const statusBadgeVariant: Record<Interview["status"], "info" | "warning" | "success" | "default"> = {
  scheduled: "info",
  "in-progress": "warning",
  completed: "success",
  cancelled: "default",
};

const typeBadgeVariant: Record<Interview["type"], "info" | "warning" | "error"> = {
  behavioral: "info",
  technical: "warning",
  "system-design": "error",
};

const tabs = [
  { id: "all", label: "All" },
  { id: "scheduled", label: "Scheduled" },
  { id: "in-progress", label: "In Progress" },
  { id: "completed", label: "Completed" },
];

export default function InterviewsPage() {
  const [interviews, setInterviews] = useState<Interview[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);

  useEffect(() => {
    apiClient<Interview[]>("/interviews")
      .then(setInterviews)
      .catch(() => setInterviews([]))
      .finally(() => setLoading(false));
  }, []);

  function handleCancel(id: string) {
    apiClient<Interview>(`/interviews/${id}/cancel`, { method: "PATCH" })
      .then((updated) => {
        setInterviews((prev) =>
          prev.map((i) => (i.id === updated.id ? updated : i))
        );
      })
      .catch(() => {});
  }

  if (loading) return null;

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Interview Practice</h1>
        <button
          onClick={() => setModalOpen(true)}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
        >
          New Practice Session
        </button>
      </div>

      <Tabs tabs={tabs} defaultTab="all">
        {(activeTab) => (
          <InterviewList
            interviews={interviews}
            filter={activeTab}
            onCancel={handleCancel}
          />
        )}
      </Tabs>

      <NewSessionModal open={modalOpen} onClose={() => setModalOpen(false)} />
    </div>
  );
}

function InterviewList({
  interviews,
  filter,
  onCancel,
}: {
  interviews: Interview[];
  filter: string;
  onCancel: (id: string) => void;
}) {
  const filtered = useMemo(() => {
    if (filter === "all") return interviews;
    return interviews.filter((i) => i.status === filter);
  }, [interviews, filter]);

  if (filtered.length === 0) {
    return (
      <EmptyState
        title="No interviews found"
        description={
          filter === "all"
            ? "Start a new practice session to prepare for your next interview."
            : `No ${filter.replace("-", " ")} interviews.`
        }
      />
    );
  }

  return (
    <div className="space-y-3">
      {filtered.map((interview) => (
        <div
          key={interview.id}
          className="flex items-center justify-between rounded-xl bg-white p-5 shadow-sm"
        >
          <Link
            href={`/interview/${interview.id}`}
            className="min-w-0 flex-1"
          >
            <div className="flex items-center gap-3">
              <h3 className="truncate font-semibold text-gray-900">
                {interview.title}
              </h3>
              <Badge variant={typeBadgeVariant[interview.type]}>
                {interview.type.replace("-", " ")}
              </Badge>
            </div>
            <div className="mt-2 flex items-center gap-3">
              <Badge variant={statusBadgeVariant[interview.status]}>
                {interview.status.replace("-", " ")}
              </Badge>
              {interview.scheduledAt && (
                <span className="text-xs text-gray-500">
                  {new Date(interview.scheduledAt).toLocaleDateString()} at{" "}
                  {new Date(interview.scheduledAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
              )}
            </div>
          </Link>

          <div className="ml-4 flex items-center gap-2">
            {interview.status === "scheduled" && (
              <Link
                href={`/interview/${interview.id}`}
                className="rounded-lg bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700"
              >
                Start
              </Link>
            )}
            {interview.status === "completed" && (
              <Link
                href={`/interview/${interview.id}/report`}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
              >
                View Report
              </Link>
            )}
            {(interview.status === "scheduled" ||
              interview.status === "in-progress") && (
              <button
                onClick={() => onCancel(interview.id)}
                className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
