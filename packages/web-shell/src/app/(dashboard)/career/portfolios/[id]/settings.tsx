"use client";

import { useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { apiClient } from "@/lib/api-client";
import { useApiMutation } from "@/hooks/use-api-mutation";
import { Modal } from "@/components/ui/modal";
import type { Portfolio } from "@/lib/api";

interface PortfolioSettingsProps {
  id: string;
  slug: string;
  published: boolean;
}

function isValidSlug(value: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

export function PortfolioSettings({ id, slug: initialSlug, published: initialPublished }: PortfolioSettingsProps) {
  const router = useRouter();
  const [slug, setSlug] = useState(initialSlug);
  const [slugError, setSlugError] = useState("");
  const [published, setPublished] = useState(initialPublished);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [slugSaved, setSlugSaved] = useState(false);

  const updateMutation = useApiMutation<Portfolio, Partial<Portfolio>>(
    useCallback(
      (data: Partial<Portfolio>) =>
        apiClient<Portfolio>(`/portfolios/${id}`, {
          method: "PATCH",
          body: JSON.stringify(data),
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

  function handleSlugChange(value: string) {
    const cleaned = value.toLowerCase().replace(/[^a-z0-9-]/g, "");
    setSlug(cleaned);
    setSlugSaved(false);
    if (cleaned && !isValidSlug(cleaned)) {
      setSlugError("Slug must be lowercase letters, numbers, and hyphens only (no leading/trailing hyphens)");
    } else {
      setSlugError("");
    }
  }

  async function handleSaveSlug() {
    if (!slug || !isValidSlug(slug)) {
      setSlugError("Please enter a valid slug");
      return;
    }
    await updateMutation.mutate({ slug });
    setSlugSaved(true);
    router.refresh();
  }

  async function handleTogglePublished() {
    const newValue = !published;
    if (newValue) {
      await apiClient<Portfolio>(`/portfolios/${id}/publish`, { method: "PATCH" });
    } else {
      await updateMutation.mutate({ published: false });
    }
    setPublished(newValue);
    router.refresh();
  }

  async function handleDelete() {
    await deleteMutation.mutate(undefined as never);
    router.push("/career/portfolios");
  }

  return (
    <div className="space-y-8">
      {/* Slug Editor */}
      <section>
        <h3 className="text-base font-medium text-gray-900">URL Slug</h3>
        <p className="mt-1 text-sm text-gray-500">
          The URL path for your public portfolio page.
        </p>
        <div className="mt-3 flex items-start gap-3">
          <div className="flex-1">
            <div className="flex items-center">
              <span className="rounded-l-lg border border-r-0 border-gray-300 bg-gray-50 px-3 py-2 text-sm text-gray-500">
                /p/
              </span>
              <input
                type="text"
                value={slug}
                onChange={(e) => handleSlugChange(e.target.value)}
                className={`block w-full rounded-r-lg border px-3 py-2 text-gray-900 focus:outline-none focus:ring-1 ${
                  slugError
                    ? "border-red-300 focus:border-red-500 focus:ring-red-500"
                    : "border-gray-300 focus:border-blue-500 focus:ring-blue-500"
                }`}
                placeholder="my-portfolio"
              />
            </div>
            {slugError && (
              <p className="mt-1 text-sm text-red-600">{slugError}</p>
            )}
            {slug && !slugError && (
              <p className="mt-1 text-xs text-gray-400">
                Public URL: {typeof window !== "undefined" ? window.location.origin : ""}/p/{slug}
              </p>
            )}
          </div>
          <button
            onClick={handleSaveSlug}
            disabled={
              updateMutation.loading || slug === initialSlug || !!slugError || !slug
            }
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {updateMutation.loading ? "Saving..." : slugSaved ? "Saved" : "Save"}
          </button>
        </div>
        {updateMutation.error && (
          <p className="mt-2 text-sm text-red-600">{updateMutation.error}</p>
        )}
      </section>

      {/* Visibility Toggle */}
      <section className="border-t border-gray-100 pt-8">
        <h3 className="text-base font-medium text-gray-900">Visibility</h3>
        <p className="mt-1 text-sm text-gray-500">
          Control whether your portfolio is publicly accessible.
        </p>
        <div className="mt-3 flex items-center justify-between rounded-lg border border-gray-200 p-4">
          <div>
            <p className="text-sm font-medium text-gray-900">
              {published ? "Published" : "Draft"}
            </p>
            <p className="text-xs text-gray-500">
              {published
                ? "Your portfolio is visible to anyone with the link."
                : "Your portfolio is only visible to you."}
            </p>
          </div>
          <button
            onClick={handleTogglePublished}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
              published ? "bg-blue-600" : "bg-gray-200"
            }`}
            role="switch"
            aria-checked={published}
            aria-label="Toggle published status"
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                published ? "translate-x-6" : "translate-x-1"
              }`}
            />
          </button>
        </div>
      </section>

      {/* Danger Zone */}
      <section className="border-t border-gray-100 pt-8">
        <h3 className="text-base font-medium text-red-600">Danger Zone</h3>
        <p className="mt-1 text-sm text-gray-500">
          Permanently delete this portfolio and all its items.
        </p>
        <button
          onClick={() => setDeleteModalOpen(true)}
          className="mt-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-100"
        >
          Delete Portfolio
        </button>
      </section>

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
    </div>
  );
}
