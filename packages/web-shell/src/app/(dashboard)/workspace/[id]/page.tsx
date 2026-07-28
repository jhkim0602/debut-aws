"use client";

import { useState, useCallback } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useRealtime } from "@/adapters/realtime.adapter";
import { ConnectionStatus } from "@/components/patterns/connection-status";
import { Members } from "./members";

const COLLABORATOR_COLORS = [
  "bg-green-400",
  "bg-purple-400",
  "bg-orange-400",
  "bg-pink-400",
  "bg-cyan-400",
];

/**
 * Workspace Editor page — W9 archetype (realtime, presence, confirmed vs pending)
 * States: N/R per mockups.md (Normal + Reconnecting for realtime)
 * Accessibility: toolbar aria-labels, editor label, status announcements
 */
export default function WorkspaceEditorPage() {
  const params = useParams<{ id: string }>();
  const documentId = params.id;
  const realtime = useRealtime();

  const [title, setTitle] = useState("Untitled Document");
  const [editingTitle, setEditingTitle] = useState(false);
  const [content, setContent] = useState("");
  const [membersOpen, setMembersOpen] = useState(false);

  // Simulated collaborators present
  const [collaborators] = useState([
    { id: "1", name: "Alice", color: 0 },
    { id: "2", name: "Bob", color: 1 },
  ]);

  const handleTitleSubmit = useCallback(() => {
    setEditingTitle(false);
    if (!title.trim()) setTitle("Untitled Document");
  }, [title]);

  function insertFormatting(prefix: string, suffix: string) {
    const textarea = document.querySelector<HTMLTextAreaElement>("#editor-area");
    if (!textarea) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const text = content;
    const before = text.substring(0, start);
    const selected = text.substring(start, end);
    const after = text.substring(end);
    setContent(`${before}${prefix}${selected}${suffix}${after}`);
  }

  return (
    <div className="flex h-full flex-col">
      {/* Yjs notice */}
      <div className="mb-4 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-sm text-blue-700" role="note">
        Yjs connection will be established here. Collaborative editing is infrastructure-level.
      </div>

      {/* Header */}
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-4">
          <Link
            href="/workspace"
            className="text-sm text-gray-500 hover:text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 rounded"
            aria-label="Back to workspace"
          >
            &larr; Back
          </Link>

          {editingTitle ? (
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={handleTitleSubmit}
              onKeyDown={(e) => e.key === "Enter" && handleTitleSubmit()}
              autoFocus
              aria-label="Document title"
              className="rounded border border-blue-300 px-2 py-1 text-lg font-bold text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          ) : (
            <button
              onClick={() => setEditingTitle(true)}
              className="text-lg font-bold text-gray-900 hover:text-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 rounded"
              aria-label={`Edit document title: ${title}`}
            >
              {title}
            </button>
          )}
        </div>

        <div className="flex items-center gap-3">
          {/* Connection status — spec ConnectionStatus component */}
          <ConnectionStatus
            status={realtime.status}
            lastConfirmedAt={realtime.lastConfirmedAt}
            pendingCount={realtime.pendingCount}
            onRetry={realtime.retry}
          />

          {/* Collaborator presence */}
          <div className="flex -space-x-1" aria-label={`${collaborators.length} collaborators online`}>
            {collaborators.map((c) => (
              <div
                key={c.id}
                className={`h-6 w-6 rounded-full border-2 border-white ${COLLABORATOR_COLORS[c.color]} flex items-center justify-center`}
                title={c.name}
                aria-label={c.name}
              >
                <span className="text-[10px] font-medium text-white" aria-hidden="true">
                  {c.name[0]}
                </span>
              </div>
            ))}
          </div>

          {/* Members toggle */}
          <button
            onClick={() => setMembersOpen(!membersOpen)}
            className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-gray-500 focus:ring-offset-2"
            aria-expanded={membersOpen}
            aria-controls="members-panel"
          >
            Members
          </button>
        </div>
      </div>

      {/* Toolbar */}
      <div className="mb-2 flex items-center gap-1 rounded-lg border border-gray-200 bg-gray-50 px-2 py-1.5" role="toolbar" aria-label="Formatting toolbar">
        <button
          onClick={() => insertFormatting("**", "**")}
          className="rounded px-2 py-1 text-sm font-bold text-gray-700 hover:bg-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500"
          aria-label="Bold"
        >
          B
        </button>
        <button
          onClick={() => insertFormatting("*", "*")}
          className="rounded px-2 py-1 text-sm italic text-gray-700 hover:bg-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500"
          aria-label="Italic"
        >
          I
        </button>
        <div className="mx-1 h-5 w-px bg-gray-300" aria-hidden="true" />
        <button
          onClick={() => insertFormatting("# ", "")}
          className="rounded px-2 py-1 text-sm font-semibold text-gray-700 hover:bg-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500"
          aria-label="Heading"
        >
          H
        </button>
        <button
          onClick={() => insertFormatting("- ", "")}
          className="rounded px-2 py-1 text-sm text-gray-700 hover:bg-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500"
          aria-label="Bullet list"
        >
          <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 6.75h12M8.25 12h12m-12 5.25h12M3.75 6.75h.007v.008H3.75V6.75Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0ZM3.75 12h.007v.008H3.75V12Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm-.375 5.25h.007v.008H3.75v-.008Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Z" />
          </svg>
        </button>
        <button
          onClick={() => insertFormatting("[", "](url)")}
          className="rounded px-2 py-1 text-sm text-gray-700 hover:bg-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500"
          aria-label="Insert link"
        >
          <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 0 1 1.242 7.244l-4.5 4.5a4.5 4.5 0 0 1-6.364-6.364l1.757-1.757m13.35-.622 1.757-1.757a4.5 4.5 0 0 0-6.364-6.364l-4.5 4.5a4.5 4.5 0 0 0 1.242 7.244" />
          </svg>
        </button>
      </div>

      {/* Editor area */}
      <label htmlFor="editor-area" className="sr-only">Document content</label>
      <textarea
        id="editor-area"
        value={content}
        onChange={(e) => setContent(e.target.value)}
        placeholder="Start typing..."
        className="flex-1 resize-none rounded-xl border border-gray-200 bg-white p-6 font-mono text-sm text-gray-800 focus:border-blue-300 focus:outline-none focus:ring-2 focus:ring-blue-100"
        style={{ minHeight: "400px" }}
        aria-describedby="editor-connection-info"
      />
      <span id="editor-connection-info" className="sr-only">
        Connection status: {realtime.status}. {realtime.pendingCount} changes pending.
      </span>

      {/* Members sidebar */}
      <Members
        documentId={documentId}
        open={membersOpen}
        onClose={() => setMembersOpen(false)}
      />
    </div>
  );
}
