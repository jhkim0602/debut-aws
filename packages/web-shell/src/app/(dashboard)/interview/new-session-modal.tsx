"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/ui/modal";
import { apiClient } from "@/lib/api-client";
import { useApiMutation } from "@/hooks/use-api-mutation";

interface NewSessionModalProps {
  open: boolean;
  onClose: () => void;
}

type InterviewType = "behavioral" | "technical" | "system-design";
type Difficulty = "easy" | "medium" | "hard";

interface CreateInterviewPayload {
  title: string;
  type: InterviewType;
  difficulty: Difficulty;
}

interface Interview {
  id: string;
  title: string;
  type: InterviewType;
  status: string;
}

export function NewSessionModal({ open, onClose }: NewSessionModalProps) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [type, setType] = useState<InterviewType>("behavioral");
  const [difficulty, setDifficulty] = useState<Difficulty>("medium");

  const { mutate, loading } = useApiMutation<Interview, CreateInterviewPayload>(
    (data) =>
      apiClient<Interview>("/interviews", {
        method: "POST",
        body: JSON.stringify(data),
      })
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      const interview = await mutate({
        title: title.trim(),
        type,
        difficulty,
      });
      onClose();
      setTitle("");
      setType("behavioral");
      setDifficulty("medium");
      router.push(`/interview/${interview.id}`);
      router.refresh();
    } catch {
      // Error handled by mutation state
    }
  }

  const types: { value: InterviewType; label: string; description: string }[] = [
    {
      value: "behavioral",
      label: "Behavioral",
      description: "STAR method, leadership, conflict resolution",
    },
    {
      value: "technical",
      label: "Technical",
      description: "Coding, algorithms, data structures",
    },
    {
      value: "system-design",
      label: "System Design",
      description: "Architecture, scalability, trade-offs",
    },
  ];

  const difficulties: { value: Difficulty; label: string }[] = [
    { value: "easy", label: "Easy" },
    { value: "medium", label: "Medium" },
    { value: "hard", label: "Hard" },
  ];

  return (
    <Modal open={open} onClose={onClose} title="New Practice Session">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label
            htmlFor="session-title"
            className="block text-sm font-medium text-gray-700"
          >
            Topic / Title
          </label>
          <input
            id="session-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g., React Performance Optimization"
            required
            className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700">
            Type
          </label>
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
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700">
            Difficulty
          </label>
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
              >
                {d.label}
              </button>
            ))}
          </div>
        </div>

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
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {loading ? "Creating..." : "Create"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
