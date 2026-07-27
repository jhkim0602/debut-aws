"use client";

import { useRouter } from "next/navigation";

export function ResumeActions({ id, status }: { id: string; status: string }) {
  const router = useRouter();

  async function handleActivate() {
    await fetch(`/api/resumes/${id}/activate`, { method: "PATCH" });
    router.refresh();
  }

  async function handleDelete() {
    if (!confirm("Delete this resume?")) return;
    await fetch(`/api/resumes/${id}`, { method: "DELETE" });
    router.push("/career/resumes");
  }

  return (
    <div className="flex gap-2">
      {status !== "active" && (
        <button
          onClick={handleActivate}
          className="rounded-lg bg-green-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-green-700"
        >
          Activate
        </button>
      )}
      <button
        onClick={handleDelete}
        className="rounded-lg bg-red-50 px-3 py-1.5 text-sm font-medium text-red-600 hover:bg-red-100"
      >
        Delete
      </button>
    </div>
  );
}
