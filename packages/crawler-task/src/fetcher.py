import ipaddress
from urllib.parse import urlparse
import httpx
import structlog

from .config import settings

logger = structlog.get_logger()


class SSRFError(Exception):
    pass


class SafeFetcher:
    def __init__(self):
        self.client = httpx.AsyncClient(
            timeout=settings.request_timeout,
            follow_redirects=True,
            max_redirects=3,
            headers={"User-Agent": settings.user_agent},
        )

    async def fetch(self, url: str) -> str:
        self._validate_url(url)
        response = await self.client.get(url)
        response.raise_for_status()

        if len(response.content) > 10 * 1024 * 1024:
            raise ValueError("Response too large (>10MB)")

        return response.text

    def _validate_url(self, url: str):
        parsed = urlparse(url)

        if parsed.scheme not in ("http", "https"):
            raise SSRFError(f"Invalid scheme: {parsed.scheme}")

        if parsed.hostname is None:
            raise SSRFError("No hostname")

        if parsed.hostname not in settings.allowed_domains:
            is_subdomain = any(
                parsed.hostname.endswith(f".{d}") for d in settings.allowed_domains
            )
            if not is_subdomain:
                raise SSRFError(f"Domain not in allowlist: {parsed.hostname}")

        try:
            ip = ipaddress.ip_address(parsed.hostname)
            if ip.is_private or ip.is_loopback or ip.is_link_local:
                raise SSRFError(f"Private/loopback IP: {ip}")
        except ValueError:
            pass

    async def close(self):
        await self.client.aclose()
