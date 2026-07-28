"use client";

import { useState, useRef, useEffect, useCallback } from "react";

/**
 * DestructiveConfirmation — per interaction-spec.md
 * States: closed | open | executing | failed | completed
 * Accessibility: AlertDialog role, safe cancel focus
 */
export type DestructiveStatus = "closed" | "open" | "executing" | "failed" | "completed";

interface DestructiveConfirmationProps {
  open: boolean;
  targetName: string;
  consequence: string;
  confirmLabel?: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

export function DestructiveConfirmation({
  open,
  targetName,
  consequence,
  confirmLabel = "Delete",
  onConfirm,
  onClose,
}: DestructiveConfirmationProps) {
  const [status, setStatus] = useState<DestructiveStatus>("closed");
  const cancelRef = useRef<HTMLButtonElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setStatus("open");
      // Focus cancel button for safe default
      setTimeout(() => cancelRef.current?.focus(), 50);
    } else {
      setStatus("closed");
    }
  }, [open]);

  // Trap focus within dialog
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  const handleConfirm = useCallback(async () => {
    setStatus("executing");
    try {
      await onConfirm();
      setStatus("completed");
      setTimeout(onClose, 300);
    } catch {
      setStatus("failed");
    }
  }, [onConfirm, onClose]);

  if (!open) return null;

  const isExecuting = status === "executing";

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="destructive-title"
      aria-describedby="destructive-desc"
    >
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/50"
        onClick={isExecuting ? undefined : onClose}
        aria-hidden="true"
      />

      {/* Dialog */}
      <div className="relative z-10 w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
        <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-full bg-red-100">
          <svg className="h-5 w-5 text-red-600" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
          </svg>
        </div>

        <h2 id="destructive-title" className="text-lg font-semibold text-gray-900">
          Delete {targetName}?
        </h2>
        <p id="destructive-desc" className="mt-2 text-sm text-gray-600">
          {consequence}
        </p>

        {status === "failed" && (
          <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3" role="alert">
            <p className="text-sm text-red-700">Deletion failed. Please try again.</p>
          </div>
        )}

        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            ref={cancelRef}
            type="button"
            onClick={onClose}
            disabled={isExecuting}
            className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={isExecuting}
            className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed"
            aria-disabled={isExecuting}
          >
            {isExecuting ? "Deleting..." : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
