"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import { usePlatformApi } from "@/adapters/platform-api.adapter";
import { useAsyncData } from "@/hooks/use-async-data";
import { AsyncCollection } from "@/components/patterns/async-collection";
import { CreateCommunityModal } from "./create-modal";

interface Community {
  id: string;
  name: string;
  slug: string;
  description: string;
  memberCount: number;
}

/**
 * Communities list page — W4 archetype (tabs, ownership, conflict detection)
 * States: N(Normal) / L(Loading) / E(Empty) / X(Error)
 * Accessibility: h1 per page, list structure, search label
 */
export default function CommunitiesPage() {
  const api = usePlatformApi();
  const { data: communities, status, error, correlationId, retry } = useAsyncData<Community>(
    () => api.get<Community[]>("/communities")
  );
  const [search, setSearch] = useState("");
  const [modalOpen, setModalOpen] = useState(false);

  const filtered = useMemo(() => {
    if (!search.trim()) return communities;
    const q = search.toLowerCase();
    return communities.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q)
    );
  }, [communities, search]);

  const collectionStatus = status === "ready" && search && filtered.length === 0
    ? "empty"
    : status;

  return (
    <div>
      {/* Page header */}
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Communities</h1>
        <button
          onClick={() => setModalOpen(true)}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
        >
          Create Community
        </button>
      </div>

      {/* Search filter */}
      {status === "ready" && (
        <div className="mb-4">
          <label htmlFor="community-search" className="sr-only">
            Search communities
          </label>
          <input
            id="community-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search communities..."
            className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-gray-900 placeholder-gray-400 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            aria-describedby="search-results-count"
          />
          {search && (
            <p id="search-results-count" className="mt-1 text-xs text-gray-500" aria-live="polite">
              {filtered.length} result{filtered.length !== 1 ? "s" : ""} found
            </p>
          )}
        </div>
      )}

      {/* Collection with all states handled */}
      <AsyncCollection<Community>
        status={collectionStatus}
        items={filtered}
        keyExtractor={(c) => c.id}
        emptyTitle={search ? "No communities found" : "No communities yet"}
        emptyDescription={
          search
            ? "Try a different search term."
            : "Create the first community to get started."
        }
        emptyAction={
          !search ? (
            <button
              onClick={() => setModalOpen(true)}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              Create Community
            </button>
          ) : undefined
        }
        errorMessage={error ?? "Failed to load communities."}
        onRetry={retry}
        correlationId={correlationId ?? undefined}
        renderItem={(community) => (
          <Link
            href={`/community/${community.slug}`}
            className="group block rounded-xl bg-white p-6 shadow-sm transition-shadow hover:shadow-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
          >
            <div className="flex items-start justify-between">
              <h3 className="font-semibold text-gray-900 group-hover:text-blue-600">
                {community.name}
              </h3>
              <span className="shrink-0 rounded-full bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-600">
                {community.memberCount} members
              </span>
            </div>
            <p className="mt-2 line-clamp-2 text-sm text-gray-500">
              {community.description}
            </p>
            <div className="mt-4">
              <span className="text-xs text-gray-400">/{community.slug}</span>
            </div>
          </Link>
        )}
      />

      <CreateCommunityModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onCreated={() => retry()}
      />
    </div>
  );
}
