"use client";

import { useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import type { Job } from "@/lib/api";
import { useApiMutation } from "@/hooks/use-api-mutation";
import { apiClient } from "@/lib/api-client";

interface JobActionsProps {
  job: Job;
}

const statusTransitions: Record<Job["status"], { value: Job["status"]; label: string }[]> = {
  interested: [
    { value: "applied", label: "Mark as Applied" },
    { value: "closed", label: "Close" },
  ],
  applied: [
    { value: "interviewing", label: "Got Interview" },
    { value: "rejected", label: "Rejected" },
    { value: "closed", label: "Close" },
  ],
  interviewing: [
    { value: "offered", label: "Got Offer" },
    { value: "rejected", label: "Rejected" },
    { value: "applied", label: "Back to Applied" },
  ],
  offered: [
    { value: "closed", label: "Accept & Close" },
    { value: "rejected", label: "Decline" },
  ],
  rejected: [
    { value: "interested", label: "Re-open as Interested" },
  ],
  closed: [
    { value: "interested", label: "Re-open as Interested" },
  ],
};

export function JobActions({ job }: JobActionsProps) {
  const router = useRouter();
  const [isEditing, setIsEditing] = useState(false);
  const [editedNotes, setEditedNotes] = useState(job.notes || "");
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showStatusDropdown, setShowStatusDropdown] = useState(false);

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

  const bookmarkMutation = useApiMutation<void, { id: string; action: "POST" | "DELETE" }>(
    useCallback(
      ({ id, action }: { id: string; action: "POST" | "DELETE" }) =>
        apiClient<void>(`/jobs/${id}/bookmark`, { method: action }),
      []
    )
  );

  const notesMutation = useApiMutation<Job, { id: string; notes: string }>(
    useCallback(
      ({ id, notes }: { id: string; notes: string }) =>
        apiClient<Job>(`/jobs/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ notes }),
        }),
      []
    )
  );

  const deleteMutation = useApiMutation<void, string>(
    useCallback(
      (id: string) => apiClient<void>(`/jobs/${id}`, { method: "DELETE" }),
      []
    )
  );

  async function handleStatusChange(newStatus: Job["status"]) {
    setShowStatusDropdown(false);
    try {
      await statusMutation.mutate({ id: job.id, status: newStatus });
      router.refresh();
    } catch {
      // handled by hook
    }
  }

  async function handleBookmarkToggle() {
    try {
      await bookmarkMutation.mutate({
        id: job.id,
        action: job.bookmarked ? "DELETE" : "POST",
      });
      router.refresh();
    } catch {
      // handled by hook
    }
  }

  async function handleSaveNotes() {
    try {
      await notesMutation.mutate({ id: job.id, notes: editedNotes });
      setIsEditing(false);
      router.refresh();
    } catch {
      // handled by hook
    }
  }

  async function handleDelete() {
    try {
      await deleteMutation.mutate(job.id);
      router.push("/career/jobs");
    } catch {
      // handled by hook
    }
  }

  const transitions = statusTransitions[job.status] || [];

  return (
    <div className="space-y-6">
      {/* Status transition buttons */}
      <div>
        <h3 className="mb-3 text-sm font-medium text-gray-700">Quick Actions</h3>
        <div className="flex flex-wrap gap-2">
          {transitions.map((t) => (
            <button
              key={t.value}
              onClick={() => handleStatusChange(t.value)}
              disabled={statusMutation.loading}
              className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Full status dropdown */}
      <div className="relative">
        <button
          onClick={() => setShowStatusDropdown(!showStatusDropdown)}
          className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-50"
        >
          Change to any status...
        </button>
        {showStatusDropdown && (
          <div className="absolute left-0 top-10 z-10 w-44 rounded-lg border border-gray-200 bg-white py-1 shadow-lg">
            {(["interested", "applied", "interviewing", "offered", "rejected", "closed"] as Job["status"][])
              .filter((s) => s !== job.status)
              .map((s) => (
                <button
                  key={s}
                  onClick={() => handleStatusChange(s)}
                  className="block w-full px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-50"
                >
                  {s.charAt(0).toUpperCase() + s.slice(1)}
                </button>
              ))}
          </div>
        )}
      </div>

      {/* Bookmark toggle */}
      <button
        onClick={handleBookmarkToggle}
        disabled={bookmarkMutation.loading}
        className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-medium disabled:opacity-50 ${
          job.bookmarked
            ? "border-yellow-300 bg-yellow-50 text-yellow-700"
            : "border-gray-300 text-gray-600 hover:bg-gray-50"
        }`}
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
        {job.bookmarked ? "Bookmarked" : "Bookmark"}
      </button>

      {/* Notes section */}
      <div>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-medium text-gray-700">Notes</h3>
          {!isEditing && (
            <button
              onClick={() => setIsEditing(true)}
              className="text-xs text-blue-600 hover:text-blue-700"
            >
              Edit
            </button>
          )}
        </div>
        {isEditing ? (
          <div>
            <textarea
              value={editedNotes}
              onChange={(e) => setEditedNotes(e.target.value)}
              rows={4}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              placeholder="Add notes about this application..."
            />
            <div className="mt-2 flex gap-2">
              <button
                onClick={handleSaveNotes}
                disabled={notesMutation.loading}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {notesMutation.loading ? "Saving..." : "Save"}
              </button>
              <button
                onClick={() => {
                  setIsEditing(false);
                  setEditedNotes(job.notes || "");
                }}
                className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-50"
              >
                Cancel
              </button>
            </div>
            {notesMutation.error && (
              <p className="mt-1 text-xs text-red-500">{notesMutation.error}</p>
            )}
          </div>
        ) : (
          <p className="text-sm text-gray-600">
            {job.notes || "No notes yet."}
          </p>
        )}
      </div>

      {/* Delete */}
      <div className="border-t border-gray-200 pt-4">
        {showDeleteConfirm ? (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4">
            <p className="text-sm text-red-700">
              Are you sure you want to delete this job? This action cannot be undone.
            </p>
            <div className="mt-3 flex gap-2">
              <button
                onClick={handleDelete}
                disabled={deleteMutation.loading}
                className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                {deleteMutation.loading ? "Deleting..." : "Yes, delete"}
              </button>
              <button
                onClick={() => setShowDeleteConfirm(false)}
                className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-50"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button
            onClick={() => setShowDeleteConfirm(true)}
            className="text-sm text-red-600 hover:text-red-700"
          >
            Delete this job
          </button>
        )}
      </div>
    </div>
  );
}
