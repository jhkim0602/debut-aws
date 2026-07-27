import Link from "next/link";
import { getInterview } from "@/lib/api";
import { InterviewSession } from "./session";

export default async function InterviewDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const interview = await getInterview(id);

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <Link href="/interview" className="text-sm text-gray-500 hover:text-gray-700">
          &larr; Back to Interviews
        </Link>
        {interview.status === "completed" && (
          <Link
            href={`/interview/${id}/report`}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            View Report
          </Link>
        )}
      </div>

      <div className="rounded-xl bg-white p-8 shadow-sm">
        <h1 className="text-2xl font-bold text-gray-900">{interview.title}</h1>
        <p className="mt-2 text-gray-600 capitalize">{interview.type} interview</p>
        <div className="mt-4">
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-medium ${
              interview.status === "completed"
                ? "bg-green-100 text-green-700"
                : interview.status === "in-progress"
                  ? "bg-yellow-100 text-yellow-700"
                  : "bg-blue-100 text-blue-700"
            }`}
          >
            {interview.status}
          </span>
        </div>
      </div>

      {(interview.status === "scheduled" || interview.status === "in-progress") && (
        <div className="mt-6">
          <InterviewSession interviewId={id} />
        </div>
      )}
    </div>
  );
}
