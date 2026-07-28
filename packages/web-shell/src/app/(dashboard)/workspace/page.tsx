"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import { usePlatformApi } from "@/adapters/platform-api.adapter";
import { useAsyncData } from "@/hooks/use-async-data";
import { AsyncCollection } from "@/components/patterns/async-collection";
import { TabsAndFilters } from "@/components/patterns/tabs-and-filters";
import { NewDocumentModal } from "./new-document-modal";

interface WorkspaceDoc {
  id: string;
  title: string;
  updatedAt: string;
  createdAt: string;
  collaborators?: number;
}

type ViewMode = "grid" | "list";
type SortKey = "updatedAt" | "title" | "createdAt";

/**
 * Workspace page — W9 archetype (realtime, presence, confirmed vs pending)
 * States: N/L/E/X/A/R/P per mockups.md
 * Accessibility: h1, view toggle accessible labels, sort label
 */
export default function WorkspacePage() {
  const api = usePlatformApi();
  const { data: docs, status, error, correlationId, retry } = useAsyncData<WorkspaceDoc>(
    () => api.get<WorkspaceDoc[]>("/workspaces")
  );
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [sortBy, setSortBy] = useState<SortKey>("updatedAt");
  const [modalOpen, setModalOpen] = useState(false);

  const filtered = useMemo(() => {
    let result = docs;
    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter((d) => d.title.toLowerCase().includes(q));
    }
    result = [...result].sort((a, b) => {
      if (sortBy === "title") return a.title.localeCompare(b.title);
      if (sortBy === "createdAt")
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
    return result;
  }, [docs, search, sortBy]);

  const collectionStatus = status === "ready" && search && filtered.length === 0
    ? "empty"
    : status;

  return (
    <div>
      {/* Page header */}
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Workspace</h1>
        <button
          onClick={() => setModalOpen(true)}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
        >
          New Document
        </button>
      </div>

      {/* Filters toolbar */}
      {status === "ready" && (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <label htmlFor="workspace-search" className="sr-only">Search documents</label>
          <input
            id="workspace-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search documents..."
            className="w-64 rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />

          <label htmlFor="workspace-sort" className="sr-only">Sort by</label>
          <select
            id="workspace-sort"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="updatedAt">Last Updated</option>
            <option value="title">Title</option>
            <option value="createdAt">Created</option>
          </select>

          {/* View mode toggle */}
          <div className="flex rounded-lg border border-gray-300" role="radiogroup" aria-label="View mode">
            <button
              onClick={() => setViewMode("grid")}
              className={`px-3 py-2 text-sm ${
                viewMode === "grid"
                  ? "bg-gray-100 text-gray-900"
                  : "text-gray-500 hover:text-gray-700"
              }`}
              role="radio"
              aria-checked={viewMode === "grid"}
              aria-label="Grid view"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6A2.25 2.25 0 0 1 6 3.75h2.25A2.25 2.25 0 0 1 10.5 6v2.25a2.25 2.25 0 0 1-2.25 2.25H6a2.25 2.25 0 0 1-2.25-2.25V6ZM3.75 15.75A2.25 2.25 0 0 1 6 13.5h2.25a2.25 2.25 0 0 1 2.25 2.25V18a2.25 2.25 0 0 1-2.25 2.25H6A2.25 2.25 0 0 1 3.75 18v-2.25ZM13.5 6a2.25 2.25 0 0 1 2.25-2.25H18A2.25 2.25 0 0 1 20.25 6v2.25A2.25 2.25 0 0 1 18 10.5h-2.25a2.25 2.25 0 0 1-2.25-2.25V6ZM13.5 15.75a2.25 2.25 0 0 1 2.25-2.25H18a2.25 2.25 0 0 1 2.25 2.25V18A2.25 2.25 0 0 1 18 20.25h-2.25a2.25 2.25 0 0 1-2.25-2.25v-2.25Z" />
              </svg>
            </button>
            <button
              onClick={() => setViewMode("list")}
              className={`px-3 py-2 text-sm ${
                viewMode === "list"
                  ? "bg-gray-100 text-gray-900"
                  : "text-gray-500 hover:text-gray-700"
              }`}
              role="radio"
              aria-checked={viewMode === "list"}
              aria-label="List view"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 12h16.5m-16.5 3.75h16.5M3.75 19.5h16.5M5.625 4.5h12.75a1.875 1.875 0 0 1 0 3.75H5.625a1.875 1.875 0 0 1 0-3.75Z" />
              </svg>
            </button>
          </div>
        </div>
      )}

      {/* Document collection */}
      <AsyncCollection<WorkspaceDoc>
        status={collectionStatus}
        items={filtered}
        keyExtractor={(d) => d.id}
        emptyTitle={search ? "No documents found" : "No documents yet"}
        emptyDescription={
          search
            ? "Try a different search term."
            : "Create your first collaborative document."
        }
        emptyAction={
          !search ? (
            <button
              onClick={() => setModalOpen(true)}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              New Document
            </button>
          ) : undefined
        }
        errorMessage={error ?? "Failed to load documents."}
        onRetry={retry}
        correlationId={correlationId ?? undefined}
        gridCols={viewMode === "grid" ? "grid gap-4 sm:grid-cols-2 lg:grid-cols-3" : "space-y-2"}
        renderItem={(doc) =>
          viewMode === "grid" ? (
            <Link
              href={`/workspace/${doc.id}`}
              className="block rounded-xl bg-white p-5 shadow-sm transition-shadow hover:shadow-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
            >
              <h3 className="truncate font-semibold text-gray-900">{doc.title}</h3>
              <p className="mt-2 text-xs text-gray-400">
                Updated {new Date(doc.updatedAt).toLocaleDateString()}
              </p>
              {(doc.collaborators ?? 0) > 0 && (
                <div className="mt-3 flex items-center gap-1">
                  <div className="flex -space-x-1">
                    {Array.from({ length: Math.min(doc.collaborators!, 3) }).map((_, i) => (
                      <div key={i} className="h-5 w-5 rounded-full border-2 border-white bg-gray-300" aria-hidden="true" />
                    ))}
                  </div>
                  <span className="text-xs text-gray-500">
                    {doc.collaborators} collaborator{doc.collaborators! > 1 ? "s" : ""}
                  </span>
                </div>
              )}
            </Link>
          ) : (
            <Link
              href={`/workspace/${doc.id}`}
              className="flex items-center justify-between rounded-xl bg-white p-4 shadow-sm transition-shadow hover:shadow-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
            >
              <div className="flex items-center gap-4">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-50" aria-hidden="true">
                  <svg className="h-5 w-5 text-blue-600" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z" />
                  </svg>
                </div>
                <div>
                  <h3 className="font-medium text-gray-900">{doc.title}</h3>
                  <p className="text-xs text-gray-400">
                    Updated {new Date(doc.updatedAt).toLocaleDateString()}
                  </p>
                </div>
              </div>
              {(doc.collaborators ?? 0) > 0 && (
                <span className="text-xs text-gray-500">{doc.collaborators} collaborator{doc.collaborators! > 1 ? "s" : ""}</span>
              )}
            </Link>
          )
        }
      />

      <NewDocumentModal open={modalOpen} onClose={() => setModalOpen(false)} />
    </div>
  );
}
