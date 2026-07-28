"""Tests for source health service."""

from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from src.domain.models import SourceRunStatus
from src.services.source_health_service import AUTO_DISABLE_THRESHOLD, SourceHealthService


@pytest.fixture
def health_service(mock_repository):
    return SourceHealthService(mock_repository)


class TestSourceHealthService:
    """Tests for SourceHealthService."""

    @pytest.mark.asyncio
    async def test_success_resets_failures(self, health_service, mock_repository):
        result = await health_service.update_health(uuid4(), SourceRunStatus.SUCCESS, 3)
        assert result == 0
        mock_repository.update_source_health.assert_called_once()
        call_kwargs = mock_repository.update_source_health.call_args.kwargs
        assert call_kwargs["consecutive_failures"] == 0

    @pytest.mark.asyncio
    async def test_failed_increments(self, health_service, mock_repository):
        result = await health_service.update_health(uuid4(), SourceRunStatus.FAILED, 2)
        assert result == 3

    @pytest.mark.asyncio
    async def test_partial_no_change(self, health_service, mock_repository):
        result = await health_service.update_health(uuid4(), SourceRunStatus.PARTIAL, 2)
        assert result == 2
        mock_repository.update_source_health.assert_not_called()

    @pytest.mark.asyncio
    async def test_skipped_no_change(self, health_service, mock_repository):
        result = await health_service.update_health(uuid4(), SourceRunStatus.SKIPPED, 1)
        assert result == 1
        mock_repository.update_source_health.assert_not_called()

    @pytest.mark.asyncio
    async def test_auto_disable_at_threshold(self, health_service, mock_repository):
        result = await health_service.update_health(
            uuid4(), SourceRunStatus.FAILED, AUTO_DISABLE_THRESHOLD - 1
        )
        assert result == AUTO_DISABLE_THRESHOLD
        call_kwargs = mock_repository.update_source_health.call_args.kwargs
        assert call_kwargs["enabled"] is False
        assert "auto_disabled" in call_kwargs["disabled_reason"]

    @pytest.mark.asyncio
    async def test_below_threshold_not_disabled(self, health_service, mock_repository):
        result = await health_service.update_health(uuid4(), SourceRunStatus.FAILED, 1)
        assert result == 2
        call_kwargs = mock_repository.update_source_health.call_args.kwargs
        assert "enabled" not in call_kwargs or call_kwargs.get("enabled") is None

    @pytest.mark.asyncio
    async def test_success_after_failures(self, health_service, mock_repository):
        """Success resets counter regardless of previous failure count."""
        result = await health_service.update_health(uuid4(), SourceRunStatus.SUCCESS, 4)
        assert result == 0
