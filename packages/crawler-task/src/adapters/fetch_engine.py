"""Async HTTP fetch engine with retry, SSRF validation, and rate limiting."""

from __future__ import annotations

import random
import time
from dataclasses import dataclass
from typing import Any

import httpx
import structlog

from ..config import CrawlerConfig
from ..domain.models import FetchConfig, SourceCursor, CursorKind
from ..infrastructure.ssrf_guard import SSRFBlockedError, resolve_and_validate, validate_url

logger = structlog.get_logger()


class FetchError(Exception):
    """Base fetch error with error code."""

    def __init__(self, code: str, message: str) -> None:
        self.code = code
        self.message = message
        super().__init__(f"{code}: {message}")


@dataclass
class FetchResponse:
    """Result of a successful fetch."""

    status_code: int
    body: str
    headers: dict[str, str]
    elapsed_ms: int
    body_bytes: int


def backoff_with_jitter(attempt: int, base_ms: int) -> float:
    """Calculate backoff delay with jitter.

    Formula: min(base_ms * 2^attempt, 30000) * uniform(0.8, 1.2)
    """
    exponential = base_ms * (2 ** attempt)
    capped = min(exponential, 30000)
    jitter = random.uniform(0.8, 1.2)
    return capped * jitter / 1000.0  # return seconds


class FetchEngine:
    """HTTP fetch engine with retry logic and SSRF protection."""

    def __init__(self, config: CrawlerConfig) -> None:
        self._config = config
        self._client: httpx.AsyncClient | None = None

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                timeout=self._config.request_timeout,
                follow_redirects=False,  # We handle redirects manually for SSRF
                headers={"User-Agent": self._config.user_agent},
            )
        return self._client

    async def fetch(
        self,
        url: str,
        fetch_config: FetchConfig,
        cursor: SourceCursor | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> FetchResponse | None:
        """Fetch a URL with retry, SSRF validation, and conditional request support.

        Returns None for HTTP 304 (not modified).
        Raises FetchError for unrecoverable failures.
        """
        # Pre-flight SSRF validation
        validate_url(url, self._config.allowed_domains)

        # Build headers
        headers: dict[str, str] = {**fetch_config.headers}
        if extra_headers:
            headers.update(extra_headers)

        # Conditional request headers from cursor
        if cursor and cursor.value:
            if cursor.kind == CursorKind.ETAG:
                headers["If-None-Match"] = cursor.value
            elif cursor.kind == CursorKind.LAST_MODIFIED:
                headers["If-Modified-Since"] = cursor.value

        client = await self._get_client()
        max_retries = fetch_config.max_retries
        base_ms = fetch_config.backoff_base_ms

        for attempt in range(max_retries + 1):
            start = time.monotonic()
            try:
                response = await self._do_request(client, url, headers, fetch_config.max_redirects)
            except httpx.TimeoutException:
                if attempt >= max_retries:
                    raise FetchError("MAX_RETRIES_EXCEEDED", "Request timed out after all retries")
                await self._sleep(backoff_with_jitter(attempt + 1, base_ms))
                continue
            except (httpx.ConnectError, httpx.NetworkError):
                if attempt >= max_retries:
                    raise FetchError("MAX_RETRIES_EXCEEDED", "Connection failed after all retries")
                await self._sleep(backoff_with_jitter(attempt + 1, base_ms))
                continue

            elapsed_ms = int((time.monotonic() - start) * 1000)

            if response.status_code == 304:
                return None  # Not modified

            if response.status_code == 200:
                body = response.text
                body_bytes = len(response.content)
                if body_bytes > 10 * 1024 * 1024:
                    raise FetchError("RESPONSE_TOO_LARGE", f"Response {body_bytes} bytes exceeds 10MB limit")
                return FetchResponse(
                    status_code=200,
                    body=body,
                    headers=dict(response.headers),
                    elapsed_ms=elapsed_ms,
                    body_bytes=body_bytes,
                )

            if response.status_code == 429:
                retry_after = self._parse_retry_after(response.headers)
                delay = min(retry_after or backoff_with_jitter(attempt + 1, base_ms), 30.0)
                if attempt >= max_retries:
                    raise FetchError("MAX_RETRIES_EXCEEDED", "Rate limited after all retries")
                await self._sleep(delay)
                continue

            if response.status_code in (400, 401, 403, 404, 410, 451):
                raise FetchError(f"HTTP_{response.status_code}", f"Client error: {response.status_code}")

            if response.status_code >= 500:
                if attempt >= max_retries:
                    raise FetchError("MAX_RETRIES_EXCEEDED", f"Server error {response.status_code} after all retries")
                await self._sleep(backoff_with_jitter(attempt + 1, base_ms))
                continue

            raise FetchError(f"HTTP_{response.status_code}_UNEXPECTED", f"Unexpected status: {response.status_code}")

        raise FetchError("MAX_RETRIES_EXCEEDED", "All retries exhausted")

    async def _do_request(
        self,
        client: httpx.AsyncClient,
        url: str,
        headers: dict[str, str],
        max_redirects: int,
    ) -> httpx.Response:
        """Execute request with manual redirect following for SSRF checks."""
        current_url = url
        for _ in range(max_redirects):
            response = await client.get(current_url, headers=headers)
            if response.status_code in (301, 302, 303, 307, 308):
                location = response.headers.get("location", "")
                if not location:
                    return response
                # SSRF re-validation on redirect
                try:
                    validate_url(location, self._config.allowed_domains)
                except SSRFBlockedError as e:
                    raise FetchError("SSRF_BLOCKED", f"Redirect blocked: {e.reason}")
                current_url = location
                continue
            return response
        raise FetchError("TOO_MANY_REDIRECTS", f"Exceeded {max_redirects} redirects")

    @staticmethod
    def _parse_retry_after(headers: Any) -> float | None:
        """Parse Retry-After header value in seconds."""
        value = headers.get("retry-after")
        if not value:
            return None
        try:
            return float(value)
        except ValueError:
            return None

    @staticmethod
    async def _sleep(seconds: float) -> None:
        """Async sleep for backoff."""
        import asyncio
        await asyncio.sleep(seconds)

    async def close(self) -> None:
        """Close the HTTP client."""
        if self._client:
            await self._client.aclose()
            self._client = None
