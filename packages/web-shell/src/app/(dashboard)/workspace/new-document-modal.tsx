"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/ui/modal";
import { usePlatformApi } from "@/adapters/platform-api.adapter";

interface NewDocumentModalProps {
  open: boolean;
  onClose: () => void;
}

type Template = "blank" | "meeting-notes" | "project-plan";

interface WorkspaceDoc {
  id: string;
  title: string;
  template: string;
}

/**
 * Note: useRouter is acceptable here as this is a shell-level modal in the app/ directory.
 * The port boundary applies to packages/features/ components, not app/ route files.
 */
export function NewDocumentModal({ open, onClose }: NewDocumentModalProps) {
  const router = useRouter();
  const api = usePlatformApi();
  const [title, setTitle] = useState("");
  const [template, setTemplate] = useState<Template>("blank");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;

    setLoading(true);
    setError(null);

    try {
      const doc = await api.post<WorkspaceDoc>("/workspaces", {
        title: title.trim(),
        template,
      });
      onClose();
      setTitle("");
      setTemplate("blank");
      router.push(`/workspace/${doc.id}`);
    } catch (err: unknown) {
      const apiErr = err as { message?: string };
      setError(apiErr.message ?? "Failed to create document.");
    } finally {
      setLoading(false);
    }
  }

  const templates: { value: Template; label: string; description: string }[] = [
    { value: "blank", label: "Blank", description: "Start from scratch" },
    { value: "meeting-notes", label: "Meeting Notes", description: "Agenda, attendees, action items" },
    { value: "project-plan", label: "Project Plan", description: "Goals, timeline, milestones" },
  ];

  return (
    <Modal open={open} onClose={onClose} title="New Document">
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        {error && (
          <div className="rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">
            {error}
          </div>
        )}
        <div>
          <label htmlFor="doc-title" className="block text-sm font-medium text-gray-700">
            Title <span className="text-red-500" aria-label="required">*</span>
          </label>
          <input
            id="doc-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Document title"
            required
            aria-required="true"
            className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        </div>

        <fieldset>
          <legend className="block text-sm font-medium text-gray-700">Template</legend>
          <div className="mt-2 space-y-2">
            {templates.map((t) => (
              <label
                key={t.value}
                className={`flex cursor-pointer items-center rounded-lg border p-3 transition-colors ${
                  template === t.value
                    ? "border-blue-500 bg-blue-50"
                    : "border-gray-200 hover:border-gray-300"
                }`}
              >
                <input
                  type="radio"
                  name="template"
                  value={t.value}
                  checked={template === t.value}
                  onChange={() => setTemplate(t.value)}
                  className="sr-only"
                />
                <div>
                  <p className="text-sm font-medium text-gray-900">{t.label}</p>
                  <p className="text-xs text-gray-500">{t.description}</p>
                </div>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="flex justify-end gap-3 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!title.trim() || loading}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
            aria-disabled={loading}
          >
            {loading ? "Creating..." : "Create"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
