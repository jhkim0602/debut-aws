import Link from "next/link";
import { getJobs } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { JobActions } from "./actions";
import type { Job } from "@/lib/api";

const statusVariant: Record<Job["status"], "default" | "success" | "warning" | "error" | "info"> = {
  interested: "info",
  applied: "warning",
  interviewing: "default",
  offered: "success",
  rejected: "error",
  closed: "default",
};

function getStatusTimeline(job: Job): { label: string; date: string; active: boolean }[] {
  const stages: { status: Job["status"]; label: string }[] = [
    { status: "interested", label: "Added to tracker" },
    { status: "applied", label: "Application submitted" },
    { status: "interviewing", label: "Interview stage" },
    { status: "offered", label: "Offer received" },
  ];

  const statusOrder: Job["status"][] = ["interested", "applied", "interviewing", "offered", "rejected", "closed"];
  const currentIndex = statusOrder.indexOf(job.status);

  return stages.map((stage, i) => ({
    label: stage.label,
    date: i === 0 ? new Date(job.createdAt).toLocaleDateString() : "",
    active: statusOrder.indexOf(stage.status) <= currentIndex && currentIndex < 4,
  }));
}

export default async function JobDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const jobs = await getJobs();
  const job = jobs.find((j) => j.id === id);

  if (!job) {
    return (
      <div className="rounded-xl bg-white p-12 text-center shadow-sm">
        <p className="text-gray-500">Job not found.</p>
        <Link href="/career/jobs" className="mt-4 inline-block text-sm text-blue-600 hover:underline">
          Back to Job Tracker
        </Link>
      </div>
    );
  }

  const timeline = getStatusTimeline(job);

  return (
    <div>
      {/* Back link */}
      <div className="mb-6">
        <Link href="/career/jobs" className="text-sm text-gray-500 hover:text-gray-700">
          &larr; Back to Job Tracker
        </Link>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Main content */}
        <div className="lg:col-span-2 space-y-6">
          {/* Header card */}
          <div className="rounded-xl bg-white p-8 shadow-sm">
            <div className="flex items-start justify-between">
              <div>
                <h1 className="text-2xl font-bold text-gray-900">{job.title}</h1>
                <p className="mt-2 text-lg text-gray-600">{job.company}</p>
              </div>
              <Badge variant={statusVariant[job.status]}>
                {job.status.charAt(0).toUpperCase() + job.status.slice(1)}
              </Badge>
            </div>

            {job.bookmarked && (
              <div className="mt-3 flex items-center gap-1 text-sm text-yellow-600">
                <svg className="h-4 w-4 fill-yellow-400" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0 1 11.186 0Z" />
                </svg>
                Bookmarked
              </div>
            )}

            {job.url && (
              <div className="mt-4">
                <a
                  href={job.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-sm text-blue-600 hover:underline"
                >
                  View job posting
                  <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6H5.25A2.25 2.25 0 0 0 3 8.25v10.5A2.25 2.25 0 0 0 5.25 21h10.5A2.25 2.25 0 0 0 18 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25" />
                  </svg>
                </a>
              </div>
            )}

            <div className="mt-4 text-xs text-gray-400">
              Added on {new Date(job.createdAt).toLocaleDateString()}
            </div>
          </div>

          {/* Timeline */}
          <div className="rounded-xl bg-white p-6 shadow-sm">
            <h2 className="mb-4 text-sm font-semibold text-gray-700">Progress Timeline</h2>
            <div className="relative">
              {timeline.map((step, i) => (
                <div key={step.label} className="flex items-start gap-3 pb-4 last:pb-0">
                  <div className="flex flex-col items-center">
                    <div
                      className={`h-3 w-3 rounded-full ${
                        step.active ? "bg-blue-600" : "bg-gray-300"
                      }`}
                    />
                    {i < timeline.length - 1 && (
                      <div
                        className={`mt-1 h-8 w-0.5 ${
                          step.active ? "bg-blue-200" : "bg-gray-200"
                        }`}
                      />
                    )}
                  </div>
                  <div>
                    <p
                      className={`text-sm font-medium ${
                        step.active ? "text-gray-900" : "text-gray-400"
                      }`}
                    >
                      {step.label}
                    </p>
                    {step.date && (
                      <p className="text-xs text-gray-400">{step.date}</p>
                    )}
                  </div>
                </div>
              ))}

              {/* Show rejected/closed as terminal */}
              {(job.status === "rejected" || job.status === "closed") && (
                <div className="flex items-start gap-3 border-t border-gray-100 pt-4">
                  <div className="flex flex-col items-center">
                    <div
                      className={`h-3 w-3 rounded-full ${
                        job.status === "rejected" ? "bg-red-500" : "bg-gray-500"
                      }`}
                    />
                  </div>
                  <div>
                    <p className="text-sm font-medium text-gray-900">
                      {job.status === "rejected" ? "Rejected" : "Closed"}
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Notes section (display) */}
          {job.notes && (
            <div className="rounded-xl bg-white p-6 shadow-sm">
              <h2 className="mb-3 text-sm font-semibold text-gray-700">Notes</h2>
              <p className="whitespace-pre-wrap text-sm text-gray-600">{job.notes}</p>
            </div>
          )}

          {/* Related documents */}
          <div className="rounded-xl bg-white p-6 shadow-sm">
            <h2 className="mb-3 text-sm font-semibold text-gray-700">Related Documents</h2>
            <div className="space-y-2">
              <Link
                href="/career/resumes"
                className="flex items-center gap-2 rounded-lg border border-gray-200 p-3 text-sm text-gray-700 hover:bg-gray-50"
              >
                <svg className="h-4 w-4 text-gray-400" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z" />
                </svg>
                View Resumes
              </Link>
              <Link
                href="/career/cover-letters"
                className="flex items-center gap-2 rounded-lg border border-gray-200 p-3 text-sm text-gray-700 hover:bg-gray-50"
              >
                <svg className="h-4 w-4 text-gray-400" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M21.75 6.75v10.5a2.25 2.25 0 0 1-2.25 2.25h-15a2.25 2.25 0 0 1-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0 0 19.5 4.5h-15a2.25 2.25 0 0 0-2.25 2.25m19.5 0v.243a2.25 2.25 0 0 1-1.07 1.916l-7.5 4.615a2.25 2.25 0 0 1-2.36 0L3.32 8.91a2.25 2.25 0 0 1-1.07-1.916V6.75" />
                </svg>
                View Cover Letters
              </Link>
            </div>
          </div>
        </div>

        {/* Sidebar - Actions */}
        <div className="lg:col-span-1">
          <div className="sticky top-6 rounded-xl bg-white p-6 shadow-sm">
            <h2 className="mb-4 text-sm font-semibold text-gray-700">Actions</h2>
            <JobActions job={job} />
          </div>
        </div>
      </div>
    </div>
  );
}
