"use client";

import Link from "next/link";
import { usePlatformApi } from "@/adapters/platform-api.adapter";
import { useAsyncData } from "@/hooks/use-async-data";
import { AsyncCollection } from "@/components/patterns/async-collection";
import { TabsAndFilters } from "@/components/patterns/tabs-and-filters";
import { useState, useMemo } from "react";

interface Portfolio {
  id: string;
  title: string;
  slug: string;
  published: boolean;
  createdAt: string;
  updatedAt: string;
}

const FILTER_ITEMS = [
  { id: "all", label: "All" },
  { id: "published", label: "Published" },
  { id: "draft", label: "Draft" },
];

/**
 * Portfolios list page — W5 Career archetype
 * States: N/L/E/X per mockups.md
 * Accessibility: h1, filter aria-pressed, list structure
 */
export default function PortfoliosPage() {
  const api = usePlatformApi();
  const { data: portfolios, status, error, correlationId, retry } = useAsyncData<Portfolio>(
    () => api.get<Portfolio[]>("/portfolios")
  );
  const [filter, setFilter] = useState("all");

  const filtered = useMemo(() => {
    if (filter === "all") return portfolios;
    if (filter === "published") return portfolios.filter((p) => p.published);
    return portfolios.filter((p) => !p.published);
  }, [portfolios, filter]);

  const collectionStatus = status === "ready" && filtered.length === 0 ? "empty" : status;

  return (
    <div>
      {/* Page header */}
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Portfolios</h1>
        <Link
          href="/career/portfolios/new"
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
        >
          New Portfolio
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

      {/* Portfolio collection */}
      <AsyncCollection<Portfolio>
        status={collectionStatus}
        items={filtered}
        keyExtractor={(p) => p.id}
        emptyTitle="No portfolios yet"
        emptyDescription="Create your first showcase to display your work."
        emptyAction={
          <Link
            href="/career/portfolios/new"
            className="inline-flex rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            Create Portfolio
          </Link>
        }
        errorMessage={error ?? "Failed to load portfolios."}
        onRetry={retry}
        correlationId={correlationId ?? undefined}
        renderItem={(portfolio) => (
          <Link
            href={`/career/portfolios/${portfolio.id}`}
            className="block rounded-xl bg-white p-6 shadow-sm transition-shadow hover:shadow-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
          >
            <div className="flex items-start justify-between">
              <h3 className="font-semibold text-gray-900">{portfolio.title}</h3>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${
                  portfolio.published
                    ? "bg-green-100 text-green-700"
                    : "bg-gray-100 text-gray-600"
                }`}
              >
                {portfolio.published ? "Published" : "Draft"}
              </span>
            </div>
            <p className="mt-2 text-sm text-gray-500">/{portfolio.slug}</p>
            <p className="mt-3 text-xs text-gray-400">
              Updated {new Date(portfolio.updatedAt).toLocaleDateString()}
            </p>
          </Link>
        )}
      />
    </div>
  );
}
