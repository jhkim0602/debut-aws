"""Unit tests for the session manager."""

import asyncio
import time

import pytest

from src.checkpoint import CheckpointStore
from src.session import InterviewSession, SessionState
from src.session_manager import SessionManager


@pytest.fixture
def store():
    return CheckpointStore(max_checkpoints_per_session=5)


@pytest.fixture
def manager(store):
    return SessionManager(
        checkpoint_store=store,
        checkpoint_interval_seconds=1.0,
        inactivity_timeout_seconds=5.0,
    )


class TestSessionCreation:
    """Verify session creation and lookup."""

    def test_create_session(self, manager):
        session = manager.create_session("user-1", "behavioral")
        assert session.user_id == "user-1"
        assert session.interview_type == "behavioral"
        assert session.state == SessionState.WAITING

    def test_get_session(self, manager):
        session = manager.create_session("user-1")
        found = manager.get_session(session.session_id)
        assert found is session

    def test_get_session_returns_none(self, manager):
        assert manager.get_session("nonexistent") is None

    def test_get_user_active_session(self, manager):
        session = manager.create_session("user-1")
        session.start()
        found = manager.get_user_active_session("user-1")
        assert found is session

    def test_get_user_active_session_ignores_terminal(self, manager):
        session = manager.create_session("user-1")
        session.start()
        session.complete()
        found = manager.get_user_active_session("user-1")
        assert found is None

    def test_active_session_count(self, manager):
        s1 = manager.create_session("user-1")
        s1.start()
        s2 = manager.create_session("user-2")
        s2.start()
        s3 = manager.create_session("user-3")
        s3.start()
        s3.complete()
        assert manager.active_session_count == 2


class TestConversationHistory:
    """Verify conversation history tracking."""

    def test_append_and_get(self, manager):
        session = manager.create_session("user-1")
        manager.append_conversation(session.session_id, "assistant", "질문")
        manager.append_conversation(session.session_id, "user", "답변")
        history = manager.get_conversation_history(session.session_id)
        assert len(history) == 2
        assert history[0] == {"role": "assistant", "content": "질문"}
        assert history[1] == {"role": "user", "content": "답변"}

    def test_get_empty_history(self, manager):
        history = manager.get_conversation_history("nonexistent")
        assert history == []


class TestCheckpointing:
    """Verify checkpoint save and restore."""

    @pytest.mark.asyncio
    async def test_checkpoint_session(self, manager, store):
        session = manager.create_session("user-1", "technical")
        session.start()
        session.add_question("첫 번째 질문")

        await manager.checkpoint_session(session.session_id)

        cp = await store.get_latest(session.session_id)
        assert cp is not None
        assert cp.state == "in_progress"
        assert len(cp.questions) == 1

    @pytest.mark.asyncio
    async def test_restore_session(self, manager, store):
        # Create and checkpoint
        session = manager.create_session("user-1", "behavioral")
        session.start()
        session.metadata["context"] = "백엔드 면접"
        q = session.add_question("경력을 소개해 주세요")
        q.answer_transcript = "5년 경력입니다"
        q.feedback = "간결합니다"
        manager.append_conversation(
            session.session_id, "assistant", "경력을 소개해 주세요"
        )
        manager.append_conversation(session.session_id, "user", "5년 경력입니다")

        await manager.checkpoint_session(session.session_id)
        original_id = session.session_id

        # Remove from active (simulate disconnect)
        manager._remove_session(session.session_id)

        # Restore
        restored = await manager.restore_session(original_id, "user-1")
        assert restored is not None
        assert restored.session_id == original_id
        assert restored.state == SessionState.IN_PROGRESS
        assert restored.interview_type == "behavioral"
        assert len(restored.questions) == 1
        assert restored.questions[0].question_text == "경력을 소개해 주세요"
        assert restored.questions[0].answer_transcript == "5년 경력입니다"
        assert restored.metadata["context"] == "백엔드 면접"

        # Conversation history restored
        history = manager.get_conversation_history(original_id)
        assert len(history) == 2

    @pytest.mark.asyncio
    async def test_restore_fails_for_wrong_user(self, manager, store):
        session = manager.create_session("user-1")
        session.start()
        await manager.checkpoint_session(session.session_id)
        manager._remove_session(session.session_id)

        restored = await manager.restore_session(session.session_id, "user-2")
        assert restored is None

    @pytest.mark.asyncio
    async def test_restore_fails_for_terminal_state(self, manager, store):
        session = manager.create_session("user-1")
        session.start()
        session.complete()
        await manager.checkpoint_session(session.session_id)
        manager._remove_session(session.session_id)

        restored = await manager.restore_session(session.session_id, "user-1")
        assert restored is None

    @pytest.mark.asyncio
    async def test_restore_from_paused_state(self, manager, store):
        session = manager.create_session("user-1")
        session.start()
        session.pause()
        await manager.checkpoint_session(session.session_id)
        manager._remove_session(session.session_id)

        restored = await manager.restore_session(session.session_id, "user-1")
        assert restored is not None
        assert restored.state == SessionState.PAUSED

    @pytest.mark.asyncio
    async def test_restore_nonexistent_session(self, manager):
        restored = await manager.restore_session("nonexistent", "user-1")
        assert restored is None


class TestResumableSessions:
    """Verify listing of resumable sessions."""

    @pytest.mark.asyncio
    async def test_list_resumable_sessions(self, manager, store):
        # Active session
        s1 = manager.create_session("user-1", "behavioral")
        s1.start()
        await manager.checkpoint_session(s1.session_id)

        # Paused session
        s2 = manager.create_session("user-1", "technical")
        s2.start()
        s2.pause()
        await manager.checkpoint_session(s2.session_id)

        # Completed session (should not appear)
        s3 = manager.create_session("user-1", "behavioral")
        s3.start()
        s3.complete()
        await manager.checkpoint_session(s3.session_id)

        resumable = await manager.get_resumable_sessions("user-1")
        session_ids = {s["session_id"] for s in resumable}
        assert s1.session_id in session_ids
        assert s2.session_id in session_ids
        assert s3.session_id not in session_ids


class TestSessionEndAndCancel:
    """Verify end and cancel flows."""

    @pytest.mark.asyncio
    async def test_end_session(self, manager, store):
        session = manager.create_session("user-1")
        session.start()
        await manager.end_session(session.session_id)

        # Session should be removed from active
        assert manager.get_session(session.session_id) is None
        # But checkpoint should exist
        cp = await store.get_latest(session.session_id)
        assert cp is not None
        assert cp.state == "completed"

    @pytest.mark.asyncio
    async def test_cancel_session_saves_checkpoint(self, manager, store):
        session = manager.create_session("user-1")
        session.start()
        session.add_question("질문")

        await manager.cancel_session(session.session_id)

        # Checkpoint saved before cancel
        cp = await store.get_latest(session.session_id)
        assert cp is not None
        # The checkpoint saved before cancel has in_progress state
        # (cancel happens after checkpoint save)


class TestInactivityTimeout:
    """Verify timeout detection."""

    @pytest.mark.asyncio
    async def test_timeout_cancels_inactive_session(self):
        store = CheckpointStore()
        manager = SessionManager(
            checkpoint_store=store,
            checkpoint_interval_seconds=0.1,
            inactivity_timeout_seconds=0.2,
        )

        session = manager.create_session("user-1")
        session.start()
        sid = session.session_id

        # Manually trigger timeout check after delay
        await asyncio.sleep(0.3)
        await manager._check_timeouts()

        # Session should be removed
        assert manager.get_session(sid) is None
        # But checkpoint should exist for resume
        cp = await store.get_latest(sid)
        assert cp is not None

    @pytest.mark.asyncio
    async def test_activity_resets_timeout(self):
        store = CheckpointStore()
        manager = SessionManager(
            checkpoint_store=store,
            checkpoint_interval_seconds=10.0,
            inactivity_timeout_seconds=0.5,
        )

        session = manager.create_session("user-1")
        session.start()

        # Record activity before timeout
        await asyncio.sleep(0.3)
        manager.record_activity(session.session_id)

        await asyncio.sleep(0.3)
        await manager._check_timeouts()

        # Should still be active
        assert manager.get_session(session.session_id) is not None
