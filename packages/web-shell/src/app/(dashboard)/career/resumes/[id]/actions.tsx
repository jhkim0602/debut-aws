"use client";

import { useRouter } from "next/navigation";
import { useState, useCallback } from "react";
import { apiClient } from "@/lib/api-client";
import { Modal } from "@/components/ui/modal";
import { useApiMutation } from "@/hooks/use-api-mutation";
import type { Resume } from "@/lib/api";

interface ResumeActionsProps {
  id: string;
  status: string;
}

export function ResumeActions({ id, status }: ResumeActionsProps) {
  const router = useRouter();
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);

  const activateMutation = useApiMutation(
    useCallback(() => apiClient<Resume>(`/resumes/${id}/activate`, { method: "PATCH" }), [id])
  );

  const archiveMutation = useApiMutation(
    useCallback(() => apiClient<Resume>(`/resumes/${id}/archive`, { method: "PATCH" }), [id])
  );

  const deleteMutation = useApiMutation(
    useCallback(() => apiClient<void>(`/resumes/${id}`, { method: "DELETE" }), [id])
  );

  const exportMutation = useApiMutation(
    useCallback((format: string) => apiClient<{ jobId: string }>(`/resumes/${id}/export`, {
      method: "POST",
      body: JSON.stringify({ format }),
    }), [id])
  );

  async function handleActivate() {
    await activateMutation.mutate(undefined);
    router.refresh();
  }

  async function handleArchive() {
    await archiveMutation.mutate(undefined);
    router.refresh();
  }

  async function handleDelete() {
    await deleteMutation.mutate(undefined);
    router.push("/career/resumes");
  }

  async function handleExport(format: string) {
    setShowExportMenu(false);
    await exportMutation.mutate(format);
  }

  const isLoading = activateMutation.loading || archiveMutation.loading || deleteMutation.loading;

  return (
    <>
      <div className="flex items-center gap-2">
        {status === "draft" && (
          <button
            onClick={handleActivate}
            disabled={isLoading}
            className="rounded-lg bg-green-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
          >
            {activateMutation.loading ? "Activating..." : "Activate"}
          </button>
        )}
        {status === "active" && (
          <button
            onClick={handleArchive}
            disabled={isLoading}
            className="rounded-lg bg-gray-100 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-200 disabled:opacity-50"
          >
            {archiveMutation.loading ? "Archiving..." : "Archive"}
          </button>
        )}

        <div className="relative">
          <button
            onClick={() => setShowExportMenu(!showExportMenu)}
            disabled={exportMutation.loading}
            className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            {exportMutation.loading ? "Exporting..." : "Export"}
          </button>
          {showExportMenu && (
            <div className="absolute right-0 z-10 mt-1 w-36 rounded-lg bg-white py-1 shadow-lg ring-1 ring-black/5">
              <button
                onClick={() => handleExport("pdf")}
                className="block w-full px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-50"
              >
                Export as PDF
              </button>
              <button
                onClick={() => handleExport("docx")}
                className="block w-full px-4 py-2 text-left text-sm text-gray-700 hover:bg-gray-50"
              >
                Export as DOCX
              </button>
            </div>
          )}
        </div>

        <button
          onClick={() => setShowDeleteConfirm(true)}
          disabled={isLoading}
          className="rounded-lg bg-red-50 px-3 py-1.5 text-sm font-medium text-red-600 hover:bg-red-100 disabled:opacity-50"
        >
          Delete
        </button>
      </div>

      <Modal
        open={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        title="Delete Resume"
      >
        <p className="text-sm text-gray-600">
          Are you sure you want to delete this resume? This action cannot be undone.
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
    </>
  );
}
