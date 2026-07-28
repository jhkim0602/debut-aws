"use client";

import { useState, useEffect, use } from "react";
import Link from "next/link";
import { usePlatformApi } from "@/adapters/platform-api.adapter";
import type { Community, Post } from "@/lib/api";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { NewPostForm } from "./new-post";

export default function CommunityDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = use(params);
  const api = usePlatformApi();
  const [community, setCommunity] = useState<Community | null>(null);
  const [posts, setPosts] = useState<Post[]>([]);
  const [loading, setLoading] = useState(true);
  const [showNewPost, setShowNewPost] = useState(false);

  useEffect(() => {
    async function load() {
      try {
        const comm = await api.get<Community>(`/communities/${slug}`);
        setCommunity(comm);
        const communityPosts = await api.get<Post[]>(
          `/communities/${comm.id}/posts`
        );
        setPosts(communityPosts);
      } catch {
        // handled by empty state
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [slug]); // eslint-disable-line react-hooks/exhaustive-deps

  function handlePostCreated(post: Post) {
    setPosts((prev) => [post, ...prev]);
    setShowNewPost(false);
  }

  if (loading) {
    return (
      <div>
        <Skeleton className="mb-6 h-4 w-32" />
        <div className="rounded-xl bg-white p-6 shadow-sm">
          <Skeleton className="h-7 w-1/2" />
          <Skeleton className="mt-3 h-4 w-3/4" />
          <Skeleton className="mt-2 h-3 w-24" />
        </div>
        <div className="mt-6 space-y-3">
          <Skeleton className="h-5 w-20" />
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="rounded-xl bg-white p-5 shadow-sm">
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="mt-2 h-4 w-full" />
              <Skeleton className="mt-3 h-3 w-1/3" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (!community) {
    return (
      <EmptyState
        title="Community not found"
        description="This community does not exist or has been removed."
        action={
          <Link
            href="/community"
            className="text-sm font-medium text-blue-600 hover:text-blue-700"
          >
            Back to Communities
          </Link>
        }
      />
    );
  }

  return (
    <div>
      <div className="mb-6">
        <Link
          href="/community"
          className="text-sm text-gray-500 hover:text-gray-700"
        >
          &larr; Back to Communities
        </Link>
      </div>

      <div className="mb-6 rounded-xl bg-white p-6 shadow-sm">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">
              {community.name}
            </h1>
            <p className="mt-2 text-gray-600">{community.description}</p>
          </div>
          <span className="shrink-0 rounded-full bg-blue-50 px-3 py-1 text-sm font-medium text-blue-600">
            {community.memberCount} members
          </span>
        </div>
      </div>

      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-semibold text-gray-900">Posts</h2>
        {!showNewPost && (
          <button
            onClick={() => setShowNewPost(true)}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            New Post
          </button>
        )}
      </div>

      {showNewPost && (
        <div className="mb-4">
          <NewPostForm
            communityId={community.id}
            onCreated={handlePostCreated}
            onCancel={() => setShowNewPost(false)}
          />
        </div>
      )}

      {posts.length === 0 ? (
        <EmptyState
          title="No posts yet"
          description="Be the first to share something with this community."
        />
      ) : (
        <div className="space-y-3">
          {posts.map((post) => (
            <Link
              key={post.id}
              href={`/community/${slug}/posts/${post.id}`}
              className="block rounded-xl bg-white p-5 shadow-sm transition-shadow hover:shadow-md"
            >
              <h3 className="font-semibold text-gray-900">{post.title}</h3>
              <p className="mt-1 line-clamp-2 text-sm text-gray-600">
                {post.content}
              </p>
              <div className="mt-3 flex items-center gap-3 text-xs text-gray-400">
                <span>{post.authorName}</span>
                <span>
                  {new Date(post.createdAt).toLocaleDateString()}
                </span>
                <span>{post.commentCount} comments</span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
