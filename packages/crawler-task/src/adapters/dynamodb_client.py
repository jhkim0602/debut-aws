"""Thin async wrapper over DynamoDB operations using aiobotocore."""

from __future__ import annotations

from typing import Any

import structlog
from botocore.exceptions import ClientError

logger = structlog.get_logger()


class ConditionalCheckFailedError(Exception):
    """Raised when a DynamoDB conditional write fails."""


class DynamoDBClient:
    """Async DynamoDB operations wrapper."""

    def __init__(self, client: Any, table_name: str) -> None:
        self._client = client
        self._table_name = table_name

    async def get_item(self, pk: str, sk: str) -> dict[str, Any] | None:
        """Get a single item by composite key."""
        try:
            response = await self._client.get_item(
                TableName=self._table_name,
                Key={"pk": {"S": pk}, "sk": {"S": sk}},
            )
            return response.get("Item")
        except ClientError as e:
            logger.error("dynamodb_get_failed", pk=pk, sk=sk, error=str(e))
            raise

    async def put_item(
        self,
        item: dict[str, Any],
        condition_expression: str | None = None,
        expression_values: dict[str, Any] | None = None,
    ) -> None:
        """Put an item with optional condition expression."""
        kwargs: dict[str, Any] = {
            "TableName": self._table_name,
            "Item": self._serialize_item(item),
        }
        if condition_expression:
            kwargs["ConditionExpression"] = condition_expression
        if expression_values:
            kwargs["ExpressionAttributeValues"] = expression_values

        try:
            await self._client.put_item(**kwargs)
        except ClientError as e:
            if e.response["Error"]["Code"] == "ConditionalCheckFailedException":
                raise ConditionalCheckFailedError(str(e))
            raise

    async def delete_item(
        self,
        pk: str,
        sk: str,
        condition_expression: str | None = None,
        expression_values: dict[str, Any] | None = None,
    ) -> None:
        """Delete an item with optional condition."""
        kwargs: dict[str, Any] = {
            "TableName": self._table_name,
            "Key": {"pk": {"S": pk}, "sk": {"S": sk}},
        }
        if condition_expression:
            kwargs["ConditionExpression"] = condition_expression
        if expression_values:
            kwargs["ExpressionAttributeValues"] = expression_values

        try:
            await self._client.delete_item(**kwargs)
        except ClientError as e:
            if e.response["Error"]["Code"] == "ConditionalCheckFailedException":
                raise ConditionalCheckFailedError(str(e))
            raise

    async def query(self, pk: str, sk_prefix: str | None = None) -> list[dict[str, Any]]:
        """Query items by partition key with optional sort key prefix."""
        kwargs: dict[str, Any] = {
            "TableName": self._table_name,
            "KeyConditionExpression": "pk = :pk",
            "ExpressionAttributeValues": {":pk": {"S": pk}},
        }
        if sk_prefix:
            kwargs["KeyConditionExpression"] += " AND begins_with(sk, :sk_prefix)"
            kwargs["ExpressionAttributeValues"][":sk_prefix"] = {"S": sk_prefix}

        response = await self._client.query(**kwargs)
        return response.get("Items", [])

    @staticmethod
    def _serialize_item(item: dict[str, Any]) -> dict[str, dict[str, str]]:
        """Serialize a dict to DynamoDB attribute format."""
        serialized: dict[str, dict[str, str]] = {}
        for key, value in item.items():
            if isinstance(value, bool):
                serialized[key] = {"BOOL": str(value).lower()}
            elif isinstance(value, str):
                serialized[key] = {"S": value}
            elif isinstance(value, int | float):
                serialized[key] = {"N": str(value)}
            elif value is None:
                serialized[key] = {"NULL": "true"}
            else:
                serialized[key] = {"S": str(value)}
        return serialized
