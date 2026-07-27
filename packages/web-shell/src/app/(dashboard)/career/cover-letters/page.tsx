import Link from "next/link";
import { getCoverLetters } from "@/lib/api";

export default async function CoverLettersPage() {
  const letters = await getCoverLetters();

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Cover Letters</h1>
      </div>

      {letters.length === 0 ? (
        <div className="rounded-xl bg-white p-12 text-center shadow-sm">
          <p className="text-gray-500">No cover letters yet.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {letters.map((letter) => (
            <Link
              key={letter.id}
              href={`/career/cover-letters/${letter.id}`}
              className="block rounded-xl bg-white p-5 shadow-sm transition-shadow hover:shadow-md"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-semibold text-gray-900">{letter.title}</h3>
                  <p className="mt-1 text-sm text-gray-500">
                    {letter.company} - {letter.jobTitle}
                  </p>
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                    letter.status === "completed"
                      ? "bg-green-100 text-green-700"
                      : "bg-yellow-100 text-yellow-700"
                  }`}
                >
                  {letter.status}
                </span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
