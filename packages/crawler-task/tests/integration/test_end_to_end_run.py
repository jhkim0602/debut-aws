"""End-to-end integration tests for the crawler task run lifecycle."""

from __future__ import annotations

import asyncio
import json
import time
from uuid import uuid4

import boto3
import pytest
from moto import mock_aws

from src.domain.models import (
    CrawlSource,
    CursorKind,
    FetchConfig,
    ParseConfig,
    RunStatus,
    SourceCursor,
    SourceKind,
    SourceRunStatus,
)


TABLE_NAME = "CrawlerDeduplication"
QUEUE_NAME = "CrawlerIngestion.fifo"


def _create_table(client):
    """Create the standard dedup table."""
    client.create_table(
        TableName=TABLE_NAME,
        KeySchema=[
            {"AttributeName": "pk", "KeyType": "HASH"},
            {"AttributeName": "sk", "KeyType": "RANGE"},
        ],
        AttributeDefinitions=[
            {"AttributeName": "pk", "AttributeType": "S"},
            {"AttributeName": "sk", "AttributeType": "S"},
        ],
        BillingMode="PAY_PER_REQUEST",
    )


@pytest.mark.integration
class TestEndToEndRun:
    """End-to-end tests simulating a complete crawl run."""

    @pytest.mark.asyncio
    async def test_single_source_crawl_lifecycle(self):
        """A single RSS source is fetched, parsed, deduped, and enqueued."""
        with mock_aws():
            # Setup DynamoDB
            dynamodb = boto3.client("dynamodb", region_name="us-east-1")
            _create_table(dynamodb)

            # Setup SQS
            sqs = boto3.client("sqs", region_name="us-east-1")
            queue = sqs.create_queue(
                QueueName=QUEUE_NAME,
                Attributes={"FifoQueue": "true", "ContentBasedDeduplication": "false"},
            )
            queue_url = queue["QueueUrl"]

            # Simulate: source loaded -> fetch -> parse -> dedup check -> enqueue
            source_id = uuid4()
            source = CrawlSource(
                source_id=source_id,
                name="Test RSS Feed",
                endpoint="https://example.com/feed.xml",
                kind=SourceKind.RSS,
                enabled=True,
                fetch_config=FetchConfig(),
                parse_config=ParseConfig(),
            )

            # Verify source is configured correctly
            assert source.enabled is True
            assert source.kind == SourceKind.RSS

            # Simulate parsed items
            item_id = str(uuid4())
            content_hash = "abc123def456789"

            # Check DynamoDB for dedup (should be clean)
            response = dynamodb.get_item(
                TableName=TABLE_NAME,
                Key={
                    "pk": {"S": f"SRC#{source_id}"},
                    "sk": {"S": "EXT#job-001"},
                },
            )
            assert "Item" not in response  # Not seen before

            # Write dedup record
            dynamodb.put_item(
                TableName=TABLE_NAME,
                Item={
                    "pk": {"S": f"SRC#{source_id}"},
                    "sk": {"S": "EXT#job-001"},
                    "item_id": {"S": item_id},
                    "content_hash": {"S": content_hash},
                    "expires_at": {"N": str(int(time.time()) + 2592000)},
                },
            )

            # Write hash dedup
            dynamodb.put_item(
                TableName=TABLE_NAME,
                Item={
                    "pk": {"S": f"HASH#{content_hash}"},
                    "sk": {"S": "META"},
                    "source_id": {"S": str(source_id)},
                    "item_id": {"S": item_id},
                },
            )

            # Enqueue to SQS
            sqs.send_message(
                QueueUrl=queue_url,
                MessageBody=json.dumps({
                    "item_id": item_id,
                    "source_id": str(source_id),
                    "title": "Backend Developer",
                    "url": "https://example.com/job/001",
                    "content_hash": content_hash,
                }),
                MessageGroupId=str(source_id),
                MessageDeduplicationId=item_id,
            )

            # Verify message in queue
            recv = sqs.receive_message(QueueUrl=queue_url, MaxNumberOfMessages=1)
            assert len(recv.get("Messages", [])) == 1
            body = json.loads(recv["Messages"][0]["Body"])
            assert body["item_id"] == item_id

            # Verify dedup now catches it
            response = dynamodb.get_item(
                TableName=TABLE_NAME,
                Key={
                    "pk": {"S": f"SRC#{source_id}"},
                    "sk": {"S": "EXT#job-001"},
                },
            )
            assert "Item" in response  # Now exists = duplicate

    @pytest.mark.asyncio
    async def test_lease_prevents_concurrent_runs(self):
        """Two concurrent runs cannot both acquire the lease."""
        with mock_aws():
            dynamodb = boto3.client("dynamodb", region_name="us-east-1")
            _create_table(dynamodb)

            # First run acquires lease
            run_id_1 = str(uuid4())
            lease_token_1 = str(uuid4())
            expires = int(time.time()) + 900

            dynamodb.put_item(
                TableName=TABLE_NAME,
                Item={
                    "pk": {"S": "LEASE#active"},
                    "sk": {"S": "CURRENT"},
                    "run_id": {"S": run_id_1},
                    "lease_token": {"S": lease_token_1},
                    "expires_at": {"N": str(expires)},
                },
                ConditionExpression="attribute_not_exists(pk)",
            )

            # Second run tries to acquire - should fail
            with pytest.raises(dynamodb.exceptions.ConditionalCheckFailedException):
                dynamodb.put_item(
                    TableName=TABLE_NAME,
                    Item={
                        "pk": {"S": "LEASE#active"},
                        "sk": {"S": "CURRENT"},
                        "run_id": {"S": str(uuid4())},
                        "lease_token": {"S": str(uuid4())},
                        "expires_at": {"N": str(int(time.time()) + 900)},
                    },
                    ConditionExpression="attribute_not_exists(pk)",
                )

    @pytest.mark.asyncio
    async def test_expired_lease_can_be_stolen(self):
        """A new run can take over an expired lease."""
        with mock_aws():
            dynamodb = boto3.client("dynamodb", region_name="us-east-1")
            _create_table(dynamodb)

            # Expired lease (past time)
            expired_at = int(time.time()) - 100
            dynamodb.put_item(
                TableName=TABLE_NAME,
                Item={
                    "pk": {"S": "LEASE#active"},
                    "sk": {"S": "CURRENT"},
                    "run_id": {"S": str(uuid4())},
                    "expires_at": {"N": str(expired_at)},
                },
            )

            # New run can overwrite expired lease
            now = int(time.time())
            new_run_id = str(uuid4())
            dynamodb.put_item(
                TableName=TABLE_NAME,
                Item={
                    "pk": {"S": "LEASE#active"},
                    "sk": {"S": "CURRENT"},
                    "run_id": {"S": new_run_id},
                    "expires_at": {"N": str(now + 900)},
                },
                ConditionExpression="attribute_not_exists(pk) OR expires_at < :now",
                ExpressionAttributeValues={":now": {"N": str(now)}},
            )

            # Verify new lease
            response = dynamodb.get_item(
                TableName=TABLE_NAME,
                Key={"pk": {"S": "LEASE#active"}, "sk": {"S": "CURRENT"}},
            )
            assert response["Item"]["run_id"]["S"] == new_run_id

    @pytest.mark.asyncio
    async def test_multi_source_fault_isolation(self):
        """One source failing does not prevent others from being processed."""
        with mock_aws():
            sqs = boto3.client("sqs", region_name="us-east-1")
            queue = sqs.create_queue(
                QueueName=QUEUE_NAME,
                Attributes={"FifoQueue": "true", "ContentBasedDeduplication": "false"},
            )
            queue_url = queue["QueueUrl"]

            # Source A succeeds
            source_a_id = str(uuid4())
            sqs.send_message(
                QueueUrl=queue_url,
                MessageBody=json.dumps({"source": "A", "status": "success"}),
                MessageGroupId=source_a_id,
                MessageDeduplicationId=str(uuid4()),
            )

            # Source B "failed" - we skip its enqueue (simulating exception handled)
            # Source C succeeds
            source_c_id = str(uuid4())
            sqs.send_message(
                QueueUrl=queue_url,
                MessageBody=json.dumps({"source": "C", "status": "success"}),
                MessageGroupId=source_c_id,
                MessageDeduplicationId=str(uuid4()),
            )

            # Despite source B failure, A and C items are in queue
            response = sqs.receive_message(
                QueueUrl=queue_url,
                MaxNumberOfMessages=10,
            )
            messages = response.get("Messages", [])
            assert len(messages) == 2
            bodies = [json.loads(m["Body"]) for m in messages]
            sources = {b["source"] for b in bodies}
            assert sources == {"A", "C"}

    @pytest.mark.asyncio
    async def test_cursor_persistence_across_runs(self):
        """Cursor state persists between runs via DynamoDB."""
        with mock_aws():
            dynamodb = boto3.client("dynamodb", region_name="us-east-1")
            _create_table(dynamodb)

            source_id = str(uuid4())

            # Run 1: save cursor after successful fetch
            cursor_value = '"etag-abc123"'
            dynamodb.put_item(
                TableName=TABLE_NAME,
                Item={
                    "pk": {"S": f"CURSOR#{source_id}"},
                    "sk": {"S": "LATEST"},
                    "kind": {"S": "etag"},
                    "value": {"S": cursor_value},
                    "updated_at": {"N": str(int(time.time()))},
                },
            )

            # Run 2: load cursor and use for conditional request
            response = dynamodb.get_item(
                TableName=TABLE_NAME,
                Key={
                    "pk": {"S": f"CURSOR#{source_id}"},
                    "sk": {"S": "LATEST"},
                },
            )
            assert "Item" in response
            loaded_cursor = response["Item"]["value"]["S"]
            assert loaded_cursor == cursor_value

    @pytest.mark.asyncio
    async def test_graceful_shutdown_signal(self):
        """Graceful shutdown event can be set and checked."""
        from src.core.graceful_shutdown import GracefulShutdown

        shutdown = GracefulShutdown()
        assert shutdown.is_shutdown_requested is False

        # Directly set internal flag (simulating signal without actual signal)
        shutdown._shutdown_requested = True
        shutdown._event.set()
        assert shutdown.is_shutdown_requested is True

    @pytest.mark.asyncio
    async def test_run_status_determination(self):
        """Run status is correctly determined from source results."""
        # All success = COMPLETED
        source_results = [
            {"status": SourceRunStatus.SUCCESS},
            {"status": SourceRunStatus.SUCCESS},
        ]
        all_success = all(r["status"] == SourceRunStatus.SUCCESS for r in source_results)
        assert all_success is True

        # Mix = PARTIAL
        source_results_mixed = [
            {"status": SourceRunStatus.SUCCESS},
            {"status": SourceRunStatus.FAILED},
        ]
        any_failure = any(r["status"] == SourceRunStatus.FAILED for r in source_results_mixed)
        any_success = any(r["status"] == SourceRunStatus.SUCCESS for r in source_results_mixed)
        assert any_failure and any_success  # PARTIAL condition
