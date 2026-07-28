"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/ui/modal";
import { usePlatformApi } from "@/adapters/platform-api.adapter";

interface NewSessionModalProps {
  open: boolean;
  onClose: () => void;
}

type InterviewType = "behavioral" | "technical" | "system-design";
type Difficulty = "easy" | "medium" | "hard";

interface Interview {
  id: string;
  title: string;
  type: InterviewType;
  status: string;
}

export function NewSessionModal({ open, onClose }: NewSessionModalProps) {
  const router = useRouter();
  const api = usePlatformApi();
  const [title, setTitle] = useState("");
  const [type, setType] = useState<InterviewType>("behavioral");
  const [difficulty, setDifficulty] = useState<Difficulty>("medium");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;

    setLoading(true);
    setError(null);

    try {
      const interview = await api.post<Interview>("/interviews", {
        title: title.trim(),
        type,
        difficulty,
      });
      onClose();
      setTitle("");
      setType("behavioral");
      setDifficulty("medium");
      router.push(`/interview/${interview.id}`);
    } catch (err: unknown) {
      const apiErr = err as { message?: string };
      setError(apiErr.message ?? "Failed to create session.");
    } finally {
      setLoading(false);
    }
  }

  const types: { value: InterviewType; label: string; description: string }[] = [
    { value: "behavioral", label: "Behavioral", description: "STAR method, leadership, conflict resolution" },
    { value: "technical", label: "Technical", description: "Coding, algorithms, data structures" },
    { value: "system-design", label: "System Design", description: "Architecture, scalability, trade-offs" },
  ];

  const difficulties: { value: Difficulty; label: string }[] = [
    { value: "easy", label: "Easy" },
    { value: "medium", label: "Medium" },
    { value: "hard", label: "Hard" },
  ];

  return (
    <Modal open={open} onClose={onClose} title="New Practice Session">
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        {error && (
          <div className="rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">
            {error}
          </div>
        )}
        <div>
          <label htmlFor="session-title" className="block text-sm font-medium text-gray-700">
            Topic / Title <span className="text-red-500" aria-label="required">*</span>
          </label>
          <input
            id="session-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g., React Performance Optimization"
            required
            aria-required="true"
            className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        </div>

        <fieldset>
          <legend className="block text-sm font-medium text-gray-700">Type</legend>
          <div className="mt-2 space-y-2">
            {types.map((t) => (
              <label
                key={t.value}
                className={`flex cursor-pointer items-center rounded-lg border p-3 transition-colors ${
                  type === t.value
                    ? "border-blue-500 bg-blue-50"
                    : "border-gray-200 hover:border-gray-300"
                }`}
              >
                <input
                  type="radio"
                  name="type"
                  value={t.value}
                  checked={type === t.value}
                  onChange={() => setType(t.value)}
                  className="sr-only"
                />
                <div>
                  <p className="text-sm font-medium text-gray-900">{t.label}</p>
                  <p className="text-xs text-gray-500">{t.description}</p>
                </div>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="block text-sm font-medium text-gray-700">Difficulty</legend>
          <div className="mt-2 flex gap-2">
            {difficulties.map((d) => (
              <button
                key={d.value}
                type="button"
                onClick={() => setDifficulty(d.value)}
                className={`flex-1 rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                  difficulty === d.value
                    ? "border-blue-500 bg-blue-50 text-blue-700"
                    : "border-gray-200 text-gray-700 hover:border-gray-300"
                }`}
                aria-pressed={difficulty === d.value}
              >
                {d.label}
              </button>
            ))}
          </div>
        </fieldset>

        <div className="flex justify-end gap-3 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!title.trim() || loading}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
            aria-disabled={loading}
          >
            {loading ? "Creating..." : "Create"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
