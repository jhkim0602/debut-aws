"use client";

import { useState } from "react";

interface Comment {
  id: string;
  author: string;
  content: string;
  createdAt: string;
  replies?: Comment[];
}

interface CommentsProps {
  postId: string;
  comments: Comment[];
}

function CommentItem({
  comment,
  onReply,
  depth = 0,
}: {
  comment: Comment;
  onReply: (parentId: string, content: string) => void;
  depth?: number;
}) {
  const [showReplyForm, setShowReplyForm] = useState(false);
  const [replyContent, setReplyContent] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function handleReply(e: React.FormEvent) {
    e.preventDefault();
    if (!replyContent.trim()) return;
    setSubmitting(true);
    onReply(comment.id, replyContent.trim());
    setReplyContent("");
    setShowReplyForm(false);
    setSubmitting(false);
  }

  return (
    <div className={depth > 0 ? "ml-8 border-l-2 border-gray-100 pl-4" : ""}>
      <div className="py-3">
        <div className="flex items-center gap-2 text-sm">
          <span className="font-medium text-gray-900">{comment.author}</span>
          <span className="text-gray-400">
            {new Date(comment.createdAt).toLocaleDateString()}
          </span>
        </div>
        <p className="mt-1 text-sm text-gray-700">{comment.content}</p>
        {depth === 0 && (
          <button
            onClick={() => setShowReplyForm(!showReplyForm)}
            className="mt-1 text-xs font-medium text-blue-600 hover:text-blue-700"
          >
            Reply
          </button>
        )}
      </div>

      {showReplyForm && (
        <form onSubmit={handleReply} className="mb-3 ml-4">
          <textarea
            value={replyContent}
            onChange={(e) => setReplyContent(e.target.value)}
            rows={2}
            className="block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            placeholder="Write a reply..."
          />
          <div className="mt-2 flex gap-2">
            <button
              type="submit"
              disabled={submitting || !replyContent.trim()}
              className="rounded-md bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {submitting ? "Posting..." : "Reply"}
            </button>
            <button
              type="button"
              onClick={() => setShowReplyForm(false)}
              className="rounded-md border border-gray-300 px-3 py-1 text-xs font-medium text-gray-600 hover:bg-gray-50"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {comment.replies?.map((reply) => (
        <CommentItem
          key={reply.id}
          comment={reply}
          onReply={onReply}
          depth={depth + 1}
        />
      ))}
    </div>
  );
}

export function Comments({ postId, comments: initialComments }: CommentsProps) {
  const [comments, setComments] = useState<Comment[]>(initialComments);
  const [newComment, setNewComment] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function handleAddComment(e: React.FormEvent) {
    e.preventDefault();
    if (!newComment.trim()) return;
    setSubmitting(true);

    // Optimistic add
    const optimistic: Comment = {
      id: `temp-${Date.now()}`,
      author: "You",
      content: newComment.trim(),
      createdAt: new Date().toISOString(),
      replies: [],
    };
    setComments((prev) => [...prev, optimistic]);
    setNewComment("");
    setSubmitting(false);

    // In a real app, we'd call the API here:
    // await apiClient(`/communities/.../posts/${postId}/comments`, { method: "POST", body: ... })
    void postId;
  }

  function handleReply(parentId: string, content: string) {
    const reply: Comment = {
      id: `temp-reply-${Date.now()}`,
      author: "You",
      content,
      createdAt: new Date().toISOString(),
    };
    setComments((prev) =>
      prev.map((c) =>
        c.id === parentId
          ? { ...c, replies: [...(c.replies || []), reply] }
          : c
      )
    );
  }

  return (
    <div>
      <div className="divide-y divide-gray-100">
        {comments.length === 0 ? (
          <p className="py-4 text-sm text-gray-500">
            No comments yet. Be the first to comment.
          </p>
        ) : (
          comments.map((comment) => (
            <CommentItem
              key={comment.id}
              comment={comment}
              onReply={handleReply}
            />
          ))
        )}
      </div>

      <form onSubmit={handleAddComment} className="mt-4 border-t border-gray-100 pt-4">
        <textarea
          value={newComment}
          onChange={(e) => setNewComment(e.target.value)}
          rows={3}
          className="block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          placeholder="Write a comment..."
        />
        <div className="mt-2 flex justify-end">
          <button
            type="submit"
            disabled={submitting || !newComment.trim()}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {submitting ? "Posting..." : "Comment"}
          </button>
        </div>
      </form>
    </div>
  );
}
