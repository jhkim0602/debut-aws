"""Tests for graceful shutdown handler."""

from __future__ import annotations

import asyncio
import signal

import pytest

from src.core.graceful_shutdown import GracefulShutdown


class TestGracefulShutdown:
    """Tests for the GracefulShutdown class."""

    def test_initial_state_not_requested(self):
        """Shutdown not requested initially."""
        shutdown = GracefulShutdown()
        assert shutdown.is_shutdown_requested is False

    def test_handle_signal_sets_flag(self):
        """Signal handler sets shutdown requested flag."""
        shutdown = GracefulShutdown()
        shutdown._handle_signal(signal.SIGTERM)
        assert shutdown.is_shutdown_requested is True

    def test_handle_sigint_sets_flag(self):
        """SIGINT also triggers shutdown."""
        shutdown = GracefulShutdown()
        shutdown._handle_signal(signal.SIGINT)
        assert shutdown.is_shutdown_requested is True

    def test_event_is_set_on_signal(self):
        """Internal asyncio event is set when signal received."""
        shutdown = GracefulShutdown()
        assert not shutdown._event.is_set()
        shutdown._handle_signal(signal.SIGTERM)
        assert shutdown._event.is_set()

    @pytest.mark.asyncio
    async def test_wait_for_shutdown_timeout(self):
        """wait_for_shutdown returns False on timeout."""
        shutdown = GracefulShutdown()
        result = await shutdown.wait_for_shutdown(timeout=0.01)
        assert result is False

    @pytest.mark.asyncio
    async def test_wait_for_shutdown_signal_received(self):
        """wait_for_shutdown returns True when signal fires."""
        shutdown = GracefulShutdown()
        # Set event in a task after short delay
        async def trigger():
            await asyncio.sleep(0.01)
            shutdown._handle_signal(signal.SIGTERM)

        asyncio.create_task(trigger())
        result = await shutdown.wait_for_shutdown(timeout=1.0)
        assert result is True

    @pytest.mark.asyncio
    async def test_install_handlers(self):
        """install_handlers runs without error in async context."""
        shutdown = GracefulShutdown()
        shutdown.install_handlers()
        # Verify handlers are installed by checking no exception
        # (can't easily verify signal handlers in test)
