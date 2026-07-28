"""Job router: dispatches SQS messages to the appropriate handler."""

import structlog

from .resume_tailor import ResumeTailorHandler
from .cover_letter_generate import CoverLetterGenerateHandler
from .interview_feedback import InterviewFeedbackHandler
from .portfolio_generate import PortfolioGenerateHandler
from .content_enrich import ContentEnrichHandler

logger = structlog.get_logger()


class JobRouter:
    def __init__(self):
        self.handlers = {
            "resume_tailor": ResumeTailorHandler(),
            "cover_letter_generate": CoverLetterGenerateHandler(),
            "interview_feedback": InterviewFeedbackHandler(),
            "portfolio_generate": PortfolioGenerateHandler(),
            "content_enrich": ContentEnrichHandler(),
        }

    async def handle(self, job_id: str, job_type: str, job_input: dict) -> dict:
        """Route a job to its handler.

        Args:
            job_id: Unique job identifier.
            job_type: One of the registered handler types.
            job_input: Handler-specific input payload.

        Returns:
            Result dict from the handler.

        Raises:
            ValueError: If job_type is not recognized.
        """
        handler = self.handlers.get(job_type)
        if not handler:
            logger.warning("router.unknown_type", job_id=job_id, type=job_type)
            raise ValueError(f"Unknown job type: {job_type}")

        logger.info("router.dispatching", job_id=job_id, type=job_type)
        return await handler.execute(job_id, job_input)
