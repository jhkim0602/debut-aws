"""Bedrock enrichment service with budget tracking and circuit breaker."""

from __future__ import annotations

import json
import time
from typing import Any
from uuid import UUID

import structlog

from ..adapters.postgresql_repository import PostgreSQLRepository
from ..domain.models import EnrichmentBudget, EnrichmentResult

logger = structlog.get_logger()

ENRICHMENT_SYSTEM_PROMPT = """You are a job posting classifier. Given a job posting, provide:
1. category: one of [engineering, design, product, data, marketing, operations, other]
2. summary: a 1-2 sentence summary of the role

Respond in JSON format: {"category": "...", "summary": "..."}"""

CIRCUIT_BREAKER_WINDOW = 10
CIRCUIT_BREAKER_THRESHOLD = 0.5


class EnrichmentService:
    """Non-blocking Bedrock enrichment with budget and circuit breaker."""

    def __init__(
        self,
        bedrock_client: Any,
        repository: PostgreSQLRepository,
        model_id: str,
    ) -> None:
        self._bedrock = bedrock_client
        self._repository = repository
        self._model_id = model_id
        self._recent_results: list[bool] = []  # True=success, False=failure

    def _check_circuit_breaker(self) -> bool:
        """Check if circuit breaker should trip.

        Trips when >= 50% failure in last 10 calls.
        """
        if len(self._recent_results) < CIRCUIT_BREAKER_WINDOW:
            return False
        window = self._recent_results[-CIRCUIT_BREAKER_WINDOW:]
        failure_rate = window.count(False) / len(window)
        return failure_rate >= CIRCUIT_BREAKER_THRESHOLD

    async def enrich(
        self,
        item_id: UUID,
        run_id: UUID,
        raw_payload: str,
        budget: EnrichmentBudget,
    ) -> EnrichmentResult:
        """Attempt to enrich an item via Bedrock.

        Non-blocking: failure never promotes to item failure.
        """
        # Check circuit breaker
        if self._check_circuit_breaker():
            logger.warning("enrichment_circuit_breaker_open", item_id=str(item_id))
            await self._repository.update_content_item_enrichment(item_id, "skipped")
            return EnrichmentResult(success=False, tokens_used=0)

        # Extract text for enrichment
        try:
            payload = json.loads(raw_payload) if isinstance(raw_payload, str) else raw_payload
            text = f"{payload.get('title', '')} {payload.get('content', '')}"
        except (json.JSONDecodeError, AttributeError):
            text = str(raw_payload)[:4096]

        if len(text.strip()) < 50:
            await self._repository.update_content_item_enrichment(item_id, "skipped")
            return EnrichmentResult(success=False, tokens_used=0)

        # Call Bedrock
        start = time.monotonic()
        try:
            response = await self._bedrock.invoke_model(
                modelId=self._model_id,
                body=json.dumps({
                    "messages": [{"role": "user", "content": text[:4096]}],
                    "system": ENRICHMENT_SYSTEM_PROMPT,
                    "max_tokens": 512,
                    "temperature": 0.1,
                }),
            )
        except Exception as e:
            error_type = type(e).__name__
            self._recent_results.append(False)
            logger.warning("enrichment_failed", item_id=str(item_id), error=error_type)
            await self._repository.update_content_item_enrichment(item_id, "failed")
            return EnrichmentResult(success=False, tokens_used=0)

        elapsed_ms = int((time.monotonic() - start) * 1000)

        # Parse response
        try:
            response_body = json.loads(response["body"].read()) if hasattr(response.get("body"), "read") else response
            tokens_used = response_body.get("usage", {}).get("input_tokens", 0) + response_body.get("usage", {}).get("output_tokens", 0)
            content = response_body.get("content", [{}])[0].get("text", "{}")
            result = json.loads(content)
        except (json.JSONDecodeError, KeyError, IndexError):
            self._recent_results.append(False)
            await self._repository.update_content_item_enrichment(item_id, "failed")
            return EnrichmentResult(success=False, tokens_used=0)

        # Success
        self._recent_results.append(True)
        budget.consume(calls=1, tokens=tokens_used)

        await self._repository.update_content_item_enrichment(
            item_id, "enriched", result
        )

        return EnrichmentResult(
            success=True,
            tokens_used=tokens_used,
            category=result.get("category"),
            summary=result.get("summary"),
        )
