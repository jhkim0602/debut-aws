import structlog

from .resume_tailor import ResumeTailorHandler
from .cover_letter_generate import CoverLetterGenerateHandler
from .interview_feedback import InterviewFeedbackHandler
from .portfolio_generate import PortfolioGenerateHandler

logger = structlog.get_logger()


class JobRouter:
    def __init__(self):
        self.handlers = {
            "resume_tailor": ResumeTailorHandler(),
            "cover_letter_generate": CoverLetterGenerateHandler(),
            "interview_feedback": InterviewFeedbackHandler(),
            "portfolio_generate": PortfolioGenerateHandler(),
        }

    async def handle(self, job_id: str, job_type: str, job_input: dict):
        handler = self.handlers.get(job_type)
        if not handler:
            logger.warning("unknown_job_type", job_id=job_id, type=job_type)
            raise ValueError(f"Unknown job type: {job_type}")

        return await handler.execute(job_id, job_input)
