"""Domain models for the crawler task."""

from __future__ import annotations

import enum
from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class LeaseResult(enum.Enum):
    """Outcome of lease acquisition attempt."""

    SUCCESS = "success"
    CONFLICT = "conflict"
    ERROR = "error"


class SourceKind(enum.Enum):
    """Kind of crawl source determining parser strategy."""

    RSS = "rss"
    ATOM = "atom"
    JSON_FEED = "json_feed"
    HTML_SCRAPE = "html_scrape"


class CursorKind(enum.Enum):
    """Type of cursor for source pagination."""

    ETAG = "etag"
    LAST_MODIFIED = "last_modified"
    HIGH_WATERMARK = "high_watermark"
    PAGE_TOKEN = "page_token"
    NONE = "none"


class RunStatus(enum.Enum):
    """Final status of a crawl run."""

    COMPLETED = "completed"
    PARTIAL = "partial"
    FAILED = "failed"


class SourceRunStatus(enum.Enum):
    """Per-source outcome status."""

    SUCCESS = "success"
    PARTIAL = "partial"
    FAILED = "failed"
    SKIPPED = "skipped"


class FetchConfig(BaseModel):
    """Fetch configuration for a crawl source."""

    model_config = ConfigDict(strict=True, frozen=True)

    headers: dict[str, str] = Field(default_factory=dict)
    timeout_seconds: int = 30
    max_retries: int = 3
    max_redirects: int = 5
    backoff_base_ms: int = 500
    dedup_ttl_seconds: int = 2592000  # 30 days
    requires_auth: bool = False


class ParseConfig(BaseModel):
    """Parser configuration (selectors for HTML scrape)."""

    model_config = ConfigDict(strict=True, frozen=True)

    item_selector: str = "article"
    title_selector: str = "h2, h3, .title"
    link_selector: str = "a[href]"
    content_selector: str = ""
    next_page_selector: str = ""


class SourceCursor(BaseModel):
    """Cursor state for incremental fetching."""

    model_config = ConfigDict(strict=True, frozen=True)

    kind: CursorKind = CursorKind.NONE
    value: str | None = None
    is_clean: bool = True
    captured_at: datetime | None = None


class CrawlSource(BaseModel):
    """A configured crawl source."""

    model_config = ConfigDict(strict=True)

    source_id: UUID
    name: str
    endpoint: str
    kind: SourceKind
    enabled: bool = True
    fetch_config: FetchConfig = Field(default_factory=FetchConfig)
    parse_config: ParseConfig = Field(default_factory=ParseConfig)
    cursor_state: SourceCursor = Field(default_factory=SourceCursor)
    consecutive_failures: int = 0
    last_run_at: datetime | None = None
    disabled_reason: str | None = None


class RawItem(BaseModel):
    """Normalized output from any parser."""

    model_config = ConfigDict(strict=True, frozen=True)

    external_id: str
    title: str | None = None
    url: str
    published_at: str | None = None
    author: str | None = None
    content: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class EnrichmentBudget(BaseModel):
    """Mutable budget tracker for Bedrock enrichment calls."""

    model_config = ConfigDict(strict=True)

    max_calls: int = 100
    max_tokens: int = 50000
    calls_used: int = 0
    tokens_used: int = 0

    def has_capacity(self) -> bool:
        """Check if budget has remaining capacity."""
        return self.calls_used < self.max_calls and self.tokens_used < self.max_tokens

    def consume(self, calls: int = 1, tokens: int = 0) -> None:
        """Consume budget."""
        self.calls_used += calls
        self.tokens_used += tokens


class EnrichmentResult(BaseModel):
    """Result from Bedrock enrichment."""

    model_config = ConfigDict(strict=True, frozen=True)

    success: bool
    tokens_used: int = 0
    category: str | None = None
    summary: str | None = None


class SourceRunResult(BaseModel):
    """Outcome of processing a single source."""

    model_config = ConfigDict(strict=True, frozen=True)

    source_id: UUID
    status: SourceRunStatus
    fetch_duration_ms: int = 0
    parse_duration_ms: int = 0
    items_discovered: int = 0
    items_enqueued: int = 0
    items_duplicate: int = 0
    items_failed: int = 0
    items_enriched: int = 0
    error_code: str | None = None
    error_message: str | None = None
    cursor_advanced: bool = False


class CrawlItemMessage(BaseModel):
    """SQS FIFO message schema for crawled items (BR-CT-25)."""

    model_config = ConfigDict(strict=True, frozen=True)

    item_id: UUID
    source_id: UUID
    run_id: UUID
    external_id: str
    content_hash: str
    title: str | None = None
    url: str
    published_at: str | None = None
    author: str | None = None
    raw_payload: str
    payload_truncated: bool = False
    source_kind: SourceKind
    discovered_at: str
