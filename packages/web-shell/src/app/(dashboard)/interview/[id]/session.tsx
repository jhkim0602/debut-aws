"use client";

import { useState } from "react";

export function InterviewSession({ interviewId }: { interviewId: string }) {
  const [connected, setConnected] = useState(false);

  function handleConnect() {
    // Placeholder: connect to interview WebSocket runtime
    setConnected(true);
  }

  return (
    <div className="rounded-xl border-2 border-dashed border-gray-300 bg-white p-8 text-center">
      {!connected ? (
        <div>
          <p className="text-gray-600">Ready to start the interview session?</p>
          <button
            onClick={handleConnect}
            className="mt-4 rounded-lg bg-blue-600 px-6 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            Start Session
          </button>
        </div>
      ) : (
        <div>
          <p className="text-green-600 font-medium">Connected to interview session</p>
          <p className="mt-2 text-sm text-gray-500">
            Interview runtime connected (ID: {interviewId})
          </p>
        </div>
      )}
    </div>
  );
}
