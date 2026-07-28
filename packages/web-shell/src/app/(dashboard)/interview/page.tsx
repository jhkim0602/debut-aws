"use client";

import { useState, useMemo, useCallback } from "react";
import Link from "next/link";
import { usePlatformApi } from "@/adapters/platform-api.adapter";
import { useAsyncData } from "@/hooks/use-async-data";
import { AsyncCollection } from "@/components/patterns/async-collection";
import { TabsAndFilters } from "@/components/patterns/tabs-and-filters";
import { DestructiveConfirmation } from "@/components/patterns/destructive-confirmation";
import { Badge } from "@/components/ui/badge";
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

const TAB_ITEMS = [
  { id: "all", label: "All" },
  { id: "scheduled", label: "Scheduled" },
  { id: "in-progress", label: "In Progress" },
  { id: "completed", label: "Completed" },
];

/**
 * Interview list page — W6 archetype (mode cards, setup readiness)
 * States: N/L/E/X per mockups.md
 * Accessibility: h1, tab navigation with arrow keys, focus management
 */
export default function InterviewsPage() {
  const api = usePlatformApi();
  const { data: interviews, status, error, correlationId, retry } = useAsyncData<Interview>(
    () => api.get<Interview[]>("/interviews")
  );
  const [activeTab, setActiveTab] = useState("all");
  const [modalOpen, setModalOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<Interview | null>(null);

  const filtered = useMemo(() => {
    if (activeTab === "all") return interviews;
    return interviews.filter((i) => i.status === activeTab);
  }, [interviews, activeTab]);

  const collectionStatus = status === "ready" && filtered.length === 0 ? "empty" : status;

  const handleCancelInterview = useCallback(async () => {
    if (!cancelTarget) return;
    await api.patch(`/interviews/${cancelTarget.id}/cancel`);
    retry();
  }, [api, cancelTarget, retry]);

  return (
    <div>
      {/* Page header */}
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Interview Practice</h1>
        <button
          onClick={() => setModalOpen(true)}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
        >
          New Practice Session
        </button>
      </div>

      {/* Tab filter */}
      {status === "ready" && (
        <div className="mb-4">
          <TabsAndFilters
            items={TAB_ITEMS}
            selected={activeTab}
            onChange={setActiveTab}
            mode="tabs"
          />
        </div>
      )}

      {/* Interview list */}
      <AsyncCollection<Interview>
        status={collectionStatus}
        items={filtered}
        keyExtractor={(i) => i.id}
        emptyTitle="No interviews found"
        emptyDescription={
          activeTab === "all"
            ? "Start a new practice session to prepare for your next interview."
            : `No ${activeTab.replace("-", " ")} interviews.`
        }
        emptyAction={
          activeTab === "all" ? (
            <button
              onClick={() => setModalOpen(true)}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              New Practice Session
            </button>
          ) : undefined
        }
        errorMessage={error ?? "Failed to load interviews."}
        onRetry={retry}
        correlationId={correlationId ?? undefined}
        gridCols="space-y-3"
        renderItem={(interview) => (
          <div className="flex items-center justify-between rounded-xl bg-white p-5 shadow-sm">
            <Link
              href={`/interview/${interview.id}`}
              className="min-w-0 flex-1 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 rounded-lg"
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
                  className="rounded-lg bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700 focus:outline-none focus:ring-2 focus:ring-green-500 focus:ring-offset-2"
                >
                  Start
                </Link>
              )}
              {interview.status === "completed" && (
                <Link
                  href={`/interview/${interview.id}/report`}
                  className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
                >
                  View Report
                </Link>
              )}
              {(interview.status === "scheduled" || interview.status === "in-progress") && (
                <button
                  onClick={() => setCancelTarget(interview)}
                  className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-gray-500 focus:ring-offset-2"
                >
                  Cancel
                </button>
              )}
            </div>
          </div>
        )}
      />

      <NewSessionModal open={modalOpen} onClose={() => setModalOpen(false)} />

      {/* DestructiveConfirmation for cancel action */}
      <DestructiveConfirmation
        open={cancelTarget !== null}
        targetName={cancelTarget?.title ?? "this interview"}
        consequence="This will cancel the interview session. This action cannot be undone."
        confirmLabel="Cancel Interview"
        onConfirm={handleCancelInterview}
        onClose={() => setCancelTarget(null)}
      />
    </div>
  );
}
