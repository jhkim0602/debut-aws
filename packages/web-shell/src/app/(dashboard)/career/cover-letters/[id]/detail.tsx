"use client";

import { useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { apiClient } from "@/lib/api-client";
import { useApiMutation } from "@/hooks/use-api-mutation";
import { Modal } from "@/components/ui/modal";
import type { CoverLetter } from "@/lib/api";
import { CoverLetterEditor } from "./editor";

interface CoverLetterDetailProps {
  id: string;
  initialStatus: string;
  company: string;
  jobTitle: string;
}

export function CoverLetterDetail({
  id,
  initialStatus,
  company,
  jobTitle,
}: CoverLetterDetailProps) {
  const router = useRouter();
  const [status, setStatus] = useState(initialStatus);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showAiForm, setShowAiForm] = useState(false);
  const [jobDescription, setJobDescription] = useState("");
  const [editMode, setEditMode] = useState(false);

  const completeMutation = useApiMutation(
    useCallback(
      () => apiClient<CoverLetter>(`/cover-letters/${id}/complete`, { method: "PATCH" }),
      [id]
    )
  );

  const deleteMutation = useApiMutation(
    useCallback(
      () => apiClient<void>(`/cover-letters/${id}`, { method: "DELETE" }),
      [id]
    )
  );

  const aiGenerateMutation = useApiMutation(
    useCallback(
      (desc: string) =>
        apiClient<{ content: string }>(`/cover-letters/${id}/generate`, {
          method: "POST",
          body: JSON.stringify({ jobDescription: desc }),
        }),
      [id]
    )
  );

  async function handleToggleStatus() {
    if (status === "draft") {
      await completeMutation.mutate(undefined);
      setStatus("completed");
      router.refresh();
    }
  }

  async function handleDelete() {
    await deleteMutation.mutate(undefined);
    router.push("/career/cover-letters");
  }

  async function handleAiGenerate(e: React.FormEvent) {
    e.preventDefault();
    if (!jobDescription.trim()) return;
    await aiGenerateMutation.mutate(jobDescription.trim());
    setShowAiForm(false);
    setJobDescription("");
    router.refresh();
  }

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setEditMode(!editMode)}
            className={`rounded-lg px-4 py-2 text-sm font-medium ${
              editMode
                ? "bg-gray-900 text-white hover:bg-gray-800"
                : "border border-gray-300 text-gray-700 hover:bg-gray-50"
            }`}
          >
            {editMode ? "Done Editing" : "Edit"}
          </button>
          <button
            onClick={() => setShowAiForm(true)}
            className="rounded-lg border border-purple-300 px-4 py-2 text-sm font-medium text-purple-700 hover:bg-purple-50"
          >
            AI Generate
          </button>
        </div>
        <div className="flex items-center gap-2">
          {status === "draft" && (
            <button
              onClick={handleToggleStatus}
              disabled={completeMutation.loading}
              className="rounded-lg bg-green-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
            >
              {completeMutation.loading ? "Completing..." : "Mark Complete"}
            </button>
          )}
          <button
            onClick={() => setShowDeleteConfirm(true)}
            className="rounded-lg bg-red-50 px-3 py-1.5 text-sm font-medium text-red-600 hover:bg-red-100"
          >
            Delete
          </button>
        </div>
      </div>

      <CoverLetterEditor
        coverLetterId={id}
        editMode={editMode}
        company={company}
        jobTitle={jobTitle}
      />

      <Modal
        open={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        title="Delete Cover Letter"
      >
        <p className="text-sm text-gray-600">
          Are you sure you want to delete this cover letter? This action cannot be undone.
        </p>
        <div className="mt-6 flex justify-end gap-3">
          <button
            onClick={() => setShowDeleteConfirm(false)}
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            Cancel
          </button>
          <button
            onClick={handleDelete}
            disabled={deleteMutation.loading}
            className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
          >
            {deleteMutation.loading ? "Deleting..." : "Delete"}
          </button>
        </div>
      </Modal>

      <Modal
        open={showAiForm}
        onClose={() => {
          setShowAiForm(false);
          setJobDescription("");
        }}
        title="AI Generate Cover Letter"
      >
        <form onSubmit={handleAiGenerate}>
          <p className="mb-3 text-sm text-gray-600">
            Paste the job description below and AI will generate a tailored cover letter for{" "}
            <strong>{company}</strong>.
          </p>
          <textarea
            value={jobDescription}
            onChange={(e) => setJobDescription(e.target.value)}
            rows={8}
            className="block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            placeholder="Paste the full job description here..."
          />
          {aiGenerateMutation.error && (
            <p className="mt-2 text-sm text-red-600">{aiGenerateMutation.error}</p>
          )}
          <div className="mt-4 flex justify-end gap-3">
            <button
              type="button"
              onClick={() => {
                setShowAiForm(false);
                setJobDescription("");
              }}
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={aiGenerateMutation.loading || !jobDescription.trim()}
              className="rounded-lg bg-purple-600 px-4 py-2 text-sm font-medium text-white hover:bg-purple-700 disabled:opacity-50"
            >
              {aiGenerateMutation.loading ? "Generating..." : "Generate"}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
