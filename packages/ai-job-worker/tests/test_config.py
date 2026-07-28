"""Tests for configuration module."""

import os
import pytest
from unittest.mock import patch


def test_default_settings():
    """Settings should have sensible defaults when no env vars set."""
    from src.config import Settings

    # Clear relevant env vars to test true defaults
    env_clear = {
        "AWS_REGION": "",
        "SQS_QUEUE_URL": "",
        "BEDROCK_MODEL_ID": "",
        "MAX_CONCURRENT_JOBS": "",
        "HEALTH_PORT": "",
        "EXECUTION_PORT_BASE_URL": "",
        "EXECUTION_PORT_API_KEY": "",
        "MAX_RECEIVE_COUNT": "",
        "VISIBILITY_TIMEOUT": "",
    }
    with patch.dict(os.environ, {k: v for k, v in env_clear.items() if v == ""}, clear=False):
        # Remove the keys entirely
        for key in env_clear:
            os.environ.pop(key, None)
        s = Settings()
        assert s.aws_region == "ap-northeast-2"
        assert s.max_concurrent_jobs == 5
        assert s.visibility_timeout == 300
        assert s.health_port == 8080
        assert s.max_receive_count == 5
        assert s.execution_port_base_url == "http://localhost:4000"
        assert s.sqs_queue_url == ""
        assert s.execution_port_api_key == ""


def test_settings_from_env():
    """Settings should be overridable via environment variables."""
    env = {
        "AWS_REGION": "us-east-1",
        "SQS_QUEUE_URL": "https://sqs.us-east-1.amazonaws.com/123/test-queue",
        "MAX_CONCURRENT_JOBS": "10",
        "HEALTH_PORT": "9090",
        "EXECUTION_PORT_BASE_URL": "http://platform-api:4000",
        "EXECUTION_PORT_API_KEY": "secret-key",
    }
    with patch.dict(os.environ, env, clear=False):
        from src.config import Settings

        s = Settings()
        assert s.aws_region == "us-east-1"
        assert s.sqs_queue_url == "https://sqs.us-east-1.amazonaws.com/123/test-queue"
        assert s.max_concurrent_jobs == 10
        assert s.health_port == 9090
        assert s.execution_port_base_url == "http://platform-api:4000"
        assert s.execution_port_api_key == "secret-key"
