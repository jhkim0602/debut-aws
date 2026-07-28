"""Source health tracking and circuit breaker logic."""

from __future__ import annotations

from uuid import UUID

import structlog

from ..adapters.postgresql_repository import PostgreSQLRepository
from ..domain.models import SourceRunStatus

logger = structlog.get_logger()

AUTO_DISABLE_THRESHOLD = 5


class SourceHealthService:
    """Tracks source health and implements circuit breaker auto-disable."""

    def __init__(self, repository: PostgreSQLRepository) -> None:
        self._repository = repository

    async def update_health(
        self,
        source_id: UUID,
        status: SourceRunStatus,
        current_failures: int,
    ) -> int:
        """Update source health based on processing outcome.

        Returns the new consecutive_failures count.

        Logic:
        - SUCCESS: reset to 0
        - FAILED: increment by 1, auto-disable at threshold
        - PARTIAL: no change (some items succeeded)
        - SKIPPED: no change
        """
        if status == SourceRunStatus.SUCCESS:
            await self._repository.update_source_health(
                source_id=source_id,
                consecutive_failures=0,
                last_run_status="success",
            )
            return 0

        if status == SourceRunStatus.FAILED:
            new_failures = current_failures + 1

            if new_failures >= AUTO_DISABLE_THRESHOLD:
                await self._repository.update_source_health(
                    source_id=source_id,
                    consecutive_failures=new_failures,
                    last_run_status="failed",
                    enabled=False,
                    disabled_reason=f"auto_disabled: {AUTO_DISABLE_THRESHOLD} consecutive failures",
                )
                logger.warning(
                    "source_auto_disabled",
                    source_id=str(source_id),
                    consecutive_failures=new_failures,
                )
            else:
                await self._repository.update_source_health(
                    source_id=source_id,
                    consecutive_failures=new_failures,
                    last_run_status="failed",
                )
            return new_failures

        # PARTIAL or SKIPPED: no change
        return current_failures
