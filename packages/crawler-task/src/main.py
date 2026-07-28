"""ECS Task entry point for the crawler task.

No HTTP server. Runs to completion and exits.
Exit 0: success or lease conflict
Exit 1: startup validation failure
"""

from __future__ import annotations

import asyncio
import sys

import structlog

from .config import CrawlerConfig, load_config
from .observability.structured_logger import configure_logging

logger = structlog.get_logger()


async def run_task() -> int:
    """Run the crawler task."""
    # Load and validate configuration
    try:
        config = load_config()
    except Exception as e:
        configure_logging()
        logger.error("startup_validation_failed", error=str(e))
        return 1

    configure_logging(run_id=config.ecs_run_id)
    logger.info("crawler_task_starting", run_id=config.ecs_run_id)

    # Late imports to avoid circular dependencies
    from .adapters.dynamodb_client import DynamoDBClient
    from .adapters.fetch_engine import FetchEngine
    from .adapters.postgresql_repository import PostgreSQLRepository
    from .adapters.sqs_publisher import SQSPublisher
    from .core.graceful_shutdown import GracefulShutdown
    from .core.item_pipeline import ItemPipeline
    from .core.source_processor import SourceProcessor
    from .core.task_orchestrator import TaskOrchestrator
    from .services.cursor_manager import CursorManager
    from .services.deduplication_service import DeduplicationService
    from .services.enrichment_service import EnrichmentService
    from .services.lease_manager import LeaseManager
    from .services.source_health_service import SourceHealthService

    # Initialize AWS clients
    try:
        import aiobotocore.session

        session = aiobotocore.session.get_session()

        async with session.create_client(
            "dynamodb", region_name=config.aws_region
        ) as dynamodb_raw, session.create_client(
            "sqs", region_name=config.aws_region
        ) as sqs_raw:

            dynamodb = DynamoDBClient(dynamodb_raw, config.dynamodb_table_name)
            sqs_publisher = SQSPublisher(sqs_raw, config.ingestion_queue_url)

            # Initialize PostgreSQL pool
            import psycopg_pool

            pool = psycopg_pool.AsyncConnectionPool(
                conninfo=config.database_url,
                min_size=2,
                max_size=5,
                open=False,
            )
            await pool.open()

            try:
                repository = PostgreSQLRepository(pool)

                # Initialize services
                lease_manager = LeaseManager(dynamodb, repository)
                dedup_service = DeduplicationService(dynamodb)
                health_service = SourceHealthService(repository)
                cursor_manager = CursorManager(repository)
                fetch_engine = FetchEngine(config)

                # Enrichment service (conditional)
                enrichment_service = None
                if config.enrichment_enabled:
                    async with session.create_client(
                        "bedrock-runtime", region_name=config.aws_region
                    ) as bedrock_raw:
                        enrichment_service = EnrichmentService(
                            bedrock_raw, repository, config.enrichment_model_id
                        )

                # Pipeline and processor
                item_pipeline = ItemPipeline(
                    dedup_service=dedup_service,
                    repository=repository,
                    sqs_publisher=sqs_publisher,
                    enrichment_service=enrichment_service,
                    enrichment_enabled=config.enrichment_enabled,
                )
                source_processor = SourceProcessor(
                    fetch_engine=fetch_engine,
                    item_pipeline=item_pipeline,
                    cursor_manager=cursor_manager,
                    health_service=health_service,
                    config=config,
                )

                # Shutdown handler
                shutdown = GracefulShutdown()
                try:
                    shutdown.install_handlers()
                except Exception:
                    pass  # Signal handlers may not work in all contexts

                # Orchestrator
                orchestrator = TaskOrchestrator(
                    config=config,
                    lease_manager=lease_manager,
                    source_processor=source_processor,
                    repository=repository,
                    shutdown=shutdown,
                )

                return await orchestrator.run()
            finally:
                await pool.close()
                await fetch_engine.close()

    except Exception as e:
        logger.error("task_fatal_error", error=str(e), error_type=type(e).__name__)
        return 1


def main() -> None:
    """Main entry point."""
    exit_code = asyncio.run(run_task())
    sys.exit(exit_code)


if __name__ == "__main__":
    main()
