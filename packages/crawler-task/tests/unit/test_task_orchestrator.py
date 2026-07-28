"""Tests for task orchestrator."""

from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID, uuid4

import pytest

from src.core.graceful_shutdown import GracefulShutdown
from src.core.task_orchestrator import TaskOrchestrator
from src.config import CrawlerConfig
from src.domain.models import (
    CrawlSource,
    LeaseResult,
    RunStatus,
    SourceKind,
    SourceRunResult,
    SourceRunStatus,
)


@pytest.fixture
def config():
    return CrawlerConfig(
        ecs_run_id=str(uuid4()),
        scheduled_at="2026-07-28T00:00:00Z",
        task_arn="arn:aws:ecs:us-east-1:123:task/test",
        max_run_duration=900,
        warning_buffer=60,
    )


@pytest.fixture
def mock_lease_manager():
    mock = AsyncMock()
    mock.acquire = AsyncMock(return_value=LeaseResult.SUCCESS)
    mock.release = AsyncMock()
    mock.lease_token = uuid4()
    return mock


@pytest.fixture
def mock_source_processor():
    return AsyncMock()


@pytest.fixture
def shutdown():
    return GracefulShutdown()


@pytest.fixture
def orchestrator(config, mock_lease_manager, mock_source_processor, mock_repository, shutdown):
    return TaskOrchestrator(
        config=config,
        lease_manager=mock_lease_manager,
        source_processor=mock_source_processor,
        repository=mock_repository,
        shutdown=shutdown,
    )


class TestTaskOrchestrator:
    """Tests for TaskOrchestrator."""

    @pytest.mark.asyncio
    async def test_successful_run(self, orchestrator, mock_lease_manager, mock_repository, mock_source_processor):
        mock_repository.load_enabled_sources.return_value = [
            {"source_id": str(uuid4()), "name": "Test", "endpoint": "https://example.com", "kind": "rss"}
        ]
        mock_source_processor.process.return_value = SourceRunResult(
            source_id=uuid4(), status=SourceRunStatus.SUCCESS, items_discovered=5, items_enqueued=3
        )
        exit_code = await orchestrator.run()
        assert exit_code == 0
        mock_lease_manager.acquire.assert_called_once()
        mock_lease_manager.release.assert_called_once()

    @pytest.mark.asyncio
    async def test_lease_conflict_exits_0(self, orchestrator, mock_lease_manager):
        mock_lease_manager.acquire.return_value = LeaseResult.CONFLICT
        exit_code = await orchestrator.run()
        assert exit_code == 0

    @pytest.mark.asyncio
    async def test_lease_error_exits_1(self, orchestrator, mock_lease_manager):
        mock_lease_manager.acquire.return_value = LeaseResult.ERROR
        exit_code = await orchestrator.run()
        assert exit_code == 1

    @pytest.mark.asyncio
    async def test_empty_sources(self, orchestrator, mock_repository, mock_lease_manager):
        mock_repository.load_enabled_sources.return_value = []
        exit_code = await orchestrator.run()
        assert exit_code == 0
        mock_lease_manager.release.assert_called_once()

    @pytest.mark.asyncio
    async def test_finalization_writes_totals(self, orchestrator, mock_repository, mock_source_processor):
        mock_repository.load_enabled_sources.return_value = [
            {"source_id": str(uuid4()), "name": "Test", "endpoint": "https://example.com", "kind": "rss"}
        ]
        mock_source_processor.process.return_value = SourceRunResult(
            source_id=uuid4(), status=SourceRunStatus.SUCCESS,
            items_discovered=10, items_enqueued=8, items_duplicate=2,
        )
        await orchestrator.run()
        mock_repository.finalize_crawl_run.assert_called_once()


class TestDetermineRunStatus:
    """Tests for run status determination."""

    def test_all_success_returns_completed(self):
        results = [
            SourceRunResult(source_id=uuid4(), status=SourceRunStatus.SUCCESS),
            SourceRunResult(source_id=uuid4(), status=SourceRunStatus.SUCCESS),
        ]
        assert TaskOrchestrator._determine_run_status(results, False) == RunStatus.COMPLETED

    def test_deadline_reached_returns_partial(self):
        results = [SourceRunResult(source_id=uuid4(), status=SourceRunStatus.SUCCESS)]
        assert TaskOrchestrator._determine_run_status(results, True) == RunStatus.PARTIAL

    def test_mixed_results_returns_partial(self):
        results = [
            SourceRunResult(source_id=uuid4(), status=SourceRunStatus.SUCCESS),
            SourceRunResult(source_id=uuid4(), status=SourceRunStatus.FAILED),
        ]
        assert TaskOrchestrator._determine_run_status(results, False) == RunStatus.PARTIAL

    def test_all_failed_returns_failed(self):
        results = [
            SourceRunResult(source_id=uuid4(), status=SourceRunStatus.FAILED),
            SourceRunResult(source_id=uuid4(), status=SourceRunStatus.FAILED),
        ]
        assert TaskOrchestrator._determine_run_status(results, False) == RunStatus.FAILED

    def test_empty_results_returns_completed(self):
        assert TaskOrchestrator._determine_run_status([], False) == RunStatus.COMPLETED
