"""Tests for SQS publisher."""

from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from src.adapters.sqs_publisher import SQSPublisher, SQSPublishError
from src.domain.models import CrawlItemMessage, SourceKind


@pytest.fixture
def sqs_client():
    mock = AsyncMock()
    mock.send_message = AsyncMock(return_value={"MessageId": "msg-123"})
    return mock


@pytest.fixture
def publisher(sqs_client):
    return SQSPublisher(sqs_client, "https://sqs.region.amazonaws.com/123/queue.fifo")


@pytest.fixture
def sample_message():
    return CrawlItemMessage(
        item_id=uuid4(),
        source_id=uuid4(),
        run_id=uuid4(),
        external_id="ext-001",
        content_hash="hash123",
        title="Test Job",
        url="https://example.com/job/1",
        raw_payload='{"title":"Test Job"}',
        source_kind=SourceKind.RSS,
        discovered_at="2026-07-28T10:00:00Z",
    )


class TestSQSPublisher:
    """Tests for SQSPublisher."""

    @pytest.mark.asyncio
    async def test_publish_returns_message_id(self, publisher, sample_message):
        msg_id = await publisher.publish(sample_message)
        assert msg_id == "msg-123"

    @pytest.mark.asyncio
    async def test_message_group_id_is_source_id(self, publisher, sqs_client, sample_message):
        await publisher.publish(sample_message)
        call_kwargs = sqs_client.send_message.call_args.kwargs
        assert call_kwargs["MessageGroupId"] == str(sample_message.source_id)

    @pytest.mark.asyncio
    async def test_dedup_id_is_item_id(self, publisher, sqs_client, sample_message):
        await publisher.publish(sample_message)
        call_kwargs = sqs_client.send_message.call_args.kwargs
        assert call_kwargs["MessageDeduplicationId"] == str(sample_message.item_id)

    @pytest.mark.asyncio
    async def test_message_body_is_json(self, publisher, sqs_client, sample_message):
        await publisher.publish(sample_message)
        call_kwargs = sqs_client.send_message.call_args.kwargs
        import json
        body = json.loads(call_kwargs["MessageBody"])
        assert body["external_id"] == "ext-001"

    @pytest.mark.asyncio
    async def test_sqs_error_raises(self, publisher, sqs_client, sample_message):
        sqs_client.send_message.side_effect = RuntimeError("SQS down")
        with pytest.raises(SQSPublishError):
            await publisher.publish(sample_message)

    @pytest.mark.asyncio
    async def test_queue_url_passed(self, publisher, sqs_client, sample_message):
        await publisher.publish(sample_message)
        call_kwargs = sqs_client.send_message.call_args.kwargs
        assert "queue.fifo" in call_kwargs["QueueUrl"]
