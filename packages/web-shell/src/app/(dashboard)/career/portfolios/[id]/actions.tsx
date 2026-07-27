"use client";

import { useRouter } from "next/navigation";

export function PortfolioActions({
  id,
  published,
  slug,
}: {
  id: string;
  published: boolean;
  slug: string;
}) {
  const router = useRouter();

  async function handlePublish() {
    await fetch(`/api/portfolios/${id}/publish`, { method: "PATCH" });
    router.refresh();
  }

  async function handleDelete() {
    if (!confirm("Delete this portfolio?")) return;
    await fetch(`/api/portfolios/${id}`, { method: "DELETE" });
    router.push("/career/portfolios");
  }

  return (
    <div className="flex gap-2">
      {!published && (
        <button
          onClick={handlePublish}
          className="rounded-lg bg-green-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-green-700"
        >
          Publish
        </button>
      )}
      {published && (
        <a
          href={`/p/${slug}`}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-lg bg-gray-100 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-200"
        >
          Preview
        </a>
      )}
      <button
        onClick={handleDelete}
        className="rounded-lg bg-red-50 px-3 py-1.5 text-sm font-medium text-red-600 hover:bg-red-100"
      >
        Delete
      </button>
    </div>
  );
}
