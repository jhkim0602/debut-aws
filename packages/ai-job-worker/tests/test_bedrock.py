"""Tests for Bedrock client."""

import json
import pytest
from unittest.mock import MagicMock, patch, AsyncMock
from botocore.exceptions import ClientError

from src.bedrock import BedrockClient, BedrockInvocationError


@pytest.fixture
def mock_boto_client():
    """Create a mock boto3 bedrock-runtime client."""
    client = MagicMock()
    return client


@pytest.fixture
def bedrock_client(mock_boto_client):
    """Create a BedrockClient with mocked boto3."""
    with patch("src.bedrock.boto3.client", return_value=mock_boto_client):
        client = BedrockClient(region="us-east-1", model_id="test-model")
    client._client = mock_boto_client
    return client


class TestBedrockClient:
    async def test_invoke_success(self, bedrock_client, mock_boto_client):
        """Should return content text on successful invocation."""
        response_body = json.dumps({
            "content": [{"text": "Hello from Bedrock"}],
        }).encode()

        mock_body = MagicMock()
        mock_body.read.return_value = response_body
        mock_boto_client.invoke_model.return_value = {"body": mock_body}

        result = await bedrock_client.invoke("Test prompt")
        assert result == "Hello from Bedrock"

        # Verify the call was made with correct parameters
        call_args = mock_boto_client.invoke_model.call_args
        assert call_args.kwargs["modelId"] == "test-model"
        body = json.loads(call_args.kwargs["body"])
        assert body["messages"][0]["content"] == "Test prompt"

    async def test_invoke_with_system_prompt(self, bedrock_client, mock_boto_client):
        """Should include system prompt when provided."""
        response_body = json.dumps({
            "content": [{"text": "response"}],
        }).encode()

        mock_body = MagicMock()
        mock_body.read.return_value = response_body
        mock_boto_client.invoke_model.return_value = {"body": mock_body}

        await bedrock_client.invoke("prompt", system="You are helpful")

        call_args = mock_boto_client.invoke_model.call_args
        body = json.loads(call_args.kwargs["body"])
        assert body["system"] == "You are helpful"

    async def test_invoke_throttling_retry(self, bedrock_client, mock_boto_client):
        """Should retry on ThrottlingException."""
        error_response = {"Error": {"Code": "ThrottlingException", "Message": "Rate exceeded"}}
        mock_boto_client.invoke_model.side_effect = [
            ClientError(error_response, "InvokeModel"),
            ClientError(error_response, "InvokeModel"),
            # Third attempt succeeds
            {"body": MagicMock(read=MagicMock(return_value=json.dumps({"content": [{"text": "ok"}]}).encode()))},
        ]

        result = await bedrock_client.invoke("test")
        assert result == "ok"
        assert mock_boto_client.invoke_model.call_count == 3

    async def test_invoke_throttling_exhausted(self, bedrock_client, mock_boto_client):
        """Should raise BedrockInvocationError after exhausting retries."""
        error_response = {"Error": {"Code": "ThrottlingException", "Message": "Rate exceeded"}}
        mock_boto_client.invoke_model.side_effect = ClientError(error_response, "InvokeModel")

        with pytest.raises(BedrockInvocationError) as exc_info:
            await bedrock_client.invoke("test")

        assert exc_info.value.retryable is True

    async def test_invoke_non_retryable_error(self, bedrock_client, mock_boto_client):
        """Should raise immediately on non-retryable errors."""
        error_response = {"Error": {"Code": "ValidationException", "Message": "Invalid input"}}
        mock_boto_client.invoke_model.side_effect = ClientError(error_response, "InvokeModel")

        with pytest.raises(BedrockInvocationError) as exc_info:
            await bedrock_client.invoke("test")

        assert exc_info.value.retryable is False
        assert mock_boto_client.invoke_model.call_count == 1

    async def test_invoke_unexpected_error(self, bedrock_client, mock_boto_client):
        """Should wrap unexpected errors."""
        mock_boto_client.invoke_model.side_effect = RuntimeError("Connection failed")

        with pytest.raises(BedrockInvocationError) as exc_info:
            await bedrock_client.invoke("test")

        assert exc_info.value.retryable is False
        assert "Connection failed" in str(exc_info.value)
