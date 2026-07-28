"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import Link from "next/link";
import { apiClient } from "@/lib/api-client";
import type { Resume } from "@/lib/api";

const TEMPLATES = [
  { value: "blank", label: "Blank" },
  { value: "professional", label: "Professional" },
  { value: "creative", label: "Creative" },
  { value: "technical", label: "Technical" },
] as const;

export default function NewResumePage() {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [template, setTemplate] = useState("blank");
  const [targetRole, setTargetRole] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [titleError, setTitleError] = useState<string | null>(null);

  function validateTitle(value: string): string | null {
    if (!value.trim()) return "Title is required";
    if (value.trim().length < 3) return "Title must be at least 3 characters";
    return null;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const validation = validateTitle(title);
    if (validation) {
      setTitleError(validation);
      return;
    }
    setTitleError(null);

    setSubmitting(true);
    try {
      await apiClient<Resume>("/resumes", {
        method: "POST",
        body: JSON.stringify({ title: title.trim(), template, targetRole: targetRole.trim() || undefined }),
      });
      router.push("/career/resumes");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create resume");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div>
      <div className="mb-6">
        <Link href="/career/resumes" className="text-sm text-gray-500 hover:text-gray-700">
          &larr; Back to Resumes
        </Link>
      </div>

      <div className="mx-auto max-w-lg rounded-xl bg-white p-8 shadow-sm">
        <h1 className="mb-6 text-2xl font-bold text-gray-900">New Resume</h1>

        {error && (
          <div className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate>
          <div className="space-y-5">
            <div>
              <label htmlFor="title" className="block text-sm font-medium text-gray-700">
                Title <span className="text-red-500">*</span>
              </label>
              <input
                id="title"
                type="text"
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  if (titleError) setTitleError(validateTitle(e.target.value));
                }}
                className={`mt-1 block w-full rounded-lg border px-3 py-2 text-gray-900 focus:outline-none focus:ring-1 ${
                  titleError
                    ? "border-red-300 focus:border-red-500 focus:ring-red-500"
                    : "border-gray-300 focus:border-blue-500 focus:ring-blue-500"
                }`}
                placeholder="e.g., Software Engineer Resume"
              />
              {titleError && (
                <p className="mt-1 text-sm text-red-600">{titleError}</p>
              )}
            </div>

            <div>
              <label htmlFor="template" className="block text-sm font-medium text-gray-700">
                Template
              </label>
              <select
                id="template"
                value={template}
                onChange={(e) => setTemplate(e.target.value)}
                className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              >
                {TEMPLATES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="targetRole" className="block text-sm font-medium text-gray-700">
                Target Role <span className="text-gray-400">(optional)</span>
              </label>
              <input
                id="targetRole"
                type="text"
                value={targetRole}
                onChange={(e) => setTargetRole(e.target.value)}
                className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                placeholder="e.g., Senior Frontend Engineer"
              />
            </div>
          </div>

          <div className="mt-8 flex gap-3">
            <Link
              href="/career/resumes"
              className="flex-1 rounded-lg border border-gray-300 px-4 py-2 text-center text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              Cancel
            </Link>
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {submitting ? "Creating..." : "Create Resume"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
