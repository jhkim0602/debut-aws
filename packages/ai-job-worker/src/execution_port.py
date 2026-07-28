"""HTTP client for platform-api internal execution port.

Communicates job lifecycle events (start, complete, fail) back to
platform-api without writing to the database directly.
"""

import httpx
import structlog

from .config import settings

logger = structlog.get_logger()


class ExecutionPortClient:
    """Client for the platform-api internal job execution endpoints."""

    def __init__(self, base_url: str | None = None, api_key: str | None = None):
        self._base_url = (base_url or settings.execution_port_base_url).rstrip("/")
        self._api_key = api_key or settings.execution_port_api_key
        self._client: httpx.AsyncClient | None = None

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            headers = {"Content-Type": "application/json"}
            if self._api_key:
                headers["X-Internal-Key"] = self._api_key
            self._client = httpx.AsyncClient(
                base_url=self._base_url,
                headers=headers,
                timeout=httpx.Timeout(30.0),
            )
        return self._client

    async def close(self) -> None:
        if self._client and not self._client.is_closed:
            await self._client.aclose()
            self._client = None

    async def start_job(self, job_id: str) -> None:
        """Notify platform-api that a job has started processing."""
        client = await self._get_client()
        response = await client.post(
            f"/internal/jobs/{job_id}/start",
        )
        response.raise_for_status()
        logger.info("execution_port.start", job_id=job_id, status=response.status_code)

    async def complete_job(self, job_id: str, output: dict) -> None:
        """Notify platform-api that a job completed successfully."""
        client = await self._get_client()
        response = await client.post(
            f"/internal/jobs/{job_id}/complete",
            json={"output": output},
        )
        response.raise_for_status()
        logger.info("execution_port.complete", job_id=job_id, status=response.status_code)

    async def fail_job(self, job_id: str, error: dict) -> None:
        """Notify platform-api that a job failed."""
        client = await self._get_client()
        response = await client.post(
            f"/internal/jobs/{job_id}/fail",
            json={"error": error},
        )
        response.raise_for_status()
        logger.info("execution_port.fail", job_id=job_id, status=response.status_code)
