"use client";

import type { Portfolio } from "@/lib/api";
import { Tabs } from "@/components/ui/tabs";
import { PortfolioEditor } from "./editor";
import { PortfolioSettings } from "./settings";

const TABS = [
  { id: "editor", label: "Editor" },
  { id: "settings", label: "Settings" },
  { id: "preview", label: "Preview" },
];

interface PortfolioTabsProps {
  portfolio: Portfolio;
}

export function PortfolioTabs({ portfolio }: PortfolioTabsProps) {
  return (
    <Tabs tabs={TABS} defaultTab="editor">
      {(activeTab) => {
        if (activeTab === "editor") {
          return <PortfolioEditor portfolioId={portfolio.id} />;
        }
        if (activeTab === "settings") {
          return (
            <PortfolioSettings
              id={portfolio.id}
              slug={portfolio.slug}
              published={portfolio.published}
            />
          );
        }
        if (activeTab === "preview") {
          return (
            <div className="rounded-lg border border-gray-200 bg-gray-50 p-6">
              <div className="mb-4 flex items-center justify-between">
                <h3 className="text-sm font-medium text-gray-700">
                  Public Page Preview
                </h3>
                {portfolio.published && (
                  <a
                    href={`/p/${portfolio.slug}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sm text-blue-600 hover:underline"
                  >
                    Open in new tab
                  </a>
                )}
              </div>
              <div className="overflow-hidden rounded-lg border border-gray-200 bg-white">
                {portfolio.published ? (
                  <iframe
                    src={`/p/${portfolio.slug}`}
                    className="h-[600px] w-full"
                    title="Portfolio preview"
                  />
                ) : (
                  <div className="flex h-[400px] items-center justify-center text-gray-400">
                    <div className="text-center">
                      <svg
                        className="mx-auto h-12 w-12 text-gray-300"
                        fill="none"
                        viewBox="0 0 24 24"
                        strokeWidth={1}
                        stroke="currentColor"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M3.98 8.223A10.477 10.477 0 0 0 1.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.451 10.451 0 0 1 12 4.5c4.756 0 8.773 3.162 10.065 7.498a10.522 10.522 0 0 1-4.293 5.774M6.228 6.228 3 3m3.228 3.228 3.65 3.65m7.894 7.894L21 21m-3.228-3.228-3.65-3.65m0 0a3 3 0 1 0-4.243-4.243m4.242 4.242L9.88 9.88"
                        />
                      </svg>
                      <p className="mt-2 text-sm">
                        Publish your portfolio to see the preview
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        }
        return null;
      }}
    </Tabs>
  );
}
