"use client";

import { useState, useCallback } from "react";
import { Modal } from "@/components/ui/modal";
import { useApiMutation } from "@/hooks/use-api-mutation";
import { apiClient } from "@/lib/api-client";
import type { Job } from "@/lib/api";

interface AddJobModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: (job: Job) => void;
}

const statusOptions: { value: Job["status"]; label: string }[] = [
  { value: "interested", label: "Interested" },
  { value: "applied", label: "Applied" },
  { value: "interviewing", label: "Interviewing" },
  { value: "offered", label: "Offered" },
];

export function AddJobModal({ open, onClose, onSuccess }: AddJobModalProps) {
  const [title, setTitle] = useState("");
  const [company, setCompany] = useState("");
  const [url, setUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [status, setStatus] = useState<Job["status"]>("interested");
  const [urlError, setUrlError] = useState("");

  const createMutation = useApiMutation<Job, Partial<Job>>(
    useCallback(
      (data: Partial<Job>) =>
        apiClient<Job>("/jobs", {
          method: "POST",
          body: JSON.stringify(data),
        }),
      []
    )
  );

  function validateUrl(value: string): boolean {
    if (!value) return true;
    try {
      new URL(value);
      return true;
    } catch {
      return false;
    }
  }

  function resetForm() {
    setTitle("");
    setCompany("");
    setUrl("");
    setNotes("");
    setStatus("interested");
    setUrlError("");
    createMutation.reset();
  }

  function handleClose() {
    resetForm();
    onClose();
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    if (!validateUrl(url)) {
      setUrlError("Please enter a valid URL");
      return;
    }
    setUrlError("");

    try {
      const job = await createMutation.mutate({
        title,
        company,
        url: url || undefined,
        notes: notes || undefined,
        status,
      });
      if (job) {
        onSuccess(job);
        handleClose();
      }
    } catch {
      // error state handled by mutation hook
    }
  }

  return (
    <Modal open={open} onClose={handleClose} title="Add Job Application">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="job-title" className="block text-sm font-medium text-gray-700">
            Job Title <span className="text-red-500">*</span>
          </label>
          <input
            id="job-title"
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            placeholder="e.g., Senior Frontend Engineer"
          />
        </div>

        <div>
          <label htmlFor="job-company" className="block text-sm font-medium text-gray-700">
            Company <span className="text-red-500">*</span>
          </label>
          <input
            id="job-company"
            type="text"
            required
            value={company}
            onChange={(e) => setCompany(e.target.value)}
            className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            placeholder="e.g., Acme Inc."
          />
        </div>

        <div>
          <label htmlFor="job-url" className="block text-sm font-medium text-gray-700">
            Posting URL
          </label>
          <input
            id="job-url"
            type="text"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              if (urlError) setUrlError("");
            }}
            className={`mt-1 block w-full rounded-lg border px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-1 ${
              urlError
                ? "border-red-300 focus:border-red-500 focus:ring-red-500"
                : "border-gray-300 focus:border-blue-500 focus:ring-blue-500"
            }`}
            placeholder="https://..."
          />
          {urlError && <p className="mt-1 text-xs text-red-500">{urlError}</p>}
        </div>

        <div>
          <label htmlFor="job-notes" className="block text-sm font-medium text-gray-700">
            Notes
          </label>
          <textarea
            id="job-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            placeholder="Any notes about this application..."
          />
        </div>

        <div>
          <label htmlFor="job-status" className="block text-sm font-medium text-gray-700">
            Initial Status
          </label>
          <select
            id="job-status"
            value={status}
            onChange={(e) => setStatus(e.target.value as Job["status"])}
            className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            {statusOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {createMutation.error && (
          <p className="text-sm text-red-600">{createMutation.error}</p>
        )}

        <div className="flex justify-end gap-3 pt-2">
          <button
            type="button"
            onClick={handleClose}
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={createMutation.loading || !title || !company}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {createMutation.loading ? "Adding..." : "Add Job"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
