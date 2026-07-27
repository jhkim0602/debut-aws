import { getContentItems, getContentSources } from "@/lib/api";

export default async function ContentPage() {
  const [items, sources] = await Promise.all([
    getContentItems().catch(() => []),
    getContentSources().catch(() => []),
  ]);

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Content Feed</h1>
      </div>

      {sources.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-2">
          {sources.map((source) => (
            <span
              key={source.id}
              className="rounded-full bg-gray-100 px-3 py-1 text-xs font-medium text-gray-600"
            >
              {source.name}
            </span>
          ))}
        </div>
      )}

      {items.length === 0 ? (
        <div className="rounded-xl bg-white p-12 text-center shadow-sm">
          <p className="text-gray-500">No content available.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <a
              key={item.id}
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              className="block rounded-xl bg-white p-5 shadow-sm transition-shadow hover:shadow-md"
            >
              <h3 className="font-semibold text-gray-900 hover:text-blue-600">
                {item.title}
              </h3>
              <div className="mt-2 flex items-center gap-2 text-xs text-gray-500">
                <span>{item.source}</span>
                <span>{new Date(item.publishedAt).toLocaleDateString()}</span>
              </div>
              {item.summary && (
                <p className="mt-2 line-clamp-2 text-sm text-gray-600">{item.summary}</p>
              )}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
