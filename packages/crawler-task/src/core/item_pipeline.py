"""Per-item processing pipeline: dedup, validate, persist, enqueue."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from uuid import UUID, uuid4

import structlog

from ..adapters.parser_registry import canonicalize
from ..adapters.postgresql_repository import PostgreSQLRepository
from ..adapters.sqs_publisher import SQSPublishError, SQSPublisher
from ..domain.models import (
    CrawlItemMessage,
    CrawlSource,
    EnrichmentBudget,
    RawItem,
    SourceKind,
)
from ..services.deduplication_service import DeduplicationService
from ..services.enrichment_service import EnrichmentService

logger = structlog.get_logger()

ALLOWED_URL_SCHEMES = {"http", "https"}
MAX_PAYLOAD_BYTES = 65536


class ItemPipelineResult:
    """Aggregated results from processing all items for a source."""

    def __init__(self) -> None:
        self.enqueued: int = 0
        self.duplicate: int = 0
        self.failed: int = 0
        self.enriched: int = 0


class ItemPipeline:
    """Processes individual items through dedup, validation, persist, and enqueue."""

    def __init__(
        self,
        dedup_service: DeduplicationService,
        repository: PostgreSQLRepository,
        sqs_publisher: SQSPublisher,
        enrichment_service: EnrichmentService | None,
        enrichment_enabled: bool = False,
    ) -> None:
        self._dedup = dedup_service
        self._repository = repository
        self._sqs = sqs_publisher
        self._enrichment = enrichment_service
        self._enrichment_enabled = enrichment_enabled

    async def process_items(
        self,
        items: list[RawItem],
        source: CrawlSource,
        run_id: UUID,
        budget: EnrichmentBudget,
    ) -> ItemPipelineResult:
        """Process all items through the pipeline.

        For each item: canonicalize -> dedup -> validate -> persist -> enqueue -> write dedup -> enrich
        """
        result = ItemPipelineResult()

        for item in items:
            # Canonicalize and hash
            content_hash = canonicalize(item)

            # Dedup check
            dedup_result = await self._dedup.check_duplicate(
                source.source_id, item.external_id, content_hash
            )
            if dedup_result is not None:
                result.duplicate += 1
                continue

            # URL scheme validation
            if not self._is_valid_url_scheme(item.url):
                logger.warning("invalid_url_scheme", url=item.url, source_id=str(source.source_id))
                result.failed += 1
                continue

            # Serialize and truncate payload
            raw_payload = self._serialize_payload(item)
            payload_truncated = False
            if len(raw_payload.encode("utf-8")) > MAX_PAYLOAD_BYTES:
                raw_payload = raw_payload[:MAX_PAYLOAD_BYTES]
                payload_truncated = True

            # Generate item_id and persist
            item_id = uuid4()
            try:
                await self._repository.insert_content_item(
                    item_id=item_id,
                    source_id=source.source_id,
                    run_id=run_id,
                    external_id=item.external_id,
                    content_hash=content_hash,
                    title=item.title,
                    url=item.url,
                    published_at=item.published_at,
                    raw_payload=raw_payload,
                    payload_truncated=payload_truncated,
                )
            except Exception as e:
                logger.error("content_item_insert_failed", item_id=str(item_id), error=str(e))
                result.failed += 1
                continue

            # Enqueue to SQS
            message = CrawlItemMessage(
                item_id=item_id,
                source_id=source.source_id,
                run_id=run_id,
                external_id=item.external_id,
                content_hash=content_hash,
                title=item.title,
                url=item.url,
                published_at=item.published_at,
                author=item.author,
                raw_payload=raw_payload,
                payload_truncated=payload_truncated,
                source_kind=source.kind,
                discovered_at=datetime.now(timezone.utc).isoformat(),
            )

            try:
                sqs_msg_id = await self._sqs.publish(message)
            except SQSPublishError:
                result.failed += 1
                continue

            # Write dedup records only after SQS ACK
            try:
                await self._dedup.write_dedup_records(
                    source_id=source.source_id,
                    external_id=item.external_id,
                    content_hash=content_hash,
                    item_id=item_id,
                    run_id=run_id,
                    ttl_seconds=source.fetch_config.dedup_ttl_seconds,
                )
            except Exception as e:
                logger.warning("dedup_record_write_failed", item_id=str(item_id), error=str(e))
                # Non-fatal: item was already enqueued

            # Update PG with enqueue confirmation
            try:
                await self._repository.update_content_item_enqueued(item_id, sqs_msg_id)
            except Exception as e:
                logger.warning("enqueue_confirmation_failed", item_id=str(item_id), error=str(e))

            result.enqueued += 1

            # Optional enrichment (post-enqueue, non-blocking)
            if self._enrichment_enabled and self._enrichment and budget.has_capacity():
                enrichment_result = await self._enrichment.enrich(
                    item_id=item_id,
                    run_id=run_id,
                    raw_payload=raw_payload,
                    budget=budget,
                )
                if enrichment_result.success:
                    result.enriched += 1

        return result

    @staticmethod
    def _is_valid_url_scheme(url: str) -> bool:
        """Validate URL has an allowed scheme."""
        try:
            scheme = url.split("://")[0].lower() if "://" in url else ""
            return scheme in ALLOWED_URL_SCHEMES
        except (IndexError, AttributeError):
            return False

    @staticmethod
    def _serialize_payload(item: RawItem) -> str:
        """Serialize a RawItem to JSON string for storage."""
        return json.dumps({
            "external_id": item.external_id,
            "title": item.title,
            "url": item.url,
            "published_at": item.published_at,
            "author": item.author,
            "content": item.content,
            "metadata": item.metadata,
        }, ensure_ascii=False)
