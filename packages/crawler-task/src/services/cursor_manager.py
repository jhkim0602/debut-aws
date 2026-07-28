"""Cursor management for incremental source fetching."""

from __future__ import annotations

from datetime import datetime, timezone
from uuid import UUID

import structlog

from ..adapters.postgresql_repository import PostgreSQLRepository
from ..domain.models import CursorKind, RawItem, SourceCursor, SourceKind

logger = structlog.get_logger()


class CursorManager:
    """Manages cursor state for incremental crawling."""

    def __init__(self, repository: PostgreSQLRepository) -> None:
        self._repository = repository

    def build_cursor(
        self,
        response_headers: dict[str, str],
        source_kind: SourceKind,
        processed_items: list[RawItem],
    ) -> SourceCursor:
        """Build a new cursor from response data.

        Priority: ETag > Last-Modified > high_watermark > page_token > none
        """
        # HTTP-level cursors first
        etag = response_headers.get("etag") or response_headers.get("ETag")
        if etag:
            return SourceCursor(
                kind=CursorKind.ETAG,
                value=etag,
                is_clean=True,
                captured_at=datetime.now(timezone.utc),
            )

        last_modified = response_headers.get("last-modified") or response_headers.get("Last-Modified")
        if last_modified:
            return SourceCursor(
                kind=CursorKind.LAST_MODIFIED,
                value=last_modified,
                is_clean=True,
                captured_at=datetime.now(timezone.utc),
            )

        # Content-level cursors for feed types
        if source_kind in (SourceKind.RSS, SourceKind.ATOM, SourceKind.JSON_FEED):
            dates = [item.published_at for item in processed_items if item.published_at]
            if dates:
                max_date = max(dates)
                return SourceCursor(
                    kind=CursorKind.HIGH_WATERMARK,
                    value=max_date,
                    is_clean=True,
                    captured_at=datetime.now(timezone.utc),
                )
            # Fallback to last external_id
            if processed_items:
                return SourceCursor(
                    kind=CursorKind.HIGH_WATERMARK,
                    value=processed_items[-1].external_id,
                    is_clean=True,
                    captured_at=datetime.now(timezone.utc),
                )

        # No advancement possible
        return SourceCursor(kind=CursorKind.NONE, value=None, is_clean=True)

    def should_advance(
        self,
        items_enqueued: int,
        items_total: int,
        items_duplicate: int,
    ) -> bool:
        """Determine if cursor should be advanced.

        Advance when: items were enqueued OR all items are duplicates.
        Do NOT advance when: zero enqueued and there are non-duplicate failures.
        """
        if items_enqueued > 0:
            return True
        if items_total > 0 and items_duplicate == items_total:
            return True
        return False

    async def advance(
        self,
        source_id: UUID,
        cursor: SourceCursor,
    ) -> None:
        """Persist the new cursor state."""
        cursor_dict = {
            "kind": cursor.kind.value,
            "value": cursor.value,
            "is_clean": cursor.is_clean,
            "captured_at": cursor.captured_at.isoformat() if cursor.captured_at else None,
        }
        await self._repository.update_source_cursor(source_id, cursor_dict)
        logger.debug("cursor_advanced", source_id=str(source_id), cursor=cursor_dict)
