"use client";

import { useState, useCallback, useRef, useEffect, type ReactNode, type FormEvent } from "react";

/**
 * RecordEditor — per interaction-spec.md
 * States: editing | validating | invalid | saving | conflict | saved | system-error
 * Accessibility: labels, error summary + focus, disabled explanation
 */
export type RecordEditorStatus = "editing" | "validating" | "invalid" | "saving" | "conflict" | "saved" | "system-error";

export interface FieldError {
  field: string;
  message: string;
}

interface RecordEditorProps<T> {
  initialValue: T;
  version?: number;
  onSubmit: (value: T) => Promise<void>;
  onCancel?: () => void;
  children: (props: {
    value: T;
    onChange: (updates: Partial<T>) => void;
    errors: FieldError[];
    status: RecordEditorStatus;
    fieldError: (field: string) => string | undefined;
  }) => ReactNode;
  validate?: (value: T) => FieldError[];
  submitLabel?: string;
  cancelLabel?: string;
}

export function RecordEditor<T extends Record<string, unknown>>({
  initialValue,
  onSubmit,
  onCancel,
  children,
  validate,
  submitLabel = "Save",
  cancelLabel = "Cancel",
}: RecordEditorProps<T>) {
  const [value, setValue] = useState<T>(initialValue);
  const [status, setStatus] = useState<RecordEditorStatus>("editing");
  const [errors, setErrors] = useState<FieldError[]>([]);
  const errorSummaryRef = useRef<HTMLDivElement>(null);

  const onChange = useCallback((updates: Partial<T>) => {
    setValue((prev) => ({ ...prev, ...updates }));
    if (status === "invalid" || status === "saved" || status === "system-error") {
      setStatus("editing");
      setErrors([]);
    }
  }, [status]);

  const fieldError = useCallback(
    (field: string) => errors.find((e) => e.field === field)?.message,
    [errors]
  );

  useEffect(() => {
    if (status === "invalid" && errorSummaryRef.current) {
      errorSummaryRef.current.focus();
    }
  }, [status]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();

    if (validate) {
      setStatus("validating");
      const validationErrors = validate(value);
      if (validationErrors.length > 0) {
        setErrors(validationErrors);
        setStatus("invalid");
        return;
      }
    }

    setStatus("saving");
    try {
      await onSubmit(value);
      setStatus("saved");
    } catch (err: unknown) {
      const error = err as { status?: number; message?: string };
      if (error.status === 409) {
        setStatus("conflict");
      } else {
        setStatus("system-error");
      }
    }
  };

  const isBusy = status === "validating" || status === "saving";

  return (
    <form onSubmit={handleSubmit} noValidate aria-busy={isBusy}>
      {status === "invalid" && errors.length > 0 && (
        <div
          ref={errorSummaryRef}
          className="mb-4 rounded-lg border border-red-200 bg-red-50 p-4"
          role="alert"
          aria-live="assertive"
          tabIndex={-1}
        >
          <h3 className="text-sm font-medium text-red-800">
            Please fix {errors.length} error{errors.length > 1 ? "s" : ""} below:
          </h3>
          <ul className="mt-2 list-disc pl-5 text-sm text-red-700">
            {errors.map((err) => (
              <li key={err.field}>{err.message}</li>
            ))}
          </ul>
        </div>
      )}

      {status === "conflict" && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-4" role="alert">
          <p className="text-sm font-medium text-amber-800">
            This record was modified by someone else. Please reload and try again.
          </p>
        </div>
      )}

      {status === "system-error" && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 p-4" role="alert">
          <p className="text-sm font-medium text-red-800">
            An unexpected error occurred. Please try again.
          </p>
        </div>
      )}

      {status === "saved" && (
        <div className="mb-4 rounded-lg border border-green-200 bg-green-50 p-4" role="status">
          <p className="text-sm font-medium text-green-800">Changes saved successfully.</p>
        </div>
      )}

      {children({ value, onChange, errors, status, fieldError })}

      <div className="mt-6 flex items-center gap-3">
        <button
          type="submit"
          disabled={isBusy}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
          aria-disabled={isBusy}
        >
          {isBusy ? "Saving..." : submitLabel}
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={isBusy}
            className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            {cancelLabel}
          </button>
        )}
      </div>
    </form>
  );
}
