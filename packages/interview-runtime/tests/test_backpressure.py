"""Unit tests for the outbound backpressure system."""

import time

import pytest

from src.backpressure import BackpressureGuard, MessagePriority, _TYPE_PRIORITY


class TestMessagePriority:
    """Verify priority assignment for message types."""

    def test_critical_messages(self):
        assert _TYPE_PRIORITY["error"] == MessagePriority.CRITICAL
        assert _TYPE_PRIORITY["session_ended"] == MessagePriority.CRITICAL
        assert _TYPE_PRIORITY["checkpoint_saved"] == MessagePriority.CRITICAL

    def test_high_messages(self):
        assert _TYPE_PRIORITY["question"] == MessagePriority.HIGH
        assert _TYPE_PRIORITY["feedback"] == MessagePriority.HIGH
        assert _TYPE_PRIORITY["session_started"] == MessagePriority.HIGH

    def test_normal_messages(self):
        assert _TYPE_PRIORITY["audio"] == MessagePriority.NORMAL
        assert _TYPE_PRIORITY["question_chunk"] == MessagePriority.NORMAL
        assert _TYPE_PRIORITY["feedback_chunk"] == MessagePriority.NORMAL

    def test_low_messages(self):
        assert _TYPE_PRIORITY["transcript_partial"] == MessagePriority.LOW

    def test_priority_ordering(self):
        assert MessagePriority.LOW < MessagePriority.NORMAL
        assert MessagePriority.NORMAL < MessagePriority.HIGH
        assert MessagePriority.HIGH < MessagePriority.CRITICAL


class TestBackpressureGuard:
    """Verify backpressure guard behavior."""

    def test_allows_messages_under_watermark(self):
        guard = BackpressureGuard(max_pending=100, high_watermark=0.8)
        assert guard.should_send({"type": "question", "text": "test"}) is True
        assert guard.is_backpressured is False

    def test_critical_always_passes(self):
        guard = BackpressureGuard(
            max_pending=10, high_watermark=0.5, window_seconds=1.0
        )
        # Fill beyond high watermark
        for _ in range(10):
            guard.should_send({"type": "question", "text": "fill"})

        # Force backpressure
        guard._is_backpressured = True

        # Critical still passes
        assert guard.should_send({"type": "error", "message": "fail"}) is True
        assert guard.should_send({"type": "session_ended", "state": "done"}) is True

    def test_drops_low_priority_under_backpressure(self):
        guard = BackpressureGuard(
            max_pending=10, high_watermark=0.5, low_watermark=0.2, window_seconds=10.0
        )
        # Trigger backpressure by sending many messages (high_watermark=5, low_watermark=2)
        for _ in range(6):
            guard.should_send({"type": "question", "text": "fill"})

        assert guard.is_backpressured is True

        # LOW priority should be dropped
        result = guard.should_send({"type": "transcript_partial", "text": "p"})
        assert result is False

    def test_allows_high_priority_under_backpressure(self):
        guard = BackpressureGuard(
            max_pending=10, high_watermark=0.5, low_watermark=0.2, window_seconds=10.0
        )
        # Trigger backpressure
        for _ in range(6):
            guard.should_send({"type": "question", "text": "fill"})

        assert guard.is_backpressured is True

        # HIGH priority still passes (only LOW is dropped)
        result = guard.should_send({"type": "question", "text": "important"})
        assert result is True

    def test_backpressure_releases(self):
        guard = BackpressureGuard(
            max_pending=10, high_watermark=0.8, low_watermark=0.3, window_seconds=0.1
        )
        # Trigger backpressure
        for _ in range(9):
            guard.should_send({"type": "question", "text": "fill"})

        assert guard.is_backpressured is True

        # Wait for window to expire
        time.sleep(0.15)

        # Next send should release backpressure (rate now 0 < low_watermark=3)
        guard.should_send({"type": "question", "text": "after"})
        assert guard.is_backpressured is False

    def test_stats(self):
        guard = BackpressureGuard(max_pending=50)
        guard.should_send({"type": "question", "text": "q1"})
        guard.should_send({"type": "feedback", "text": "f1"})

        stats = guard.stats
        assert stats["max_pending"] == 50
        assert stats["total_sent"] == 2
        assert stats["total_dropped"] == 0
        assert stats["is_backpressured"] is False

    def test_drop_counting(self):
        guard = BackpressureGuard(
            max_pending=5, high_watermark=0.4, low_watermark=0.1, window_seconds=10.0
        )
        # Trigger backpressure (high_watermark = 2, low_watermark = 0)
        for _ in range(3):
            guard.should_send({"type": "question", "text": "fill"})

        assert guard.is_backpressured is True

        # Drop low-priority messages
        guard.should_send({"type": "transcript_partial", "text": "drop1"})
        guard.should_send({"type": "transcript_partial", "text": "drop2"})

        assert guard.stats["total_dropped"] == 2

    def test_unknown_type_defaults_to_normal(self):
        guard = BackpressureGuard(max_pending=100)
        result = guard.should_send({"type": "unknown_type", "data": "x"})
        assert result is True

    def test_current_rate_tracking(self):
        guard = BackpressureGuard(max_pending=100, window_seconds=5.0)
        guard.should_send({"type": "question", "text": "q1"})
        guard.should_send({"type": "question", "text": "q2"})
        guard.should_send({"type": "question", "text": "q3"})
        assert guard.current_rate == 3

    def test_rate_decays_with_time(self):
        guard = BackpressureGuard(max_pending=100, window_seconds=0.1)
        guard.should_send({"type": "question", "text": "q1"})
        guard.should_send({"type": "question", "text": "q2"})
        time.sleep(0.15)
        assert guard.current_rate == 0
