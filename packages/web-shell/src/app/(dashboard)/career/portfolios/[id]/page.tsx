import Link from "next/link";
import { getPortfolio } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { PortfolioActions } from "./actions";
import { PortfolioTabs } from "./portfolio-tabs";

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
        <Link
          href="/career/portfolios"
          className="text-sm text-gray-500 hover:text-gray-700"
        >
          &larr; Back to Portfolios
        </Link>
      </div>

      <div className="rounded-xl bg-white shadow-sm">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-gray-100 p-6">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">
              {portfolio.title}
            </h1>
            <p className="mt-1 text-sm text-gray-500">/{portfolio.slug}</p>
            <div className="mt-2">
              <Badge variant={portfolio.published ? "success" : "default"}>
                {portfolio.published ? "Published" : "Draft"}
              </Badge>
            </div>
          </div>
          <PortfolioActions
            id={portfolio.id}
            published={portfolio.published}
            slug={portfolio.slug}
          />
        </div>

        {/* Tabs Content */}
        <div className="p-6">
          <PortfolioTabs portfolio={portfolio} />
        </div>
      </div>
    </div>
  );
}
