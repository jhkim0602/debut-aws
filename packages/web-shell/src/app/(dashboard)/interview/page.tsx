import Link from "next/link";
import { getInterviews } from "@/lib/api";

export default async function InterviewsPage() {
  const interviews = await getInterviews();

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Interview Practice</h1>
      </div>

      {interviews.length === 0 ? (
        <div className="rounded-xl bg-white p-12 text-center shadow-sm">
          <p className="text-gray-500">No interview sessions yet.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {interviews.map((interview) => (
            <Link
              key={interview.id}
              href={`/interview/${interview.id}`}
              className="block rounded-xl bg-white p-5 shadow-sm transition-shadow hover:shadow-md"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-semibold text-gray-900">{interview.title}</h3>
                  <p className="mt-1 text-sm text-gray-500 capitalize">{interview.type}</p>
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                    interview.status === "completed"
                      ? "bg-green-100 text-green-700"
                      : interview.status === "scheduled"
                        ? "bg-blue-100 text-blue-700"
                        : interview.status === "in-progress"
                          ? "bg-yellow-100 text-yellow-700"
                          : "bg-gray-100 text-gray-600"
                  }`}
                >
                  {interview.status}
                </span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
