import { notFound } from "next/navigation";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001";

interface PublicPortfolio {
  id: string;
  title: string;
  slug: string;
  ownerName: string;
  sections: { title: string; content: string }[];
}

async function getPublicPortfolio(slug: string): Promise<PublicPortfolio | null> {
  try {
    const res = await fetch(`${API_URL}/portfolios/public/${slug}`, {
      next: { revalidate: 60 },
    });
    if (!res.ok) return null;
    return res.json();
  } catch {
    return null;
  }
}

export default async function PublicPortfolioPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const portfolio = await getPublicPortfolio(slug);

  if (!portfolio) {
    notFound();
  }

  return (
    <main className="mx-auto max-w-3xl px-4 py-12">
      <header className="mb-12 text-center">
        <h1 className="text-3xl font-bold text-gray-900">{portfolio.title}</h1>
        <p className="mt-2 text-gray-600">by {portfolio.ownerName}</p>
      </header>

      {portfolio.sections && portfolio.sections.length > 0 ? (
        <div className="space-y-8">
          {portfolio.sections.map((section, i) => (
            <section key={i} className="rounded-xl bg-white p-8 shadow-sm">
              <h2 className="text-xl font-semibold text-gray-900">{section.title}</h2>
              <div className="mt-4 text-gray-700 whitespace-pre-wrap">
                {section.content}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <div className="rounded-xl bg-white p-12 text-center shadow-sm">
          <p className="text-gray-500">This portfolio is empty.</p>
        </div>
      )}
    </main>
  );
}
