"""Tests for crawler configuration."""

import os
from unittest.mock import patch

import pytest

from src.config import CrawlerConfig, load_config


class TestCrawlerConfig:
    """Tests for CrawlerConfig."""

    def test_default_values(self):
        """Default config loads with safe defaults."""
        env_override = {"AWS_REGION": "ap-northeast-2"}
        with patch.dict(os.environ, env_override, clear=False):
            config = CrawlerConfig()
            assert config.max_run_duration == 900
            assert config.warning_buffer == 60
            assert config.aws_region == "ap-northeast-2"
            assert config.enrichment_enabled is False
            assert config.max_retries == 3

    def test_env_var_loading(self):
        """Config loads from environment variables."""
        env = {
            "ECS_RUN_ID": "test-run-123",
            "SCHEDULED_AT": "2026-07-28T00:00:00Z",
            "MAX_RUN_DURATION": "600",
            "ENRICHMENT_ENABLED": "true",
        }
        with patch.dict(os.environ, env, clear=False):
            config = CrawlerConfig()
            assert config.ecs_run_id == "test-run-123"
            assert config.scheduled_at == "2026-07-28T00:00:00Z"
            assert config.max_run_duration == 600
            assert config.enrichment_enabled is True

    def test_frozen_config(self):
        """Config is immutable after creation."""
        config = CrawlerConfig()
        with pytest.raises(Exception):
            config.max_run_duration = 1000  # type: ignore

    def test_domain_allowlist_default(self):
        """Default domain allowlist includes Korean job boards."""
        config = CrawlerConfig()
        assert "wanted.co.kr" in config.allowed_domains
        assert "saramin.co.kr" in config.allowed_domains
        assert "jobkorea.co.kr" in config.allowed_domains

    def test_custom_domain_allowlist(self):
        """Custom domain allowlist via env var."""
        env = {"ALLOWED_DOMAINS": '["custom.com","another.com"]'}
        with patch.dict(os.environ, env, clear=False):
            config = CrawlerConfig()
            assert "custom.com" in config.allowed_domains

    def test_database_url_default_empty(self):
        """Database URL defaults to empty string."""
        config = CrawlerConfig()
        assert config.database_url == ""

    def test_enrichment_defaults(self):
        """Enrichment config has sensible defaults."""
        config = CrawlerConfig()
        assert config.enrichment_max_calls_per_run == 100
        assert config.enrichment_max_tokens_per_run == 50000
        assert "claude" in config.enrichment_model_id

    def test_user_agent_set(self):
        """User agent is set for polite crawling."""
        config = CrawlerConfig()
        assert "AWSDebutCrawler" in config.user_agent

    def test_load_config_factory(self):
        """load_config() returns a CrawlerConfig instance."""
        config = load_config()
        assert isinstance(config, CrawlerConfig)

    def test_request_timeout_default(self):
        """Request timeout has a reasonable default."""
        config = CrawlerConfig()
        assert config.request_timeout == 30
