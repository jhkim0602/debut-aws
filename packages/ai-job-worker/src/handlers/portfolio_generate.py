"""Handler for portfolio content generation/enhancement jobs.

Generates or enhances portfolio showcase content based on user profile
and project information.
"""

import structlog

from ..bedrock import BedrockClient
from .base import BaseHandler

logger = structlog.get_logger()

SYSTEM_PROMPT = """\
You are a professional portfolio consultant who helps developers and
designers create compelling showcase portfolios. You understand how to
present technical work in a way that demonstrates impact and skill.
Always respond with valid JSON."""

USER_PROMPT_TEMPLATE = """\
Generate portfolio showcase content from the following information.

## Profile
{user_profile}

## Projects
{projects_formatted}

## Style: {style}

## Instructions
- Create professional, impressive portfolio content
- Include: introduction, project showcases, tech stack, contact sections
- For each project, emphasize impact, technical decisions, and outcomes
- Use metrics where possible (performance improvements, user growth, etc.)
- Write in Korean if the profile is in Korean

## Output Format (JSON)
{{
  "introduction": {{
    "headline": "Professional headline",
    "summary": "2-3 sentence professional summary",
    "specialties": ["Specialty 1", ...]
  }},
  "projects": [
    {{
      "title": "Project name",
      "description": "Enhanced description",
      "role": "Your role",
      "impact": "Measurable impact statement",
      "tech_stack": ["Tech 1", ...],
      "highlights": ["Achievement 1", ...]
    }}
  ],
  "tech_stack_summary": {{
    "primary": ["Main technologies"],
    "secondary": ["Supporting technologies"],
    "tools": ["Development tools"]
  }},
  "meta": {{
    "style": "{style}",
    "sections_count": 0
  }}
}}"""


class PortfolioGenerateHandler(BaseHandler):
    def __init__(self, bedrock: BedrockClient | None = None):
        self.bedrock = bedrock or BedrockClient()

    async def execute(self, job_id: str, job_input: dict) -> dict:
        self.validate_input(job_input, ["user_profile"])

        user_profile = job_input["user_profile"]
        projects = job_input.get("projects", [])
        style = job_input.get("style", "professional")

        projects_formatted = "\n".join(f"- {p}" for p in projects) if projects else "No projects provided"

        prompt = USER_PROMPT_TEMPLATE.format(
            user_profile=user_profile,
            projects_formatted=projects_formatted,
            style=style,
        )

        result = await self.bedrock.invoke(prompt, system=SYSTEM_PROMPT)
        logger.info("handler.portfolio_generate.done", job_id=job_id)
        return {"sections": result}
