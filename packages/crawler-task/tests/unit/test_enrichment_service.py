"""Tests for enrichment service."""

import json
from unittest.mock import ANY, AsyncMock
from uuid import uuid4

import pytest

from src.domain.models import EnrichmentBudget
from src.services.enrichment_service import EnrichmentService


@pytest.fixture
def mock_bedrock():
    mock = AsyncMock()
    mock.invoke_model = AsyncMock(return_value={
        "body": type("Body", (), {"read": lambda self: json.dumps({
            "content": [{"text": '{"category":"engineering","summary":"A backend role"}'}],
            "usage": {"input_tokens": 100, "output_tokens": 50},
        }).encode()})(),
    })
    return mock


@pytest.fixture
def enrichment_service(mock_bedrock, mock_repository):
    return EnrichmentService(mock_bedrock, mock_repository, "test-model")


class TestEnrichmentService:
    """Tests for EnrichmentService."""

    @pytest.mark.asyncio
    async def test_successful_enrichment(self, enrichment_service, mock_repository):
        budget = EnrichmentBudget(max_calls=10, max_tokens=5000)
        payload = json.dumps({"title": "Backend Engineer", "content": "Looking for a skilled developer with 5 years experience in Python and AWS."})
        result = await enrichment_service.enrich(uuid4(), uuid4(), payload, budget)
        assert result.success is True
        assert result.tokens_used > 0
        mock_repository.update_content_item_enrichment.assert_called()

    @pytest.mark.asyncio
    async def test_budget_consumed(self, enrichment_service):
        budget = EnrichmentBudget(max_calls=10, max_tokens=5000)
        payload = json.dumps({"title": "Test", "content": "A role requiring significant expertise in modern technologies"})
        await enrichment_service.enrich(uuid4(), uuid4(), payload, budget)
        assert budget.calls_used == 1
        assert budget.tokens_used > 0

    @pytest.mark.asyncio
    async def test_short_content_skipped(self, enrichment_service, mock_repository):
        budget = EnrichmentBudget()
        result = await enrichment_service.enrich(uuid4(), uuid4(), '{"title":"X"}', budget)
        assert result.success is False
        mock_repository.update_content_item_enrichment.assert_called_with(
            ANY, "skipped"
        )

    @pytest.mark.asyncio
    async def test_bedrock_error_non_fatal(self, enrichment_service, mock_bedrock, mock_repository):
        mock_bedrock.invoke_model.side_effect = RuntimeError("Throttled")
        budget = EnrichmentBudget()
        payload = json.dumps({"title": "Test Job", "content": "A long description that is more than fifty characters for testing"})
        result = await enrichment_service.enrich(uuid4(), uuid4(), payload, budget)
        assert result.success is False
        mock_repository.update_content_item_enrichment.assert_called_with(
            ANY, "failed"
        )

    @pytest.mark.asyncio
    async def test_circuit_breaker(self, enrichment_service, mock_bedrock, mock_repository):
        """After many failures, circuit breaker skips remaining."""
        mock_bedrock.invoke_model.side_effect = RuntimeError("Error")
        budget = EnrichmentBudget(max_calls=20, max_tokens=100000)
        payload = json.dumps({"title": "Test Job", "content": "A long description that is more than fifty characters for testing enrichment"})
        # Fill the failure window
        for _ in range(10):
            await enrichment_service.enrich(uuid4(), uuid4(), payload, budget)
        # Next call should be circuit-broken
        mock_bedrock.invoke_model.side_effect = None  # Reset
        result = await enrichment_service.enrich(uuid4(), uuid4(), payload, budget)
        assert result.success is False  # Skipped due to circuit breaker
