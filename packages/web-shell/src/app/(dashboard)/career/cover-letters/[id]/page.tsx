import Link from "next/link";
import { getCoverLetter } from "@/lib/api";

export default async function CoverLetterDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const letter = await getCoverLetter(id);

  return (
    <div>
      <div className="mb-6">
        <Link href="/career/cover-letters" className="text-sm text-gray-500 hover:text-gray-700">
          &larr; Back to Cover Letters
        </Link>
      </div>

      <div className="rounded-xl bg-white p-8 shadow-sm">
        <h1 className="text-2xl font-bold text-gray-900">{letter.title}</h1>
        <p className="mt-2 text-gray-600">
          {letter.company} - {letter.jobTitle}
        </p>
        <div className="mt-4">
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
        <p className="mt-6 text-xs text-gray-400">
          Created {new Date(letter.createdAt).toLocaleDateString()}
        </p>
      </div>
    </div>
  );
}
