import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { navItems } from "@/lib/navigation";

vi.mock("next/navigation", () => ({
  usePathname: vi.fn(() => "/dashboard"),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, className, onClick }: { href: string; children: React.ReactNode; className?: string; onClick?: () => void }) => (
    <a href={href} className={className} onClick={onClick}>{children}</a>
  ),
}));

vi.mock("@/providers/sidebar-provider", () => ({
  useSidebar: () => ({ isOpen: false, open: vi.fn(), close: vi.fn(), toggle: vi.fn() }),
}));

import { NavIcon } from "@/components/nav-icon";
import { MobileHeader } from "@/components/mobile-header";

describe("navItems data", () => {
  it("exports an array of navigation items", () => {
    expect(Array.isArray(navItems)).toBe(true);
    expect(navItems.length).toBe(7);
  });

  it("each item has required properties", () => {
    navItems.forEach((item) => {
      expect(item).toHaveProperty("label");
      expect(item).toHaveProperty("href");
      expect(item).toHaveProperty("icon");
      expect(typeof item.label).toBe("string");
      expect(typeof item.href).toBe("string");
      expect(item.href.startsWith("/")).toBe(true);
    });
  });

  it("Career has sub-navigation items", () => {
    const career = navItems.find((i) => i.label === "Career");
    expect(career?.children).toBeDefined();
    expect(career!.children!.length).toBe(4);
    expect(career!.children![0].label).toBe("Resumes");
  });

  it("all child items have href and label", () => {
    navItems.forEach((item) => {
      item.children?.forEach((child) => {
        expect(child).toHaveProperty("label");
        expect(child).toHaveProperty("href");
        expect(child.href.startsWith("/")).toBe(true);
      });
    });
  });
});

describe("NavIcon", () => {
  it("renders an SVG for known icon names", () => {
    const { container } = render(<NavIcon name="dashboard" />);
    expect(container.querySelector("svg")).toBeInTheDocument();
  });

  it("renders fallback for unknown icon names", () => {
    const { container } = render(<NavIcon name="unknown-icon" />);
    expect(container.querySelector("svg")).toBeInTheDocument();
  });

  it("renders all defined icon names without error", () => {
    const iconNames = ["dashboard", "career", "interview", "community", "workspace", "content", "settings"];
    iconNames.forEach((name) => {
      const { container } = render(<NavIcon name={name} />);
      expect(container.querySelector("svg")).toBeInTheDocument();
    });
  });
});

describe("MobileHeader", () => {
  it("renders hamburger button", () => {
    render(<MobileHeader />);
    expect(screen.getByLabelText("Toggle navigation menu")).toBeInTheDocument();
  });

  it("renders app title", () => {
    render(<MobileHeader />);
    expect(screen.getByText("AWS Debut")).toBeInTheDocument();
  });

  it("renders notification bell", () => {
    render(<MobileHeader />);
    expect(screen.getByLabelText("0 unread notifications")).toBeInTheDocument();
  });
});
