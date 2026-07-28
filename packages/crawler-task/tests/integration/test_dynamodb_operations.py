"""Integration tests for DynamoDB operations using moto."""

from __future__ import annotations

import time
from uuid import uuid4

import boto3
import pytest
from moto import mock_aws


TABLE_NAME = "CrawlerDeduplication"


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
class TestDynamoDBLeaseOperations:
    """Integration tests for lease operations."""

    @pytest.mark.asyncio
    async def test_lease_acquire_success(self):
        """First lease acquisition succeeds."""
        with mock_aws():
            client = boto3.client("dynamodb", region_name="us-east-1")
            _create_table(client)

            # Put a lease item directly
            client.put_item(
                TableName=TABLE_NAME,
                Item={
                    "pk": {"S": "LEASE#active"},
                    "sk": {"S": "CURRENT"},
                    "run_id": {"S": str(uuid4())},
                    "lease_token": {"S": str(uuid4())},
                    "expires_at": {"N": "0"},  # Already expired
                },
            )
            # Verify item exists
            response = client.get_item(
                TableName=TABLE_NAME,
                Key={"pk": {"S": "LEASE#active"}, "sk": {"S": "CURRENT"}},
            )
            assert "Item" in response

    @pytest.mark.asyncio
    async def test_dedup_record_write_and_read(self):
        """Dedup records can be written and read back."""
        with mock_aws():
            client = boto3.client("dynamodb", region_name="us-east-1")
            _create_table(client)

            source_id = uuid4()
            external_id = "ext-123"

            # Write primary dedup record
            client.put_item(
                TableName=TABLE_NAME,
                Item={
                    "pk": {"S": f"SRC#{source_id}"},
                    "sk": {"S": f"EXT#{external_id}"},
                    "item_id": {"S": str(uuid4())},
                    "content_hash": {"S": "abc123"},
                    "expires_at": {"N": "9999999999"},
                },
            )

            # Read it back
            response = client.get_item(
                TableName=TABLE_NAME,
                Key={
                    "pk": {"S": f"SRC#{source_id}"},
                    "sk": {"S": f"EXT#{external_id}"},
                },
            )
            assert response["Item"]["content_hash"]["S"] == "abc123"

    @pytest.mark.asyncio
    async def test_conditional_put_fails_on_active_lease(self):
        """Conditional put fails when active lease exists."""
        with mock_aws():
            client = boto3.client("dynamodb", region_name="us-east-1")
            _create_table(client)

            # Put active lease (far future expiry)
            client.put_item(
                TableName=TABLE_NAME,
                Item={
                    "pk": {"S": "LEASE#active"},
                    "sk": {"S": "CURRENT"},
                    "run_id": {"S": str(uuid4())},
                    "expires_at": {"N": str(int(time.time()) + 9999)},
                },
            )

            # Try to put with condition - should fail
            with pytest.raises(client.exceptions.ConditionalCheckFailedException):
                client.put_item(
                    TableName=TABLE_NAME,
                    Item={
                        "pk": {"S": "LEASE#active"},
                        "sk": {"S": "CURRENT"},
                        "run_id": {"S": str(uuid4())},
                        "expires_at": {"N": str(int(time.time()) + 900)},
                    },
                    ConditionExpression="attribute_not_exists(pk) OR expires_at < :now",
                    ExpressionAttributeValues={":now": {"N": str(int(time.time()))}},
                )

    @pytest.mark.asyncio
    async def test_hash_dedup_record_cross_source(self):
        """Hash-based dedup catches same content from different sources."""
        with mock_aws():
            client = boto3.client("dynamodb", region_name="us-east-1")
            _create_table(client)

            content_hash = "sha256_same_content"

            # Source A writes hash record
            client.put_item(
                TableName=TABLE_NAME,
                Item={
                    "pk": {"S": f"HASH#{content_hash}"},
                    "sk": {"S": "META"},
                    "source_id": {"S": str(uuid4())},
                    "item_id": {"S": str(uuid4())},
                },
            )

            # Source B checks and finds it
            response = client.get_item(
                TableName=TABLE_NAME,
                Key={
                    "pk": {"S": f"HASH#{content_hash}"},
                    "sk": {"S": "META"},
                },
            )
            assert "Item" in response

    @pytest.mark.asyncio
    async def test_ttl_attribute_present(self):
        """Dedup records have TTL expires_at attribute."""
        with mock_aws():
            client = boto3.client("dynamodb", region_name="us-east-1")
            _create_table(client)

            ttl = int(time.time()) + 2592000  # 30 days

            client.put_item(
                TableName=TABLE_NAME,
                Item={
                    "pk": {"S": "SRC#test"},
                    "sk": {"S": "EXT#001"},
                    "expires_at": {"N": str(ttl)},
                },
            )

            response = client.get_item(
                TableName=TABLE_NAME,
                Key={"pk": {"S": "SRC#test"}, "sk": {"S": "EXT#001"}},
            )
            assert "expires_at" in response["Item"]
            assert int(response["Item"]["expires_at"]["N"]) == ttl
