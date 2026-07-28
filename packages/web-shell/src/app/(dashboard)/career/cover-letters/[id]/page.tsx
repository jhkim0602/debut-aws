import Link from "next/link";
import { getCoverLetter } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { CoverLetterDetail } from "./detail";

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
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">{letter.title}</h1>
            <p className="mt-2 text-gray-600">
              {letter.company} &middot; {letter.jobTitle}
            </p>
            <div className="mt-3 flex items-center gap-3">
              <Badge variant={letter.status === "completed" ? "success" : "warning"}>
                {letter.status}
              </Badge>
              <span className="text-xs text-gray-400">
                Created {new Date(letter.createdAt).toLocaleDateString()}
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-6">
        <CoverLetterDetail
          id={letter.id}
          initialStatus={letter.status}
          company={letter.company}
          jobTitle={letter.jobTitle}
        />
      </div>
    </div>
  );
}
