import asyncio
import json
import structlog
import boto3

from .config import settings
from .fetcher import SafeFetcher
from .parser import ParserRegistry
from .dedup import ContentDeduplicator

logger = structlog.get_logger()


async def handle_event(event: dict):
    """Lambda/ECS Task handler for EventBridge triggered crawl tasks."""
    task_config = event.get("detail", event)
    source_id = task_config["source_id"]
    source_url = task_config["url"]
    source_type = task_config["type"]

    logger.info("crawl_task_started", source_id=source_id, url=source_url)

    fetcher = SafeFetcher()
    parser = ParserRegistry.get_parser(source_type)
    dedup = ContentDeduplicator()

    try:
        html = await fetcher.fetch(source_url)
        items = parser.parse(html, source_url)

        new_items = []
        for item in items:
            if not await dedup.is_duplicate(item.content_hash):
                new_items.append(item)

        logger.info("crawl_task_completed", source_id=source_id, total=len(items), new=len(new_items))
        return {"source_id": source_id, "total": len(items), "new": len(new_items), "items": new_items}

    except Exception as e:
        logger.error("crawl_task_failed", source_id=source_id, error=str(e))
        raise


def lambda_handler(event, context):
    """AWS Lambda entry point."""
    return asyncio.get_event_loop().run_until_complete(handle_event(event))


if __name__ == "__main__":
    import sys
    event = json.loads(sys.argv[1]) if len(sys.argv) > 1 else {}
    asyncio.run(handle_event(event))
