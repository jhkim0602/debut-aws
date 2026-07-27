"use client";

import Link from "next/link";
import { useParams } from "next/navigation";

export default function WorkspaceEditorPage() {
  const params = useParams<{ id: string }>();

  return (
    <div>
      <div className="mb-6">
        <Link href="/workspace" className="text-sm text-gray-500 hover:text-gray-700">
          &larr; Back to Workspace
        </Link>
      </div>

      <div className="rounded-xl border-2 border-dashed border-gray-300 bg-white p-12 text-center">
        <h1 className="text-xl font-bold text-gray-900">Document Editor</h1>
        <p className="mt-2 text-gray-500">
          Collaborative editing will be connected here via Yjs.
        </p>
        <p className="mt-1 text-xs text-gray-400">Document ID: {params.id}</p>
      </div>
    </div>
  );
}
