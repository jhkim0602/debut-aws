"use client";

import { useState, useEffect, use } from "react";
import Link from "next/link";
import { usePlatformApi } from "@/adapters/platform-api.adapter";
import type { Community, Post } from "@/lib/api";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Comments } from "./comments";

export default function PostDetailPage({
  params,
}: {
  params: Promise<{ slug: string; postId: string }>;
}) {
  const { slug, postId } = use(params);
  const api = usePlatformApi();
  const [community, setCommunity] = useState<Community | null>(null);
  const [post, setPost] = useState<Post | null>(null);
  const [loading, setLoading] = useState(true);
  const [liked, setLiked] = useState(false);
  const [likeCount, setLikeCount] = useState(0);

  useEffect(() => {
    async function load() {
      try {
        const comm = await api.get<Community>(`/communities/${slug}`);
        setCommunity(comm);
        const posts = await api.get<Post[]>(
          `/communities/${comm.id}/posts`
        );
        const found = posts.find((p: Post) => p.id === postId);
        setPost(found || null);
      } catch {
        // handled by empty state
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [slug, postId]); // eslint-disable-line react-hooks/exhaustive-deps

  function toggleLike() {
    setLiked((prev) => !prev);
    setLikeCount((prev) => (liked ? prev - 1 : prev + 1));
  }

  if (loading) {
    return (
      <div>
        <Skeleton className="mb-6 h-4 w-32" />
        <div className="rounded-xl bg-white p-8 shadow-sm">
          <Skeleton className="h-7 w-2/3" />
          <Skeleton className="mt-3 h-4 w-1/3" />
          <Skeleton className="mt-6 h-4 w-full" />
          <Skeleton className="mt-2 h-4 w-full" />
          <Skeleton className="mt-2 h-4 w-3/4" />
        </div>
      </div>
    );
  }

  if (!post || !community) {
    return (
      <EmptyState
        title="Post not found"
        description="This post does not exist or has been removed."
        action={
          <Link
            href={`/community/${slug}`}
            className="text-sm font-medium text-blue-600 hover:text-blue-700"
          >
            Back to Community
          </Link>
        }
      />
    );
  }

  return (
    <div>
      <div className="mb-6">
        <Link
          href={`/community/${slug}`}
          className="text-sm text-gray-500 hover:text-gray-700"
        >
          &larr; Back to {community.name}
        </Link>
      </div>

      <article className="rounded-xl bg-white p-8 shadow-sm">
        <h1 className="text-2xl font-bold text-gray-900">{post.title}</h1>
        <div className="mt-2 flex items-center gap-3 text-sm text-gray-500">
          <span>{post.authorName}</span>
          <span>{new Date(post.createdAt).toLocaleDateString()}</span>
        </div>
        <div className="mt-6 whitespace-pre-wrap text-gray-700">
          {post.content}
        </div>

        <div className="mt-6 flex items-center gap-4 border-t border-gray-100 pt-4">
          <button
            onClick={toggleLike}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
              liked
                ? "bg-red-50 text-red-600"
                : "text-gray-500 hover:bg-gray-100"
            }`}
          >
            <svg
              className="h-4 w-4"
              fill={liked ? "currentColor" : "none"}
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M6.633 10.25c.806 0 1.533-.446 2.031-1.08a9.041 9.041 0 0 1 2.861-2.4c.723-.384 1.35-.956 1.653-1.715a4.498 4.498 0 0 0 .322-1.672V2.75a.75.75 0 0 1 .75-.75 2.25 2.25 0 0 1 2.25 2.25c0 1.152-.26 2.243-.723 3.218-.266.558.107 1.282.725 1.282m0 0h3.126c1.026 0 1.945.694 2.054 1.715.045.422.068.85.068 1.285a11.95 11.95 0 0 1-2.649 7.521c-.388.482-.987.729-1.605.729H13.48c-.483 0-.964-.078-1.423-.23l-3.114-1.04a4.501 4.501 0 0 0-1.423-.23H5.904m7.594-9.75H12M5.904 18.5c.083.205.173.405.27.602.197.4-.078.898-.523.898h-.908c-.889 0-1.713-.518-1.972-1.368a12 12 0 0 1-.521-3.507c0-1.553.295-3.036.831-4.398C3.387 9.953 4.167 9.5 5 9.5h1.053c.472 0 .745.556.5.96a8.958 8.958 0 0 0-1.302 4.665c0 1.194.232 2.333.654 3.375Z"
              />
            </svg>
            {likeCount > 0 ? likeCount : "Like"}
          </button>
          <span className="text-sm text-gray-400">
            {post.commentCount} comments
          </span>
        </div>
      </article>

      <div className="mt-6 rounded-xl bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-gray-900">Comments</h2>
        <Comments postId={postId} comments={[]} />
      </div>
    </div>
  );
}
