import { getJobs } from "@/lib/api";
import { JobDashboard } from "./job-dashboard";

export default async function JobsPage() {
  const jobs = await getJobs();

  return (
    <div>
      <JobDashboard jobs={jobs} />
    </div>
  );
}
