import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";

const mockPathname = vi.fn(() => "/dashboard");

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname(),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

import { Breadcrumbs } from "@/components/breadcrumbs";

describe("Breadcrumbs", () => {
  it("renders Home link", () => {
    render(<Breadcrumbs />);
    const homeLink = screen.getByText("Home");
    expect(homeLink).toBeInTheDocument();
    expect(homeLink.closest("a")).toHaveAttribute("href", "/dashboard");
  });

  it("renders breadcrumb nav element with correct aria-label", () => {
    render(<Breadcrumbs />);
    expect(screen.getByLabelText("Breadcrumb")).toBeInTheDocument();
  });

  it("renders a simple path correctly", () => {
    mockPathname.mockReturnValue("/career/resumes");
    render(<Breadcrumbs />);
    expect(screen.getByText("Career")).toBeInTheDocument();
    expect(screen.getByText("Resumes")).toBeInTheDocument();
  });

  it("marks the last item as current page (not a link)", () => {
    mockPathname.mockReturnValue("/settings");
    render(<Breadcrumbs />);
    const current = screen.getByText("Settings");
    expect(current).toHaveAttribute("aria-current", "page");
    expect(current.tagName).not.toBe("A");
  });

  it("renders known labels for mapped segments", () => {
    mockPathname.mockReturnValue("/career/cover-letters");
    render(<Breadcrumbs />);
    expect(screen.getByText("Cover Letters")).toBeInTheDocument();
  });

  it("renders 'Details' for UUID-like segments", () => {
    mockPathname.mockReturnValue("/career/resumes/a1b2c3d4-e5f6-7890-abcd-ef1234567890");
    render(<Breadcrumbs />);
    expect(screen.getByText("Details")).toBeInTheDocument();
  });

  it("capitalizes unknown segments", () => {
    mockPathname.mockReturnValue("/some-feature");
    render(<Breadcrumbs />);
    expect(screen.getByText("Some feature")).toBeInTheDocument();
  });

  it("returns null for root path", () => {
    mockPathname.mockReturnValue("/");
    const { container } = render(<Breadcrumbs />);
    expect(container.querySelector("nav")).toBeNull();
  });
});
