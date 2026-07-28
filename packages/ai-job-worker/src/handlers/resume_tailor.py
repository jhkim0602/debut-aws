"""Handler for resume tailoring jobs.

Analyzes a resume against a job description and produces a tailored version
emphasizing relevant skills and experiences.
"""

import structlog

from ..bedrock import BedrockClient
from .base import BaseHandler

logger = structlog.get_logger()

SYSTEM_PROMPT = """\
You are an expert career consultant specializing in resume optimization.
Your task is to tailor resumes to match specific job descriptions while
preserving the candidate's authentic experience and skills.
Always respond with valid JSON."""

USER_PROMPT_TEMPLATE = """\
Tailor the following resume to match the job description.

## Resume
{resume_content}

## Job Description
{job_description}

## Instructions
- Emphasize skills and experiences that match the job requirements
- Preserve all factual information — do not fabricate experience
- Reorganize sections to highlight the most relevant content first
- Use keywords from the job description naturally
- Write in Korean if the original resume is in Korean

## Output Format (JSON)
{{
  "summary": "Tailored professional summary",
  "highlights": ["Key matching qualification 1", ...],
  "sections": {{
    "experience": "Reorganized experience section",
    "skills": "Prioritized skills list",
    "education": "Education section (if relevant adjustments)"
  }},
  "match_score": 0-100,
  "suggestions": ["Additional improvement suggestion 1", ...]
}}"""


class ResumeTailorHandler(BaseHandler):
    def __init__(self, bedrock: BedrockClient | None = None):
        self.bedrock = bedrock or BedrockClient()

    async def execute(self, job_id: str, job_input: dict) -> dict:
        self.validate_input(job_input, ["resume_content", "job_description"])

        resume_content = job_input["resume_content"]
        job_description = job_input["job_description"]

        prompt = USER_PROMPT_TEMPLATE.format(
            resume_content=resume_content,
            job_description=job_description,
        )

        result = await self.bedrock.invoke(prompt, system=SYSTEM_PROMPT)
        logger.info("handler.resume_tailor.done", job_id=job_id)
        return {"tailored_content": result}
