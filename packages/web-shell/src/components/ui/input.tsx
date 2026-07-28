"use client";

import { forwardRef, type InputHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { cn } from "@/lib/cn";

type InputType = "text" | "email" | "password" | "textarea";

interface BaseInputProps {
  /** Input label displayed above the field */
  label?: string;
  /** Error message displayed below the field */
  error?: string;
  /** Helper text displayed below the field (hidden when error is present) */
  helperText?: string;
  /** Input variant — determines the rendered element */
  variant?: InputType;
  /** Additional className for the input/textarea element */
  className?: string;
  /** Additional className for the wrapper div */
  wrapperClassName?: string;
}

export type InputProps = BaseInputProps &
  Omit<InputHTMLAttributes<HTMLInputElement>, "size"> &
  Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "size">;

const baseInputStyles =
  "w-full rounded-md border bg-white px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:border-blue-500 disabled:cursor-not-allowed disabled:opacity-50";

const stateStyles = {
  default: "border-gray-300",
  error: "border-red-500 focus-visible:ring-red-500 focus-visible:border-red-500",
};

/**
 * Input component with label, error, and helper text.
 * Supports text, email, password, and textarea variants via forwardRef.
 *
 * @example
 * ```tsx
 * <Input label="Email" variant="email" error="Invalid email" />
 * <Input label="Bio" variant="textarea" rows={4} />
 * ```
 */
export const Input = forwardRef<
  HTMLInputElement | HTMLTextAreaElement,
  InputProps
>(
  (
    {
      label,
      error,
      helperText,
      variant = "text",
      className,
      wrapperClassName,
      id,
      ...props
    },
    ref
  ) => {
    const inputId = id || (label ? label.toLowerCase().replace(/\s+/g, "-") : undefined);
    const errorId = error && inputId ? `${inputId}-error` : undefined;
    const helperId = helperText && !error && inputId ? `${inputId}-helper` : undefined;

    const fieldClasses = cn(
      baseInputStyles,
      error ? stateStyles.error : stateStyles.default,
      className
    );

    return (
      <div className={cn("flex flex-col gap-1.5", wrapperClassName)}>
        {label && (
          <label
            htmlFor={inputId}
            className="text-sm font-medium text-gray-700"
          >
            {label}
          </label>
        )}

        {variant === "textarea" ? (
          <textarea
            ref={ref as React.Ref<HTMLTextAreaElement>}
            id={inputId}
            aria-invalid={!!error}
            aria-describedby={errorId || helperId}
            className={cn(fieldClasses, "min-h-[80px] resize-y")}
            {...(props as TextareaHTMLAttributes<HTMLTextAreaElement>)}
          />
        ) : (
          <input
            ref={ref as React.Ref<HTMLInputElement>}
            id={inputId}
            type={variant}
            aria-invalid={!!error}
            aria-describedby={errorId || helperId}
            className={fieldClasses}
            {...(props as InputHTMLAttributes<HTMLInputElement>)}
          />
        )}

        {error && (
          <p id={errorId} role="alert" className="text-xs text-red-600">
            {error}
          </p>
        )}
        {!error && helperText && (
          <p id={helperId} className="text-xs text-gray-500">
            {helperText}
          </p>
        )}
      </div>
    );
  }
);

Input.displayName = "Input";
