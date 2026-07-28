"""PostgreSQL repository for crawler data persistence."""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

import structlog

logger = structlog.get_logger()


class PostgreSQLRepository:
    """Async PostgreSQL repository for crawler operations.

    Uses psycopg3 async connection pool. In production,
    pool is initialized with sslmode=verify-full and RDS CA bundle.
    """

    def __init__(self, pool: Any) -> None:
        self._pool = pool

    async def insert_crawl_run(
        self,
        run_id: UUID,
        scheduled_at: str,
        lease_token: UUID,
        max_run_duration: int,
        task_arn: str,
    ) -> None:
        """Insert a new crawl_run record."""
        async with self._pool.connection() as conn:
            await conn.execute(
                """INSERT INTO crawler.crawl_run
                   (run_id, scheduled_at, started_at, status, lease_token, lease_expires_at, task_arn)
                   VALUES (%s, %s, NOW(), 'running', %s, NOW() + interval '%s seconds', %s)""",
                (str(run_id), scheduled_at, str(lease_token), max_run_duration, task_arn),
            )

    async def finalize_crawl_run(
        self,
        run_id: UUID,
        status: str,
        total_sources_attempted: int,
        total_sources_succeeded: int,
        total_sources_failed: int,
        total_discovered: int,
        total_enqueued: int,
        total_duplicate: int,
        total_failed_items: int,
        total_enriched: int,
        duration_ms: int,
    ) -> None:
        """Finalize a crawl_run with totals."""
        async with self._pool.connection() as conn:
            await conn.execute(
                """UPDATE crawler.crawl_run SET
                   status = %s, finished_at = NOW(),
                   total_sources_attempted = %s, total_sources_succeeded = %s,
                   total_sources_failed = %s, total_discovered = %s,
                   total_enqueued = %s, total_duplicate = %s,
                   total_failed_items = %s, total_enriched = %s,
                   duration_ms = %s
                   WHERE run_id = %s AND status = 'running'""",
                (
                    status, total_sources_attempted, total_sources_succeeded,
                    total_sources_failed, total_discovered, total_enqueued,
                    total_duplicate, total_failed_items, total_enriched,
                    duration_ms, str(run_id),
                ),
            )

    async def load_enabled_sources(self) -> list[dict[str, Any]]:
        """Load all enabled crawl sources ordered for processing."""
        async with self._pool.connection() as conn:
            async with conn.cursor() as cur:
                await cur.execute(
                    """SELECT source_id, name, endpoint, kind, enabled,
                              fetch_config, parse_config, cursor_state,
                              consecutive_failures, last_run_at, disabled_reason
                       FROM crawler.crawl_source
                       WHERE enabled = true
                       ORDER BY consecutive_failures ASC, last_run_at ASC NULLS FIRST"""
                )
                columns = [desc[0] for desc in cur.description] if cur.description else []
                rows = await cur.fetchall()
                return [dict(zip(columns, row)) for row in rows]

    async def insert_content_item(
        self,
        item_id: UUID,
        source_id: UUID,
        run_id: UUID,
        external_id: str,
        content_hash: str,
        title: str | None,
        url: str,
        published_at: str | None,
        raw_payload: str,
        payload_truncated: bool,
    ) -> None:
        """Insert a new content_item record."""
        async with self._pool.connection() as conn:
            await conn.execute(
                """INSERT INTO crawler.content_item
                   (item_id, source_id, run_id, external_id, content_hash,
                    title, url, published_at, raw_payload, payload_truncated,
                    enrichment_status, deduplication_method, discovered_at)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'pending', 'new', NOW())""",
                (
                    str(item_id), str(source_id), str(run_id), external_id,
                    content_hash, (title or "")[:1024], url, published_at,
                    raw_payload, payload_truncated,
                ),
            )

    async def update_content_item_enqueued(
        self, item_id: UUID, sqs_message_id: str
    ) -> None:
        """Update content_item with enqueue confirmation."""
        async with self._pool.connection() as conn:
            await conn.execute(
                """UPDATE crawler.content_item
                   SET enqueued_at = NOW(), sqs_message_id = %s
                   WHERE item_id = %s""",
                (sqs_message_id, str(item_id)),
            )

    async def update_content_item_enrichment(
        self, item_id: UUID, status: str, result: dict[str, Any] | None = None
    ) -> None:
        """Update content_item enrichment status."""
        async with self._pool.connection() as conn:
            if result:
                import json
                await conn.execute(
                    """UPDATE crawler.content_item
                       SET enrichment_status = %s, enrichment_result = %s
                       WHERE item_id = %s""",
                    (status, json.dumps(result), str(item_id)),
                )
            else:
                await conn.execute(
                    """UPDATE crawler.content_item
                       SET enrichment_status = %s WHERE item_id = %s""",
                    (status, str(item_id)),
                )

    async def update_source_cursor(
        self, source_id: UUID, cursor_state: dict[str, Any]
    ) -> None:
        """Update source cursor state."""
        import json
        async with self._pool.connection() as conn:
            await conn.execute(
                """UPDATE crawler.crawl_source
                   SET cursor_state = %s, last_run_at = NOW()
                   WHERE source_id = %s""",
                (json.dumps(cursor_state), str(source_id)),
            )

    async def update_source_health(
        self,
        source_id: UUID,
        consecutive_failures: int,
        last_run_status: str,
        enabled: bool | None = None,
        disabled_reason: str | None = None,
    ) -> None:
        """Update source health state."""
        async with self._pool.connection() as conn:
            if enabled is not None:
                await conn.execute(
                    """UPDATE crawler.crawl_source
                       SET consecutive_failures = %s, last_run_status = %s,
                           enabled = %s, disabled_reason = %s
                       WHERE source_id = %s""",
                    (consecutive_failures, last_run_status, enabled, disabled_reason, str(source_id)),
                )
            else:
                await conn.execute(
                    """UPDATE crawler.crawl_source
                       SET consecutive_failures = %s, last_run_status = %s
                       WHERE source_id = %s""",
                    (consecutive_failures, last_run_status, str(source_id)),
                )

    async def insert_source_run_result(
        self, run_id: UUID, result: dict[str, Any]
    ) -> None:
        """Insert a source_run_result record."""
        async with self._pool.connection() as conn:
            await conn.execute(
                """INSERT INTO crawler.source_run_result
                   (run_id, source_id, status, fetch_duration_ms, parse_duration_ms,
                    items_discovered, items_enqueued, items_duplicate, items_failed,
                    items_enriched, error_code, error_message, cursor_advanced)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                (
                    str(run_id), result["source_id"], result["status"],
                    result.get("fetch_duration_ms", 0), result.get("parse_duration_ms", 0),
                    result.get("items_discovered", 0), result.get("items_enqueued", 0),
                    result.get("items_duplicate", 0), result.get("items_failed", 0),
                    result.get("items_enriched", 0), result.get("error_code"),
                    result.get("error_message"), result.get("cursor_advanced", False),
                ),
            )
