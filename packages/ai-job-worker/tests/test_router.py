"""Tests for job router."""

import pytest
from unittest.mock import AsyncMock, patch

from src.handlers.router import JobRouter


class TestJobRouter:
    def test_registered_handlers(self):
        """Should register all known job types."""
        router = JobRouter()
        expected_types = {
            "resume_tailor",
            "cover_letter_generate",
            "interview_feedback",
            "portfolio_generate",
            "content_enrich",
        }
        assert set(router.handlers.keys()) == expected_types

    async def test_route_to_correct_handler(self):
        """Should dispatch to the matching handler."""
        router = JobRouter()
        mock_handler = AsyncMock(return_value={"result": "ok"})
        router.handlers["resume_tailor"].execute = mock_handler

        result = await router.handle(
            "job-001", "resume_tailor", {"resume_content": "x", "job_description": "y"}
        )

        mock_handler.assert_called_once_with(
            "job-001", {"resume_content": "x", "job_description": "y"}
        )
        assert result == {"result": "ok"}

    async def test_unknown_job_type_raises(self):
        """Should raise ValueError for unknown job types."""
        router = JobRouter()

        with pytest.raises(ValueError, match="Unknown job type: invalid_type"):
            await router.handle("job-001", "invalid_type", {})

    async def test_handler_exception_propagates(self):
        """Should propagate handler exceptions to the caller."""
        router = JobRouter()
        router.handlers["resume_tailor"].execute = AsyncMock(
            side_effect=RuntimeError("Bedrock down")
        )

        with pytest.raises(RuntimeError, match="Bedrock down"):
            await router.handle("job-001", "resume_tailor", {})
