import Link from "next/link";
import { getCommunity, getCommunityPosts } from "@/lib/api";

export default async function CommunityDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const community = await getCommunity(slug);
  const posts = await getCommunityPosts(community.id);

  return (
    <div>
      <div className="mb-6">
        <Link href="/community" className="text-sm text-gray-500 hover:text-gray-700">
          &larr; Back to Communities
        </Link>
      </div>

      <div className="mb-6 rounded-xl bg-white p-6 shadow-sm">
        <h1 className="text-2xl font-bold text-gray-900">{community.name}</h1>
        <p className="mt-2 text-gray-600">{community.description}</p>
        <p className="mt-2 text-sm text-gray-400">{community.memberCount} members</p>
      </div>

      <div className="space-y-3">
        <h2 className="text-lg font-semibold text-gray-900">Posts</h2>
        {posts.length === 0 ? (
          <div className="rounded-xl bg-white p-8 text-center shadow-sm">
            <p className="text-gray-500">No posts yet.</p>
          </div>
        ) : (
          posts.map((post) => (
            <Link
              key={post.id}
              href={`/community/${slug}/posts/${post.id}`}
              className="block rounded-xl bg-white p-5 shadow-sm transition-shadow hover:shadow-md"
            >
              <h3 className="font-semibold text-gray-900">{post.title}</h3>
              <p className="mt-1 line-clamp-2 text-sm text-gray-600">{post.content}</p>
              <div className="mt-3 flex items-center gap-3 text-xs text-gray-400">
                <span>{post.authorName}</span>
                <span>{new Date(post.createdAt).toLocaleDateString()}</span>
                <span>{post.commentCount} comments</span>
              </div>
            </Link>
          ))
        )}
      </div>
    </div>
  );
}
