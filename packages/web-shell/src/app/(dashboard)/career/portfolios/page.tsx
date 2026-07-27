import Link from "next/link";
import { getPortfolios } from "@/lib/api";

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
        <div className="rounded-xl bg-white p-12 text-center shadow-sm">
          <p className="text-gray-500">No portfolios yet. Create your first showcase.</p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {portfolios.map((portfolio) => (
            <Link
              key={portfolio.id}
              href={`/career/portfolios/${portfolio.id}`}
              className="rounded-xl bg-white p-6 shadow-sm transition-shadow hover:shadow-md"
            >
              <h3 className="font-semibold text-gray-900">{portfolio.title}</h3>
              <p className="mt-1 text-sm text-gray-500">/{portfolio.slug}</p>
              <div className="mt-3">
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                    portfolio.published
                      ? "bg-green-100 text-green-700"
                      : "bg-gray-100 text-gray-600"
                  }`}
                >
                  {portfolio.published ? "Published" : "Draft"}
                </span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
