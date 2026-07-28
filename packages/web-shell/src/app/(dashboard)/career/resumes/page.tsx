"use client";

import Link from "next/link";
import { usePlatformApi } from "@/adapters/platform-api.adapter";
import { useAsyncData } from "@/hooks/use-async-data";
import { AsyncCollection } from "@/components/patterns/async-collection";

interface Resume {
  id: string;
  title: string;
  status: "draft" | "active" | "archived";
  createdAt: string;
  updatedAt: string;
}

const statusStyles: Record<Resume["status"], string> = {
  active: "bg-green-100 text-green-700",
  draft: "bg-yellow-100 text-yellow-700",
  archived: "bg-gray-100 text-gray-600",
};

/**
 * Resumes list page — W5 Career archetype (left nav, editors/wizards)
 * States: N/L/E/X per mockups.md
 * Accessibility: h1, list structure, status labels
 */
export default function ResumesPage() {
  const api = usePlatformApi();
  const { data: resumes, status, error, correlationId, retry } = useAsyncData<Resume>(
    () => api.get<Resume[]>("/resumes")
  );

  return (
    <div>
      {/* Page header */}
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Resumes</h1>
        <Link
          href="/career/resumes/new"
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
        >
          New Resume
        </Link>
      </div>

      {/* Resume collection */}
      <AsyncCollection<Resume>
        status={status}
        items={resumes}
        keyExtractor={(r) => r.id}
        emptyTitle="No resumes yet"
        emptyDescription="Create your first resume to get started."
        emptyAction={
          <Link
            href="/career/resumes/new"
            className="inline-flex rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            New Resume
          </Link>
        }
        errorMessage={error ?? "Failed to load resumes."}
        onRetry={retry}
        correlationId={correlationId ?? undefined}
        renderItem={(resume) => (
          <Link
            href={`/career/resumes/${resume.id}`}
            className="block rounded-xl bg-white p-6 shadow-sm transition-shadow hover:shadow-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
          >
            <h3 className="font-semibold text-gray-900">{resume.title}</h3>
            <div className="mt-2 flex items-center gap-2">
              <span
                className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${statusStyles[resume.status]}`}
              >
                {resume.status}
              </span>
            </div>
            <p className="mt-3 text-xs text-gray-400">
              Updated {new Date(resume.updatedAt).toLocaleDateString()}
            </p>
          </Link>
        )}
      />
    </div>
  );
}
