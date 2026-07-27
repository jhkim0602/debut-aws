import { getResumes, getJobs, getInterviews, getNotifications } from "@/lib/api";

export default async function DashboardPage() {
  const [resumes, jobs, interviews, notifications] = await Promise.all([
    getResumes().catch(() => []),
    getJobs().catch(() => []),
    getInterviews().catch(() => []),
    getNotifications().catch(() => []),
  ]);

  const activeApplications = jobs.filter((j) => j.status === "applied" || j.status === "interviewing").length;
  const upcomingInterviews = interviews.filter((i) => i.status === "scheduled").length;
  const unreadNotifications = notifications.filter((n) => !n.read).length;

  const cards = [
    { label: "Resumes", value: resumes.length, href: "/career/resumes" },
    { label: "Active Applications", value: activeApplications, href: "/career/jobs" },
    { label: "Upcoming Interviews", value: upcomingInterviews, href: "/interview" },
    { label: "Notifications", value: unreadNotifications, href: "/settings" },
  ];

  return (
    <div>
      <h1 className="mb-6 text-2xl font-bold text-gray-900">Dashboard</h1>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((card) => (
          <a
            key={card.label}
            href={card.href}
            className="rounded-xl bg-white p-6 shadow-sm transition-shadow hover:shadow-md"
          >
            <p className="text-sm font-medium text-gray-500">{card.label}</p>
            <p className="mt-2 text-3xl font-bold text-gray-900">{card.value}</p>
          </a>
        ))}
      </div>
    </div>
  );
}
