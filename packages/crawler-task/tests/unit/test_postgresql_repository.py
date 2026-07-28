"""Tests for the PostgreSQL repository (mocked pool)."""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest

from src.adapters.postgresql_repository import PostgreSQLRepository


class MockCursor:
    """Minimal async cursor mock."""

    def __init__(self, rows=None, columns=None):
        self._rows = rows or []
        self.description = [(c,) for c in (columns or [])]

    async def execute(self, query, params=None):
        pass

    async def fetchall(self):
        return self._rows

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        pass


class MockConnection:
    """Minimal async connection mock."""

    def __init__(self, cursor=None):
        self._cursor = cursor or MockCursor()
        self.execute = AsyncMock()

    def cursor(self):
        return self._cursor

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        pass


class MockPool:
    """Minimal async pool mock."""

    def __init__(self, conn=None):
        self._conn = conn or MockConnection()

    def connection(self):
        return self._conn


@pytest.fixture
def mock_pool():
    conn = MockConnection()
    pool = MockPool(conn)
    return pool, conn


class TestInsertCrawlRun:
    """Tests for insert_crawl_run."""

    @pytest.mark.asyncio
    async def test_insert_crawl_run(self, mock_pool):
        pool, conn = mock_pool
        repo = PostgreSQLRepository(pool)
        await repo.insert_crawl_run(
            run_id=uuid4(),
            scheduled_at="2026-07-28T00:00:00Z",
            lease_token=uuid4(),
            max_run_duration=900,
            task_arn="arn:aws:ecs:us-east-1:123456789:task/abc",
        )
        conn.execute.assert_called_once()
        call_args = conn.execute.call_args
        assert "INSERT INTO crawler.crawl_run" in call_args[0][0]


class TestFinalizeCrawlRun:
    """Tests for finalize_crawl_run."""

    @pytest.mark.asyncio
    async def test_finalize_with_totals(self, mock_pool):
        pool, conn = mock_pool
        repo = PostgreSQLRepository(pool)
        await repo.finalize_crawl_run(
            run_id=uuid4(),
            status="completed",
            total_sources_attempted=5,
            total_sources_succeeded=4,
            total_sources_failed=1,
            total_discovered=100,
            total_enqueued=80,
            total_duplicate=15,
            total_failed_items=5,
            total_enriched=20,
            duration_ms=45000,
        )
        conn.execute.assert_called_once()
        call_args = conn.execute.call_args
        assert "UPDATE crawler.crawl_run" in call_args[0][0]


class TestLoadEnabledSources:
    """Tests for load_enabled_sources."""

    @pytest.mark.asyncio
    async def test_returns_source_dicts(self):
        cursor = MockCursor(
            rows=[
                (uuid4(), "Test Feed", "https://example.com/feed", "rss", True, {}, {}, {}, 0, None, None),
            ],
            columns=["source_id", "name", "endpoint", "kind", "enabled",
                     "fetch_config", "parse_config", "cursor_state",
                     "consecutive_failures", "last_run_at", "disabled_reason"],
        )
        conn = MockConnection(cursor)
        pool = MockPool(conn)
        repo = PostgreSQLRepository(pool)
        results = await repo.load_enabled_sources()
        assert len(results) == 1
        assert results[0]["name"] == "Test Feed"

    @pytest.mark.asyncio
    async def test_empty_returns_empty_list(self):
        cursor = MockCursor(rows=[], columns=[])
        conn = MockConnection(cursor)
        pool = MockPool(conn)
        repo = PostgreSQLRepository(pool)
        results = await repo.load_enabled_sources()
        assert results == []


class TestInsertContentItem:
    """Tests for insert_content_item."""

    @pytest.mark.asyncio
    async def test_insert_content_item(self, mock_pool):
        pool, conn = mock_pool
        repo = PostgreSQLRepository(pool)
        await repo.insert_content_item(
            item_id=uuid4(),
            source_id=uuid4(),
            run_id=uuid4(),
            external_id="ext-001",
            content_hash="abc123",
            title="Backend Developer",
            url="https://example.com/job/001",
            published_at="2026-07-28",
            raw_payload='{"title":"Backend Developer"}',
            payload_truncated=False,
        )
        conn.execute.assert_called_once()


class TestUpdateMethods:
    """Tests for update methods."""

    @pytest.mark.asyncio
    async def test_update_content_item_enqueued(self, mock_pool):
        pool, conn = mock_pool
        repo = PostgreSQLRepository(pool)
        await repo.update_content_item_enqueued(uuid4(), "msg-123")
        conn.execute.assert_called_once()

    @pytest.mark.asyncio
    async def test_update_content_item_enrichment_with_result(self, mock_pool):
        pool, conn = mock_pool
        repo = PostgreSQLRepository(pool)
        await repo.update_content_item_enrichment(
            uuid4(), "completed", {"category": "engineering"}
        )
        conn.execute.assert_called_once()
        call_args = conn.execute.call_args
        assert "enrichment_result" in call_args[0][0]

    @pytest.mark.asyncio
    async def test_update_content_item_enrichment_without_result(self, mock_pool):
        pool, conn = mock_pool
        repo = PostgreSQLRepository(pool)
        await repo.update_content_item_enrichment(uuid4(), "skipped")
        conn.execute.assert_called_once()
        call_args = conn.execute.call_args
        assert "enrichment_result" not in call_args[0][0]

    @pytest.mark.asyncio
    async def test_update_source_cursor(self, mock_pool):
        pool, conn = mock_pool
        repo = PostgreSQLRepository(pool)
        await repo.update_source_cursor(uuid4(), {"kind": "etag", "value": '"abc"'})
        conn.execute.assert_called_once()

    @pytest.mark.asyncio
    async def test_update_source_health_without_disable(self, mock_pool):
        pool, conn = mock_pool
        repo = PostgreSQLRepository(pool)
        await repo.update_source_health(uuid4(), 2, "failed")
        conn.execute.assert_called_once()
        call_args = conn.execute.call_args
        assert "enabled" not in call_args[0][0]

    @pytest.mark.asyncio
    async def test_update_source_health_with_disable(self, mock_pool):
        pool, conn = mock_pool
        repo = PostgreSQLRepository(pool)
        await repo.update_source_health(
            uuid4(), 5, "failed", enabled=False, disabled_reason="circuit breaker"
        )
        conn.execute.assert_called_once()
        call_args = conn.execute.call_args
        assert "enabled" in call_args[0][0]

    @pytest.mark.asyncio
    async def test_insert_source_run_result(self, mock_pool):
        pool, conn = mock_pool
        repo = PostgreSQLRepository(pool)
        await repo.insert_source_run_result(
            uuid4(),
            {
                "source_id": str(uuid4()),
                "status": "success",
                "fetch_duration_ms": 200,
                "parse_duration_ms": 50,
                "items_discovered": 10,
                "items_enqueued": 8,
                "items_duplicate": 2,
                "items_failed": 0,
                "items_enriched": 5,
                "error_code": None,
                "error_message": None,
                "cursor_advanced": True,
            },
        )
        conn.execute.assert_called_once()
