"""Interview session state machine."""

import time
import uuid
from enum import Enum
from typing import Any

from pydantic import BaseModel, Field


class SessionState(str, Enum):
    WAITING = "waiting"
    IN_PROGRESS = "in_progress"
    PAUSED = "paused"
    COMPLETED = "completed"
    CANCELLED = "cancelled"


# Valid state transitions
_TRANSITIONS: dict[SessionState, set[SessionState]] = {
    SessionState.WAITING: {SessionState.IN_PROGRESS, SessionState.CANCELLED},
    SessionState.IN_PROGRESS: {
        SessionState.PAUSED,
        SessionState.COMPLETED,
        SessionState.CANCELLED,
    },
    SessionState.PAUSED: {
        SessionState.IN_PROGRESS,
        SessionState.COMPLETED,
        SessionState.CANCELLED,
    },
    SessionState.COMPLETED: set(),
    SessionState.CANCELLED: set(),
}


class QuestionRecord(BaseModel):
    """Record of a single question-answer exchange."""

    question_id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    question_text: str = ""
    answer_transcript: str = ""
    feedback: str = ""
    started_at: float = 0.0
    completed_at: float = 0.0


class InterviewSession:
    """Manages a single interview session lifecycle."""

    def __init__(self, user_id: str, interview_type: str = "behavioral") -> None:
        self.session_id: str = str(uuid.uuid4())
        self.user_id: str = user_id
        self.interview_type: str = interview_type
        self.state: SessionState = SessionState.WAITING
        self.questions: list[QuestionRecord] = []
        self.current_question_index: int = -1
        self.created_at: float = time.time()
        self.started_at: float = 0.0
        self.completed_at: float = 0.0
        self.metadata: dict[str, Any] = {}

    def transition(self, target: SessionState) -> None:
        """Attempt a state transition. Raises ValueError on invalid transition."""
        valid = _TRANSITIONS.get(self.state, set())
        if target not in valid:
            raise ValueError(
                f"Invalid transition: {self.state.value} -> {target.value}"
            )
        self.state = target

        if target == SessionState.IN_PROGRESS and self.started_at == 0.0:
            self.started_at = time.time()
        elif target in (SessionState.COMPLETED, SessionState.CANCELLED):
            self.completed_at = time.time()

    def start(self) -> None:
        """Start the interview session."""
        self.transition(SessionState.IN_PROGRESS)

    def pause(self) -> None:
        """Pause the interview."""
        self.transition(SessionState.PAUSED)

    def resume(self) -> None:
        """Resume from pause."""
        self.transition(SessionState.IN_PROGRESS)

    def complete(self) -> None:
        """Mark the interview as completed."""
        self.transition(SessionState.COMPLETED)

    def cancel(self) -> None:
        """Cancel the interview."""
        self.transition(SessionState.CANCELLED)

    def add_question(self, question_text: str) -> QuestionRecord:
        """Add a new question and advance the index."""
        record = QuestionRecord(question_text=question_text, started_at=time.time())
        self.questions.append(record)
        self.current_question_index = len(self.questions) - 1
        return record

    @property
    def current_question(self) -> QuestionRecord | None:
        if 0 <= self.current_question_index < len(self.questions):
            return self.questions[self.current_question_index]
        return None

    @property
    def is_terminal(self) -> bool:
        return self.state in (SessionState.COMPLETED, SessionState.CANCELLED)

    def to_dict(self) -> dict[str, Any]:
        return {
            "session_id": self.session_id,
            "user_id": self.user_id,
            "interview_type": self.interview_type,
            "state": self.state.value,
            "question_count": len(self.questions),
            "current_question_index": self.current_question_index,
            "created_at": self.created_at,
            "started_at": self.started_at,
            "completed_at": self.completed_at,
        }
