import { getJobs } from "@/lib/api";
import type { Job } from "@/lib/api";
import Link from "next/link";

const columns: { status: Job["status"]; label: string }[] = [
  { status: "interested", label: "Interested" },
  { status: "applied", label: "Applied" },
  { status: "interviewing", label: "Interviewing" },
  { status: "offered", label: "Offered" },
];

export default async function JobsPage() {
  const jobs = await getJobs();

  const grouped = columns.map((col) => ({
    ...col,
    jobs: jobs.filter((j) => j.status === col.status),
  }));

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Job Tracker</h1>
      </div>

      {jobs.length === 0 ? (
        <div className="rounded-xl bg-white p-12 text-center shadow-sm">
          <p className="text-gray-500">No jobs tracked yet.</p>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-4">
          {grouped.map((col) => (
            <div key={col.status} className="rounded-xl bg-gray-100 p-4">
              <h2 className="mb-3 text-sm font-semibold text-gray-600">
                {col.label} ({col.jobs.length})
              </h2>
              <div className="space-y-2">
                {col.jobs.map((job) => (
                  <Link
                    key={job.id}
                    href={`/career/jobs/${job.id}`}
                    className="block rounded-lg bg-white p-3 shadow-sm hover:shadow-md"
                  >
                    <p className="text-sm font-medium text-gray-900">{job.title}</p>
                    <p className="text-xs text-gray-500">{job.company}</p>
                  </Link>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
