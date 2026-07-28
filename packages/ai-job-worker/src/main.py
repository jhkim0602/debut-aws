"""AI Job Worker entry point.

Runs:
1. A health check HTTP server on the configured port (for ECS health checks)
2. An SQS long-polling consumer that routes jobs to handlers
3. Graceful shutdown on SIGTERM/SIGINT
"""

import asyncio
import signal
import structlog

from .config import settings
from .consumer import SQSConsumer
from .execution_port import ExecutionPortClient
from .handlers import JobRouter
from .health import mark_shutting_down, run_health_server

logger = structlog.get_logger()


async def main():
    logger.info(
        "worker.starting",
        region=settings.aws_region,
        queue_url=settings.sqs_queue_url,
        health_port=settings.health_port,
        max_concurrent=settings.max_concurrent_jobs,
    )

    # Start health check server
    health_task = await run_health_server(settings.health_port)

    # Initialize components
    execution_port = ExecutionPortClient()
    router = JobRouter()
    consumer = SQSConsumer(
        queue_url=settings.sqs_queue_url,
        region=settings.aws_region,
        router=router,
        execution_port=execution_port,
        max_concurrent=settings.max_concurrent_jobs,
        visibility_timeout=settings.visibility_timeout,
        max_receive_count=settings.max_receive_count,
    )

    # Setup graceful shutdown
    shutdown_event = asyncio.Event()

    def handle_signal():
        logger.info("worker.shutdown_signal")
        mark_shutting_down()
        shutdown_event.set()

    loop = asyncio.get_event_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, handle_signal)

    # Run consumer (blocks until shutdown)
    await consumer.run(shutdown_event)

    # Cancel health server
    health_task.cancel()
    try:
        await health_task
    except asyncio.CancelledError:
        pass

    logger.info("worker.stopped")


if __name__ == "__main__":
    asyncio.run(main())
