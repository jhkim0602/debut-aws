import Link from "next/link";
import { getInterviewReport } from "@/lib/api";

export default async function InterviewReportPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const report = await getInterviewReport(id);

  return (
    <div>
      <div className="mb-6">
        <Link href={`/interview/${id}`} className="text-sm text-gray-500 hover:text-gray-700">
          &larr; Back to Interview
        </Link>
      </div>

      <div className="space-y-6">
        <div className="rounded-xl bg-white p-8 shadow-sm">
          <h1 className="text-2xl font-bold text-gray-900">Interview Report</h1>
          <div className="mt-4 flex items-center gap-4">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-blue-100">
              <span className="text-2xl font-bold text-blue-700">{report.score}</span>
            </div>
            <p className="text-gray-600">Overall Score</p>
          </div>
        </div>

        <div className="rounded-xl bg-white p-8 shadow-sm">
          <h2 className="text-lg font-semibold text-gray-900">Feedback</h2>
          <p className="mt-3 text-gray-700">{report.feedback}</p>
        </div>

        <div className="grid gap-6 sm:grid-cols-2">
          <div className="rounded-xl bg-white p-6 shadow-sm">
            <h2 className="text-lg font-semibold text-green-700">Strengths</h2>
            <ul className="mt-3 space-y-2">
              {report.strengths.map((s, i) => (
                <li key={i} className="text-sm text-gray-700">
                  {s}
                </li>
              ))}
            </ul>
          </div>
          <div className="rounded-xl bg-white p-6 shadow-sm">
            <h2 className="text-lg font-semibold text-orange-700">Areas to Improve</h2>
            <ul className="mt-3 space-y-2">
              {report.improvements.map((s, i) => (
                <li key={i} className="text-sm text-gray-700">
                  {s}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
