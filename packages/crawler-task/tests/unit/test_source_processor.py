"""Tests for source processor."""

import time
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest

from src.adapters.fetch_engine import FetchEngine, FetchError, FetchResponse
from src.config import CrawlerConfig
from src.core.item_pipeline import ItemPipeline, ItemPipelineResult
from src.core.source_processor import SourceProcessor
from src.domain.models import (
    CrawlSource,
    EnrichmentBudget,
    FetchConfig,
    RawItem,
    SourceKind,
    SourceRunStatus,
)
from src.services.cursor_manager import CursorManager
from src.services.source_health_service import SourceHealthService


@pytest.fixture
def source():
    return CrawlSource(
        source_id=uuid4(),
        name="Test Source",
        endpoint="https://example.com/feed",
        kind=SourceKind.RSS,
        fetch_config=FetchConfig(),
        consecutive_failures=0,
    )


@pytest.fixture
def mock_fetch_engine():
    mock = AsyncMock(spec=FetchEngine)
    mock.fetch = AsyncMock(return_value=FetchResponse(
        status_code=200, body="<rss>test</rss>", headers={}, elapsed_ms=100, body_bytes=100
    ))
    return mock


@pytest.fixture
def mock_item_pipeline():
    mock = AsyncMock(spec=ItemPipeline)
    result = ItemPipelineResult()
    result.enqueued = 3
    result.duplicate = 1
    mock.process_items = AsyncMock(return_value=result)
    return mock


@pytest.fixture
def mock_cursor_manager(mock_repository):
    manager = CursorManager(mock_repository)
    return manager


@pytest.fixture
def mock_health_service(mock_repository):
    return SourceHealthService(mock_repository)


@pytest.fixture
def processor(mock_fetch_engine, mock_item_pipeline, mock_cursor_manager, mock_health_service):
    config = CrawlerConfig()
    return SourceProcessor(
        fetch_engine=mock_fetch_engine,
        item_pipeline=mock_item_pipeline,
        cursor_manager=mock_cursor_manager,
        health_service=mock_health_service,
        config=config,
    )


class TestSourceProcessor:
    """Tests for SourceProcessor."""

    @pytest.mark.asyncio
    async def test_successful_processing(self, processor, source, mock_fetch_engine):
        with patch("src.core.source_processor.ParserRegistry") as mock_parser:
            mock_parser.parse.return_value = [
                RawItem(external_id="1", url="https://x.com/1", title="Job")
            ]
            result = await processor.process(source, uuid4(), EnrichmentBudget(), time.monotonic() + 100)
            assert result.status in (SourceRunStatus.SUCCESS, SourceRunStatus.PARTIAL)
            assert result.items_discovered > 0

    @pytest.mark.asyncio
    async def test_fault_isolation(self, processor, source, mock_fetch_engine):
        """Exception in processing is caught, returns FAILED."""
        mock_fetch_engine.fetch.side_effect = RuntimeError("unexpected")
        result = await processor.process(source, uuid4(), EnrichmentBudget(), time.monotonic() + 100)
        assert result.status == SourceRunStatus.FAILED
        assert result.error_code == "UNEXPECTED_ERROR"

    @pytest.mark.asyncio
    async def test_ssrf_blocked(self, processor, source, mock_fetch_engine):
        mock_fetch_engine.fetch.side_effect = FetchError("SSRF_BLOCKED", "Blocked IP")
        result = await processor.process(source, uuid4(), EnrichmentBudget(), time.monotonic() + 100)
        assert result.status == SourceRunStatus.FAILED
        assert result.error_code == "SSRF_BLOCKED"

    @pytest.mark.asyncio
    async def test_304_not_modified(self, processor, source, mock_fetch_engine):
        mock_fetch_engine.fetch.return_value = None  # 304
        result = await processor.process(source, uuid4(), EnrichmentBudget(), time.monotonic() + 100)
        assert result.status == SourceRunStatus.SUCCESS
        assert result.items_discovered == 0

    @pytest.mark.asyncio
    async def test_parse_error(self, processor, source, mock_fetch_engine):
        from src.adapters.parser_registry import ParseError
        with patch("src.core.source_processor.ParserRegistry") as mock_parser:
            mock_parser.parse.side_effect = ParseError("Bad XML")
            result = await processor.process(source, uuid4(), EnrichmentBudget(), time.monotonic() + 100)
            assert result.status == SourceRunStatus.FAILED
            assert result.error_code == "PARSE_ERROR"

    @pytest.mark.asyncio
    async def test_deadline_exceeded(self, processor, source, mock_fetch_engine):
        # Deadline in the past
        result = await processor.process(source, uuid4(), EnrichmentBudget(), time.monotonic() - 1)
        assert result.status == SourceRunStatus.FAILED
        assert result.error_code == "DEADLINE_EXCEEDED"
