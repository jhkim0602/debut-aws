import Link from "next/link";
import { getJobs } from "@/lib/api";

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
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6">
        <Link href="/career/jobs" className="text-sm text-gray-500 hover:text-gray-700">
          &larr; Back to Jobs
        </Link>
      </div>

      <div className="rounded-xl bg-white p-8 shadow-sm">
        <h1 className="text-2xl font-bold text-gray-900">{job.title}</h1>
        <p className="mt-2 text-lg text-gray-600">{job.company}</p>
        <div className="mt-4 flex items-center gap-3">
          <span className="rounded-full bg-blue-100 px-3 py-1 text-xs font-medium text-blue-700">
            {job.status}
          </span>
          {job.bookmarked && (
            <span className="text-xs text-yellow-600">Bookmarked</span>
          )}
        </div>
        {job.url && (
          <div className="mt-4">
            <a
              href={job.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm text-blue-600 hover:underline"
            >
              View posting &rarr;
            </a>
          </div>
        )}
        {job.notes && (
          <div className="mt-6 border-t border-gray-100 pt-4">
            <h2 className="text-sm font-medium text-gray-700">Notes</h2>
            <p className="mt-1 text-sm text-gray-600">{job.notes}</p>
          </div>
        )}
      </div>
    </div>
  );
}
