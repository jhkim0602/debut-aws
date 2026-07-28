"""Tests for deduplication service."""

from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from src.services.deduplication_service import DeduplicationService


@pytest.fixture
def dedup_service(mock_dynamodb):
    return DeduplicationService(mock_dynamodb, default_ttl_seconds=2592000)


class TestDeduplicationService:
    """Tests for DeduplicationService."""

    @pytest.mark.asyncio
    async def test_new_item_not_duplicate(self, dedup_service, mock_dynamodb):
        mock_dynamodb.get_item.return_value = None
        result = await dedup_service.check_duplicate(uuid4(), "ext-1", "hash-1")
        assert result is None

    @pytest.mark.asyncio
    async def test_primary_dedup_hit(self, dedup_service, mock_dynamodb):
        mock_dynamodb.get_item.side_effect = [{"pk": {"S": "SRC#x"}, "sk": {"S": "EXT#e"}}, None]
        result = await dedup_service.check_duplicate(uuid4(), "e", "hash-1")
        assert result == "duplicate_id"

    @pytest.mark.asyncio
    async def test_secondary_dedup_hit(self, dedup_service, mock_dynamodb):
        mock_dynamodb.get_item.side_effect = [None, {"pk": {"S": "HASH#h"}, "sk": {"S": "META"}}]
        result = await dedup_service.check_duplicate(uuid4(), "ext-1", "h")
        assert result == "duplicate_hash"

    @pytest.mark.asyncio
    async def test_write_dedup_records(self, dedup_service, mock_dynamodb):
        source_id = uuid4()
        item_id = uuid4()
        run_id = uuid4()
        await dedup_service.write_dedup_records(
            source_id=source_id,
            external_id="ext-1",
            content_hash="hash-1",
            item_id=item_id,
            run_id=run_id,
        )
        assert mock_dynamodb.put_item.call_count == 2

    @pytest.mark.asyncio
    async def test_dedup_records_have_ttl(self, dedup_service, mock_dynamodb):
        await dedup_service.write_dedup_records(
            source_id=uuid4(),
            external_id="ext-1",
            content_hash="hash-1",
            item_id=uuid4(),
            run_id=uuid4(),
            ttl_seconds=86400,
        )
        call_args = mock_dynamodb.put_item.call_args_list[0]
        item = call_args.kwargs.get("item") or call_args[1].get("item") or call_args[0][0]
        assert "expires_at" in item

    @pytest.mark.asyncio
    async def test_primary_key_format(self, dedup_service, mock_dynamodb):
        source_id = uuid4()
        await dedup_service.check_duplicate(source_id, "ext-123", "hash")
        call_args = mock_dynamodb.get_item.call_args_list[0]
        pk = call_args[0][0] if call_args[0] else call_args.kwargs["pk"]
        assert f"SRC#{source_id}" == pk

    @pytest.mark.asyncio
    async def test_cross_source_dedup(self, dedup_service, mock_dynamodb):
        """Same hash from different source should be detected."""
        source_a = uuid4()
        source_b = uuid4()
        # Source A writes
        mock_dynamodb.get_item.return_value = None
        await dedup_service.write_dedup_records(source_a, "ext-a", "same-hash", uuid4(), uuid4())
        # Source B checks - hash exists
        mock_dynamodb.get_item.side_effect = [None, {"pk": {"S": "x"}}]
        result = await dedup_service.check_duplicate(source_b, "ext-b", "same-hash")
        assert result == "duplicate_hash"
