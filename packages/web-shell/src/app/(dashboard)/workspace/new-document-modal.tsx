"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/ui/modal";
import { apiClient } from "@/lib/api-client";
import { useApiMutation } from "@/hooks/use-api-mutation";

interface NewDocumentModalProps {
  open: boolean;
  onClose: () => void;
}

type Template = "blank" | "meeting-notes" | "project-plan";

interface CreateDocPayload {
  title: string;
  template: Template;
}

interface WorkspaceDoc {
  id: string;
  title: string;
  template: string;
}

export function NewDocumentModal({ open, onClose }: NewDocumentModalProps) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [template, setTemplate] = useState<Template>("blank");

  const { mutate, loading } = useApiMutation<WorkspaceDoc, CreateDocPayload>(
    (data) =>
      apiClient<WorkspaceDoc>("/workspaces", {
        method: "POST",
        body: JSON.stringify(data),
      })
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      const doc = await mutate({ title: title.trim(), template });
      onClose();
      setTitle("");
      setTemplate("blank");
      router.push(`/workspace/${doc.id}`);
      router.refresh();
    } catch {
      // Error displayed via mutation state
    }
  }

  const templates: { value: Template; label: string; description: string }[] = [
    { value: "blank", label: "Blank", description: "Start from scratch" },
    {
      value: "meeting-notes",
      label: "Meeting Notes",
      description: "Agenda, attendees, action items",
    },
    {
      value: "project-plan",
      label: "Project Plan",
      description: "Goals, timeline, milestones",
    },
  ];

  return (
    <Modal open={open} onClose={onClose} title="New Document">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label
            htmlFor="doc-title"
            className="block text-sm font-medium text-gray-700"
          >
            Title
          </label>
          <input
            id="doc-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Document title"
            required
            className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700">
            Template
          </label>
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
        </div>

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
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {loading ? "Creating..." : "Create"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
