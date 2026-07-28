"""Handler for interview feedback generation jobs.

Analyzes interview Q&A responses and generates structured feedback
including scoring, strengths, and improvement areas.
"""

import structlog

from ..bedrock import BedrockClient
from .base import BaseHandler

logger = structlog.get_logger()

SYSTEM_PROMPT = """\
You are a senior hiring manager and interview coach with extensive
experience evaluating technical and behavioral interviews.
Provide constructive, specific, and actionable feedback.
Always respond with valid JSON."""

USER_PROMPT_TEMPLATE = """\
Evaluate the following {session_type} interview responses.

## Questions and Answers
{qa_text}

## Evaluation Criteria
1. Overall score (1-100)
2. Strengths (up to 5, specific with evidence from answers)
3. Areas for improvement (up to 5, with concrete suggestions)
4. Per-answer detailed feedback with individual scores

## Output Format (JSON)
{{
  "overall_score": 0,
  "grade": "A/B/C/D/F",
  "strengths": [
    {{"point": "Strength description", "evidence": "Quote or reference from answer"}}
  ],
  "improvements": [
    {{"point": "Improvement area", "suggestion": "How to improve", "priority": "high/medium/low"}}
  ],
  "detailed_feedback": [
    {{
      "question_index": 1,
      "score": 0,
      "feedback": "Detailed feedback text",
      "model_answer_hint": "Brief suggestion for a better approach"
    }}
  ],
  "next_steps": ["Recommended preparation action 1", ...]
}}"""


class InterviewFeedbackHandler(BaseHandler):
    def __init__(self, bedrock: BedrockClient | None = None):
        self.bedrock = bedrock or BedrockClient()

    async def execute(self, job_id: str, job_input: dict) -> dict:
        self.validate_input(job_input, ["session_type", "questions_and_answers"])

        session_type = job_input["session_type"]
        questions_and_answers = job_input["questions_and_answers"]

        qa_text = "\n\n".join(
            f"Q{i + 1}: {qa['question']}\nA{i + 1}: {qa['answer']}"
            for i, qa in enumerate(questions_and_answers)
        )

        prompt = USER_PROMPT_TEMPLATE.format(
            session_type=session_type,
            qa_text=qa_text,
        )

        result = await self.bedrock.invoke(prompt, system=SYSTEM_PROMPT)
        logger.info("handler.interview_feedback.done", job_id=job_id)
        return {"feedback": result}
