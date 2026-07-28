"""Tests for lease manager."""

from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from src.adapters.dynamodb_client import ConditionalCheckFailedError
from src.domain.models import LeaseResult
from src.services.lease_manager import LeaseManager


@pytest.fixture
def lease_manager(mock_dynamodb, mock_repository):
    return LeaseManager(mock_dynamodb, mock_repository)


class TestLeaseManager:
    """Tests for LeaseManager."""

    @pytest.mark.asyncio
    async def test_successful_acquisition(self, lease_manager, mock_dynamodb, mock_repository):
        result = await lease_manager.acquire(
            run_id=uuid4(),
            scheduled_at="2026-07-28T00:00:00Z",
            task_arn="arn:aws:ecs:us-east-1:123:task/test",
            max_run_duration=900,
        )
        assert result == LeaseResult.SUCCESS
        assert lease_manager.lease_token is not None
        mock_dynamodb.put_item.assert_called_once()
        mock_repository.insert_crawl_run.assert_called_once()

    @pytest.mark.asyncio
    async def test_lease_conflict(self, lease_manager, mock_dynamodb):
        mock_dynamodb.put_item.side_effect = ConditionalCheckFailedError("conflict")
        result = await lease_manager.acquire(
            run_id=uuid4(),
            scheduled_at="2026-07-28T00:00:00Z",
            task_arn="arn:aws:ecs:us-east-1:123:task/test",
            max_run_duration=900,
        )
        assert result == LeaseResult.CONFLICT
        assert lease_manager.lease_token is None

    @pytest.mark.asyncio
    async def test_dynamodb_error_returns_error(self, lease_manager, mock_dynamodb):
        mock_dynamodb.put_item.side_effect = RuntimeError("DynamoDB unavailable")
        result = await lease_manager.acquire(
            run_id=uuid4(),
            scheduled_at="2026-07-28T00:00:00Z",
            task_arn="arn:aws:ecs:us-east-1:123:task/test",
            max_run_duration=900,
        )
        assert result == LeaseResult.ERROR

    @pytest.mark.asyncio
    async def test_pg_failure_releases_dynamodb_lease(self, lease_manager, mock_dynamodb, mock_repository):
        mock_repository.insert_crawl_run.side_effect = RuntimeError("PG down")
        result = await lease_manager.acquire(
            run_id=uuid4(),
            scheduled_at="2026-07-28T00:00:00Z",
            task_arn="arn:aws:ecs:us-east-1:123:task/test",
            max_run_duration=900,
        )
        assert result == LeaseResult.ERROR
        mock_dynamodb.delete_item.assert_called_once()

    @pytest.mark.asyncio
    async def test_release_with_token(self, lease_manager, mock_dynamodb, mock_repository):
        await lease_manager.acquire(
            run_id=uuid4(),
            scheduled_at="2026-07-28T00:00:00Z",
            task_arn="arn:aws:ecs:us-east-1:123:task/test",
            max_run_duration=900,
        )
        run_id = uuid4()
        await lease_manager.release(run_id)
        mock_dynamodb.delete_item.assert_called()

    @pytest.mark.asyncio
    async def test_release_without_token(self, lease_manager, mock_dynamodb):
        """Release when no lease is held should be a no-op."""
        await lease_manager.release(uuid4())
        mock_dynamodb.delete_item.assert_not_called()

    @pytest.mark.asyncio
    async def test_release_already_reclaimed(self, lease_manager, mock_dynamodb, mock_repository):
        await lease_manager.acquire(
            run_id=uuid4(),
            scheduled_at="2026-07-28T00:00:00Z",
            task_arn="arn:aws:ecs:us-east-1:123:task/test",
            max_run_duration=900,
        )
        mock_dynamodb.delete_item.side_effect = ConditionalCheckFailedError("reclaimed")
        # Should not raise
        await lease_manager.release(uuid4())

    @pytest.mark.asyncio
    async def test_lease_token_stored(self, lease_manager, mock_dynamodb, mock_repository):
        await lease_manager.acquire(
            run_id=uuid4(),
            scheduled_at="2026-07-28T00:00:00Z",
            task_arn="arn:aws:ecs:us-east-1:123:task/test",
            max_run_duration=900,
        )
        assert lease_manager.lease_token is not None
