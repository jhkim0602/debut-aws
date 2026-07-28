"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import { apiClient } from "@/lib/api-client";

interface CoverLetterEditorProps {
  coverLetterId: string;
  editMode: boolean;
  company: string;
  jobTitle: string;
}

export function CoverLetterEditor({
  coverLetterId,
  editMode,
  company,
  jobTitle,
}: CoverLetterEditorProps) {
  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [lastSaved, setLastSaved] = useState<Date | null>(null);
  const [aiAssisting, setAiAssisting] = useState(false);
  const [hasChanges, setHasChanges] = useState(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const wordCount = content.trim() ? content.trim().split(/\s+/).length : 0;
  const charCount = content.length;

  const saveContent = useCallback(
    async (text: string) => {
      setSaving(true);
      try {
        await apiClient(`/cover-letters/${coverLetterId}/content`, {
          method: "PUT",
          body: JSON.stringify({ content: text }),
        });
        setSavedContent(text);
        setLastSaved(new Date());
        setHasChanges(false);
      } catch {
        // Silent failure - user sees the saving indicator not update
      } finally {
        setSaving(false);
      }
    },
    [coverLetterId]
  );

  const scheduleSave = useCallback(
    (text: string) => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = setTimeout(() => {
        saveContent(text);
      }, 2000);
    },
    [saveContent]
  );

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  function handleChange(value: string) {
    setContent(value);
    setHasChanges(value !== savedContent);
    scheduleSave(value);
  }

  function handleDiscard() {
    setContent(savedContent);
    setHasChanges(false);
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
    }
  }

  async function handleSaveNow() {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
    }
    await saveContent(content);
  }

  async function handleAiAssist() {
    setAiAssisting(true);
    try {
      const result = await apiClient<{ content: string }>(
        `/cover-letters/${coverLetterId}/ai-assist`,
        {
          method: "POST",
          body: JSON.stringify({ currentContent: content, company, jobTitle }),
        }
      );
      setContent(result.content);
      setHasChanges(true);
      scheduleSave(result.content);
    } catch {
      // AI assist failed silently
    } finally {
      setAiAssisting(false);
    }
  }

  if (!editMode) {
    return (
      <div className="rounded-xl bg-white p-8 shadow-sm">
        <div className="prose max-w-none">
          {content ? (
            <div className="whitespace-pre-wrap text-sm leading-relaxed text-gray-700">
              {content}
            </div>
          ) : (
            <p className="italic text-gray-400">
              No content yet. Click Edit to start writing your cover letter.
            </p>
          )}
        </div>
        {content && (
          <div className="mt-4 border-t border-gray-100 pt-3 text-xs text-gray-400">
            {wordCount} words &middot; {charCount} characters
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-xl bg-white shadow-sm">
      <div className="flex items-center justify-between border-b border-gray-100 px-6 py-3">
        <div className="flex items-center gap-3">
          <span className="text-xs text-gray-400">
            {saving
              ? "Saving..."
              : lastSaved
                ? `Saved ${lastSaved.toLocaleTimeString()}`
                : hasChanges
                  ? "Unsaved changes"
                  : ""}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={handleAiAssist}
            disabled={aiAssisting}
            className="rounded-lg border border-purple-300 px-3 py-1.5 text-xs font-medium text-purple-700 hover:bg-purple-50 disabled:opacity-50"
          >
            {aiAssisting ? "AI Working..." : "AI Assist"}
          </button>
          {hasChanges && (
            <>
              <button
                onClick={handleDiscard}
                className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-50"
              >
                Discard
              </button>
              <button
                onClick={handleSaveNow}
                disabled={saving}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                Save Now
              </button>
            </>
          )}
        </div>
      </div>

      <div className="p-6">
        <textarea
          value={content}
          onChange={(e) => handleChange(e.target.value)}
          rows={20}
          className="block w-full resize-y rounded-lg border border-gray-300 px-4 py-3 text-sm leading-relaxed text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          placeholder={`Dear Hiring Manager at ${company},\n\nI am writing to express my interest in the ${jobTitle} position...`}
        />
      </div>

      <div className="flex items-center justify-between border-t border-gray-100 px-6 py-3">
        <span className="text-xs text-gray-400">
          {wordCount} words &middot; {charCount} characters
        </span>
        <span className="text-xs text-gray-400">Auto-saves after 2 seconds of inactivity</span>
      </div>
    </div>
  );
}
