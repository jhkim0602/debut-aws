"""Session lifecycle manager with timeout, checkpoint scheduling, and resume.

Coordinates session creation, lookup, checkpoint intervals, inactivity
timeout, and session cleanup.
"""

import asyncio
import logging
import time
from typing import Any

from .checkpoint import Checkpoint, CheckpointStore, create_checkpoint_from_session
from .config import settings
from .session import InterviewSession, QuestionRecord, SessionState

logger = logging.getLogger(__name__)


class SessionManager:
    """Manages active interview sessions with lifecycle controls.

    Responsibilities:
    - Session registry (create, lookup, remove)
    - Periodic checkpoint saves
    - Inactivity timeout detection and auto-end
    - Resume from checkpoint
    """

    def __init__(
        self,
        checkpoint_store: CheckpointStore | None = None,
        checkpoint_interval_seconds: float | None = None,
        inactivity_timeout_seconds: float | None = None,
    ) -> None:
        self._sessions: dict[str, InterviewSession] = {}
        self._last_activity: dict[str, float] = {}
        self._conversation_histories: dict[str, list[dict[str, str]]] = {}
        self._checkpoint_store = checkpoint_store or CheckpointStore()
        self._checkpoint_interval = (
            checkpoint_interval_seconds
            if checkpoint_interval_seconds is not None
            else settings.checkpoint_interval_seconds
        )
        self._inactivity_timeout = (
            inactivity_timeout_seconds
            if inactivity_timeout_seconds is not None
            else settings.session_timeout_seconds
        )
        self._cleanup_task: asyncio.Task | None = None

    def start_background_tasks(self) -> None:
        """Start background cleanup and checkpoint tasks."""
        if self._cleanup_task is None or self._cleanup_task.done():
            self._cleanup_task = asyncio.create_task(self._cleanup_loop())

    def stop_background_tasks(self) -> None:
        """Stop background tasks."""
        if self._cleanup_task and not self._cleanup_task.done():
            self._cleanup_task.cancel()

    def create_session(
        self, user_id: str, interview_type: str = "behavioral"
    ) -> InterviewSession:
        """Create and register a new session."""
        session = InterviewSession(user_id=user_id, interview_type=interview_type)
        self._sessions[session.session_id] = session
        self._last_activity[session.session_id] = time.time()
        self._conversation_histories[session.session_id] = []
        logger.info(
            "Session created: id=%s user=%s type=%s",
            session.session_id,
            user_id,
            interview_type,
        )
        return session

    def get_session(self, session_id: str) -> InterviewSession | None:
        """Retrieve an active session by ID."""
        return self._sessions.get(session_id)

    def get_user_active_session(self, user_id: str) -> InterviewSession | None:
        """Find an active (non-terminal) session for a user."""
        for session in self._sessions.values():
            if session.user_id == user_id and not session.is_terminal:
                return session
        return None

    def record_activity(self, session_id: str) -> None:
        """Update last activity timestamp for a session."""
        self._last_activity[session_id] = time.time()

    def get_conversation_history(
        self, session_id: str
    ) -> list[dict[str, str]]:
        """Get the Bedrock conversation history for a session."""
        return self._conversation_histories.get(session_id, [])

    def append_conversation(
        self, session_id: str, role: str, content: str
    ) -> None:
        """Append a message to the session's conversation history."""
        if session_id not in self._conversation_histories:
            self._conversation_histories[session_id] = []
        self._conversation_histories[session_id].append(
            {"role": role, "content": content}
        )

    async def checkpoint_session(self, session_id: str) -> None:
        """Save a checkpoint for the given session."""
        session = self._sessions.get(session_id)
        if not session:
            return

        history = self._conversation_histories.get(session_id, [])
        checkpoint = create_checkpoint_from_session(session, history)
        await self._checkpoint_store.save(checkpoint)
        logger.debug("Checkpoint saved for session=%s", session_id)

    async def restore_session(
        self, session_id: str, user_id: str
    ) -> InterviewSession | None:
        """Restore a session from its latest checkpoint.

        Returns the restored InterviewSession or None if no checkpoint found.
        Only restores if the session belongs to the requesting user and is
        in a resumable state.
        """
        checkpoint = await self._checkpoint_store.get_latest(session_id)
        if not checkpoint:
            logger.info("No checkpoint found for session=%s", session_id)
            return None

        if checkpoint.user_id != user_id:
            logger.warning(
                "User mismatch on restore: checkpoint.user=%s, requesting=%s",
                checkpoint.user_id,
                user_id,
            )
            return None

        # Only resume from in_progress or paused
        if checkpoint.state not in (
            SessionState.IN_PROGRESS.value,
            SessionState.PAUSED.value,
        ):
            logger.info(
                "Session %s in terminal state %s, cannot resume",
                session_id,
                checkpoint.state,
            )
            return None

        # Reconstruct session
        session = InterviewSession(
            user_id=checkpoint.user_id,
            interview_type=checkpoint.interview_type,
        )
        session.session_id = checkpoint.session_id
        session.state = SessionState(checkpoint.state)
        session.created_at = checkpoint.created_at
        session.started_at = checkpoint.started_at
        session.metadata = checkpoint.metadata

        # Restore questions
        for q_data in checkpoint.questions:
            record = QuestionRecord(
                question_id=q_data["question_id"],
                question_text=q_data["question_text"],
                answer_transcript=q_data["answer_transcript"],
                feedback=q_data["feedback"],
                started_at=q_data["started_at"],
                completed_at=q_data["completed_at"],
            )
            session.questions.append(record)

        session.current_question_index = checkpoint.current_question_index

        # Register restored session
        self._sessions[session.session_id] = session
        self._last_activity[session.session_id] = time.time()
        self._conversation_histories[session.session_id] = (
            checkpoint.conversation_history
        )

        logger.info(
            "Session restored: id=%s state=%s questions=%d",
            session.session_id,
            session.state.value,
            len(session.questions),
        )
        return session

    async def get_resumable_sessions(self, user_id: str) -> list[dict[str, Any]]:
        """List sessions available for resume by a user."""
        session_ids = await self._checkpoint_store.get_user_sessions(user_id)
        resumable = []
        for sid in session_ids:
            cp = await self._checkpoint_store.get_latest(sid)
            if cp and cp.state in (
                SessionState.IN_PROGRESS.value,
                SessionState.PAUSED.value,
            ):
                resumable.append({
                    "session_id": sid,
                    "interview_type": cp.interview_type,
                    "state": cp.state,
                    "question_count": len(cp.questions),
                    "last_checkpoint": cp.timestamp,
                })
        return resumable

    async def end_session(self, session_id: str) -> None:
        """End a session and clean up resources."""
        session = self._sessions.get(session_id)
        if session and not session.is_terminal:
            session.complete()

        # Final checkpoint before cleanup
        await self.checkpoint_session(session_id)
        self._remove_session(session_id)

    async def cancel_session(self, session_id: str) -> None:
        """Cancel a session (disconnect, error, etc)."""
        session = self._sessions.get(session_id)
        if session and not session.is_terminal:
            # Save checkpoint before cancel so resume is possible
            await self.checkpoint_session(session_id)
            session.cancel()

        self._remove_session(session_id)

    def _remove_session(self, session_id: str) -> None:
        """Remove session from active tracking (keeps checkpoint)."""
        self._sessions.pop(session_id, None)
        self._last_activity.pop(session_id, None)
        self._conversation_histories.pop(session_id, None)

    async def _cleanup_loop(self) -> None:
        """Background loop: check for timed-out sessions and trigger checkpoints."""
        try:
            while True:
                await asyncio.sleep(min(self._checkpoint_interval, 30.0))
                await self._check_timeouts()
                await self._periodic_checkpoints()
        except asyncio.CancelledError:
            pass

    async def _check_timeouts(self) -> None:
        """Cancel sessions that exceeded inactivity timeout."""
        now = time.time()
        timed_out = []
        for session_id, last_active in list(self._last_activity.items()):
            session = self._sessions.get(session_id)
            if not session or session.is_terminal:
                continue
            if now - last_active > self._inactivity_timeout:
                timed_out.append(session_id)

        for session_id in timed_out:
            logger.warning("Session %s timed out due to inactivity", session_id)
            session = self._sessions.get(session_id)
            if session and not session.is_terminal:
                # Save checkpoint before timeout so user can resume
                await self.checkpoint_session(session_id)
                session.cancel()
            self._remove_session(session_id)

    async def _periodic_checkpoints(self) -> None:
        """Save checkpoints for all active sessions."""
        for session_id, session in list(self._sessions.items()):
            if not session.is_terminal:
                await self.checkpoint_session(session_id)

    @property
    def active_session_count(self) -> int:
        """Number of currently active sessions."""
        return sum(
            1 for s in self._sessions.values() if not s.is_terminal
        )

    @property
    def checkpoint_store(self) -> CheckpointStore:
        """Access the underlying checkpoint store."""
        return self._checkpoint_store
