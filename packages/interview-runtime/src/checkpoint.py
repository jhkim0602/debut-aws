"""Checkpoint system for interview session persistence and resume.

Stores session snapshots at regular intervals and on state changes,
enabling resume after network disconnection or server restart.
"""

import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any

from .config import settings

logger = logging.getLogger(__name__)


@dataclass
class Checkpoint:
    """A serialized snapshot of session state at a point in time."""

    session_id: str
    user_id: str
    timestamp: float = field(default_factory=time.time)
    state: str = ""
    interview_type: str = ""
    questions: list[dict[str, Any]] = field(default_factory=list)
    current_question_index: int = -1
    conversation_history: list[dict[str, str]] = field(default_factory=list)
    metadata: dict[str, Any] = field(default_factory=dict)
    created_at: float = 0.0
    started_at: float = 0.0

    def to_json(self) -> str:
        """Serialize checkpoint to JSON string."""
        return json.dumps({
            "session_id": self.session_id,
            "user_id": self.user_id,
            "timestamp": self.timestamp,
            "state": self.state,
            "interview_type": self.interview_type,
            "questions": self.questions,
            "current_question_index": self.current_question_index,
            "conversation_history": self.conversation_history,
            "metadata": self.metadata,
            "created_at": self.created_at,
            "started_at": self.started_at,
        })

    @classmethod
    def from_json(cls, data: str) -> "Checkpoint":
        """Deserialize checkpoint from JSON string."""
        obj = json.loads(data)
        return cls(
            session_id=obj["session_id"],
            user_id=obj["user_id"],
            timestamp=obj["timestamp"],
            state=obj["state"],
            interview_type=obj["interview_type"],
            questions=obj["questions"],
            current_question_index=obj["current_question_index"],
            conversation_history=obj.get("conversation_history", []),
            metadata=obj.get("metadata", {}),
            created_at=obj.get("created_at", 0.0),
            started_at=obj.get("started_at", 0.0),
        )


class CheckpointStore:
    """In-memory checkpoint store with configurable retention.

    In production, this would be backed by DynamoDB or S3.
    The in-memory implementation supports the same interface for
    testing and single-instance deployment.
    """

    def __init__(self, max_checkpoints_per_session: int = 5) -> None:
        self._store: dict[str, list[Checkpoint]] = {}
        self._max_per_session = max_checkpoints_per_session

    async def save(self, checkpoint: Checkpoint) -> None:
        """Save a checkpoint, evicting oldest if over limit."""
        session_id = checkpoint.session_id
        if session_id not in self._store:
            self._store[session_id] = []

        self._store[session_id].append(checkpoint)

        # Evict oldest if over limit
        if len(self._store[session_id]) > self._max_per_session:
            self._store[session_id] = self._store[session_id][
                -self._max_per_session :
            ]

        logger.debug(
            "Checkpoint saved for session=%s (total=%d)",
            session_id,
            len(self._store[session_id]),
        )

    async def get_latest(self, session_id: str) -> Checkpoint | None:
        """Get the most recent checkpoint for a session."""
        checkpoints = self._store.get(session_id, [])
        if not checkpoints:
            return None
        return checkpoints[-1]

    async def get_all(self, session_id: str) -> list[Checkpoint]:
        """Get all checkpoints for a session (ordered oldest to newest)."""
        return list(self._store.get(session_id, []))

    async def delete(self, session_id: str) -> None:
        """Delete all checkpoints for a session (after completion)."""
        self._store.pop(session_id, None)
        logger.debug("Checkpoints deleted for session=%s", session_id)

    async def get_user_sessions(self, user_id: str) -> list[str]:
        """Get all session IDs with checkpoints for a user."""
        result = []
        for session_id, checkpoints in self._store.items():
            if checkpoints and checkpoints[-1].user_id == user_id:
                result.append(session_id)
        return result

    @property
    def session_count(self) -> int:
        """Number of sessions with stored checkpoints."""
        return len(self._store)


def create_checkpoint_from_session(
    session: Any,
    conversation_history: list[dict[str, str]] | None = None,
) -> Checkpoint:
    """Create a Checkpoint from an InterviewSession instance.

    Args:
        session: InterviewSession instance.
        conversation_history: Optional Bedrock conversation history for context continuity.
    """
    questions = []
    for q in session.questions:
        questions.append({
            "question_id": q.question_id,
            "question_text": q.question_text,
            "answer_transcript": q.answer_transcript,
            "feedback": q.feedback,
            "started_at": q.started_at,
            "completed_at": q.completed_at,
        })

    return Checkpoint(
        session_id=session.session_id,
        user_id=session.user_id,
        state=session.state.value,
        interview_type=session.interview_type,
        questions=questions,
        current_question_index=session.current_question_index,
        conversation_history=conversation_history or [],
        metadata=session.metadata,
        created_at=session.created_at,
        started_at=session.started_at,
    )
