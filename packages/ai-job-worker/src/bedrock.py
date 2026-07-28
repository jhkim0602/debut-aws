"""AWS Bedrock client for Claude model invocations."""

import json
import asyncio
import boto3
import structlog
from botocore.exceptions import ClientError

from .config import settings

logger = structlog.get_logger()


class BedrockInvocationError(Exception):
    """Raised when Bedrock invocation fails after retries."""

    def __init__(self, message: str, retryable: bool = False):
        super().__init__(message)
        self.retryable = retryable


class BedrockClient:
    def __init__(self, region: str | None = None, model_id: str | None = None):
        self._region = region or settings.aws_region
        self._model_id = model_id or settings.bedrock_model_id
        self._client = boto3.client(
            "bedrock-runtime",
            region_name=self._region,
        )

    async def invoke(
        self,
        prompt: str,
        max_tokens: int = 4096,
        temperature: float = 0.7,
        system: str | None = None,
    ) -> str:
        """Invoke Bedrock model with retry logic for transient errors."""
        messages = [{"role": "user", "content": prompt}]

        body: dict = {
            "anthropic_version": "bedrock-2023-05-31",
            "max_tokens": max_tokens,
            "temperature": temperature,
            "messages": messages,
        }
        if system:
            body["system"] = system

        max_retries = 3
        for attempt in range(max_retries):
            try:
                response = await asyncio.to_thread(
                    self._client.invoke_model,
                    modelId=self._model_id,
                    body=json.dumps(body),
                    contentType="application/json",
                    accept="application/json",
                )

                response_body = json.loads(response["body"].read())
                content = response_body["content"][0]["text"]
                return content

            except ClientError as e:
                error_code = e.response["Error"]["Code"]
                if error_code in ("ThrottlingException", "ServiceUnavailableException"):
                    if attempt < max_retries - 1:
                        wait_time = 2 ** (attempt + 1)
                        logger.warning(
                            "bedrock.retry",
                            attempt=attempt + 1,
                            error_code=error_code,
                            wait_seconds=wait_time,
                        )
                        await asyncio.sleep(wait_time)
                        continue
                    raise BedrockInvocationError(
                        f"Bedrock throttled after {max_retries} attempts",
                        retryable=True,
                    ) from e
                else:
                    raise BedrockInvocationError(
                        f"Bedrock error: {error_code} - {e.response['Error']['Message']}",
                        retryable=False,
                    ) from e
            except Exception as e:
                raise BedrockInvocationError(
                    f"Unexpected error invoking Bedrock: {str(e)}",
                    retryable=False,
                ) from e

        raise BedrockInvocationError("Exhausted retries", retryable=True)
