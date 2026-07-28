import { render, screen, fireEvent, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { SidebarProvider, useSidebar } from "@/providers/sidebar-provider";
import { ToastProvider, useToast } from "@/providers/toast-provider";

// Mock crypto.randomUUID
vi.stubGlobal("crypto", {
  randomUUID: () => "test-uuid-" + Math.random().toString(36).slice(2),
});

function SidebarConsumer() {
  const { isOpen, open, close, toggle } = useSidebar();
  return (
    <div>
      <span data-testid="state">{isOpen ? "open" : "closed"}</span>
      <button onClick={open}>Open</button>
      <button onClick={close}>Close</button>
      <button onClick={toggle}>Toggle</button>
    </div>
  );
}

describe("SidebarProvider", () => {
  it("starts with sidebar closed", () => {
    render(
      <SidebarProvider>
        <SidebarConsumer />
      </SidebarProvider>
    );
    expect(screen.getByTestId("state")).toHaveTextContent("closed");
  });

  it("opens the sidebar", () => {
    render(
      <SidebarProvider>
        <SidebarConsumer />
      </SidebarProvider>
    );
    fireEvent.click(screen.getByText("Open"));
    expect(screen.getByTestId("state")).toHaveTextContent("open");
  });

  it("closes the sidebar", () => {
    render(
      <SidebarProvider>
        <SidebarConsumer />
      </SidebarProvider>
    );
    fireEvent.click(screen.getByText("Open"));
    fireEvent.click(screen.getByText("Close"));
    expect(screen.getByTestId("state")).toHaveTextContent("closed");
  });

  it("toggles the sidebar", () => {
    render(
      <SidebarProvider>
        <SidebarConsumer />
      </SidebarProvider>
    );
    fireEvent.click(screen.getByText("Toggle"));
    expect(screen.getByTestId("state")).toHaveTextContent("open");
    fireEvent.click(screen.getByText("Toggle"));
    expect(screen.getByTestId("state")).toHaveTextContent("closed");
  });

  it("throws when useSidebar used outside provider", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<SidebarConsumer />)).toThrow();
    spy.mockRestore();
  });
});

function ToastConsumer() {
  const { toast, dismiss } = useToast();
  return (
    <div>
      <button onClick={() => toast({ title: "Success!", variant: "success" })}>
        Show Toast
      </button>
      <button onClick={() => toast({ title: "Error!", description: "Something failed", variant: "error" })}>
        Show Error
      </button>
      <button onClick={() => dismiss("manual-id")}>
        Dismiss
      </button>
    </div>
  );
}

describe("ToastProvider", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("renders children", () => {
    render(
      <ToastProvider>
        <span>Child content</span>
      </ToastProvider>
    );
    expect(screen.getByText("Child content")).toBeInTheDocument();
  });

  it("displays a toast when toast() is called", () => {
    render(
      <ToastProvider>
        <ToastConsumer />
      </ToastProvider>
    );
    fireEvent.click(screen.getByText("Show Toast"));
    expect(screen.getByText("Success!")).toBeInTheDocument();
  });

  it("displays toast with description", () => {
    render(
      <ToastProvider>
        <ToastConsumer />
      </ToastProvider>
    );
    fireEvent.click(screen.getByText("Show Error"));
    expect(screen.getByText("Error!")).toBeInTheDocument();
    expect(screen.getByText("Something failed")).toBeInTheDocument();
  });

  it("auto-dismisses toast after duration", () => {
    render(
      <ToastProvider>
        <ToastConsumer />
      </ToastProvider>
    );
    fireEvent.click(screen.getByText("Show Toast"));
    expect(screen.getByText("Success!")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(5001);
    });

    expect(screen.queryByText("Success!")).toBeNull();
  });

  it("limits visible toasts to 5", () => {
    render(
      <ToastProvider>
        <ToastConsumer />
      </ToastProvider>
    );
    for (let i = 0; i < 7; i++) {
      fireEvent.click(screen.getByText("Show Toast"));
    }
    const toasts = screen.getAllByText("Success!");
    expect(toasts.length).toBeLessThanOrEqual(5);
  });

  it("throws when useToast used outside provider", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<ToastConsumer />)).toThrow();
    spy.mockRestore();
  });
});
