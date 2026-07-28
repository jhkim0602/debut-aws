"""Shared test fixtures for crawler-task tests."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import pytest

from src.config import CrawlerConfig
from src.domain.models import (
    CrawlSource,
    CursorKind,
    EnrichmentBudget,
    FetchConfig,
    ParseConfig,
    RawItem,
    SourceCursor,
    SourceKind,
)


@pytest.fixture
def config() -> CrawlerConfig:
    """Test configuration with safe defaults."""
    return CrawlerConfig(
        ecs_run_id=str(uuid4()),
        scheduled_at="2026-07-28T00:00:00Z",
        task_arn="arn:aws:ecs:ap-northeast-2:123456789012:task/crawler/abc123",
        max_run_duration=900,
        warning_buffer=60,
        aws_region="ap-northeast-2",
        dynamodb_table_name="CrawlerDeduplication",
        ingestion_queue_url="https://sqs.ap-northeast-2.amazonaws.com/123/ingestion.fifo",
        database_url="postgresql://test:test@localhost:5432/test",
        enrichment_enabled=False,
        max_retries=3,
        backoff_base_ms=100,
    )


@pytest.fixture
def sample_source() -> CrawlSource:
    """A sample crawl source for testing."""
    return CrawlSource(
        source_id=uuid4(),
        name="Test Job Board",
        endpoint="https://wanted.co.kr/api/jobs",
        kind=SourceKind.RSS,
        enabled=True,
        fetch_config=FetchConfig(
            headers={"Accept": "application/rss+xml"},
            timeout_seconds=30,
            max_retries=3,
            max_redirects=5,
            backoff_base_ms=200,
            dedup_ttl_seconds=2592000,
        ),
        parse_config=ParseConfig(),
        cursor_state=SourceCursor(kind=CursorKind.NONE),
        consecutive_failures=0,
    )


@pytest.fixture
def sample_raw_item() -> RawItem:
    """A sample parsed item."""
    return RawItem(
        external_id="job-12345",
        title="Senior Backend Engineer",
        url="https://wanted.co.kr/jobs/12345",
        published_at="2026-07-28T10:00:00Z",
        author="Wanted",
        content="We are looking for a senior backend engineer...",
        metadata={"source_kind": "rss"},
    )


@pytest.fixture
def sample_items() -> list[RawItem]:
    """Multiple sample items for batch testing."""
    return [
        RawItem(
            external_id=f"job-{i}",
            title=f"Test Job {i}",
            url=f"https://wanted.co.kr/jobs/{i}",
            published_at=f"2026-07-28T{10+i:02d}:00:00Z",
            author="Test",
            content=f"Content for job {i}",
            metadata={"source_kind": "rss"},
        )
        for i in range(5)
    ]


@pytest.fixture
def enrichment_budget() -> EnrichmentBudget:
    """Test enrichment budget."""
    return EnrichmentBudget(max_calls=100, max_tokens=50000)


@pytest.fixture
def mock_dynamodb() -> AsyncMock:
    """Mock DynamoDB client."""
    mock = AsyncMock()
    mock.get_item = AsyncMock(return_value=None)
    mock.put_item = AsyncMock()
    mock.delete_item = AsyncMock()
    mock.query = AsyncMock(return_value=[])
    return mock


@pytest.fixture
def mock_repository() -> AsyncMock:
    """Mock PostgreSQL repository."""
    mock = AsyncMock()
    mock.insert_crawl_run = AsyncMock()
    mock.finalize_crawl_run = AsyncMock()
    mock.load_enabled_sources = AsyncMock(return_value=[])
    mock.insert_content_item = AsyncMock()
    mock.update_content_item_enqueued = AsyncMock()
    mock.update_content_item_enrichment = AsyncMock()
    mock.update_source_cursor = AsyncMock()
    mock.update_source_health = AsyncMock()
    mock.insert_source_run_result = AsyncMock()
    return mock


@pytest.fixture
def mock_sqs() -> AsyncMock:
    """Mock SQS publisher."""
    mock = AsyncMock()
    mock.publish = AsyncMock(return_value="msg-id-123")
    return mock


SAMPLE_RSS_FEED = """<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Test Jobs</title>
    <link>https://example.com/jobs</link>
    <item>
      <guid>job-001</guid>
      <title>Backend Engineer</title>
      <link>https://example.com/jobs/001</link>
      <pubDate>Mon, 28 Jul 2026 10:00:00 +0000</pubDate>
      <description>Looking for a backend engineer</description>
    </item>
    <item>
      <guid>job-002</guid>
      <title>Frontend Engineer</title>
      <link>https://example.com/jobs/002</link>
      <pubDate>Mon, 28 Jul 2026 11:00:00 +0000</pubDate>
      <description>Looking for a frontend engineer</description>
    </item>
  </channel>
</rss>"""

SAMPLE_ATOM_FEED = """<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Test Jobs</title>
  <entry>
    <id>urn:job:001</id>
    <title>Backend Engineer</title>
    <link href="https://example.com/jobs/001" rel="alternate"/>
    <updated>2026-07-28T10:00:00Z</updated>
    <summary>Looking for a backend engineer</summary>
  </entry>
  <entry>
    <id>urn:job:002</id>
    <title>Frontend Engineer</title>
    <link href="https://example.com/jobs/002" rel="alternate"/>
    <updated>2026-07-28T11:00:00Z</updated>
    <summary>Looking for a frontend engineer</summary>
  </entry>
</feed>"""

SAMPLE_JSON_FEED = json.dumps({
    "version": "https://jsonfeed.org/version/1.1",
    "title": "Test Jobs",
    "items": [
        {
            "id": "job-001",
            "title": "Backend Engineer",
            "url": "https://example.com/jobs/001",
            "date_published": "2026-07-28T10:00:00Z",
            "content_text": "Looking for a backend engineer",
            "author": {"name": "Test Co"}
        },
        {
            "id": "job-002",
            "title": "Frontend Engineer",
            "url": "https://example.com/jobs/002",
            "date_published": "2026-07-28T11:00:00Z",
            "content_text": "Looking for a frontend engineer",
        }
    ]
})

SAMPLE_HTML_PAGE = """<html><body>
<article>
  <h2><a href="/jobs/001">Backend Engineer</a></h2>
  <p>Looking for a backend engineer at Test Co.</p>
</article>
<article>
  <h2><a href="/jobs/002">Frontend Engineer</a></h2>
  <p>Looking for a frontend engineer at Test Co.</p>
</article>
</body></html>"""
