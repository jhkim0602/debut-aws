"""Top-level task orchestrator for the crawler ECS task."""

from __future__ import annotations

import time
from uuid import UUID

import structlog

from ..adapters.postgresql_repository import PostgreSQLRepository
from ..config import CrawlerConfig
from ..domain.models import (
    CrawlSource,
    CursorKind,
    EnrichmentBudget,
    FetchConfig,
    LeaseResult,
    ParseConfig,
    RunStatus,
    SourceCursor,
    SourceKind,
    SourceRunResult,
    SourceRunStatus,
)
from ..services.lease_manager import LeaseManager
from .graceful_shutdown import GracefulShutdown
from .source_processor import SourceProcessor

logger = structlog.get_logger()


class TaskOrchestrator:
    """Orchestrates a complete crawl run.

    Lifecycle: validate -> init -> lease -> load sources -> process -> finalize -> release
    """

    def __init__(
        self,
        config: CrawlerConfig,
        lease_manager: LeaseManager,
        source_processor: SourceProcessor,
        repository: PostgreSQLRepository,
        shutdown: GracefulShutdown,
    ) -> None:
        self._config = config
        self._lease_manager = lease_manager
        self._source_processor = source_processor
        self._repository = repository
        self._shutdown = shutdown

    async def run(self) -> int:
        """Execute the full crawl task.

        Returns exit code: 0 for success/conflict, 1 for startup failure.
        """
        task_start = time.monotonic()
        run_id = UUID(self._config.ecs_run_id) if self._config.ecs_run_id else UUID(int=0)

        # Acquire lease
        lease_result = await self._lease_manager.acquire(
            run_id=run_id,
            scheduled_at=self._config.scheduled_at,
            task_arn=self._config.task_arn,
            max_run_duration=self._config.max_run_duration,
        )

        if lease_result == LeaseResult.CONFLICT:
            logger.info("task_lease_conflict", run_id=str(run_id))
            return 0
        if lease_result == LeaseResult.ERROR:
            logger.error("task_lease_acquisition_failed", run_id=str(run_id))
            return 1

        # Calculate deadline
        deadline = time.monotonic() + self._config.max_run_duration - self._config.warning_buffer

        # Load enabled sources
        try:
            source_rows = await self._repository.load_enabled_sources()
        except Exception as e:
            logger.error("load_sources_failed", error=str(e))
            await self._finalize_and_release(run_id, RunStatus.FAILED, [], task_start)
            return 0

        sources = self._parse_sources(source_rows)

        if not sources:
            logger.info("no_enabled_sources", run_id=str(run_id))
            await self._finalize_and_release(run_id, RunStatus.COMPLETED, [], task_start)
            return 0

        logger.info("task_started", run_id=str(run_id), source_count=len(sources))

        # Process sources
        budget = EnrichmentBudget(
            max_calls=self._config.enrichment_max_calls_per_run,
            max_tokens=self._config.enrichment_max_tokens_per_run,
        )
        results: list[SourceRunResult] = []
        deadline_reached = False

        for source in sources:
            # Check shutdown and deadline
            if self._shutdown.is_shutdown_requested:
                logger.info("shutdown_requested_mid_processing")
                deadline_reached = True
                break

            if time.monotonic() >= deadline:
                logger.warning(
                    "deadline_near_expiry",
                    processed=len(results),
                    remaining=len(sources) - len(results),
                )
                deadline_reached = True
                break

            result = await self._source_processor.process(
                source=source,
                run_id=run_id,
                budget=budget,
                deadline=deadline,
            )
            results.append(result)

        # Determine final status
        final_status = self._determine_run_status(results, deadline_reached)

        # Finalize
        await self._finalize_and_release(run_id, final_status, results, task_start)

        duration_ms = int((time.monotonic() - task_start) * 1000)
        logger.info(
            "task_completed",
            run_id=str(run_id),
            status=final_status.value,
            duration_ms=duration_ms,
            sources_processed=len(results),
        )
        return 0

    async def _finalize_and_release(
        self,
        run_id: UUID,
        status: RunStatus,
        results: list[SourceRunResult],
        task_start: float,
    ) -> None:
        """Finalize the run and release the lease."""
        duration_ms = int((time.monotonic() - task_start) * 1000)

        try:
            await self._repository.finalize_crawl_run(
                run_id=run_id,
                status=status.value,
                total_sources_attempted=sum(1 for r in results if r.status != SourceRunStatus.SKIPPED),
                total_sources_succeeded=sum(1 for r in results if r.status == SourceRunStatus.SUCCESS),
                total_sources_failed=sum(1 for r in results if r.status == SourceRunStatus.FAILED),
                total_discovered=sum(r.items_discovered for r in results),
                total_enqueued=sum(r.items_enqueued for r in results),
                total_duplicate=sum(r.items_duplicate for r in results),
                total_failed_items=sum(r.items_failed for r in results),
                total_enriched=sum(r.items_enriched for r in results),
                duration_ms=duration_ms,
            )
        except Exception as e:
            logger.error("finalize_run_failed", run_id=str(run_id), error=str(e))

        # Insert source run results
        for result in results:
            try:
                await self._repository.insert_source_run_result(
                    run_id=run_id,
                    result={
                        "source_id": str(result.source_id),
                        "status": result.status.value,
                        "fetch_duration_ms": result.fetch_duration_ms,
                        "parse_duration_ms": result.parse_duration_ms,
                        "items_discovered": result.items_discovered,
                        "items_enqueued": result.items_enqueued,
                        "items_duplicate": result.items_duplicate,
                        "items_failed": result.items_failed,
                        "items_enriched": result.items_enriched,
                        "error_code": result.error_code,
                        "error_message": result.error_message,
                        "cursor_advanced": result.cursor_advanced,
                    },
                )
            except Exception as e:
                logger.warning("source_result_insert_failed", error=str(e))

        # Release lease
        await self._lease_manager.release(run_id)

    @staticmethod
    def _determine_run_status(
        results: list[SourceRunResult], deadline_reached: bool
    ) -> RunStatus:
        """Determine overall run status from results."""
        if deadline_reached:
            return RunStatus.PARTIAL
        if not results:
            return RunStatus.COMPLETED
        if all(r.status in (SourceRunStatus.SUCCESS, SourceRunStatus.SKIPPED) for r in results):
            return RunStatus.COMPLETED
        if any(r.status in (SourceRunStatus.SUCCESS, SourceRunStatus.PARTIAL) for r in results):
            return RunStatus.PARTIAL
        non_skipped = [r for r in results if r.status != SourceRunStatus.SKIPPED]
        if non_skipped and all(r.status == SourceRunStatus.FAILED for r in non_skipped):
            return RunStatus.FAILED
        return RunStatus.PARTIAL

    @staticmethod
    def _parse_sources(rows: list[dict]) -> list[CrawlSource]:
        """Parse source rows from database into domain models."""
        sources: list[CrawlSource] = []
        for row in rows:
            try:
                fetch_config_raw = row.get("fetch_config") or {}
                if isinstance(fetch_config_raw, str):
                    import json
                    fetch_config_raw = json.loads(fetch_config_raw)

                parse_config_raw = row.get("parse_config") or {}
                if isinstance(parse_config_raw, str):
                    import json
                    parse_config_raw = json.loads(parse_config_raw)

                cursor_raw = row.get("cursor_state") or {}
                if isinstance(cursor_raw, str):
                    import json
                    cursor_raw = json.loads(cursor_raw)

                source = CrawlSource(
                    source_id=UUID(str(row["source_id"])),
                    name=row.get("name", ""),
                    endpoint=row["endpoint"],
                    kind=SourceKind(row["kind"]),
                    enabled=row.get("enabled", True),
                    fetch_config=FetchConfig(**fetch_config_raw) if fetch_config_raw else FetchConfig(),
                    parse_config=ParseConfig(**parse_config_raw) if parse_config_raw else ParseConfig(),
                    cursor_state=SourceCursor(
                        kind=CursorKind(cursor_raw.get("kind", "none")),
                        value=cursor_raw.get("value"),
                        is_clean=cursor_raw.get("is_clean", True),
                    ) if cursor_raw else SourceCursor(),
                    consecutive_failures=row.get("consecutive_failures", 0),
                    last_run_at=row.get("last_run_at"),
                    disabled_reason=row.get("disabled_reason"),
                )
                sources.append(source)
            except Exception as e:
                logger.warning("source_parse_failed", source_id=row.get("source_id"), error=str(e))
                continue
        return sources
