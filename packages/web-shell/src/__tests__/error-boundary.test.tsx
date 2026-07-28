import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

import GlobalError from "@/app/error";
import DashboardError from "@/app/(dashboard)/error";

describe("Global Error Boundary", () => {
  const mockError = new Error("Test error message");
  const mockReset = vi.fn();

  it("renders error heading", () => {
    render(<GlobalError error={mockError} reset={mockReset} />);
    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
  });

  it("renders the Try again button", () => {
    render(<GlobalError error={mockError} reset={mockReset} />);
    expect(screen.getByRole("button", { name: /try again/i })).toBeInTheDocument();
  });

  it("calls reset when Try again is clicked", () => {
    render(<GlobalError error={mockError} reset={mockReset} />);
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(mockReset).toHaveBeenCalledOnce();
  });

  it("has proper role=alert for accessibility", () => {
    render(<GlobalError error={mockError} reset={mockReset} />);
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });
});

describe("Dashboard Error Boundary", () => {
  const mockError = new Error("Dashboard error");
  const mockReset = vi.fn();

  it("renders error message", () => {
    render(<DashboardError error={mockError} reset={mockReset} />);
    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
  });

  it("renders Try again button", () => {
    render(<DashboardError error={mockError} reset={mockReset} />);
    const btn = screen.getByRole("button", { name: /try again/i });
    expect(btn).toBeInTheDocument();
  });

  it("calls reset on Try again click", () => {
    render(<DashboardError error={mockError} reset={mockReset} />);
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(mockReset).toHaveBeenCalled();
  });

  it("renders Go to Dashboard link", () => {
    render(<DashboardError error={mockError} reset={mockReset} />);
    const link = screen.getByText(/go to dashboard/i);
    expect(link.closest("a")).toHaveAttribute("href", "/dashboard");
  });

  it("has alert role", () => {
    render(<DashboardError error={mockError} reset={mockReset} />);
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });
});
