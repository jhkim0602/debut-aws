"use client";

import { useState } from "react";
import { useApiMutation } from "@/hooks/use-api-mutation";
import { apiClient } from "@/lib/api-client";
import type { Post } from "@/lib/api";

interface NewPostFormProps {
  communityId: string;
  onCreated: (post: Post) => void;
  onCancel: () => void;
}

export function NewPostForm({ communityId, onCreated, onCancel }: NewPostFormProps) {
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");

  const { mutate, loading, error } = useApiMutation(
    (data: { title: string; content: string }) =>
      apiClient<Post>(`/communities/${communityId}/posts`, {
        method: "POST",
        body: JSON.stringify(data),
      })
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || content.trim().length < 10) return;

    try {
      const post = await mutate({ title: title.trim(), content: content.trim() });
      if (post) {
        onCreated(post);
        setTitle("");
        setContent("");
      }
    } catch {
      // error captured in state
    }
  }

  const contentTooShort = content.trim().length > 0 && content.trim().length < 10;

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-xl bg-white p-6 shadow-sm"
    >
      <h3 className="text-lg font-semibold text-gray-900">New Post</h3>

      {error && (
        <div className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="mt-4 space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700">
            Title <span className="text-red-500">*</span>
          </label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            placeholder="Post title"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700">
            Content <span className="text-red-500">*</span>
          </label>
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            required
            rows={5}
            className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            placeholder="Write your post content (min 10 characters)..."
          />
          {contentTooShort && (
            <p className="mt-1 text-xs text-red-500">
              Content must be at least 10 characters.
            </p>
          )}
        </div>
      </div>

      <div className="mt-4 flex justify-end gap-3">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={loading || !title.trim() || content.trim().length < 10}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {loading ? "Posting..." : "Submit Post"}
        </button>
      </div>
    </form>
  );
}
