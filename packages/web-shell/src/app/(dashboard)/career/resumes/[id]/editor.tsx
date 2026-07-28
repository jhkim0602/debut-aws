"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import { apiClient } from "@/lib/api-client";

interface ResumeSection {
  id: string;
  type: "summary" | "experience" | "education" | "skills" | "certifications";
  title: string;
  entries: SectionEntry[];
}

interface SectionEntry {
  id: string;
  content: string;
}

const SECTION_TYPES: ResumeSection["type"][] = [
  "summary",
  "experience",
  "education",
  "skills",
  "certifications",
];

const SECTION_LABELS: Record<ResumeSection["type"], string> = {
  summary: "Summary",
  experience: "Experience",
  education: "Education",
  skills: "Skills",
  certifications: "Certifications",
};

function generateId() {
  return Math.random().toString(36).slice(2, 10);
}

function createDefaultSections(): ResumeSection[] {
  return SECTION_TYPES.map((type) => ({
    id: generateId(),
    type,
    title: SECTION_LABELS[type],
    entries: [{ id: generateId(), content: "" }],
  }));
}

export function ResumeEditor({ resumeId }: { resumeId: string }) {
  const [sections, setSections] = useState<ResumeSection[]>(createDefaultSections);
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [lastSaved, setLastSaved] = useState<Date | null>(null);
  const [editMode, setEditMode] = useState(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const toggleCollapse = (sectionId: string) => {
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(sectionId)) {
        next.delete(sectionId);
      } else {
        next.add(sectionId);
      }
      return next;
    });
  };

  const saveContent = useCallback(async (updatedSections: ResumeSection[]) => {
    setSaving(true);
    try {
      await apiClient(`/resumes/${resumeId}/sections`, {
        method: "PUT",
        body: JSON.stringify({ sections: updatedSections }),
      });
      setLastSaved(new Date());
    } catch {
      // Save failed silently - user sees no "saved" indicator update
    } finally {
      setSaving(false);
    }
  }, [resumeId]);

  const scheduleSave = useCallback((updatedSections: ResumeSection[]) => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = setTimeout(() => {
      saveContent(updatedSections);
    }, 2000);
  }, [saveContent]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  const updateEntry = (sectionId: string, entryId: string, content: string) => {
    const updated = sections.map((section) => {
      if (section.id !== sectionId) return section;
      return {
        ...section,
        entries: section.entries.map((entry) =>
          entry.id === entryId ? { ...entry, content } : entry
        ),
      };
    });
    setSections(updated);
    scheduleSave(updated);
  };

  const addEntry = (sectionId: string) => {
    const updated = sections.map((section) => {
      if (section.id !== sectionId) return section;
      return {
        ...section,
        entries: [...section.entries, { id: generateId(), content: "" }],
      };
    });
    setSections(updated);
  };

  const removeEntry = (sectionId: string, entryId: string) => {
    const updated = sections.map((section) => {
      if (section.id !== sectionId) return section;
      if (section.entries.length <= 1) return section;
      return {
        ...section,
        entries: section.entries.filter((e) => e.id !== entryId),
      };
    });
    setSections(updated);
    scheduleSave(updated);
  };

  const moveEntry = (sectionId: string, entryId: string, direction: "up" | "down") => {
    const updated = sections.map((section) => {
      if (section.id !== sectionId) return section;
      const idx = section.entries.findIndex((e) => e.id === entryId);
      if (idx === -1) return section;
      if (direction === "up" && idx === 0) return section;
      if (direction === "down" && idx === section.entries.length - 1) return section;
      const newEntries = [...section.entries];
      const swapIdx = direction === "up" ? idx - 1 : idx + 1;
      [newEntries[idx], newEntries[swapIdx]] = [newEntries[swapIdx], newEntries[idx]];
      return { ...section, entries: newEntries };
    });
    setSections(updated);
    scheduleSave(updated);
  };

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-semibold text-gray-900">Resume Content</h2>
          <span className="text-xs text-gray-400">
            {saving
              ? "Saving..."
              : lastSaved
                ? `Last saved ${lastSaved.toLocaleTimeString()}`
                : ""}
          </span>
        </div>
        <button
          onClick={() => setEditMode(!editMode)}
          className={`rounded-lg px-4 py-2 text-sm font-medium ${
            editMode
              ? "bg-gray-900 text-white hover:bg-gray-800"
              : "border border-gray-300 text-gray-700 hover:bg-gray-50"
          }`}
        >
          {editMode ? "Done Editing" : "Edit"}
        </button>
      </div>

      <div className="space-y-4">
        {sections.map((section) => {
          const isCollapsed = collapsedSections.has(section.id);
          return (
            <div
              key={section.id}
              className="rounded-xl bg-white shadow-sm"
            >
              <button
                onClick={() => toggleCollapse(section.id)}
                className="flex w-full items-center justify-between px-6 py-4 text-left"
              >
                <h3 className="font-semibold text-gray-900">{section.title}</h3>
                <svg
                  className={`h-5 w-5 text-gray-400 transition-transform ${
                    isCollapsed ? "" : "rotate-180"
                  }`}
                  fill="none"
                  viewBox="0 0 24 24"
                  strokeWidth={1.5}
                  stroke="currentColor"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
                </svg>
              </button>

              {!isCollapsed && (
                <div className="border-t border-gray-100 px-6 pb-4 pt-4">
                  {editMode ? (
                    <div className="space-y-3">
                      {section.entries.map((entry, idx) => (
                        <div key={entry.id} className="flex gap-2">
                          <div className="flex flex-col gap-1">
                            <button
                              onClick={() => moveEntry(section.id, entry.id, "up")}
                              disabled={idx === 0}
                              className="rounded p-0.5 text-gray-400 hover:text-gray-600 disabled:opacity-30"
                              aria-label="Move up"
                            >
                              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" d="m4.5 15.75 7.5-7.5 7.5 7.5" />
                              </svg>
                            </button>
                            <button
                              onClick={() => moveEntry(section.id, entry.id, "down")}
                              disabled={idx === section.entries.length - 1}
                              className="rounded p-0.5 text-gray-400 hover:text-gray-600 disabled:opacity-30"
                              aria-label="Move down"
                            >
                              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
                              </svg>
                            </button>
                          </div>
                          <textarea
                            value={entry.content}
                            onChange={(e) => updateEntry(section.id, entry.id, e.target.value)}
                            rows={3}
                            className="flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                            placeholder={`Enter ${section.title.toLowerCase()} details...`}
                          />
                          <button
                            onClick={() => removeEntry(section.id, entry.id)}
                            disabled={section.entries.length <= 1}
                            className="self-start rounded p-1 text-gray-400 hover:text-red-600 disabled:opacity-30"
                            aria-label="Remove entry"
                          >
                            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
                            </svg>
                          </button>
                        </div>
                      ))}
                      <button
                        onClick={() => addEntry(section.id)}
                        className="mt-2 rounded-lg border border-dashed border-gray-300 px-3 py-2 text-sm text-gray-500 hover:border-gray-400 hover:text-gray-700"
                      >
                        + Add entry
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {section.entries.map((entry) => (
                        <p key={entry.id} className="text-sm text-gray-700">
                          {entry.content || (
                            <span className="italic text-gray-400">No content yet</span>
                          )}
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
