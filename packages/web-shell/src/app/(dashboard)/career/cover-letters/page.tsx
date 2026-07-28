"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import { usePlatformApi } from "@/adapters/platform-api.adapter";
import { useAsyncData } from "@/hooks/use-async-data";
import { AsyncCollection } from "@/components/patterns/async-collection";
import { TabsAndFilters } from "@/components/patterns/tabs-and-filters";
import { Badge } from "@/components/ui/badge";

interface CoverLetter {
  id: string;
  title: string;
  jobTitle: string;
  company: string;
  status: "draft" | "completed";
  createdAt: string;
}

const FILTER_ITEMS = [
  { id: "all", label: "All" },
  { id: "draft", label: "Draft" },
  { id: "completed", label: "Completed" },
];

/**
 * Cover Letters list page — W5 Career archetype
 * States: N/L/E/X per mockups.md
 * Accessibility: h1, filter aria-pressed, list structure
 */
export default function CoverLettersPage() {
  const api = usePlatformApi();
  const { data: letters, status, error, correlationId, retry } = useAsyncData<CoverLetter>(
    () => api.get<CoverLetter[]>("/cover-letters")
  );
  const [filter, setFilter] = useState("all");

  const filtered = useMemo(() => {
    if (filter === "all") return letters;
    return letters.filter((l) => l.status === filter);
  }, [letters, filter]);

  const collectionStatus = status === "ready" && filtered.length === 0 ? "empty" : status;

  return (
    <div>
      {/* Page header */}
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Cover Letters</h1>
        <Link
          href="/career/cover-letters/new"
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
        >
          New Cover Letter
        </Link>
      </div>

      {/* Filters */}
      {status === "ready" && (
        <div className="mb-4">
          <TabsAndFilters
            items={FILTER_ITEMS}
            selected={filter}
            onChange={setFilter}
            mode="filters"
          />
        </div>
      )}

      {/* Cover letters list */}
      <AsyncCollection<CoverLetter>
        status={collectionStatus}
        items={filtered}
        keyExtractor={(l) => l.id}
        emptyTitle="No cover letters"
        emptyDescription={
          filter !== "all"
            ? `No ${filter} cover letters found.`
            : "Create your first cover letter to get started."
        }
        emptyAction={
          filter === "all" ? (
            <Link
              href="/career/cover-letters/new"
              className="inline-flex rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              New Cover Letter
            </Link>
          ) : undefined
        }
        errorMessage={error ?? "Failed to load cover letters."}
        onRetry={retry}
        correlationId={correlationId ?? undefined}
        gridCols="space-y-3"
        renderItem={(letter) => (
          <Link
            href={`/career/cover-letters/${letter.id}`}
            className="block rounded-xl bg-white p-5 shadow-sm transition-shadow hover:shadow-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-gray-900">{letter.title}</h3>
                <p className="mt-1 text-sm text-gray-500">
                  {letter.company} &middot; {letter.jobTitle}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <Badge variant={letter.status === "completed" ? "success" : "warning"}>
                  {letter.status}
                </Badge>
                <span className="text-xs text-gray-400">
                  {new Date(letter.createdAt).toLocaleDateString()}
                </span>
              </div>
            </div>
          </Link>
        )}
      />
    </div>
  );
}
