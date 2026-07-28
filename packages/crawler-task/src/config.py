"""Crawler task configuration via environment variables."""

from __future__ import annotations

from pydantic import ConfigDict
from pydantic_settings import BaseSettings


class CrawlerConfig(BaseSettings):
    """Configuration loaded from environment variables at task startup."""

    model_config = ConfigDict(strict=True, frozen=True)

    # ECS task identity
    ecs_run_id: str = ""
    scheduled_at: str = ""
    task_arn: str = ""

    # Execution limits
    max_run_duration: int = 900
    warning_buffer: int = 60

    # AWS
    aws_region: str = "ap-northeast-2"
    dynamodb_table_name: str = "CrawlerDeduplication"
    ingestion_queue_url: str = ""

    # Database
    database_url: str = ""

    # Enrichment
    enrichment_enabled: bool = False
    enrichment_model_id: str = "anthropic.claude-3-haiku-20240307-v1:0"
    enrichment_max_calls_per_run: int = 100
    enrichment_max_tokens_per_run: int = 50000

    # Fetch settings
    max_concurrent_requests: int = 3
    request_timeout: int = 30
    user_agent: str = "AWSDebutCrawler/1.0 (+https://github.com/aws-debut)"
    max_retries: int = 3
    backoff_base_ms: int = 500

    # Domain allowlist
    allowed_domains: list[str] = [
        "wanted.co.kr",
        "saramin.co.kr",
        "jobkorea.co.kr",
        "programmers.co.kr",
        "jumpit.saramin.co.kr",
        "rallit.com",
    ]


def load_config() -> CrawlerConfig:
    """Load configuration from environment variables."""
    return CrawlerConfig()
