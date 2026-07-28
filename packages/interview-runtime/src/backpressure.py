"""Outbound backpressure and flow control for WebSocket consumers.

Handles slow consumers by tracking send rates and dropping
low-priority messages when the outbound rate exceeds capacity.
"""

import logging
import time
from collections import deque
from enum import IntEnum
from typing import Any

from .metrics import metrics

logger = logging.getLogger(__name__)


class MessagePriority(IntEnum):
    """Priority levels for outbound messages.

    Higher priority messages are kept when backpressure triggers drops.
    """

    LOW = 0  # Partial transcripts, progress updates
    NORMAL = 1  # Audio chunks, question chunks
    HIGH = 2  # Full questions, feedback, state changes
    CRITICAL = 3  # Errors, session end, checkpoint notifications


# Map message types to priorities
_TYPE_PRIORITY: dict[str, MessagePriority] = {
    "transcript_partial": MessagePriority.LOW,
    "question_chunk": MessagePriority.NORMAL,
    "feedback_chunk": MessagePriority.NORMAL,
    "audio": MessagePriority.NORMAL,
    "question": MessagePriority.HIGH,
    "feedback": MessagePriority.HIGH,
    "session_started": MessagePriority.HIGH,
    "session_paused": MessagePriority.HIGH,
    "session_resumed": MessagePriority.HIGH,
    "report": MessagePriority.HIGH,
    "transcript_final": MessagePriority.HIGH,
    "session_ended": MessagePriority.CRITICAL,
    "error": MessagePriority.CRITICAL,
    "checkpoint_saved": MessagePriority.CRITICAL,
    "session_restored": MessagePriority.CRITICAL,
}


class BackpressureGuard:
    """Guards outbound message flow against slow consumers.

    Strategy:
    - Tracks the rate of outbound messages in a sliding window.
    - When rate exceeds the configured max, enters backpressure mode.
    - In backpressure mode, LOW priority messages are dropped.
    - CRITICAL messages are never dropped.
    - Exits backpressure when rate drops below the low watermark.

    This is a synchronous check that happens before each send,
    avoiding the complexity of separate drain tasks.
    """

    def __init__(
        self,
        max_pending: int = 100,
        high_watermark: float = 0.8,
        low_watermark: float = 0.5,
        window_seconds: float = 5.0,
    ) -> None:
        self._max_pending = max_pending
        self._high_watermark = int(max_pending * high_watermark)
        self._low_watermark = int(max_pending * low_watermark)
        self._window_seconds = window_seconds
        self._send_timestamps: deque[float] = deque()
        self._is_backpressured = False
        self._total_sent: int = 0
        self._total_dropped: int = 0

    def should_send(self, message: dict[str, Any]) -> bool:
        """Check if a message should be sent or dropped.

        Returns True if the message should be sent, False if dropped.
        CRITICAL messages always return True.
        """
        msg_type = message.get("type", "")
        priority = _TYPE_PRIORITY.get(msg_type, MessagePriority.NORMAL)

        # Critical messages always pass through
        if priority == MessagePriority.CRITICAL:
            self._record_send()
            return True

        # Clean old timestamps
        now = time.time()
        while self._send_timestamps and (
            now - self._send_timestamps[0] > self._window_seconds
        ):
            self._send_timestamps.popleft()

        current_rate = len(self._send_timestamps)

        # Check watermarks
        if current_rate >= self._high_watermark and not self._is_backpressured:
            self._is_backpressured = True
            logger.warning(
                "Outbound backpressure activated (rate=%d/%d in %.1fs window)",
                current_rate,
                self._max_pending,
                self._window_seconds,
            )

        if self._is_backpressured and current_rate <= self._low_watermark:
            self._is_backpressured = False
            logger.info("Outbound backpressure released")

        # Apply backpressure policy
        if self._is_backpressured and priority <= MessagePriority.LOW:
            self._total_dropped += 1
            metrics.record_backpressure_drop()
            return False

        self._record_send()
        return True

    def _record_send(self) -> None:
        """Record that a message was sent."""
        self._send_timestamps.append(time.time())
        self._total_sent += 1

    @property
    def is_backpressured(self) -> bool:
        """Whether the guard is in backpressure mode."""
        return self._is_backpressured

    @property
    def current_rate(self) -> int:
        """Current number of sends in the window."""
        now = time.time()
        while self._send_timestamps and (
            now - self._send_timestamps[0] > self._window_seconds
        ):
            self._send_timestamps.popleft()
        return len(self._send_timestamps)

    @property
    def stats(self) -> dict[str, Any]:
        """Guard statistics."""
        return {
            "max_pending": self._max_pending,
            "current_rate": self.current_rate,
            "is_backpressured": self._is_backpressured,
            "total_sent": self._total_sent,
            "total_dropped": self._total_dropped,
            "high_watermark": self._high_watermark,
            "low_watermark": self._low_watermark,
        }
