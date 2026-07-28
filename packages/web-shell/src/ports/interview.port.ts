/**
 * InterviewPort — interview runtime communication per components.md
 */
export type InterviewSessionState = "setup" | "ready" | "active" | "paused" | "ended" | "error";

export interface InterviewPort {
  sessionState: InterviewSessionState;
  permissions: { camera: boolean; microphone: boolean };
  pendingTurn: boolean;
  start(sessionId: string): Promise<void>;
  pause(): void;
  resume(): void;
  end(): Promise<void>;
  submitAnswer(answer: string): Promise<void>;
}

export type UseInterviewPort = () => InterviewPort;
