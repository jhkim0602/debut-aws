import Link from "next/link";
import { apiFetch } from "@/lib/api";

interface WorkspaceDoc {
  id: string;
  title: string;
  updatedAt: string;
}

export default async function WorkspacePage() {
  let docs: WorkspaceDoc[] = [];
  try {
    docs = await apiFetch<WorkspaceDoc[]>("/workspaces");
  } catch {
    // Workspace endpoint may not be available yet
  }

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Workspace</h1>
      </div>

      {docs.length === 0 ? (
        <div className="rounded-xl bg-white p-12 text-center shadow-sm">
          <p className="text-gray-500">No documents yet.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {docs.map((doc) => (
            <Link
              key={doc.id}
              href={`/workspace/${doc.id}`}
              className="block rounded-xl bg-white p-5 shadow-sm transition-shadow hover:shadow-md"
            >
              <h3 className="font-semibold text-gray-900">{doc.title}</h3>
              <p className="mt-1 text-xs text-gray-400">
                Updated {new Date(doc.updatedAt).toLocaleDateString()}
              </p>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
