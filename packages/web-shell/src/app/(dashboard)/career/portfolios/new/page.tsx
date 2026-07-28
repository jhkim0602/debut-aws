"use client";

import { useRouter } from "next/navigation";
import { useState, useCallback } from "react";
import Link from "next/link";
import { apiClient } from "@/lib/api-client";
import { useApiMutation } from "@/hooks/use-api-mutation";
import type { Portfolio } from "@/lib/api";

type Template = "minimal" | "developer" | "designer" | "data";

const TEMPLATES: { id: Template; label: string; description: string }[] = [
  {
    id: "minimal",
    label: "Minimal",
    description: "Clean and simple layout focused on content",
  },
  {
    id: "developer",
    label: "Developer",
    description: "Code-focused with project showcases and tech stack",
  },
  {
    id: "designer",
    label: "Designer",
    description: "Visual-heavy with image galleries and case studies",
  },
  {
    id: "data",
    label: "Data",
    description: "Charts and metrics-focused for data professionals",
  },
];

function generateSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function isValidSlug(slug: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);
}

export default function NewPortfolioPage() {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [slugManual, setSlugManual] = useState(false);
  const [description, setDescription] = useState("");
  const [template, setTemplate] = useState<Template>("minimal");
  const [errors, setErrors] = useState<Record<string, string>>({});

  const createMutation = useApiMutation<Portfolio, Partial<Portfolio>>(
    useCallback(
      (data: Partial<Portfolio>) =>
        apiClient<Portfolio>("/portfolios", {
          method: "POST",
          body: JSON.stringify(data),
        }),
      []
    )
  );

  function handleTitleChange(value: string) {
    setTitle(value);
    if (!slugManual) {
      setSlug(generateSlug(value));
    }
    if (errors.title) {
      setErrors((prev) => ({ ...prev, title: "" }));
    }
  }

  function handleSlugChange(value: string) {
    setSlugManual(true);
    const cleaned = value.toLowerCase().replace(/[^a-z0-9-]/g, "");
    setSlug(cleaned);
    if (errors.slug) {
      setErrors((prev) => ({ ...prev, slug: "" }));
    }
  }

  function validate(): boolean {
    const newErrors: Record<string, string> = {};
    if (title.trim().length < 3) {
      newErrors.title = "Title must be at least 3 characters";
    }
    if (!slug) {
      newErrors.slug = "Slug is required";
    } else if (!isValidSlug(slug)) {
      newErrors.slug =
        "Slug must be lowercase letters, numbers, and hyphens only";
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!validate()) return;

    try {
      await createMutation.mutate({
        title: title.trim(),
        slug,
      });
      router.push("/career/portfolios");
    } catch {
      // Error is captured by mutation state
    }
  }

  return (
    <div>
      <div className="mb-6">
        <Link
          href="/career/portfolios"
          className="text-sm text-gray-500 hover:text-gray-700"
        >
          &larr; Back to Portfolios
        </Link>
      </div>

      <div className="mx-auto max-w-lg rounded-xl bg-white p-8 shadow-sm">
        <h1 className="mb-6 text-2xl font-bold text-gray-900">
          New Portfolio
        </h1>

        <form onSubmit={handleSubmit} noValidate>
          <div className="space-y-5">
            {/* Title */}
            <div>
              <label
                htmlFor="title"
                className="block text-sm font-medium text-gray-700"
              >
                Title <span className="text-red-500">*</span>
              </label>
              <input
                id="title"
                type="text"
                value={title}
                onChange={(e) => handleTitleChange(e.target.value)}
                className={`mt-1 block w-full rounded-lg border px-3 py-2 text-gray-900 focus:outline-none focus:ring-1 ${
                  errors.title
                    ? "border-red-300 focus:border-red-500 focus:ring-red-500"
                    : "border-gray-300 focus:border-blue-500 focus:ring-blue-500"
                }`}
                placeholder="My Portfolio"
              />
              {errors.title && (
                <p className="mt-1 text-sm text-red-600">{errors.title}</p>
              )}
            </div>

            {/* Slug */}
            <div>
              <label
                htmlFor="slug"
                className="block text-sm font-medium text-gray-700"
              >
                Slug <span className="text-red-500">*</span>
              </label>
              <div className="mt-1 flex items-center">
                <span className="rounded-l-lg border border-r-0 border-gray-300 bg-gray-50 px-3 py-2 text-sm text-gray-500">
                  /p/
                </span>
                <input
                  id="slug"
                  type="text"
                  value={slug}
                  onChange={(e) => handleSlugChange(e.target.value)}
                  className={`block w-full rounded-r-lg border px-3 py-2 text-gray-900 focus:outline-none focus:ring-1 ${
                    errors.slug
                      ? "border-red-300 focus:border-red-500 focus:ring-red-500"
                      : "border-gray-300 focus:border-blue-500 focus:ring-blue-500"
                  }`}
                  placeholder="my-portfolio"
                />
              </div>
              {errors.slug && (
                <p className="mt-1 text-sm text-red-600">{errors.slug}</p>
              )}
              {slug && !errors.slug && (
                <p className="mt-1 text-xs text-gray-400">
                  Public URL: /p/{slug}
                </p>
              )}
            </div>

            {/* Description */}
            <div>
              <label
                htmlFor="description"
                className="block text-sm font-medium text-gray-700"
              >
                Description
              </label>
              <textarea
                id="description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={3}
                className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                placeholder="A brief description of your portfolio..."
              />
            </div>

            {/* Template Selection */}
            <div>
              <label className="block text-sm font-medium text-gray-700">
                Template
              </label>
              <div className="mt-2 grid grid-cols-2 gap-3">
                {TEMPLATES.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTemplate(t.id)}
                    className={`rounded-lg border-2 p-3 text-left transition-colors ${
                      template === t.id
                        ? "border-blue-600 bg-blue-50"
                        : "border-gray-200 hover:border-gray-300"
                    }`}
                  >
                    <span
                      className={`block text-sm font-medium ${
                        template === t.id ? "text-blue-700" : "text-gray-900"
                      }`}
                    >
                      {t.label}
                    </span>
                    <span className="mt-0.5 block text-xs text-gray-500">
                      {t.description}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {createMutation.error && (
            <div className="mt-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">
              {createMutation.error}
            </div>
          )}

          <div className="mt-6 flex gap-3">
            <Link
              href="/career/portfolios"
              className="flex-1 rounded-lg border border-gray-300 px-4 py-2 text-center text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              Cancel
            </Link>
            <button
              type="submit"
              disabled={createMutation.loading}
              className="flex-1 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {createMutation.loading ? "Creating..." : "Create Portfolio"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
