"""SQS FIFO queue publisher for crawled items."""

from __future__ import annotations

import json
from typing import Any

import structlog

from ..domain.models import CrawlItemMessage

logger = structlog.get_logger()


class SQSPublishError(Exception):
    """Raised when SQS message publish fails."""


class SQSPublisher:
    """Publishes crawled items to SQS FIFO queue."""

    def __init__(self, client: Any, queue_url: str) -> None:
        self._client = client
        self._queue_url = queue_url

    async def publish(self, message: CrawlItemMessage) -> str:
        """Publish a crawl item message to the FIFO queue.

        MessageGroupId = source_id (ordering per source)
        MessageDeduplicationId = item_id (exactly-once within 5min window)

        Returns the SQS message ID.
        """
        body = message.model_dump_json()

        try:
            response = await self._client.send_message(
                QueueUrl=self._queue_url,
                MessageBody=body,
                MessageGroupId=str(message.source_id),
                MessageDeduplicationId=str(message.item_id),
            )
            msg_id = response["MessageId"]
            logger.debug(
                "sqs_message_published",
                item_id=str(message.item_id),
                message_id=msg_id,
            )
            return msg_id
        except Exception as e:
            logger.error(
                "sqs_publish_failed",
                item_id=str(message.item_id),
                source_id=str(message.source_id),
                error=str(e),
            )
            raise SQSPublishError(f"Failed to publish message: {e}") from e
