"""Unit tests for the checkpoint system."""

import pytest

from src.checkpoint import (
    Checkpoint,
    CheckpointStore,
    create_checkpoint_from_session,
)
from src.session import InterviewSession


class TestCheckpointSerialization:
    """Verify checkpoint serialization round-trips."""

    def test_to_json_and_from_json(self):
        cp = Checkpoint(
            session_id="sess-1",
            user_id="user-1",
            state="in_progress",
            interview_type="behavioral",
            questions=[
                {
                    "question_id": "q1",
                    "question_text": "질문입니다",
                    "answer_transcript": "답변",
                    "feedback": "좋습니다",
                    "started_at": 1000.0,
                    "completed_at": 1010.0,
                }
            ],
            current_question_index=0,
            conversation_history=[
                {"role": "assistant", "content": "질문입니다"},
                {"role": "user", "content": "답변"},
            ],
            metadata={"context": "백엔드 개발"},
            created_at=900.0,
            started_at=950.0,
        )

        json_str = cp.to_json()
        restored = Checkpoint.from_json(json_str)

        assert restored.session_id == "sess-1"
        assert restored.user_id == "user-1"
        assert restored.state == "in_progress"
        assert restored.interview_type == "behavioral"
        assert len(restored.questions) == 1
        assert restored.questions[0]["question_text"] == "질문입니다"
        assert restored.current_question_index == 0
        assert len(restored.conversation_history) == 2
        assert restored.metadata["context"] == "백엔드 개발"
        assert restored.created_at == 900.0
        assert restored.started_at == 950.0

    def test_empty_checkpoint_serialization(self):
        cp = Checkpoint(session_id="s", user_id="u")
        restored = Checkpoint.from_json(cp.to_json())
        assert restored.session_id == "s"
        assert restored.questions == []
        assert restored.conversation_history == []

    def test_korean_content_preserved(self):
        cp = Checkpoint(
            session_id="s1",
            user_id="u1",
            state="in_progress",
            interview_type="technical",
            questions=[
                {
                    "question_id": "q1",
                    "question_text": "React와 Vue의 차이점을 설명해 주세요.",
                    "answer_transcript": "React는 라이브러리이고 Vue는 프레임워크입니다.",
                    "feedback": "핵심을 잘 짚었습니다.",
                    "started_at": 0.0,
                    "completed_at": 0.0,
                }
            ],
            current_question_index=0,
        )
        restored = Checkpoint.from_json(cp.to_json())
        assert "React와 Vue" in restored.questions[0]["question_text"]
        assert "라이브러리" in restored.questions[0]["answer_transcript"]


class TestCheckpointStore:
    """Verify checkpoint store operations."""

    @pytest.fixture
    def store(self):
        return CheckpointStore(max_checkpoints_per_session=3)

    @pytest.mark.asyncio
    async def test_save_and_get_latest(self, store):
        cp = Checkpoint(session_id="s1", user_id="u1", state="in_progress")
        await store.save(cp)
        latest = await store.get_latest("s1")
        assert latest is not None
        assert latest.session_id == "s1"

    @pytest.mark.asyncio
    async def test_get_latest_returns_none_for_unknown(self, store):
        result = await store.get_latest("nonexistent")
        assert result is None

    @pytest.mark.asyncio
    async def test_eviction_when_over_max(self, store):
        for i in range(5):
            cp = Checkpoint(
                session_id="s1", user_id="u1", timestamp=float(i)
            )
            await store.save(cp)

        all_cps = await store.get_all("s1")
        assert len(all_cps) == 3
        # Should keep the most recent
        assert all_cps[-1].timestamp == 4.0
        assert all_cps[0].timestamp == 2.0

    @pytest.mark.asyncio
    async def test_delete_session(self, store):
        cp = Checkpoint(session_id="s1", user_id="u1")
        await store.save(cp)
        await store.delete("s1")
        assert await store.get_latest("s1") is None

    @pytest.mark.asyncio
    async def test_get_user_sessions(self, store):
        await store.save(Checkpoint(session_id="s1", user_id="u1"))
        await store.save(Checkpoint(session_id="s2", user_id="u1"))
        await store.save(Checkpoint(session_id="s3", user_id="u2"))

        sessions = await store.get_user_sessions("u1")
        assert set(sessions) == {"s1", "s2"}

    @pytest.mark.asyncio
    async def test_session_count(self, store):
        await store.save(Checkpoint(session_id="s1", user_id="u1"))
        await store.save(Checkpoint(session_id="s2", user_id="u2"))
        assert store.session_count == 2


class TestCreateCheckpointFromSession:
    """Verify checkpoint creation from live session."""

    def test_creates_checkpoint_with_all_fields(self):
        session = InterviewSession(user_id="user-1", interview_type="technical")
        session.start()
        q = session.add_question("테스트 질문")
        q.answer_transcript = "테스트 답변"
        q.feedback = "좋습니다"

        history = [
            {"role": "assistant", "content": "테스트 질문"},
            {"role": "user", "content": "테스트 답변"},
        ]
        cp = create_checkpoint_from_session(session, history)

        assert cp.session_id == session.session_id
        assert cp.user_id == "user-1"
        assert cp.state == "in_progress"
        assert cp.interview_type == "technical"
        assert len(cp.questions) == 1
        assert cp.questions[0]["question_text"] == "테스트 질문"
        assert cp.questions[0]["answer_transcript"] == "테스트 답변"
        assert cp.current_question_index == 0
        assert len(cp.conversation_history) == 2
        assert cp.started_at > 0

    def test_creates_checkpoint_without_history(self):
        session = InterviewSession(user_id="user-2")
        session.start()
        cp = create_checkpoint_from_session(session)
        assert cp.conversation_history == []

    def test_preserves_metadata(self):
        session = InterviewSession(user_id="user-3")
        session.metadata = {"context": "프론트엔드", "level": "senior"}
        cp = create_checkpoint_from_session(session)
        assert cp.metadata["context"] == "프론트엔드"
        assert cp.metadata["level"] == "senior"
