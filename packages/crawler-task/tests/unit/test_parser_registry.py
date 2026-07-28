"""Tests for parser registry and parsers."""

import json

import pytest

from src.adapters.parser_registry import (
    AtomParser,
    HTMLScrapeParser,
    JSONFeedParser,
    ParseError,
    ParserRegistry,
    RSSParser,
    canonicalize,
)
from src.domain.models import ParseConfig, RawItem, SourceKind

# Use fixtures from conftest
from tests.conftest import SAMPLE_ATOM_FEED, SAMPLE_HTML_PAGE, SAMPLE_JSON_FEED, SAMPLE_RSS_FEED


class TestRSSParser:
    """Tests for RSS feed parsing."""

    def test_parses_valid_rss(self):
        parser = RSSParser()
        items = parser.parse(SAMPLE_RSS_FEED)
        assert len(items) == 2
        assert items[0].title == "Backend Engineer"
        assert items[0].external_id == "job-001"
        assert items[0].url == "https://example.com/jobs/001"

    def test_extracts_published_at(self):
        parser = RSSParser()
        items = parser.parse(SAMPLE_RSS_FEED)
        assert items[0].published_at is not None

    def test_malformed_xml_raises_error(self):
        parser = RSSParser()
        with pytest.raises(ParseError):
            parser.parse("<rss><not-closed>")

    def test_empty_feed_returns_empty(self):
        parser = RSSParser()
        empty_feed = '<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>'
        items = parser.parse(empty_feed)
        assert items == []


class TestAtomParser:
    """Tests for Atom feed parsing."""

    def test_parses_valid_atom(self):
        parser = AtomParser()
        items = parser.parse(SAMPLE_ATOM_FEED)
        assert len(items) == 2
        assert items[0].title == "Backend Engineer"
        assert items[0].external_id == "urn:job:001"

    def test_extracts_alternate_link(self):
        parser = AtomParser()
        items = parser.parse(SAMPLE_ATOM_FEED)
        assert items[0].url == "https://example.com/jobs/001"


class TestJSONFeedParser:
    """Tests for JSON Feed parsing."""

    def test_parses_valid_json_feed(self):
        parser = JSONFeedParser()
        items = parser.parse(SAMPLE_JSON_FEED)
        assert len(items) == 2
        assert items[0].title == "Backend Engineer"
        assert items[0].external_id == "job-001"

    def test_extracts_author(self):
        parser = JSONFeedParser()
        items = parser.parse(SAMPLE_JSON_FEED)
        assert items[0].author == "Test Co"

    def test_malformed_json_raises_error(self):
        parser = JSONFeedParser()
        with pytest.raises(ParseError):
            parser.parse("{not valid json")

    def test_missing_items_raises_error(self):
        parser = JSONFeedParser()
        with pytest.raises(ParseError):
            parser.parse('{"version": "1.1"}')


class TestHTMLScrapeParser:
    """Tests for HTML scrape parsing."""

    def test_extracts_articles(self):
        parser = HTMLScrapeParser()
        config = ParseConfig(item_selector="article", title_selector="h2", link_selector="a")
        items = parser.parse(SAMPLE_HTML_PAGE, config)
        assert len(items) == 2

    def test_extracts_href(self):
        parser = HTMLScrapeParser()
        config = ParseConfig(item_selector="article", title_selector="h2", link_selector="a")
        items = parser.parse(SAMPLE_HTML_PAGE, config)
        assert "/jobs/001" in items[0].url

    def test_empty_selector_returns_empty(self):
        parser = HTMLScrapeParser()
        config = ParseConfig(item_selector="nonexistent")
        items = parser.parse(SAMPLE_HTML_PAGE, config)
        assert items == []


class TestCanonicalize:
    """Tests for content canonicalization."""

    def test_deterministic_hash(self):
        item = RawItem(external_id="x", title="Test Job", url="https://example.com/1", content="Hello world")
        hash1 = canonicalize(item)
        hash2 = canonicalize(item)
        assert hash1 == hash2

    def test_whitespace_normalized(self):
        item1 = RawItem(external_id="x", title="Test  Job", url="https://example.com/1", content="Hello   world")
        item2 = RawItem(external_id="x", title="Test Job", url="https://example.com/1", content="Hello world")
        assert canonicalize(item1) == canonicalize(item2)

    def test_case_normalized(self):
        item1 = RawItem(external_id="x", title="TEST JOB", url="https://example.com/1")
        item2 = RawItem(external_id="x", title="test job", url="https://example.com/1")
        assert canonicalize(item1) == canonicalize(item2)

    def test_html_stripped(self):
        item1 = RawItem(external_id="x", title="Test", url="https://example.com/1", content="<b>Hello</b> world")
        item2 = RawItem(external_id="x", title="Test", url="https://example.com/1", content="Hello world")
        assert canonicalize(item1) == canonicalize(item2)

    def test_different_urls_different_hash(self):
        item1 = RawItem(external_id="x", title="Same", url="https://example.com/1")
        item2 = RawItem(external_id="x", title="Same", url="https://example.com/2")
        assert canonicalize(item1) != canonicalize(item2)


class TestParserRegistry:
    """Tests for the parser registry dispatch."""

    def test_rss_dispatch(self):
        items = ParserRegistry.parse(SAMPLE_RSS_FEED, SourceKind.RSS)
        assert len(items) == 2

    def test_atom_dispatch(self):
        items = ParserRegistry.parse(SAMPLE_ATOM_FEED, SourceKind.ATOM)
        assert len(items) == 2

    def test_json_feed_dispatch(self):
        items = ParserRegistry.parse(SAMPLE_JSON_FEED, SourceKind.JSON_FEED)
        assert len(items) == 2

    def test_html_dispatch(self):
        items = ParserRegistry.parse(SAMPLE_HTML_PAGE, SourceKind.HTML_SCRAPE)
        assert len(items) >= 1
