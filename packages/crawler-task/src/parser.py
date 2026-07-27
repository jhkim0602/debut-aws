import hashlib
from dataclasses import dataclass
from selectolax.parser import HTMLParser
import structlog

logger = structlog.get_logger()


@dataclass
class ParsedItem:
    title: str
    url: str
    content: str | None
    content_hash: str
    metadata: dict


class BaseParser:
    def parse(self, html: str, source_url: str) -> list[ParsedItem]:
        raise NotImplementedError


class JobBoardParser(BaseParser):
    def parse(self, html: str, source_url: str) -> list[ParsedItem]:
        tree = HTMLParser(html)
        items = []

        for node in tree.css("article, .job-card, .recruit-card, [data-job-id]"):
            title_el = node.css_first("h2, h3, .title, .job-title")
            link_el = node.css_first("a[href]")

            if not title_el or not link_el:
                continue

            title = title_el.text(strip=True)
            url = link_el.attributes.get("href", "")
            if url.startswith("/"):
                from urllib.parse import urljoin
                url = urljoin(source_url, url)

            content = node.text(strip=True)
            content_hash = hashlib.sha256(f"{title}{url}".encode()).hexdigest()

            items.append(ParsedItem(
                title=title,
                url=url,
                content=content,
                content_hash=content_hash,
                metadata={"source_url": source_url},
            ))

        return items


class BlogParser(BaseParser):
    def parse(self, html: str, source_url: str) -> list[ParsedItem]:
        tree = HTMLParser(html)
        items = []

        for node in tree.css("article, .post, .entry"):
            title_el = node.css_first("h1, h2, h3, .post-title")
            link_el = node.css_first("a[href]")

            if not title_el:
                continue

            title = title_el.text(strip=True)
            url = link_el.attributes.get("href", "") if link_el else source_url
            content = node.text(strip=True)[:500]
            content_hash = hashlib.sha256(f"{title}{url}".encode()).hexdigest()

            items.append(ParsedItem(
                title=title,
                url=url,
                content=content,
                content_hash=content_hash,
                metadata={"source_url": source_url},
            ))

        return items


class ParserRegistry:
    _parsers: dict[str, BaseParser] = {
        "job_board": JobBoardParser(),
        "blog": BlogParser(),
        "news": BlogParser(),
        "company": BlogParser(),
        "educational": BlogParser(),
    }

    @classmethod
    def get_parser(cls, source_type: str) -> BaseParser:
        parser = cls._parsers.get(source_type)
        if not parser:
            logger.warning("unknown_parser_type", type=source_type)
            return BlogParser()
        return parser
