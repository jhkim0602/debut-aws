import asyncio
import signal
import structlog

from .config import settings
from .consumer import SQSConsumer
from .handlers import JobRouter

logger = structlog.get_logger()


async def main():
    logger.info("ai-job-worker starting", region=settings.aws_region)

    router = JobRouter()
    consumer = SQSConsumer(
        queue_url=settings.sqs_queue_url,
        region=settings.aws_region,
        router=router,
        max_concurrent=settings.max_concurrent_jobs,
        visibility_timeout=settings.visibility_timeout,
    )

    shutdown_event = asyncio.Event()

    def handle_signal():
        logger.info("shutdown signal received")
        shutdown_event.set()

    loop = asyncio.get_event_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, handle_signal)

    await consumer.run(shutdown_event)
    logger.info("ai-job-worker stopped")


if __name__ == "__main__":
    asyncio.run(main())
