"use client";

import { useState, useCallback } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Members } from "./members";

type ConnectionStatus = "connected" | "disconnected" | "reconnecting";

const COLLABORATOR_COLORS = [
  "bg-green-400",
  "bg-purple-400",
  "bg-orange-400",
  "bg-pink-400",
  "bg-cyan-400",
];

export default function WorkspaceEditorPage() {
  const params = useParams<{ id: string }>();
  const documentId = params.id;

  const [title, setTitle] = useState("Untitled Document");
  const [editingTitle, setEditingTitle] = useState(false);
  const [content, setContent] = useState("");
  const [connectionStatus] = useState<ConnectionStatus>("disconnected");
  const [lastSaved] = useState<Date | null>(null);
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

  const statusColors: Record<ConnectionStatus, string> = {
    connected: "bg-green-400",
    disconnected: "bg-gray-400",
    reconnecting: "bg-yellow-400",
  };

  const statusLabels: Record<ConnectionStatus, string> = {
    connected: "Connected",
    disconnected: "Disconnected",
    reconnecting: "Reconnecting...",
  };

  return (
    <div className="flex h-full flex-col">
      {/* Yjs notice */}
      <div className="mb-4 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-sm text-blue-700">
        Yjs connection will be established here. Collaborative editing is infrastructure-level.
      </div>

      {/* Header */}
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-4">
          <Link
            href="/workspace"
            className="text-sm text-gray-500 hover:text-gray-700"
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
              className="rounded border border-blue-300 px-2 py-1 text-lg font-bold text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          ) : (
            <button
              onClick={() => setEditingTitle(true)}
              className="text-lg font-bold text-gray-900 hover:text-blue-600"
              title="Click to edit title"
            >
              {title}
            </button>
          )}
        </div>

        <div className="flex items-center gap-3">
          {/* Connection status */}
          <div className="flex items-center gap-2">
            <div className={`h-2 w-2 rounded-full ${statusColors[connectionStatus]}`} />
            <span className="text-xs text-gray-500">
              {statusLabels[connectionStatus]}
            </span>
          </div>

          {/* Last saved */}
          {lastSaved && (
            <span className="text-xs text-gray-400">
              Saved {lastSaved.toLocaleTimeString()}
            </span>
          )}

          {/* Collaborator presence */}
          <div className="flex -space-x-1">
            {collaborators.map((c) => (
              <div
                key={c.id}
                className={`h-6 w-6 rounded-full border-2 border-white ${COLLABORATOR_COLORS[c.color]} flex items-center justify-center`}
                title={c.name}
              >
                <span className="text-[10px] font-medium text-white">
                  {c.name[0]}
                </span>
              </div>
            ))}
          </div>

          {/* Members toggle */}
          <button
            onClick={() => setMembersOpen(!membersOpen)}
            className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
          >
            Members
          </button>
        </div>
      </div>

      {/* Toolbar */}
      <div className="mb-2 flex items-center gap-1 rounded-lg border border-gray-200 bg-gray-50 px-2 py-1.5">
        <button
          onClick={() => insertFormatting("**", "**")}
          className="rounded px-2 py-1 text-sm font-bold text-gray-700 hover:bg-gray-200"
          title="Bold"
        >
          B
        </button>
        <button
          onClick={() => insertFormatting("*", "*")}
          className="rounded px-2 py-1 text-sm italic text-gray-700 hover:bg-gray-200"
          title="Italic"
        >
          I
        </button>
        <div className="mx-1 h-5 w-px bg-gray-300" />
        <button
          onClick={() => insertFormatting("# ", "")}
          className="rounded px-2 py-1 text-sm font-semibold text-gray-700 hover:bg-gray-200"
          title="Heading"
        >
          H
        </button>
        <button
          onClick={() => insertFormatting("- ", "")}
          className="rounded px-2 py-1 text-sm text-gray-700 hover:bg-gray-200"
          title="List"
        >
          <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 6.75h12M8.25 12h12m-12 5.25h12M3.75 6.75h.007v.008H3.75V6.75Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0ZM3.75 12h.007v.008H3.75V12Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm-.375 5.25h.007v.008H3.75v-.008Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Z" />
          </svg>
        </button>
        <button
          onClick={() => insertFormatting("[", "](url)")}
          className="rounded px-2 py-1 text-sm text-gray-700 hover:bg-gray-200"
          title="Link"
        >
          <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 0 1 1.242 7.244l-4.5 4.5a4.5 4.5 0 0 1-6.364-6.364l1.757-1.757m13.35-.622 1.757-1.757a4.5 4.5 0 0 0-6.364-6.364l-4.5 4.5a4.5 4.5 0 0 0 1.242 7.244" />
          </svg>
        </button>
      </div>

      {/* Editor area */}
      <textarea
        id="editor-area"
        value={content}
        onChange={(e) => setContent(e.target.value)}
        placeholder="Start typing..."
        className="flex-1 resize-none rounded-xl border border-gray-200 bg-white p-6 font-mono text-sm text-gray-800 focus:border-blue-300 focus:outline-none focus:ring-2 focus:ring-blue-100"
        style={{ minHeight: "400px" }}
      />

      {/* Members sidebar */}
      <Members
        documentId={documentId}
        open={membersOpen}
        onClose={() => setMembersOpen(false)}
      />
    </div>
  );
}
