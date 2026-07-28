"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Portfolio } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { usePlatformApi } from "@/adapters/platform-api.adapter";

type Filter = "all" | "published" | "drafts";

interface PortfolioFilterProps {
  portfolios: Portfolio[];
}

export function PortfolioFilter({ portfolios }: PortfolioFilterProps) {
  const [filter, setFilter] = useState<Filter>("all");
  const router = useRouter();

  const filtered = portfolios.filter((p) => {
    if (filter === "published") return p.published;
    if (filter === "drafts") return !p.published;
    return true;
  });

  const counts = {
    all: portfolios.length,
    published: portfolios.filter((p) => p.published).length,
    drafts: portfolios.filter((p) => !p.published).length,
  };

  const api = usePlatformApi();

  async function handleQuickPublish(id: string, e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    await api.patch(`/portfolios/${id}/publish`);
    router.refresh();
  }

  function formatDate(dateStr: string): string {
    const date = new Date(dateStr);
    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  }

  return (
    <div>
      <div className="mb-4 flex gap-2">
        {(["all", "published", "drafts"] as const).map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
              filter === f
                ? "bg-blue-600 text-white"
                : "bg-gray-100 text-gray-600 hover:bg-gray-200"
            }`}
          >
            {f === "all" ? "All" : f === "published" ? "Published" : "Drafts"}{" "}
            ({counts[f]})
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-xl bg-white p-8 text-center shadow-sm">
          <p className="text-gray-500">No portfolios match this filter.</p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((portfolio) => (
            <Link
              key={portfolio.id}
              href={`/career/portfolios/${portfolio.id}`}
              className="group rounded-xl bg-white p-6 shadow-sm transition-shadow hover:shadow-md"
            >
              <div className="mb-3 flex h-24 items-center justify-center rounded-lg bg-gradient-to-br from-blue-50 to-indigo-50">
                <svg
                  className="h-8 w-8 text-blue-300"
                  fill="none"
                  viewBox="0 0 24 24"
                  strokeWidth={1.5}
                  stroke="currentColor"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909M3.75 21h16.5A2.25 2.25 0 0022.5 18.75V5.25A2.25 2.25 0 0020.25 3H3.75A2.25 2.25 0 001.5 5.25v13.5A2.25 2.25 0 003.75 21z"
                  />
                </svg>
              </div>

              <h3 className="font-semibold text-gray-900 group-hover:text-blue-600">
                {portfolio.title}
              </h3>
              <p className="mt-1 text-sm text-gray-500">/{portfolio.slug}</p>

              <div className="mt-3 flex items-center justify-between">
                <Badge variant={portfolio.published ? "success" : "default"}>
                  {portfolio.published ? "Published" : "Draft"}
                </Badge>
                <span className="text-xs text-gray-400">
                  {formatDate(portfolio.updatedAt)}
                </span>
              </div>

              <div className="mt-3 flex items-center gap-2 opacity-0 transition-opacity group-hover:opacity-100">
                {!portfolio.published && (
                  <button
                    onClick={(e) => handleQuickPublish(portfolio.id, e)}
                    className="rounded bg-green-50 px-2 py-1 text-xs font-medium text-green-700 hover:bg-green-100"
                  >
                    Publish
                  </button>
                )}
                {portfolio.published && (
                  <a
                    href={`/p/${portfolio.slug}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="rounded bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100"
                  >
                    View Public Page
                  </a>
                )}
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
