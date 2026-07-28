"""Two-tier DynamoDB deduplication service."""

from __future__ import annotations

import time
from uuid import UUID

import structlog

from ..adapters.dynamodb_client import DynamoDBClient

logger = structlog.get_logger()


class DeduplicationService:
    """Checks and records item deduplication using DynamoDB.

    Two-tier approach:
    - Primary: source_id + external_id (same item from same source)
    - Secondary: content_hash (same content from different source)
    """

    def __init__(self, dynamodb: DynamoDBClient, default_ttl_seconds: int = 2592000) -> None:
        self._dynamodb = dynamodb
        self._default_ttl = default_ttl_seconds

    async def check_duplicate(
        self, source_id: UUID, external_id: str, content_hash: str
    ) -> str | None:
        """Check if an item is a duplicate.

        Returns:
            None if item is new
            "duplicate_id" if primary key match (same source + external_id)
            "duplicate_hash" if content hash match (cross-source)
        """
        # Primary check: SRC#{source_id} + EXT#{external_id}
        pk = f"SRC#{source_id}"
        sk = f"EXT#{external_id}"
        existing = await self._dynamodb.get_item(pk, sk)
        if existing is not None:
            return "duplicate_id"

        # Secondary check: HASH#{content_hash} + META
        hash_pk = f"HASH#{content_hash}"
        hash_sk = "META"
        existing = await self._dynamodb.get_item(hash_pk, hash_sk)
        if existing is not None:
            return "duplicate_hash"

        return None

    async def write_dedup_records(
        self,
        source_id: UUID,
        external_id: str,
        content_hash: str,
        item_id: UUID,
        run_id: UUID,
        ttl_seconds: int | None = None,
    ) -> None:
        """Write dedup records after successful SQS enqueue.

        Only called after SQS ACK to ensure no phantom dedup entries.
        """
        ttl = ttl_seconds or self._default_ttl
        expires_at = int(time.time()) + ttl
        now_iso = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())

        # Primary record
        await self._dynamodb.put_item(
            item={
                "pk": f"SRC#{source_id}",
                "sk": f"EXT#{external_id}",
                "item_id": str(item_id),
                "content_hash": content_hash,
                "seen_at": now_iso,
                "expires_at": expires_at,
                "run_id": str(run_id),
            }
        )

        # Secondary record (cross-source dedup)
        await self._dynamodb.put_item(
            item={
                "pk": f"HASH#{content_hash}",
                "sk": "META",
                "item_id": str(item_id),
                "source_id": str(source_id),
                "seen_at": now_iso,
                "expires_at": expires_at,
                "run_id": str(run_id),
            }
        )
