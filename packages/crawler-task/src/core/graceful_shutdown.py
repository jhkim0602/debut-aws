"""Graceful shutdown handler for SIGTERM in ECS tasks."""

from __future__ import annotations

import asyncio
import signal

import structlog

logger = structlog.get_logger()


class GracefulShutdown:
    """Handles SIGTERM for graceful ECS task shutdown.

    Sets a flag that the source processing loop checks before each source.
    """

    def __init__(self) -> None:
        self._shutdown_requested = False
        self._event = asyncio.Event()

    @property
    def is_shutdown_requested(self) -> bool:
        """Check if shutdown has been requested."""
        return self._shutdown_requested

    def install_handlers(self) -> None:
        """Install signal handlers for graceful shutdown."""
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGTERM, signal.SIGINT):
            loop.add_signal_handler(sig, self._handle_signal, sig)
        logger.info("shutdown_handlers_installed")

    def _handle_signal(self, sig: signal.Signals) -> None:
        """Handle shutdown signal."""
        logger.info("shutdown_signal_received", signal=sig.name)
        self._shutdown_requested = True
        self._event.set()

    async def wait_for_shutdown(self, timeout: float | None = None) -> bool:
        """Wait for shutdown signal with optional timeout.

        Returns True if shutdown was requested.
        """
        try:
            await asyncio.wait_for(self._event.wait(), timeout=timeout)
            return True
        except asyncio.TimeoutError:
            return False
