import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { GlobalShell } from "@/components/global-shell";

/**
 * Dashboard layout using GlobalShell (W1 archetype).
 * Auth check happens at the server level; feature pages use ports.
 */
export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await auth();

  if (!session) {
    redirect("/auth/login");
  }

  return (
    <GlobalShell
      userName={session.user?.name ?? session.user?.email ?? "User"}
      notificationCount={0}
    >
      <div className="mx-auto max-w-7xl p-4 md:p-6">
        {children}
      </div>
    </GlobalShell>
  );
}
