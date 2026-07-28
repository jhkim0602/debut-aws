"""Tests for item pipeline."""

from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest

from src.adapters.sqs_publisher import SQSPublishError
from src.core.item_pipeline import ItemPipeline
from src.domain.models import (
    CrawlSource,
    EnrichmentBudget,
    FetchConfig,
    RawItem,
    SourceKind,
)


@pytest.fixture
def mock_dedup():
    mock = AsyncMock()
    mock.check_duplicate = AsyncMock(return_value=None)
    mock.write_dedup_records = AsyncMock()
    return mock


@pytest.fixture
def pipeline(mock_dedup, mock_repository, mock_sqs):
    return ItemPipeline(
        dedup_service=mock_dedup,
        repository=mock_repository,
        sqs_publisher=mock_sqs,
        enrichment_service=None,
        enrichment_enabled=False,
    )


@pytest.fixture
def source():
    return CrawlSource(
        source_id=uuid4(),
        name="Test",
        endpoint="https://example.com",
        kind=SourceKind.RSS,
        fetch_config=FetchConfig(),
    )


class TestItemPipeline:
    """Tests for ItemPipeline."""

    @pytest.mark.asyncio
    async def test_new_item_full_pipeline(self, pipeline, mock_dedup, mock_repository, mock_sqs, source):
        items = [RawItem(external_id="ext-1", title="Job 1", url="https://example.com/1")]
        budget = EnrichmentBudget()
        result = await pipeline.process_items(items, source, uuid4(), budget)
        assert result.enqueued == 1
        assert result.duplicate == 0
        assert result.failed == 0
        mock_repository.insert_content_item.assert_called_once()
        mock_sqs.publish.assert_called_once()
        mock_dedup.write_dedup_records.assert_called_once()

    @pytest.mark.asyncio
    async def test_duplicate_item_skipped(self, pipeline, mock_dedup, mock_sqs, source):
        mock_dedup.check_duplicate.return_value = "duplicate_id"
        items = [RawItem(external_id="ext-1", title="Job 1", url="https://example.com/1")]
        result = await pipeline.process_items(items, source, uuid4(), EnrichmentBudget())
        assert result.duplicate == 1
        assert result.enqueued == 0
        mock_sqs.publish.assert_not_called()

    @pytest.mark.asyncio
    async def test_hash_duplicate_skipped(self, pipeline, mock_dedup, mock_sqs, source):
        mock_dedup.check_duplicate.return_value = "duplicate_hash"
        items = [RawItem(external_id="ext-1", title="Job 1", url="https://example.com/1")]
        result = await pipeline.process_items(items, source, uuid4(), EnrichmentBudget())
        assert result.duplicate == 1

    @pytest.mark.asyncio
    async def test_invalid_url_scheme_rejected(self, pipeline, mock_sqs, source):
        items = [RawItem(external_id="ext-1", title="Job", url="javascript:alert(1)")]
        result = await pipeline.process_items(items, source, uuid4(), EnrichmentBudget())
        assert result.failed == 1
        assert result.enqueued == 0
        mock_sqs.publish.assert_not_called()

    @pytest.mark.asyncio
    async def test_payload_truncation(self, pipeline, mock_repository, mock_sqs, source):
        long_content = "x" * 100000
        items = [RawItem(external_id="ext-1", title="Job", url="https://example.com/1", content=long_content)]
        result = await pipeline.process_items(items, source, uuid4(), EnrichmentBudget())
        assert result.enqueued == 1
        # Check that insert was called with truncated payload
        call_kwargs = mock_repository.insert_content_item.call_args.kwargs
        assert call_kwargs["payload_truncated"] is True

    @pytest.mark.asyncio
    async def test_sqs_failure_no_dedup_record(self, pipeline, mock_dedup, mock_sqs, source):
        mock_sqs.publish.side_effect = SQSPublishError("SQS error")
        items = [RawItem(external_id="ext-1", title="Job", url="https://example.com/1")]
        result = await pipeline.process_items(items, source, uuid4(), EnrichmentBudget())
        assert result.failed == 1
        mock_dedup.write_dedup_records.assert_not_called()

    @pytest.mark.asyncio
    async def test_multiple_items_mixed(self, pipeline, mock_dedup, mock_sqs, source):
        """Mix of new, duplicate, and invalid items."""
        mock_dedup.check_duplicate.side_effect = [None, "duplicate_id", None]
        items = [
            RawItem(external_id="1", title="Valid", url="https://example.com/1"),
            RawItem(external_id="2", title="Dup", url="https://example.com/2"),
            RawItem(external_id="3", title="Also valid", url="https://example.com/3"),
        ]
        result = await pipeline.process_items(items, source, uuid4(), EnrichmentBudget())
        assert result.enqueued == 2
        assert result.duplicate == 1

    @pytest.mark.asyncio
    async def test_enrichment_disabled(self, pipeline, source):
        """When enrichment is disabled, no enrichment calls."""
        items = [RawItem(external_id="ext-1", title="Job", url="https://example.com/1")]
        result = await pipeline.process_items(items, source, uuid4(), EnrichmentBudget())
        assert result.enriched == 0
