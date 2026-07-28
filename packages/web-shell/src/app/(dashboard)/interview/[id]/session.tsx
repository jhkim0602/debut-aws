"use client";

import { useState, useRef, useEffect, useCallback } from "react";

interface Message {
  id: string;
  role: "interviewer" | "user";
  content: string;
  timestamp: Date;
}

type ConnectionStatus = "connected" | "disconnected" | "reconnecting";

interface InterviewSessionProps {
  interviewId: string;
  onComplete?: () => void;
}

export function InterviewSession({ interviewId, onComplete }: InterviewSessionProps) {
  const [status, setStatus] = useState<ConnectionStatus>("disconnected");
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [sessionStarted, setSessionStarted] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Auto-scroll to latest message
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  // Timer
  useEffect(() => {
    if (sessionStarted) {
      timerRef.current = setInterval(() => {
        setElapsedSeconds((s) => s + 1);
      }, 1000);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [sessionStarted]);

  function formatTime(seconds: number): string {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  }

  function handleStart() {
    setSessionStarted(true);
    setStatus("connected");
    // Simulate initial interviewer question
    setMessages([
      {
        id: "1",
        role: "interviewer",
        content:
          "Welcome to your practice session. Let's begin. Tell me about a challenging project you've worked on recently.",
        timestamp: new Date(),
      },
    ]);
  }

  const handleSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      if (!input.trim() || status !== "connected") return;

      const userMessage: Message = {
        id: `user-${Date.now()}`,
        role: "user",
        content: input.trim(),
        timestamp: new Date(),
      };
      setMessages((prev) => [...prev, userMessage]);
      setInput("");

      // Simulate interviewer follow-up after delay
      setTimeout(() => {
        const followUp: Message = {
          id: `interviewer-${Date.now()}`,
          role: "interviewer",
          content:
            "That's interesting. Can you tell me more about the specific technical challenges you faced and how you overcame them?",
          timestamp: new Date(),
        };
        setMessages((prev) => [...prev, followUp]);
      }, 1500);
    },
    [input, status]
  );

  function handleEndInterview() {
    setStatus("disconnected");
    setSessionStarted(false);
    if (timerRef.current) clearInterval(timerRef.current);
    onComplete?.();
  }

  const statusColors: Record<ConnectionStatus, string> = {
    connected: "bg-green-400",
    disconnected: "bg-gray-400",
    reconnecting: "bg-yellow-400",
  };

  const statusLabels: Record<ConnectionStatus, string> = {
    connected: "Connected",
    disconnected: "Disconnected",
    reconnecting: "Reconnecting...",
  };

  if (!sessionStarted) {
    return (
      <div className="rounded-xl border-2 border-dashed border-gray-300 bg-white p-8 text-center">
        <p className="text-gray-600">Ready to start the interview session?</p>
        <p className="mt-1 text-xs text-gray-400">
          Session ID: {interviewId}
        </p>
        <button
          onClick={handleStart}
          className="mt-4 rounded-lg bg-green-600 px-6 py-2 text-sm font-medium text-white hover:bg-green-700"
        >
          Start Session
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-gray-200 bg-white shadow-sm">
      {/* Status bar */}
      <div className="flex items-center justify-between border-b border-gray-200 px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <div className={`h-2 w-2 rounded-full ${statusColors[status]}`} />
            <span className="text-xs font-medium text-gray-600">
              {statusLabels[status]}
            </span>
          </div>
          <div className="h-4 w-px bg-gray-200" />
          <span className="font-mono text-sm text-gray-700">
            {formatTime(elapsedSeconds)}
          </span>
        </div>
        <div className="flex items-center gap-3">
          {/* Audio indicator placeholder */}
          <div className="flex items-center gap-1 rounded-full bg-gray-100 px-2 py-1">
            <svg className="h-4 w-4 text-gray-400" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 18.75a6 6 0 0 0 6-6v-1.5m-6 7.5a6 6 0 0 1-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 0 1-3-3V4.5a3 3 0 1 1 6 0v8.25a3 3 0 0 1-3 3Z" />
            </svg>
            <span className="text-xs text-gray-500">Mic</span>
          </div>
          <button
            onClick={handleEndInterview}
            className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700"
          >
            End Interview
          </button>
        </div>
      </div>

      {/* Transcript / Chat area */}
      <div className="h-96 overflow-y-auto p-4">
        {messages.length === 0 ? (
          <p className="text-center text-sm text-gray-400">
            Waiting for the session to begin...
          </p>
        ) : (
          <div className="space-y-4">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`max-w-[75%] rounded-lg px-4 py-3 ${
                    msg.role === "user"
                      ? "bg-blue-600 text-white"
                      : "bg-gray-100 text-gray-800"
                  }`}
                >
                  <p className="text-sm">{msg.content}</p>
                  <p
                    className={`mt-1 text-[10px] ${
                      msg.role === "user" ? "text-blue-200" : "text-gray-400"
                    }`}
                  >
                    {msg.timestamp.toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </p>
                </div>
              </div>
            ))}
            <div ref={messagesEndRef} />
          </div>
        )}
      </div>

      {/* Input area */}
      <form
        onSubmit={handleSubmit}
        className="border-t border-gray-200 p-4"
      >
        <div className="flex gap-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSubmit(e);
              }
            }}
            placeholder="Type your answer..."
            disabled={status !== "connected"}
            rows={2}
            className="flex-1 resize-none rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:bg-gray-50 disabled:text-gray-400"
          />
          <button
            type="submit"
            disabled={!input.trim() || status !== "connected"}
            className="self-end rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            Send
          </button>
        </div>
      </form>
    </div>
  );
}
