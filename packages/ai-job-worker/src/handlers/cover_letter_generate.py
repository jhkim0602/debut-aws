"""Handler for cover letter generation jobs.

Generates personalized cover letter answers using STAR methodology
based on the candidate's resume and target company information.
"""

import structlog

from ..bedrock import BedrockClient
from .base import BaseHandler

logger = structlog.get_logger()

SYSTEM_PROMPT = """\
You are an expert career writer specializing in cover letters and
self-introduction documents for Korean job applications.
Use the STAR method (Situation, Task, Action, Result) for structured answers.
Always respond with valid JSON."""

USER_PROMPT_TEMPLATE = """\
Write cover letter answers for the following application.

## Candidate Summary
{resume_summary}

## Company Information
{company_info}

## Questions
{questions_formatted}

## Instructions
- Write concrete, authentic answers using the STAR method
- Tailor each answer to show fit with the company's values and role
- Keep each answer between 400-800 characters (Korean)
- Use professional but warm tone
- Write in Korean

## Output Format (JSON)
{{
  "answers": [
    {{
      "question": "Original question text",
      "answer": "Full answer text",
      "keywords_used": ["relevant keyword 1", ...]
    }}
  ],
  "overall_tone": "Description of the overall narrative tone",
  "word_count_total": 0
}}"""


class CoverLetterGenerateHandler(BaseHandler):
    def __init__(self, bedrock: BedrockClient | None = None):
        self.bedrock = bedrock or BedrockClient()

    async def execute(self, job_id: str, job_input: dict) -> dict:
        self.validate_input(job_input, ["questions"])

        questions = job_input["questions"]
        resume_summary = job_input.get("resume_summary", "")
        company_info = job_input.get("company_info", "")

        questions_formatted = "\n".join(
            f"{i + 1}. {q}" for i, q in enumerate(questions)
        )

        prompt = USER_PROMPT_TEMPLATE.format(
            resume_summary=resume_summary,
            company_info=company_info,
            questions_formatted=questions_formatted,
        )

        result = await self.bedrock.invoke(prompt, system=SYSTEM_PROMPT)
        logger.info("handler.cover_letter.done", job_id=job_id)
        return {"answers": result}
