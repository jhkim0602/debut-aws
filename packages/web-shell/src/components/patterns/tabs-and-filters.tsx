"use client";

import { useCallback, type KeyboardEvent } from "react";

/**
 * TabsAndFilters — per interaction-spec.md
 * States: idle | selected | applying | no-result | error
 * Accessibility: aria-current/selected, arrow keys for tabs
 */
export type TabsMode = "tabs" | "filters";
export type TabsStatus = "idle" | "selected" | "applying" | "no-result" | "error";

interface TabItem {
  id: string;
  label: string;
  count?: number;
  disabled?: boolean;
}

interface TabsAndFiltersProps {
  items: TabItem[];
  selected: string;
  mode?: TabsMode;
  onChange: (id: string) => void;
  status?: TabsStatus;
  className?: string;
}

export function TabsAndFilters({
  items,
  selected,
  mode = "tabs",
  onChange,
  status = "idle",
  className,
}: TabsAndFiltersProps) {
  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      const currentIndex = items.findIndex((item) => item.id === selected);
      let nextIndex = currentIndex;

      if (e.key === "ArrowRight" || e.key === "ArrowDown") {
        e.preventDefault();
        nextIndex = (currentIndex + 1) % items.length;
        while (items[nextIndex].disabled && nextIndex !== currentIndex) {
          nextIndex = (nextIndex + 1) % items.length;
        }
      } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        e.preventDefault();
        nextIndex = (currentIndex - 1 + items.length) % items.length;
        while (items[nextIndex].disabled && nextIndex !== currentIndex) {
          nextIndex = (nextIndex - 1 + items.length) % items.length;
        }
      } else if (e.key === "Home") {
        e.preventDefault();
        nextIndex = 0;
      } else if (e.key === "End") {
        e.preventDefault();
        nextIndex = items.length - 1;
      }

      if (nextIndex !== currentIndex && !items[nextIndex].disabled) {
        onChange(items[nextIndex].id);
      }
    },
    [items, selected, onChange]
  );

  if (mode === "filters") {
    return (
      <div className={className ?? "flex flex-wrap gap-2"} role="group" aria-label="Filters">
        {items.map((item) => (
          <button
            key={item.id}
            onClick={() => onChange(item.id)}
            disabled={item.disabled}
            aria-pressed={item.id === selected}
            className={`rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${
              item.id === selected
                ? "bg-blue-100 text-blue-700"
                : "bg-gray-100 text-gray-600 hover:bg-gray-200"
            } disabled:opacity-50 disabled:cursor-not-allowed`}
          >
            {item.label}
            {item.count !== undefined && (
              <span className="ml-1.5 text-xs opacity-70">({item.count})</span>
            )}
          </button>
        ))}
        {status === "applying" && (
          <span className="flex items-center text-xs text-gray-500" aria-live="polite">
            Filtering...
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      role="tablist"
      aria-label="Tabs"
      className={className ?? "flex border-b border-gray-200"}
      onKeyDown={handleKeyDown}
    >
      {items.map((item) => {
        const isSelected = item.id === selected;
        return (
          <button
            key={item.id}
            role="tab"
            id={`tab-${item.id}`}
            aria-selected={isSelected}
            aria-controls={`panel-${item.id}`}
            tabIndex={isSelected ? 0 : -1}
            disabled={item.disabled}
            onClick={() => onChange(item.id)}
            className={`relative px-4 py-2.5 text-sm font-medium transition-colors ${
              isSelected
                ? "text-blue-600"
                : "text-gray-500 hover:text-gray-700"
            } disabled:opacity-50 disabled:cursor-not-allowed`}
          >
            {item.label}
            {item.count !== undefined && (
              <span className="ml-1.5 rounded-full bg-gray-100 px-2 py-0.5 text-xs">
                {item.count}
              </span>
            )}
            {isSelected && (
              <span className="absolute inset-x-0 bottom-0 h-0.5 bg-blue-600" aria-hidden="true" />
            )}
          </button>
        );
      })}
    </div>
  );
}
