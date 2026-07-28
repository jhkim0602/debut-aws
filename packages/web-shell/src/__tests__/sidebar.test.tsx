import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: vi.fn(() => "/dashboard"),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

import { Sidebar } from "@/components/sidebar";

describe("Sidebar", () => {
  it("renders the app title with link to dashboard", () => {
    render(<Sidebar />);
    const title = screen.getByText("AWS Debut");
    expect(title).toBeInTheDocument();
    expect(title.closest("a")).toHaveAttribute("href", "/dashboard");
  });

  it("renders all top-level navigation items", () => {
    render(<Sidebar />);
    expect(screen.getByText("Dashboard")).toBeInTheDocument();
    expect(screen.getByText("Career")).toBeInTheDocument();
    expect(screen.getByText("Interview")).toBeInTheDocument();
    expect(screen.getByText("Community")).toBeInTheDocument();
    expect(screen.getByText("Workspace")).toBeInTheDocument();
    expect(screen.getByText("Content")).toBeInTheDocument();
    expect(screen.getByText("Settings")).toBeInTheDocument();
  });

  it("highlights the active navigation item", () => {
    render(<Sidebar />);
    const dashboardLink = screen.getByText("Dashboard").closest("a");
    expect(dashboardLink?.className).toContain("bg-blue-50");
    expect(dashboardLink?.className).toContain("text-blue-700");
  });

  it("does not highlight inactive items", () => {
    render(<Sidebar />);
    const settingsLink = screen.getByText("Settings").closest("a");
    expect(settingsLink?.className).not.toContain("bg-blue-50");
    expect(settingsLink?.className).toContain("text-gray-700");
  });

  it("links items to correct routes", () => {
    render(<Sidebar />);
    expect(screen.getByText("Dashboard").closest("a")).toHaveAttribute("href", "/dashboard");
    expect(screen.getByText("Interview").closest("a")).toHaveAttribute("href", "/interview");
    expect(screen.getByText("Settings").closest("a")).toHaveAttribute("href", "/settings");
  });

  it("renders as aside element for semantic structure", () => {
    const { container } = render(<Sidebar />);
    expect(container.querySelector("aside")).toBeInTheDocument();
  });

  it("renders navigation in a nav > ul structure", () => {
    const { container } = render(<Sidebar />);
    const nav = container.querySelector("nav");
    expect(nav).toBeInTheDocument();
    expect(nav?.querySelector("ul")).toBeInTheDocument();
  });
});
