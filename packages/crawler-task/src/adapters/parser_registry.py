"""Parser registry with RSS, Atom, JSON Feed, and HTML scrape parsers."""

from __future__ import annotations

import hashlib
import html
import re
import unicodedata
from typing import Any

import chardet
import feedparser
import structlog

from ..domain.models import ParseConfig, RawItem, SourceKind

logger = structlog.get_logger()


class ParseError(Exception):
    """Raised when content parsing fails."""

    def __init__(self, message: str, source_kind: str = "") -> None:
        self.source_kind = source_kind
        super().__init__(message)


def canonicalize(item: RawItem) -> str:
    """Produce deterministic canonical representation for content hashing.

    Steps: combine title+content+url, lowercase, collapse whitespace,
    strip HTML tags, NFC normalize, encode UTF-8, SHA-256.
    """
    text = f"{item.title or ''}\n{item.content or ''}\n{item.url}"
    # Strip HTML tags
    text = re.sub(r"<[^>]+>", "", text)
    # Lowercase
    text = text.lower()
    # Collapse whitespace
    text = re.sub(r"\s+", " ", text).strip()
    # NFC normalize
    text = unicodedata.normalize("NFC", text)
    # SHA-256
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _detect_encoding(body: bytes) -> str:
    """Detect content encoding with fallback chain: UTF-8 -> chardet."""
    try:
        body.decode("utf-8")
        return "utf-8"
    except UnicodeDecodeError:
        pass
    result = chardet.detect(body)
    return result.get("encoding") or "utf-8"


def _decode_body(body: str | bytes) -> str:
    """Ensure body is a string, detecting encoding if bytes."""
    if isinstance(body, bytes):
        encoding = _detect_encoding(body)
        return body.decode(encoding, errors="replace")
    return body


class RSSParser:
    """Parse RSS 2.0 feeds."""

    def parse(self, body: str | bytes, parse_config: ParseConfig | None = None) -> list[RawItem]:
        text = _decode_body(body)
        feed = feedparser.parse(text)
        if feed.bozo and not feed.entries:
            raise ParseError(f"RSS parse error: {feed.bozo_exception}", "rss")

        items: list[RawItem] = []
        for entry in feed.entries:
            external_id = entry.get("id") or entry.get("guid") or entry.get("link", "")
            title = entry.get("title")
            url = entry.get("link", "")
            published = entry.get("published") or entry.get("updated")
            author = entry.get("author")
            content = ""
            if entry.get("summary"):
                content = entry.summary
            elif entry.get("content"):
                content = entry.content[0].get("value", "")

            items.append(RawItem(
                external_id=external_id,
                title=title,
                url=url,
                published_at=published,
                author=author,
                content=content,
                metadata={"source_kind": "rss"},
            ))
        return items


class AtomParser:
    """Parse Atom feeds."""

    def parse(self, body: str | bytes, parse_config: ParseConfig | None = None) -> list[RawItem]:
        text = _decode_body(body)
        feed = feedparser.parse(text)
        if feed.bozo and not feed.entries:
            raise ParseError(f"Atom parse error: {feed.bozo_exception}", "atom")

        items: list[RawItem] = []
        for entry in feed.entries:
            external_id = entry.get("id") or entry.get("link", "")
            title = entry.get("title")
            # Get the best link
            url = ""
            if entry.get("links"):
                for link in entry.links:
                    if link.get("rel") == "alternate" or not link.get("rel"):
                        url = link.get("href", "")
                        break
                if not url:
                    url = entry.links[0].get("href", "")
            url = url or entry.get("link", "")
            published = entry.get("updated") or entry.get("published")
            author = entry.get("author")
            content = ""
            if entry.get("content"):
                content = entry.content[0].get("value", "")
            elif entry.get("summary"):
                content = entry.summary

            items.append(RawItem(
                external_id=external_id,
                title=title,
                url=url,
                published_at=published,
                author=author,
                content=content,
                metadata={"source_kind": "atom"},
            ))
        return items


class JSONFeedParser:
    """Parse JSON Feed format."""

    def parse(self, body: str | bytes, parse_config: ParseConfig | None = None) -> list[RawItem]:
        import json
        text = _decode_body(body)
        try:
            feed = json.loads(text)
        except json.JSONDecodeError as e:
            raise ParseError(f"JSON Feed parse error at position {e.pos}: {e.msg}", "json_feed")

        if not isinstance(feed, dict) or "items" not in feed:
            raise ParseError("Invalid JSON Feed: missing 'items' array", "json_feed")

        items: list[RawItem] = []
        for entry in feed["items"]:
            external_id = str(entry.get("id", ""))
            title = entry.get("title")
            url = entry.get("url", "")
            published = entry.get("date_published")
            author_obj = entry.get("author")
            if not author_obj and entry.get("authors"):
                author_obj = entry["authors"][0] if entry["authors"] else {}
            author = author_obj.get("name") if isinstance(author_obj, dict) else None
            content = entry.get("content_text") or entry.get("content_html") or entry.get("summary", "")

            if not external_id:
                external_id = hashlib.sha256(url.encode()).hexdigest()[:16]

            items.append(RawItem(
                external_id=external_id,
                title=title,
                url=url,
                published_at=published,
                author=author,
                content=content,
                metadata={"source_kind": "json_feed"},
            ))
        return items


class HTMLScrapeParser:
    """Parse HTML pages using configurable CSS-like selectors (regex-based)."""

    def parse(self, body: str | bytes, parse_config: ParseConfig | None = None) -> list[RawItem]:
        text = _decode_body(body)
        config = parse_config or ParseConfig()

        items: list[RawItem] = []
        # Simple tag-based extraction using regex patterns
        item_blocks = self._extract_blocks(text, config.item_selector)

        for block in item_blocks:
            title = self._extract_text(block, config.title_selector)
            url = self._extract_href(block, config.link_selector)
            content = self._extract_text(block, config.content_selector) if config.content_selector else ""

            if not url:
                continue

            external_id = hashlib.sha256(url.encode()).hexdigest()[:16]
            items.append(RawItem(
                external_id=external_id,
                title=title,
                url=url,
                published_at=None,
                author=None,
                content=content,
                metadata={"source_kind": "html_scrape"},
            ))
        return items

    def _extract_blocks(self, html_text: str, selector: str) -> list[str]:
        """Extract HTML blocks matching a tag name from the selector."""
        tag = selector.split(",")[0].strip().split(".")[0].split("[")[0].strip()
        if not tag:
            tag = "article"
        pattern = rf"<{tag}[^>]*>.*?</{tag}>"
        return re.findall(pattern, html_text, re.DOTALL | re.IGNORECASE)

    def _extract_text(self, block: str, selector: str) -> str | None:
        """Extract text content from first matching element."""
        tags = [t.strip().split(".")[0].split("[")[0] for t in selector.split(",")]
        for tag in tags:
            if not tag:
                continue
            pattern = rf"<{tag}[^>]*>(.*?)</{tag}>"
            match = re.search(pattern, block, re.DOTALL | re.IGNORECASE)
            if match:
                # Strip inner HTML tags
                text = re.sub(r"<[^>]+>", "", match.group(1))
                return html.unescape(text.strip())
        return None

    def _extract_href(self, block: str, selector: str) -> str:
        """Extract href from first matching anchor tag."""
        pattern = r'<a[^>]+href=["\']([^"\']+)["\']'
        match = re.search(pattern, block, re.IGNORECASE)
        return match.group(1) if match else ""


class ParserRegistry:
    """Registry mapping source kinds to their parser implementations."""

    _parsers: dict[SourceKind, RSSParser | AtomParser | JSONFeedParser | HTMLScrapeParser] = {
        SourceKind.RSS: RSSParser(),
        SourceKind.ATOM: AtomParser(),
        SourceKind.JSON_FEED: JSONFeedParser(),
        SourceKind.HTML_SCRAPE: HTMLScrapeParser(),
    }

    @classmethod
    def parse(cls, body: str | bytes, kind: SourceKind, parse_config: ParseConfig | None = None) -> list[RawItem]:
        """Parse content using the appropriate parser for the source kind."""
        parser = cls._parsers.get(kind)
        if not parser:
            raise ParseError(f"No parser registered for kind: {kind}", str(kind))
        return parser.parse(body, parse_config)
