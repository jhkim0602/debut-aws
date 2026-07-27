import Link from "next/link";
import { getCommunity, getCommunityPosts } from "@/lib/api";

export default async function PostDetailPage({
  params,
}: {
  params: Promise<{ slug: string; postId: string }>;
}) {
  const { slug, postId } = await params;
  const community = await getCommunity(slug);
  const posts = await getCommunityPosts(community.id);
  const post = posts.find((p) => p.id === postId);

  if (!post) {
    return (
      <div className="rounded-xl bg-white p-12 text-center shadow-sm">
        <p className="text-gray-500">Post not found.</p>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6">
        <Link href={`/community/${slug}`} className="text-sm text-gray-500 hover:text-gray-700">
          &larr; Back to {community.name}
        </Link>
      </div>

      <article className="rounded-xl bg-white p-8 shadow-sm">
        <h1 className="text-2xl font-bold text-gray-900">{post.title}</h1>
        <div className="mt-2 flex items-center gap-3 text-sm text-gray-500">
          <span>{post.authorName}</span>
          <span>{new Date(post.createdAt).toLocaleDateString()}</span>
        </div>
        <div className="mt-6 text-gray-700 whitespace-pre-wrap">{post.content}</div>
      </article>

      <div className="mt-6 rounded-xl bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-gray-900">
          Comments ({post.commentCount})
        </h2>
        <p className="mt-3 text-sm text-gray-500">Comments will appear here.</p>
      </div>
    </div>
  );
}
