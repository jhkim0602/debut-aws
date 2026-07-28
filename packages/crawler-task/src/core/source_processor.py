"""Per-source processing with fault isolation."""

from __future__ import annotations

import time
from uuid import UUID

import structlog

from ..adapters.fetch_engine import FetchEngine, FetchError
from ..adapters.parser_registry import ParseError, ParserRegistry
from ..config import CrawlerConfig
from ..domain.models import (
    CrawlSource,
    EnrichmentBudget,
    RawItem,
    SourceRunResult,
    SourceRunStatus,
)
from ..services.cursor_manager import CursorManager
from ..services.source_health_service import SourceHealthService
from .item_pipeline import ItemPipeline

logger = structlog.get_logger()


class SourceProcessor:
    """Processes a single crawl source with full fault isolation."""

    def __init__(
        self,
        fetch_engine: FetchEngine,
        item_pipeline: ItemPipeline,
        cursor_manager: CursorManager,
        health_service: SourceHealthService,
        config: CrawlerConfig,
    ) -> None:
        self._fetch_engine = fetch_engine
        self._item_pipeline = item_pipeline
        self._cursor_manager = cursor_manager
        self._health_service = health_service
        self._config = config

    async def process(
        self,
        source: CrawlSource,
        run_id: UUID,
        budget: EnrichmentBudget,
        deadline: float,
    ) -> SourceRunResult:
        """Process a single source end-to-end.

        Error boundary: exceptions are caught and returned as FAILED results.
        One source failure never affects other sources.
        """
        try:
            return await self._process_inner(source, run_id, budget, deadline)
        except Exception as e:
            logger.error(
                "source_processing_unexpected_error",
                source_id=str(source.source_id),
                error=str(e),
                error_type=type(e).__name__,
            )
            # Update health
            await self._health_service.update_health(
                source.source_id,
                SourceRunStatus.FAILED,
                source.consecutive_failures,
            )
            return SourceRunResult(
                source_id=source.source_id,
                status=SourceRunStatus.FAILED,
                error_code="UNEXPECTED_ERROR",
                error_message=str(e)[:1024],
            )

    async def _process_inner(
        self,
        source: CrawlSource,
        run_id: UUID,
        budget: EnrichmentBudget,
        deadline: float,
    ) -> SourceRunResult:
        """Inner processing logic (may raise)."""
        # Deadline check
        if time.monotonic() >= deadline:
            return SourceRunResult(
                source_id=source.source_id,
                status=SourceRunStatus.FAILED,
                error_code="DEADLINE_EXCEEDED",
            )

        # Fetch
        fetch_start = time.monotonic()
        try:
            response = await self._fetch_engine.fetch(
                url=source.endpoint,
                fetch_config=source.fetch_config,
                cursor=source.cursor_state,
            )
        except FetchError as e:
            await self._health_service.update_health(
                source.source_id,
                SourceRunStatus.FAILED,
                source.consecutive_failures,
            )
            return SourceRunResult(
                source_id=source.source_id,
                status=SourceRunStatus.FAILED,
                error_code=e.code,
                error_message=e.message,
                fetch_duration_ms=int((time.monotonic() - fetch_start) * 1000),
            )

        fetch_duration_ms = int((time.monotonic() - fetch_start) * 1000)

        # HTTP 304 - not modified
        if response is None:
            await self._health_service.update_health(
                source.source_id,
                SourceRunStatus.SUCCESS,
                source.consecutive_failures,
            )
            return SourceRunResult(
                source_id=source.source_id,
                status=SourceRunStatus.SUCCESS,
                fetch_duration_ms=fetch_duration_ms,
                items_discovered=0,
                cursor_advanced=False,
            )

        # Parse
        parse_start = time.monotonic()
        try:
            items = ParserRegistry.parse(response.body, source.kind, source.parse_config)
        except ParseError as e:
            await self._health_service.update_health(
                source.source_id,
                SourceRunStatus.FAILED,
                source.consecutive_failures,
            )
            return SourceRunResult(
                source_id=source.source_id,
                status=SourceRunStatus.FAILED,
                error_code="PARSE_ERROR",
                error_message=str(e)[:1024],
                fetch_duration_ms=fetch_duration_ms,
                parse_duration_ms=int((time.monotonic() - parse_start) * 1000),
            )
        parse_duration_ms = int((time.monotonic() - parse_start) * 1000)

        if not items:
            await self._health_service.update_health(
                source.source_id,
                SourceRunStatus.SUCCESS,
                source.consecutive_failures,
            )
            return SourceRunResult(
                source_id=source.source_id,
                status=SourceRunStatus.SUCCESS,
                fetch_duration_ms=fetch_duration_ms,
                parse_duration_ms=parse_duration_ms,
                items_discovered=0,
                cursor_advanced=False,
            )

        # Process items through pipeline
        pipeline_result = await self._item_pipeline.process_items(
            items=items,
            source=source,
            run_id=run_id,
            budget=budget,
        )

        # Determine cursor advancement
        cursor_advanced = False
        if self._cursor_manager.should_advance(
            pipeline_result.enqueued, len(items), pipeline_result.duplicate
        ):
            new_cursor = self._cursor_manager.build_cursor(
                response.headers, source.kind, items
            )
            await self._cursor_manager.advance(source.source_id, new_cursor)
            cursor_advanced = True

        # Determine source status
        total_processed = pipeline_result.enqueued + pipeline_result.duplicate
        if total_processed == len(items):
            source_status = SourceRunStatus.SUCCESS
        elif pipeline_result.enqueued > 0 or pipeline_result.duplicate > 0:
            source_status = SourceRunStatus.PARTIAL
        else:
            source_status = SourceRunStatus.FAILED

        # Update health
        await self._health_service.update_health(
            source.source_id,
            source_status,
            source.consecutive_failures,
        )

        return SourceRunResult(
            source_id=source.source_id,
            status=source_status,
            fetch_duration_ms=fetch_duration_ms,
            parse_duration_ms=parse_duration_ms,
            items_discovered=len(items),
            items_enqueued=pipeline_result.enqueued,
            items_duplicate=pipeline_result.duplicate,
            items_failed=pipeline_result.failed,
            items_enriched=pipeline_result.enriched,
            cursor_advanced=cursor_advanced,
        )
