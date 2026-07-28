"""Handler for content enrichment jobs.

Extracts structured data from raw content (crawled job postings,
URLs, user-submitted text) and enriches with metadata.
"""

import structlog

from ..bedrock import BedrockClient
from .base import BaseHandler

logger = structlog.get_logger()

SYSTEM_PROMPT = """\
You are a data extraction specialist. Extract structured information
from raw content accurately. Preserve original meaning and do not
fabricate data that is not present in the source content.
Always respond with valid JSON."""

USER_PROMPT_TEMPLATE = """\
Extract structured data from the following raw content.

## Content Type: {content_type}

## Raw Content
{raw_content}

## Extraction Schema
{schema_description}

## Instructions
- Extract only information that is explicitly present in the content
- Use null for fields that cannot be determined from the content
- Normalize dates to ISO 8601 format where applicable
- Normalize currency amounts to numeric values with currency code
- Preserve original language for text fields
- Tag confidence level for ambiguous extractions

## Output Format (JSON)
{{
  "extracted": {{}},
  "metadata": {{
    "content_type": "{content_type}",
    "language": "detected language code",
    "confidence": 0.0,
    "warnings": ["Any extraction ambiguity or issue"]
  }}
}}"""

# Default schemas for known content types
EXTRACTION_SCHEMAS = {
    "job_posting": """\
Extract: company_name, position_title, location, employment_type,
salary_range (min/max/currency), required_skills[], preferred_skills[],
experience_years (min/max), education_requirement, deadline,
responsibilities[], benefits[]""",
    "resume": """\
Extract: name, email, phone, location, summary, experience[] (company,
title, period, descriptions[]), education[] (institution, degree, major,
period), skills[], certifications[], languages[]""",
    "company_info": """\
Extract: name, industry, size, founded, headquarters, description,
culture_keywords[], tech_stack[], recent_news[]""",
    "general": """\
Extract all identifiable structured fields from the content.
Categorize into: entities[], dates[], amounts[], relationships[]""",
}


class ContentEnrichHandler(BaseHandler):
    def __init__(self, bedrock: BedrockClient | None = None):
        self.bedrock = bedrock or BedrockClient()

    async def execute(self, job_id: str, job_input: dict) -> dict:
        self.validate_input(job_input, ["raw_content"])

        raw_content = job_input["raw_content"]
        content_type = job_input.get("content_type", "general")
        custom_schema = job_input.get("schema")

        schema_description = custom_schema or EXTRACTION_SCHEMAS.get(
            content_type, EXTRACTION_SCHEMAS["general"]
        )

        prompt = USER_PROMPT_TEMPLATE.format(
            content_type=content_type,
            raw_content=raw_content,
            schema_description=schema_description,
        )

        result = await self.bedrock.invoke(prompt, system=SYSTEM_PROMPT)
        logger.info("handler.content_enrich.done", job_id=job_id, content_type=content_type)
        return {"enriched": result}
