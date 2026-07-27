"""Unit tests for InterviewSession state machine."""

import pytest

from src.session import InterviewSession, SessionState


class TestSessionStateTransitions:
    """Verify valid and invalid state transitions."""

    def test_initial_state_is_waiting(self):
        session = InterviewSession(user_id="user-1")
        assert session.state == SessionState.WAITING

    def test_start_transitions_to_in_progress(self):
        session = InterviewSession(user_id="user-1")
        session.start()
        assert session.state == SessionState.IN_PROGRESS
        assert session.started_at > 0

    def test_pause_from_in_progress(self):
        session = InterviewSession(user_id="user-1")
        session.start()
        session.pause()
        assert session.state == SessionState.PAUSED

    def test_resume_from_paused(self):
        session = InterviewSession(user_id="user-1")
        session.start()
        session.pause()
        session.resume()
        assert session.state == SessionState.IN_PROGRESS

    def test_complete_from_in_progress(self):
        session = InterviewSession(user_id="user-1")
        session.start()
        session.complete()
        assert session.state == SessionState.COMPLETED
        assert session.completed_at > 0

    def test_complete_from_paused(self):
        session = InterviewSession(user_id="user-1")
        session.start()
        session.pause()
        session.complete()
        assert session.state == SessionState.COMPLETED

    def test_cancel_from_waiting(self):
        session = InterviewSession(user_id="user-1")
        session.cancel()
        assert session.state == SessionState.CANCELLED

    def test_cancel_from_in_progress(self):
        session = InterviewSession(user_id="user-1")
        session.start()
        session.cancel()
        assert session.state == SessionState.CANCELLED
        assert session.completed_at > 0

    def test_cancel_from_paused(self):
        session = InterviewSession(user_id="user-1")
        session.start()
        session.pause()
        session.cancel()
        assert session.state == SessionState.CANCELLED

    def test_invalid_start_from_completed(self):
        session = InterviewSession(user_id="user-1")
        session.start()
        session.complete()
        with pytest.raises(ValueError, match="Invalid transition"):
            session.start()

    def test_invalid_pause_from_waiting(self):
        session = InterviewSession(user_id="user-1")
        with pytest.raises(ValueError, match="Invalid transition"):
            session.pause()

    def test_invalid_resume_from_in_progress(self):
        session = InterviewSession(user_id="user-1")
        session.start()
        with pytest.raises(ValueError, match="Invalid transition"):
            session.resume()

    def test_no_transition_from_cancelled(self):
        session = InterviewSession(user_id="user-1")
        session.cancel()
        with pytest.raises(ValueError):
            session.start()

    def test_is_terminal_completed(self):
        session = InterviewSession(user_id="user-1")
        session.start()
        session.complete()
        assert session.is_terminal is True

    def test_is_terminal_cancelled(self):
        session = InterviewSession(user_id="user-1")
        session.cancel()
        assert session.is_terminal is True

    def test_not_terminal_in_progress(self):
        session = InterviewSession(user_id="user-1")
        session.start()
        assert session.is_terminal is False


class TestSessionQuestionManagement:
    """Verify question tracking within a session."""

    def test_add_question(self):
        session = InterviewSession(user_id="user-1")
        session.start()
        record = session.add_question("첫 번째 질문입니다.")
        assert record.question_text == "첫 번째 질문입니다."
        assert session.current_question_index == 0
        assert session.current_question is record

    def test_add_multiple_questions(self):
        session = InterviewSession(user_id="user-1")
        session.start()
        session.add_question("질문 1")
        session.add_question("질문 2")
        session.add_question("질문 3")
        assert len(session.questions) == 3
        assert session.current_question_index == 2
        assert session.current_question.question_text == "질문 3"

    def test_current_question_none_initially(self):
        session = InterviewSession(user_id="user-1")
        assert session.current_question is None

    def test_to_dict(self):
        session = InterviewSession(user_id="user-1", interview_type="technical")
        session.start()
        session.add_question("테스트 질문")

        d = session.to_dict()
        assert d["user_id"] == "user-1"
        assert d["interview_type"] == "technical"
        assert d["state"] == "in_progress"
        assert d["question_count"] == 1
        assert d["current_question_index"] == 0
