import Link from "next/link";
import { getResume } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { ResumeActions } from "./actions";
import { ResumeEditor } from "./editor";

export default async function ResumeDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const resume = await getResume(id);

  const statusVariant = resume.status === "active"
    ? "success"
    : resume.status === "draft"
      ? "warning"
      : "default";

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
            <div className="mt-2 flex items-center gap-3">
              <Badge variant={statusVariant}>{resume.status}</Badge>
              <span className="text-xs text-gray-400">
                Created {new Date(resume.createdAt).toLocaleDateString()} | Updated{" "}
                {new Date(resume.updatedAt).toLocaleDateString()}
              </span>
            </div>
          </div>
          <ResumeActions id={resume.id} status={resume.status} />
        </div>
      </div>

      <div className="mt-6">
        <ResumeEditor resumeId={resume.id} />
      </div>
    </div>
  );
}
