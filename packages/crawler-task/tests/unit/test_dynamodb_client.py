"""Tests for the DynamoDB client wrapper."""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock

import pytest
from botocore.exceptions import ClientError

from src.adapters.dynamodb_client import ConditionalCheckFailedError, DynamoDBClient


@pytest.fixture
def mock_boto_client():
    return AsyncMock()


@pytest.fixture
def ddb_client(mock_boto_client):
    return DynamoDBClient(mock_boto_client, "TestTable")


class TestGetItem:
    """Tests for DynamoDBClient.get_item."""

    @pytest.mark.asyncio
    async def test_returns_item_when_found(self, ddb_client, mock_boto_client):
        mock_boto_client.get_item.return_value = {
            "Item": {"pk": {"S": "TEST#1"}, "sk": {"S": "DATA"}, "value": {"S": "hello"}}
        }
        result = await ddb_client.get_item("TEST#1", "DATA")
        assert result is not None
        assert result["pk"]["S"] == "TEST#1"

    @pytest.mark.asyncio
    async def test_returns_none_when_not_found(self, ddb_client, mock_boto_client):
        mock_boto_client.get_item.return_value = {}
        result = await ddb_client.get_item("MISSING#1", "DATA")
        assert result is None

    @pytest.mark.asyncio
    async def test_raises_on_client_error(self, ddb_client, mock_boto_client):
        mock_boto_client.get_item.side_effect = ClientError(
            {"Error": {"Code": "InternalServerError", "Message": "fail"}}, "GetItem"
        )
        with pytest.raises(ClientError):
            await ddb_client.get_item("pk", "sk")


class TestPutItem:
    """Tests for DynamoDBClient.put_item."""

    @pytest.mark.asyncio
    async def test_put_simple_item(self, ddb_client, mock_boto_client):
        mock_boto_client.put_item.return_value = {}
        await ddb_client.put_item({"pk": "TEST#1", "sk": "DATA", "name": "test"})
        mock_boto_client.put_item.assert_called_once()
        call_kwargs = mock_boto_client.put_item.call_args[1]
        assert call_kwargs["TableName"] == "TestTable"
        assert call_kwargs["Item"]["pk"] == {"S": "TEST#1"}

    @pytest.mark.asyncio
    async def test_put_with_condition(self, ddb_client, mock_boto_client):
        mock_boto_client.put_item.return_value = {}
        await ddb_client.put_item(
            {"pk": "LEASE", "sk": "CURRENT"},
            condition_expression="attribute_not_exists(pk)",
        )
        call_kwargs = mock_boto_client.put_item.call_args[1]
        assert call_kwargs["ConditionExpression"] == "attribute_not_exists(pk)"

    @pytest.mark.asyncio
    async def test_put_with_expression_values(self, ddb_client, mock_boto_client):
        mock_boto_client.put_item.return_value = {}
        await ddb_client.put_item(
            {"pk": "LEASE", "sk": "CURRENT"},
            condition_expression="expires_at < :now",
            expression_values={":now": {"N": "12345"}},
        )
        call_kwargs = mock_boto_client.put_item.call_args[1]
        assert call_kwargs["ExpressionAttributeValues"] == {":now": {"N": "12345"}}

    @pytest.mark.asyncio
    async def test_conditional_check_raises_custom_error(self, ddb_client, mock_boto_client):
        mock_boto_client.put_item.side_effect = ClientError(
            {"Error": {"Code": "ConditionalCheckFailedException", "Message": "conflict"}},
            "PutItem",
        )
        with pytest.raises(ConditionalCheckFailedError):
            await ddb_client.put_item(
                {"pk": "LEASE", "sk": "CURRENT"},
                condition_expression="attribute_not_exists(pk)",
            )

    @pytest.mark.asyncio
    async def test_non_conditional_error_propagates(self, ddb_client, mock_boto_client):
        mock_boto_client.put_item.side_effect = ClientError(
            {"Error": {"Code": "ProvisionedThroughputExceededException", "Message": "throttled"}},
            "PutItem",
        )
        with pytest.raises(ClientError):
            await ddb_client.put_item({"pk": "TEST", "sk": "DATA"})


class TestDeleteItem:
    """Tests for DynamoDBClient.delete_item."""

    @pytest.mark.asyncio
    async def test_delete_simple(self, ddb_client, mock_boto_client):
        mock_boto_client.delete_item.return_value = {}
        await ddb_client.delete_item("pk-val", "sk-val")
        mock_boto_client.delete_item.assert_called_once()

    @pytest.mark.asyncio
    async def test_delete_with_condition(self, ddb_client, mock_boto_client):
        mock_boto_client.delete_item.return_value = {}
        await ddb_client.delete_item(
            "LEASE#active", "CURRENT",
            condition_expression="lease_token = :token",
            expression_values={":token": {"S": "abc"}},
        )
        call_kwargs = mock_boto_client.delete_item.call_args[1]
        assert call_kwargs["ConditionExpression"] == "lease_token = :token"

    @pytest.mark.asyncio
    async def test_conditional_delete_raises_custom_error(self, ddb_client, mock_boto_client):
        mock_boto_client.delete_item.side_effect = ClientError(
            {"Error": {"Code": "ConditionalCheckFailedException", "Message": "mismatch"}},
            "DeleteItem",
        )
        with pytest.raises(ConditionalCheckFailedError):
            await ddb_client.delete_item(
                "LEASE#active", "CURRENT",
                condition_expression="lease_token = :token",
                expression_values={":token": {"S": "wrong"}},
            )


class TestQuery:
    """Tests for DynamoDBClient.query."""

    @pytest.mark.asyncio
    async def test_query_by_pk(self, ddb_client, mock_boto_client):
        mock_boto_client.query.return_value = {
            "Items": [
                {"pk": {"S": "SRC#123"}, "sk": {"S": "EXT#a"}},
                {"pk": {"S": "SRC#123"}, "sk": {"S": "EXT#b"}},
            ]
        }
        results = await ddb_client.query("SRC#123")
        assert len(results) == 2

    @pytest.mark.asyncio
    async def test_query_with_sk_prefix(self, ddb_client, mock_boto_client):
        mock_boto_client.query.return_value = {"Items": []}
        await ddb_client.query("SRC#123", sk_prefix="EXT#")
        call_kwargs = mock_boto_client.query.call_args[1]
        assert "begins_with(sk, :sk_prefix)" in call_kwargs["KeyConditionExpression"]
        assert call_kwargs["ExpressionAttributeValues"][":sk_prefix"] == {"S": "EXT#"}

    @pytest.mark.asyncio
    async def test_query_empty_returns_empty_list(self, ddb_client, mock_boto_client):
        mock_boto_client.query.return_value = {}
        results = await ddb_client.query("NONEXIST")
        assert results == []


class TestSerializeItem:
    """Tests for DynamoDBClient._serialize_item."""

    def test_string_value(self):
        result = DynamoDBClient._serialize_item({"name": "test"})
        assert result == {"name": {"S": "test"}}

    def test_integer_value(self):
        result = DynamoDBClient._serialize_item({"count": 42})
        assert result == {"count": {"N": "42"}}

    def test_float_value(self):
        result = DynamoDBClient._serialize_item({"score": 3.14})
        assert result == {"score": {"N": "3.14"}}

    def test_boolean_value(self):
        result = DynamoDBClient._serialize_item({"active": True})
        assert result == {"active": {"BOOL": "true"}}

    def test_none_value(self):
        result = DynamoDBClient._serialize_item({"empty": None})
        assert result == {"empty": {"NULL": "true"}}

    def test_other_type_falls_to_str(self):
        from uuid import UUID
        uid = UUID("12345678-1234-1234-1234-123456789abc")
        result = DynamoDBClient._serialize_item({"id": uid})
        assert result == {"id": {"S": "12345678-1234-1234-1234-123456789abc"}}
