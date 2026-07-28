import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { getNotifications } from "@/lib/api";
import { Sidebar } from "@/components/sidebar";
import { NotificationBell } from "@/components/notification-bell";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { UserMenu } from "@/components/user-menu";
import { MobileHeader } from "@/components/mobile-header";
import { SidebarMobile } from "@/components/sidebar-mobile";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await auth();

  if (!session) {
    redirect("/auth/login");
  }

  let unreadCount = 0;
  try {
    const notifications = await getNotifications();
    unreadCount = notifications.filter((n) => !n.read).length;
  } catch {
    // Notifications unavailable - continue with 0
  }

  return (
    <div className="flex h-screen overflow-hidden">
      {/* Desktop sidebar — hidden on mobile */}
      <div className="hidden md:block">
        <Sidebar />
      </div>

      {/* Mobile sidebar overlay */}
      <SidebarMobile />

      <div className="flex flex-1 flex-col overflow-hidden">
        {/* Mobile header with hamburger */}
        <MobileHeader />

        {/* Desktop header */}
        <header className="hidden md:flex h-16 items-center justify-between border-b border-gray-200 bg-white px-6">
          <Breadcrumbs />
          <div className="flex items-center gap-3">
            <NotificationBell initialCount={unreadCount} />
            <UserMenu />
          </div>
        </header>

        <main className="flex-1 overflow-y-auto bg-gray-50 p-4 md:p-6">
          {children}
        </main>
      </div>
    </div>
  );
}
