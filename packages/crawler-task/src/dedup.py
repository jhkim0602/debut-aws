import structlog

logger = structlog.get_logger()


class ContentDeduplicator:
    def __init__(self):
        self._seen: set[str] = set()

    async def is_duplicate(self, content_hash: str) -> bool:
        # TODO: Check against database content_items.content_hash
        if content_hash in self._seen:
            return True
        self._seen.add(content_hash)
        return False
