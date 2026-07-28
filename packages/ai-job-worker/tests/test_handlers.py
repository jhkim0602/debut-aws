"""Tests for individual job handlers."""

import pytest
from unittest.mock import AsyncMock

from src.handlers.resume_tailor import ResumeTailorHandler
from src.handlers.cover_letter_generate import CoverLetterGenerateHandler
from src.handlers.interview_feedback import InterviewFeedbackHandler
from src.handlers.portfolio_generate import PortfolioGenerateHandler
from src.handlers.content_enrich import ContentEnrichHandler


class TestResumeTailorHandler:
    async def test_execute_success(self, mock_bedrock):
        """Should invoke Bedrock and return tailored content."""
        handler = ResumeTailorHandler(bedrock=mock_bedrock)

        result = await handler.execute(
            "job-001",
            {"resume_content": "My resume", "job_description": "Backend dev role"},
        )

        assert "tailored_content" in result
        mock_bedrock.invoke.assert_called_once()
        call_args = mock_bedrock.invoke.call_args
        assert "My resume" in call_args.args[0]
        assert "Backend dev role" in call_args.args[0]

    async def test_missing_resume_content(self, mock_bedrock):
        """Should raise ValueError when resume_content is missing."""
        handler = ResumeTailorHandler(bedrock=mock_bedrock)

        with pytest.raises(ValueError, match="resume_content"):
            await handler.execute("job-001", {"job_description": "test"})

    async def test_missing_job_description(self, mock_bedrock):
        """Should raise ValueError when job_description is missing."""
        handler = ResumeTailorHandler(bedrock=mock_bedrock)

        with pytest.raises(ValueError, match="job_description"):
            await handler.execute("job-001", {"resume_content": "test"})


class TestCoverLetterGenerateHandler:
    async def test_execute_success(self, mock_bedrock):
        """Should invoke Bedrock with questions formatted."""
        handler = CoverLetterGenerateHandler(bedrock=mock_bedrock)

        result = await handler.execute(
            "job-002",
            {
                "questions": ["Why this company?", "Your strength?"],
                "resume_summary": "5 years backend",
                "company_info": "Tech startup",
            },
        )

        assert "answers" in result
        mock_bedrock.invoke.assert_called_once()
        prompt = mock_bedrock.invoke.call_args.args[0]
        assert "Why this company?" in prompt
        assert "Your strength?" in prompt

    async def test_missing_questions(self, mock_bedrock):
        """Should raise ValueError when questions missing."""
        handler = CoverLetterGenerateHandler(bedrock=mock_bedrock)

        with pytest.raises(ValueError, match="questions"):
            await handler.execute("job-002", {"resume_summary": "test"})

    async def test_optional_fields(self, mock_bedrock):
        """Should work with only required fields."""
        handler = CoverLetterGenerateHandler(bedrock=mock_bedrock)

        result = await handler.execute(
            "job-002",
            {"questions": ["Tell me about yourself"]},
        )

        assert "answers" in result


class TestInterviewFeedbackHandler:
    async def test_execute_success(self, mock_bedrock):
        """Should format Q&A and invoke Bedrock."""
        handler = InterviewFeedbackHandler(bedrock=mock_bedrock)

        result = await handler.execute(
            "job-003",
            {
                "session_type": "behavioral",
                "questions_and_answers": [
                    {"question": "Tell me about a challenge", "answer": "I once..."},
                    {"question": "Teamwork example", "answer": "In my team..."},
                ],
            },
        )

        assert "feedback" in result
        prompt = mock_bedrock.invoke.call_args.args[0]
        assert "behavioral" in prompt
        assert "Q1:" in prompt
        assert "A1:" in prompt

    async def test_missing_session_type(self, mock_bedrock):
        """Should raise ValueError when session_type missing."""
        handler = InterviewFeedbackHandler(bedrock=mock_bedrock)

        with pytest.raises(ValueError, match="session_type"):
            await handler.execute(
                "job-003",
                {"questions_and_answers": [{"question": "Q", "answer": "A"}]},
            )

    async def test_missing_qa(self, mock_bedrock):
        """Should raise ValueError when questions_and_answers missing."""
        handler = InterviewFeedbackHandler(bedrock=mock_bedrock)

        with pytest.raises(ValueError, match="questions_and_answers"):
            await handler.execute("job-003", {"session_type": "technical"})


class TestPortfolioGenerateHandler:
    async def test_execute_success(self, mock_bedrock):
        """Should invoke Bedrock with profile and projects."""
        handler = PortfolioGenerateHandler(bedrock=mock_bedrock)

        result = await handler.execute(
            "job-004",
            {
                "user_profile": "Senior developer",
                "projects": ["Project A", "Project B"],
                "style": "minimal",
            },
        )

        assert "sections" in result
        prompt = mock_bedrock.invoke.call_args.args[0]
        assert "Senior developer" in prompt
        assert "Project A" in prompt
        assert "minimal" in prompt

    async def test_missing_user_profile(self, mock_bedrock):
        """Should raise ValueError when user_profile missing."""
        handler = PortfolioGenerateHandler(bedrock=mock_bedrock)

        with pytest.raises(ValueError, match="user_profile"):
            await handler.execute("job-004", {"projects": ["A"]})

    async def test_default_style(self, mock_bedrock):
        """Should use 'professional' as default style."""
        handler = PortfolioGenerateHandler(bedrock=mock_bedrock)

        await handler.execute("job-004", {"user_profile": "Dev"})

        prompt = mock_bedrock.invoke.call_args.args[0]
        assert "professional" in prompt


class TestContentEnrichHandler:
    async def test_execute_success(self, mock_bedrock):
        """Should extract structured data from raw content."""
        handler = ContentEnrichHandler(bedrock=mock_bedrock)

        result = await handler.execute(
            "job-005",
            {
                "raw_content": "We are looking for a senior developer...",
                "content_type": "job_posting",
            },
        )

        assert "enriched" in result
        prompt = mock_bedrock.invoke.call_args.args[0]
        assert "job_posting" in prompt
        assert "senior developer" in prompt

    async def test_missing_raw_content(self, mock_bedrock):
        """Should raise ValueError when raw_content missing."""
        handler = ContentEnrichHandler(bedrock=mock_bedrock)

        with pytest.raises(ValueError, match="raw_content"):
            await handler.execute("job-005", {"content_type": "resume"})

    async def test_custom_schema(self, mock_bedrock):
        """Should use custom schema when provided."""
        handler = ContentEnrichHandler(bedrock=mock_bedrock)

        await handler.execute(
            "job-005",
            {
                "raw_content": "Some content",
                "content_type": "custom",
                "schema": "Extract: title, author, date",
            },
        )

        prompt = mock_bedrock.invoke.call_args.args[0]
        assert "Extract: title, author, date" in prompt

    async def test_default_content_type(self, mock_bedrock):
        """Should default to 'general' content type."""
        handler = ContentEnrichHandler(bedrock=mock_bedrock)

        await handler.execute("job-005", {"raw_content": "hello world"})

        prompt = mock_bedrock.invoke.call_args.args[0]
        assert "general" in prompt
