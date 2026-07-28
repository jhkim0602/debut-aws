"""Shared test fixtures."""

import pytest
from unittest.mock import AsyncMock, MagicMock, patch


@pytest.fixture
def mock_bedrock():
    """Mock BedrockClient that returns a predictable response."""
    client = AsyncMock()
    client.invoke = AsyncMock(return_value='{"result": "test output"}')
    return client


@pytest.fixture
def mock_execution_port():
    """Mock ExecutionPortClient."""
    port = AsyncMock()
    port.start_job = AsyncMock()
    port.complete_job = AsyncMock()
    port.fail_job = AsyncMock()
    port.close = AsyncMock()
    return port


@pytest.fixture
def mock_sqs_client():
    """Mock boto3 SQS client."""
    client = MagicMock()
    client.receive_message = MagicMock(return_value={"Messages": []})
    client.delete_message = MagicMock()
    return client


@pytest.fixture
def sample_sqs_message():
    """Sample SQS message for testing."""
    return {
        "MessageId": "msg-123",
        "ReceiptHandle": "receipt-abc",
        "Body": '{"job_id": "job-001", "type": "resume_tailor", "input": {"resume_content": "test resume", "job_description": "test job"}}',
        "Attributes": {"ApproximateReceiveCount": "1"},
    }
