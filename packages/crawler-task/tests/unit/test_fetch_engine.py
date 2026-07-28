"""Tests for the fetch engine."""

import pytest
import httpx
import respx
from unittest.mock import AsyncMock, patch

from src.adapters.fetch_engine import FetchEngine, FetchError, FetchResponse, backoff_with_jitter
from src.config import CrawlerConfig
from src.domain.models import FetchConfig, SourceCursor, CursorKind


@pytest.fixture
def fetch_config() -> FetchConfig:
    return FetchConfig(max_retries=2, backoff_base_ms=100)


@pytest.fixture
def crawler_config() -> CrawlerConfig:
    return CrawlerConfig(
        request_timeout=10,
        user_agent="TestAgent/1.0",
        allowed_domains=["example.com"],
    )


class TestBackoffWithJitter:
    """Tests for backoff calculation."""

    def test_first_retry_base_doubled(self):
        delay = backoff_with_jitter(1, 500)
        assert 800 <= delay * 1000 <= 1200  # 1000 * 0.8..1.2

    def test_second_retry_quadrupled(self):
        delay = backoff_with_jitter(2, 500)
        assert 1600 <= delay * 1000 <= 2400  # 2000 * 0.8..1.2

    def test_capped_at_30_seconds(self):
        delay = backoff_with_jitter(10, 500)
        assert delay <= 36.0  # 30000 * 1.2 / 1000

    def test_jitter_range(self):
        """Multiple calls produce varied results."""
        delays = [backoff_with_jitter(1, 1000) for _ in range(100)]
        assert min(delays) < max(delays)  # jitter produces variation


class TestFetchEngine:
    """Tests for FetchEngine."""

    @respx.mock
    @pytest.mark.asyncio
    async def test_successful_fetch(self, crawler_config):
        respx.get("https://example.com/feed").mock(
            return_value=httpx.Response(200, text="<rss>content</rss>")
        )
        engine = FetchEngine(crawler_config)
        try:
            result = await engine.fetch("https://example.com/feed", FetchConfig())
            assert result is not None
            assert result.status_code == 200
            assert result.body == "<rss>content</rss>"
        finally:
            await engine.close()

    @respx.mock
    @pytest.mark.asyncio
    async def test_304_returns_none(self, crawler_config):
        respx.get("https://example.com/feed").mock(
            return_value=httpx.Response(304)
        )
        engine = FetchEngine(crawler_config)
        try:
            cursor = SourceCursor(kind=CursorKind.ETAG, value='"abc"')
            result = await engine.fetch("https://example.com/feed", FetchConfig(), cursor=cursor)
            assert result is None
        finally:
            await engine.close()

    @respx.mock
    @pytest.mark.asyncio
    async def test_429_respects_retry_after(self, crawler_config):
        route = respx.get("https://example.com/feed")
        route.side_effect = [
            httpx.Response(429, headers={"Retry-After": "1"}),
            httpx.Response(200, text="ok"),
        ]
        engine = FetchEngine(crawler_config)
        try:
            with patch.object(FetchEngine, '_sleep', new_callable=AsyncMock):
                result = await engine.fetch("https://example.com/feed", FetchConfig(max_retries=2))
                assert result is not None
                assert result.body == "ok"
        finally:
            await engine.close()

    @respx.mock
    @pytest.mark.asyncio
    async def test_5xx_retries_then_fails(self, crawler_config):
        respx.get("https://example.com/feed").mock(
            return_value=httpx.Response(500, text="error")
        )
        engine = FetchEngine(crawler_config)
        try:
            with patch.object(FetchEngine, '_sleep', new_callable=AsyncMock):
                with pytest.raises(FetchError) as exc_info:
                    await engine.fetch("https://example.com/feed", FetchConfig(max_retries=1, backoff_base_ms=10))
                assert exc_info.value.code == "MAX_RETRIES_EXCEEDED"
        finally:
            await engine.close()

    @respx.mock
    @pytest.mark.asyncio
    async def test_4xx_fails_immediately(self, crawler_config):
        respx.get("https://example.com/feed").mock(
            return_value=httpx.Response(404, text="not found")
        )
        engine = FetchEngine(crawler_config)
        try:
            with pytest.raises(FetchError) as exc_info:
                await engine.fetch("https://example.com/feed", FetchConfig())
            assert exc_info.value.code == "HTTP_404"
        finally:
            await engine.close()

    @respx.mock
    @pytest.mark.asyncio
    async def test_401_fails_immediately(self, crawler_config):
        respx.get("https://example.com/feed").mock(
            return_value=httpx.Response(401, text="unauthorized")
        )
        engine = FetchEngine(crawler_config)
        try:
            with pytest.raises(FetchError) as exc_info:
                await engine.fetch("https://example.com/feed", FetchConfig())
            assert exc_info.value.code == "HTTP_401"
        finally:
            await engine.close()

    @respx.mock
    @pytest.mark.asyncio
    async def test_response_too_large(self, crawler_config):
        large_body = "x" * (11 * 1024 * 1024)
        respx.get("https://example.com/feed").mock(
            return_value=httpx.Response(200, text=large_body)
        )
        engine = FetchEngine(crawler_config)
        try:
            with pytest.raises(FetchError) as exc_info:
                await engine.fetch("https://example.com/feed", FetchConfig())
            assert "TOO_LARGE" in exc_info.value.code
        finally:
            await engine.close()

    @respx.mock
    @pytest.mark.asyncio
    async def test_timeout_retries(self, crawler_config):
        respx.get("https://example.com/feed").mock(side_effect=httpx.ReadTimeout("timeout"))
        engine = FetchEngine(crawler_config)
        try:
            with patch.object(FetchEngine, '_sleep', new_callable=AsyncMock):
                with pytest.raises(FetchError) as exc_info:
                    await engine.fetch("https://example.com/feed", FetchConfig(max_retries=1, backoff_base_ms=10))
                assert exc_info.value.code == "MAX_RETRIES_EXCEEDED"
        finally:
            await engine.close()

    @respx.mock
    @pytest.mark.asyncio
    async def test_redirect_ssrf_check(self, crawler_config):
        """Redirect to blocked domain raises FetchError."""
        respx.get("https://example.com/feed").mock(
            return_value=httpx.Response(302, headers={"location": "https://evil.com/trap"})
        )
        engine = FetchEngine(crawler_config)
        try:
            with pytest.raises(FetchError) as exc_info:
                await engine.fetch("https://example.com/feed", FetchConfig())
            assert "SSRF" in exc_info.value.code
        finally:
            await engine.close()

    @respx.mock
    @pytest.mark.asyncio
    async def test_conditional_etag_header(self, crawler_config):
        """ETag cursor sends If-None-Match header."""
        route = respx.get("https://example.com/feed").mock(
            return_value=httpx.Response(200, text="content")
        )
        engine = FetchEngine(crawler_config)
        try:
            cursor = SourceCursor(kind=CursorKind.ETAG, value='"etag123"')
            await engine.fetch("https://example.com/feed", FetchConfig(), cursor=cursor)
            request = route.calls[0].request
            assert request.headers.get("if-none-match") == '"etag123"'
        finally:
            await engine.close()

    @pytest.mark.asyncio
    async def test_ssrf_blocked_url(self, crawler_config):
        """SSRF validation blocks disallowed URLs before fetch."""
        from src.infrastructure.ssrf_guard import SSRFBlockedError
        engine = FetchEngine(crawler_config)
        try:
            with pytest.raises(SSRFBlockedError):
                await engine.fetch("ftp://example.com/file", FetchConfig())
        finally:
            await engine.close()
