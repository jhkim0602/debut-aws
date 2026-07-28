"""Tests for cursor manager."""

from datetime import datetime, timezone
from uuid import uuid4

import pytest

from src.domain.models import CursorKind, RawItem, SourceCursor, SourceKind
from src.services.cursor_manager import CursorManager


@pytest.fixture
def cursor_manager(mock_repository):
    return CursorManager(mock_repository)


class TestBuildCursor:
    """Tests for cursor building logic."""

    def test_etag_from_response(self, cursor_manager):
        headers = {"ETag": '"abc123"'}
        cursor = cursor_manager.build_cursor(headers, SourceKind.RSS, [])
        assert cursor.kind == CursorKind.ETAG
        assert cursor.value == '"abc123"'

    def test_last_modified_from_response(self, cursor_manager):
        headers = {"Last-Modified": "Mon, 28 Jul 2026 10:00:00 GMT"}
        cursor = cursor_manager.build_cursor(headers, SourceKind.RSS, [])
        assert cursor.kind == CursorKind.LAST_MODIFIED
        assert "Jul 2026" in cursor.value

    def test_high_watermark_from_dates(self, cursor_manager):
        items = [
            RawItem(external_id="1", url="https://x.com/1", published_at="2026-07-28T10:00:00Z"),
            RawItem(external_id="2", url="https://x.com/2", published_at="2026-07-28T12:00:00Z"),
            RawItem(external_id="3", url="https://x.com/3", published_at="2026-07-28T11:00:00Z"),
        ]
        cursor = cursor_manager.build_cursor({}, SourceKind.RSS, items)
        assert cursor.kind == CursorKind.HIGH_WATERMARK
        assert cursor.value == "2026-07-28T12:00:00Z"

    def test_high_watermark_fallback_to_external_id(self, cursor_manager):
        items = [
            RawItem(external_id="id-last", url="https://x.com/1"),
        ]
        cursor = cursor_manager.build_cursor({}, SourceKind.ATOM, items)
        assert cursor.kind == CursorKind.HIGH_WATERMARK
        assert cursor.value == "id-last"

    def test_none_cursor_when_no_data(self, cursor_manager):
        cursor = cursor_manager.build_cursor({}, SourceKind.HTML_SCRAPE, [])
        assert cursor.kind == CursorKind.NONE

    def test_etag_takes_priority_over_watermark(self, cursor_manager):
        headers = {"ETag": '"x"', "Last-Modified": "date"}
        items = [RawItem(external_id="1", url="https://x.com/1", published_at="2026-07-28T10:00:00Z")]
        cursor = cursor_manager.build_cursor(headers, SourceKind.RSS, items)
        assert cursor.kind == CursorKind.ETAG

    def test_cursor_is_clean(self, cursor_manager):
        cursor = cursor_manager.build_cursor({"ETag": '"x"'}, SourceKind.RSS, [])
        assert cursor.is_clean is True


class TestShouldAdvance:
    """Tests for cursor advancement logic."""

    def test_advance_when_items_enqueued(self, cursor_manager):
        assert cursor_manager.should_advance(items_enqueued=3, items_total=5, items_duplicate=2) is True

    def test_advance_when_all_duplicates(self, cursor_manager):
        assert cursor_manager.should_advance(items_enqueued=0, items_total=5, items_duplicate=5) is True

    def test_no_advance_when_failures_only(self, cursor_manager):
        assert cursor_manager.should_advance(items_enqueued=0, items_total=5, items_duplicate=2) is False

    def test_no_advance_when_empty(self, cursor_manager):
        assert cursor_manager.should_advance(items_enqueued=0, items_total=0, items_duplicate=0) is False


class TestAdvance:
    """Tests for cursor persistence."""

    @pytest.mark.asyncio
    async def test_advance_persists_cursor(self, cursor_manager, mock_repository):
        cursor = SourceCursor(kind=CursorKind.ETAG, value='"new"', is_clean=True, captured_at=datetime.now(timezone.utc))
        source_id = uuid4()
        await cursor_manager.advance(source_id, cursor)
        mock_repository.update_source_cursor.assert_called_once()
