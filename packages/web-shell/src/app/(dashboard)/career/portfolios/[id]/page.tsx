import Link from "next/link";
import { getPortfolio } from "@/lib/api";
import { PortfolioActions } from "./actions";

export default async function PortfolioDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const portfolio = await getPortfolio(id);

  return (
    <div>
      <div className="mb-6">
        <Link href="/career/portfolios" className="text-sm text-gray-500 hover:text-gray-700">
          &larr; Back to Portfolios
        </Link>
      </div>

      <div className="rounded-xl bg-white p-8 shadow-sm">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">{portfolio.title}</h1>
            <p className="mt-1 text-sm text-gray-500">Slug: /{portfolio.slug}</p>
            <span
              className={`mt-2 inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                portfolio.published
                  ? "bg-green-100 text-green-700"
                  : "bg-gray-100 text-gray-600"
              }`}
            >
              {portfolio.published ? "Published" : "Draft"}
            </span>
          </div>
          <PortfolioActions id={portfolio.id} published={portfolio.published} slug={portfolio.slug} />
        </div>
        {portfolio.published && (
          <div className="mt-6 border-t border-gray-100 pt-4">
            <a
              href={`/p/${portfolio.slug}`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm text-blue-600 hover:underline"
            >
              View public page &rarr;
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
