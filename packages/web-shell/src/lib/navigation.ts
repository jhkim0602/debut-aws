/**
 * Shared navigation items data used by sidebar components.
 * Icon names map to SVG rendering in the sidebar components.
 */

export interface NavChild {
  label: string;
  href: string;
}

export interface NavItem {
  label: string;
  href: string;
  icon: string;
  children?: NavChild[];
}

export const navItems: NavItem[] = [
  {
    label: "Dashboard",
    href: "/dashboard",
    icon: "dashboard",
  },
  {
    label: "Career",
    href: "/career/resumes",
    icon: "career",
    children: [
      { label: "Resumes", href: "/career/resumes" },
      { label: "Cover Letters", href: "/career/cover-letters" },
      { label: "Portfolios", href: "/career/portfolios" },
      { label: "Jobs", href: "/career/jobs" },
    ],
  },
  {
    label: "Interview",
    href: "/interview",
    icon: "interview",
  },
  {
    label: "Community",
    href: "/community",
    icon: "community",
  },
  {
    label: "Workspace",
    href: "/workspace",
    icon: "workspace",
  },
  {
    label: "Content",
    href: "/content",
    icon: "content",
  },
  {
    label: "Settings",
    href: "/settings",
    icon: "settings",
  },
];
