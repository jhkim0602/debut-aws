"use client";

import { useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { apiClient } from "@/lib/api-client";
import { useApiMutation } from "@/hooks/use-api-mutation";
import { Modal } from "@/components/ui/modal";
import type { Portfolio } from "@/lib/api";

interface PortfolioActionsProps {
  id: string;
  published: boolean;
  slug: string;
}

export function PortfolioActions({ id, published, slug }: PortfolioActionsProps) {
  const router = useRouter();
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const publishMutation = useApiMutation<Portfolio, void>(
    useCallback(
      () => apiClient<Portfolio>(`/portfolios/${id}/publish`, { method: "PATCH" }),
      [id]
    )
  );

  const unpublishMutation = useApiMutation<Portfolio, void>(
    useCallback(
      () =>
        apiClient<Portfolio>(`/portfolios/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ published: false }),
        }),
      [id]
    )
  );

  const deleteMutation = useApiMutation<void, void>(
    useCallback(
      () => apiClient<void>(`/portfolios/${id}`, { method: "DELETE" }),
      [id]
    )
  );

  async function handlePublishToggle() {
    if (published) {
      await unpublishMutation.mutate(undefined as never);
    } else {
      await publishMutation.mutate(undefined as never);
    }
    router.refresh();
  }

  async function handleDelete() {
    await deleteMutation.mutate(undefined as never);
    router.push("/career/portfolios");
  }

  async function handleCopyLink() {
    const url = `${window.location.origin}/p/${slug}`;
    await navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <>
      <div className="flex flex-wrap gap-2">
        {/* Publish/Unpublish Toggle */}
        <button
          onClick={handlePublishToggle}
          disabled={publishMutation.loading || unpublishMutation.loading}
          className={`rounded-lg px-3 py-1.5 text-sm font-medium disabled:opacity-50 ${
            published
              ? "bg-yellow-50 text-yellow-700 hover:bg-yellow-100"
              : "bg-green-600 text-white hover:bg-green-700"
          }`}
        >
          {publishMutation.loading || unpublishMutation.loading
            ? "Updating..."
            : published
              ? "Unpublish"
              : "Publish"}
        </button>

        {/* View Public Page */}
        {published && (
          <a
            href={`/p/${slug}`}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-lg bg-gray-100 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-200"
          >
            View Page
          </a>
        )}

        {/* Copy Share Link */}
        <button
          onClick={handleCopyLink}
          className="rounded-lg bg-gray-100 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-200"
        >
          {copied ? "Copied!" : "Share"}
        </button>

        {/* Delete */}
        <button
          onClick={() => setDeleteModalOpen(true)}
          className="rounded-lg bg-red-50 px-3 py-1.5 text-sm font-medium text-red-600 hover:bg-red-100"
        >
          Delete
        </button>
      </div>

      {/* Delete Confirmation Modal */}
      <Modal
        open={deleteModalOpen}
        onClose={() => setDeleteModalOpen(false)}
        title="Delete Portfolio"
      >
        <div>
          <p className="text-sm text-gray-600">
            Are you sure you want to delete this portfolio? This action cannot be
            undone. All items and settings will be permanently removed.
          </p>
          {deleteMutation.error && (
            <p className="mt-3 text-sm text-red-600">{deleteMutation.error}</p>
          )}
          <div className="mt-6 flex justify-end gap-3">
            <button
              onClick={() => setDeleteModalOpen(false)}
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              Cancel
            </button>
            <button
              onClick={handleDelete}
              disabled={deleteMutation.loading}
              className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
            >
              {deleteMutation.loading ? "Deleting..." : "Delete Portfolio"}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}
