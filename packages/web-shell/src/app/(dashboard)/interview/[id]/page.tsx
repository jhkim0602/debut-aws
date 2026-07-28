"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { usePlatformApi } from "@/adapters/platform-api.adapter";
import { Badge } from "@/components/ui/badge";
import { InterviewSession } from "./session";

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

export default function InterviewDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const api = usePlatformApi();
  const [interview, setInterview] = useState<Interview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.get<Interview>(`/interviews/${params.id}`)
      .then(setInterview)
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
  }, [params.id]); // eslint-disable-line react-hooks/exhaustive-deps

  function handleCancel() {
    if (!interview) return;
    api.patch<Interview>(`/interviews/${interview.id}/cancel`)
      .then(setInterview)
      .catch(() => {});
  }

  if (loading) {
    return (
      <div className="animate-pulse space-y-4">
        <div className="h-5 w-32 rounded bg-gray-200" />
        <div className="h-48 rounded-xl bg-gray-100" />
      </div>
    );
  }

  if (error || !interview) {
    return (
      <div className="rounded-xl bg-white p-12 text-center shadow-sm">
        <p className="text-gray-500">{error || "Interview not found."}</p>
        <Link
          href="/interview"
          className="mt-4 inline-block text-sm text-blue-600 hover:text-blue-700"
        >
          Back to Interviews
        </Link>
      </div>
    );
  }

  const isActive =
    interview.status === "scheduled" || interview.status === "in-progress";

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <Link
          href="/interview"
          className="text-sm text-gray-500 hover:text-gray-700"
        >
          &larr; Back to Interviews
        </Link>
        <div className="flex items-center gap-2">
          {interview.status === "completed" && (
            <Link
              href={`/interview/${params.id}/report`}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              View Report
            </Link>
          )}
          {isActive && (
            <button
              onClick={handleCancel}
              className="rounded-lg border border-red-300 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50"
            >
              Cancel Interview
            </button>
          )}
        </div>
      </div>

      <div className="rounded-xl bg-white p-8 shadow-sm">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">
              {interview.title}
            </h1>
            <div className="mt-3 flex items-center gap-3">
              <Badge variant={typeBadgeVariant[interview.type]}>
                {interview.type.replace("-", " ")}
              </Badge>
              <Badge variant={statusBadgeVariant[interview.status]}>
                {interview.status.replace("-", " ")}
              </Badge>
            </div>
          </div>
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {interview.scheduledAt && (
            <div>
              <p className="text-xs font-medium text-gray-500">Scheduled</p>
              <p className="mt-1 text-sm text-gray-900">
                {new Date(interview.scheduledAt).toLocaleDateString()} at{" "}
                {new Date(interview.scheduledAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </p>
            </div>
          )}
          <div>
            <p className="text-xs font-medium text-gray-500">Created</p>
            <p className="mt-1 text-sm text-gray-900">
              {new Date(interview.createdAt).toLocaleDateString()}
            </p>
          </div>
        </div>

        {isActive && (
          <div className="mt-6 flex gap-2">
            <Link
              href={`#session`}
              className="rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700"
              onClick={() => {
                // Scroll to session
                document.getElementById("session-area")?.scrollIntoView({ behavior: "smooth" });
              }}
            >
              {interview.status === "in-progress" ? "Resume Session" : "Start Session"}
            </Link>
          </div>
        )}
      </div>

      {isActive && (
        <div id="session-area" className="mt-6">
          <InterviewSession
            interviewId={params.id}
            onComplete={() => {
              setInterview((prev) =>
                prev ? { ...prev, status: "completed" } : prev
              );
              router.refresh();
            }}
          />
        </div>
      )}
    </div>
  );
}
