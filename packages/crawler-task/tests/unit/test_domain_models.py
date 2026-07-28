"""Tests for domain models."""

import pytest
from uuid import uuid4

from src.domain.models import (
    CrawlItemMessage,
    CrawlSource,
    EnrichmentBudget,
    FetchConfig,
    RawItem,
    SourceCursor,
    SourceKind,
    CursorKind,
)


class TestRawItem:
    """Tests for RawItem model."""

    def test_valid_raw_item(self):
        item = RawItem(
            external_id="test-123",
            title="Test Job",
            url="https://example.com/job/123",
        )
        assert item.external_id == "test-123"
        assert item.title == "Test Job"

    def test_raw_item_requires_external_id(self):
        with pytest.raises(Exception):
            RawItem(title="Test", url="https://example.com")  # type: ignore

    def test_raw_item_requires_url(self):
        with pytest.raises(Exception):
            RawItem(external_id="test-123", title="Test")  # type: ignore

    def test_raw_item_optional_fields(self):
        item = RawItem(external_id="x", url="https://example.com")
        assert item.title is None
        assert item.published_at is None
        assert item.author is None
        assert item.content is None
        assert item.metadata == {}


class TestCrawlItemMessage:
    """Tests for SQS message schema."""

    def test_valid_message(self):
        msg = CrawlItemMessage(
            item_id=uuid4(),
            source_id=uuid4(),
            run_id=uuid4(),
            external_id="ext-123",
            content_hash="abc123" * 10,
            url="https://example.com/job/1",
            raw_payload="{}",
            source_kind=SourceKind.RSS,
            discovered_at="2026-07-28T10:00:00Z",
        )
        assert msg.payload_truncated is False

    def test_message_serialization(self):
        msg = CrawlItemMessage(
            item_id=uuid4(),
            source_id=uuid4(),
            run_id=uuid4(),
            external_id="ext-123",
            content_hash="hash123",
            url="https://example.com/job/1",
            raw_payload='{"title":"test"}',
            source_kind=SourceKind.ATOM,
            discovered_at="2026-07-28T10:00:00Z",
        )
        json_str = msg.model_dump_json()
        assert "ext-123" in json_str
        assert "atom" in json_str


class TestFetchConfig:
    """Tests for FetchConfig model."""

    def test_default_values(self):
        config = FetchConfig()
        assert config.timeout_seconds == 30
        assert config.max_retries == 3
        assert config.max_redirects == 5
        assert config.dedup_ttl_seconds == 2592000

    def test_frozen(self):
        config = FetchConfig()
        with pytest.raises(Exception):
            config.timeout_seconds = 60  # type: ignore


class TestSourceCursor:
    """Tests for SourceCursor model."""

    def test_etag_cursor(self):
        cursor = SourceCursor(kind=CursorKind.ETAG, value='"abc123"')
        assert cursor.kind == CursorKind.ETAG
        assert cursor.value == '"abc123"'

    def test_high_watermark_cursor(self):
        cursor = SourceCursor(kind=CursorKind.HIGH_WATERMARK, value="2026-07-28T10:00:00Z")
        assert cursor.is_clean is True

    def test_none_cursor(self):
        cursor = SourceCursor()
        assert cursor.kind == CursorKind.NONE
        assert cursor.value is None


class TestEnrichmentBudget:
    """Tests for EnrichmentBudget."""

    def test_initial_has_capacity(self):
        budget = EnrichmentBudget(max_calls=10, max_tokens=1000)
        assert budget.has_capacity() is True

    def test_consume_reduces_capacity(self):
        budget = EnrichmentBudget(max_calls=10, max_tokens=1000)
        budget.consume(calls=1, tokens=100)
        assert budget.calls_used == 1
        assert budget.tokens_used == 100

    def test_exhausted_calls(self):
        budget = EnrichmentBudget(max_calls=2, max_tokens=1000)
        budget.consume(calls=2, tokens=0)
        assert budget.has_capacity() is False

    def test_exhausted_tokens(self):
        budget = EnrichmentBudget(max_calls=100, max_tokens=500)
        budget.consume(calls=1, tokens=500)
        assert budget.has_capacity() is False
