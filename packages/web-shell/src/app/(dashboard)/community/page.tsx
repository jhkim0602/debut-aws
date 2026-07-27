import Link from "next/link";
import { getCommunities } from "@/lib/api";

export default async function CommunitiesPage() {
  const communities = await getCommunities();

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Communities</h1>
      </div>

      {communities.length === 0 ? (
        <div className="rounded-xl bg-white p-12 text-center shadow-sm">
          <p className="text-gray-500">No communities available.</p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {communities.map((community) => (
            <Link
              key={community.id}
              href={`/community/${community.slug}`}
              className="rounded-xl bg-white p-6 shadow-sm transition-shadow hover:shadow-md"
            >
              <h3 className="font-semibold text-gray-900">{community.name}</h3>
              <p className="mt-2 line-clamp-2 text-sm text-gray-500">
                {community.description}
              </p>
              <p className="mt-3 text-xs text-gray-400">
                {community.memberCount} members
              </p>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
