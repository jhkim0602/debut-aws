"use client";

import { usePlatformApi } from "@/adapters/platform-api.adapter";
import { useAsyncData } from "@/hooks/use-async-data";
import { AsyncCollection } from "@/components/patterns/async-collection";

interface ContentItem {
  id: string;
  title: string;
  url: string;
  source: string;
  publishedAt: string;
  summary?: string;
}

/**
 * Content Feed page — W3 Insights archetype (filters, cards, discovery)
 * States: N/L/E/X/P per mockups.md (P for partial feed failures)
 * Accessibility: h1, external link indication, list structure
 */
export default function ContentPage() {
  const api = usePlatformApi();
  const { data: items, status, error, correlationId, retry } = useAsyncData<ContentItem>(
    () => api.get<ContentItem[]>("/content/items")
  );

  return (
    <div>
      {/* Page header */}
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Content Feed</h1>
        <p className="mt-1 text-sm text-gray-500">Curated content from your sources</p>
      </div>

      {/* Content collection */}
      <AsyncCollection<ContentItem>
        status={status}
        items={items}
        keyExtractor={(item) => item.id}
        emptyTitle="No content available"
        emptyDescription="Content from your sources will appear here."
        errorMessage={error ?? "Failed to load content feed."}
        onRetry={retry}
        correlationId={correlationId ?? undefined}
        gridCols="space-y-3"
        renderItem={(item) => (
          <a
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            className="block rounded-xl bg-white p-5 shadow-sm transition-shadow hover:shadow-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
            aria-label={`${item.title} (opens in new tab)`}
          >
            <h3 className="font-semibold text-gray-900 hover:text-blue-600">
              {item.title}
              <span className="ml-1 inline-block" aria-hidden="true">
                <svg className="inline h-3 w-3 text-gray-400" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6H5.25A2.25 2.25 0 003 8.25v10.5A2.25 2.25 0 005.25 21h10.5A2.25 2.25 0 0018 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25" />
                </svg>
              </span>
            </h3>
            <div className="mt-2 flex items-center gap-2 text-xs text-gray-500">
              <span className="rounded-full bg-gray-100 px-2 py-0.5">{item.source}</span>
              <span>{new Date(item.publishedAt).toLocaleDateString()}</span>
            </div>
            {item.summary && (
              <p className="mt-2 line-clamp-2 text-sm text-gray-600">{item.summary}</p>
            )}
          </a>
        )}
      />
    </div>
  );
}
