import Link from "next/link";
import { getCoverLetters } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { CoverLetterCreateButton } from "./create-button";

export default async function CoverLettersPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const { status: filterStatus } = await searchParams;
  const letters = await getCoverLetters();

  const filteredLetters = filterStatus && filterStatus !== "all"
    ? letters.filter((l) => l.status === filterStatus)
    : letters;

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Cover Letters</h1>
        <CoverLetterCreateButton />
      </div>

      <div className="mb-4 flex gap-2">
        {(["all", "draft", "completed"] as const).map((s) => (
          <Link
            key={s}
            href={s === "all" ? "/career/cover-letters" : `/career/cover-letters?status=${s}`}
            className={`rounded-full px-3 py-1 text-sm font-medium ${
              (filterStatus || "all") === s
                ? "bg-blue-100 text-blue-700"
                : "bg-gray-100 text-gray-600 hover:bg-gray-200"
            }`}
          >
            {s.charAt(0).toUpperCase() + s.slice(1)}
          </Link>
        ))}
      </div>

      {filteredLetters.length === 0 ? (
        <EmptyState
          title="No cover letters"
          description={
            filterStatus && filterStatus !== "all"
              ? `No ${filterStatus} cover letters found.`
              : "Create your first cover letter to get started."
          }
        />
      ) : (
        <div className="space-y-3">
          {filteredLetters.map((letter) => (
            <Link
              key={letter.id}
              href={`/career/cover-letters/${letter.id}`}
              className="block rounded-xl bg-white p-5 shadow-sm transition-shadow hover:shadow-md"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-semibold text-gray-900">{letter.title}</h3>
                  <p className="mt-1 text-sm text-gray-500">
                    {letter.company} &middot; {letter.jobTitle}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <Badge variant={letter.status === "completed" ? "success" : "warning"}>
                    {letter.status}
                  </Badge>
                  <span className="text-xs text-gray-400">
                    {new Date(letter.createdAt).toLocaleDateString()}
                  </span>
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
