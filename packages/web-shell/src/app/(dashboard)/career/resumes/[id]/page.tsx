import Link from "next/link";
import { getResume } from "@/lib/api";
import { ResumeActions } from "./actions";

export default async function ResumeDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const resume = await getResume(id);

  return (
    <div>
      <div className="mb-6">
        <Link href="/career/resumes" className="text-sm text-gray-500 hover:text-gray-700">
          &larr; Back to Resumes
        </Link>
      </div>

      <div className="rounded-xl bg-white p-8 shadow-sm">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">{resume.title}</h1>
            <span
              className={`mt-2 inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                resume.status === "active"
                  ? "bg-green-100 text-green-700"
                  : resume.status === "draft"
                    ? "bg-yellow-100 text-yellow-700"
                    : "bg-gray-100 text-gray-600"
              }`}
            >
              {resume.status}
            </span>
          </div>
          <ResumeActions id={resume.id} status={resume.status} />
        </div>
        <div className="mt-6 border-t border-gray-100 pt-6">
          <p className="text-sm text-gray-500">
            Created {new Date(resume.createdAt).toLocaleDateString()} | Updated{" "}
            {new Date(resume.updatedAt).toLocaleDateString()}
          </p>
        </div>
      </div>
    </div>
  );
}
