import Link from "next/link";
import { getPortfolios } from "@/lib/api";
import { EmptyState } from "@/components/ui/empty-state";
import { PortfolioFilter } from "./portfolio-filter";

export default async function PortfoliosPage() {
  const portfolios = await getPortfolios();

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Portfolios</h1>
        <Link
          href="/career/portfolios/new"
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
        >
          New Portfolio
        </Link>
      </div>

      {portfolios.length === 0 ? (
        <EmptyState
          title="No portfolios yet"
          description="Create your first showcase to display your work."
          action={
            <Link
              href="/career/portfolios/new"
              className="inline-flex rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              Create Portfolio
            </Link>
          }
        />
      ) : (
        <PortfolioFilter portfolios={portfolios} />
      )}
    </div>
  );
}
