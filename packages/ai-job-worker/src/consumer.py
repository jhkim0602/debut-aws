"""SQS consumer with long-polling, visibility timeout management, and graceful shutdown."""

import asyncio
import json
import boto3
import structlog

from .handlers.router import JobRouter
from .execution_port import ExecutionPortClient

logger = structlog.get_logger()


class SQSConsumer:
    def __init__(
        self,
        queue_url: str,
        region: str,
        router: JobRouter,
        execution_port: ExecutionPortClient,
        max_concurrent: int = 5,
        visibility_timeout: int = 300,
        max_receive_count: int = 5,
    ):
        self.queue_url = queue_url
        self.sqs = boto3.client("sqs", region_name=region)
        self.router = router
        self.execution_port = execution_port
        self.semaphore = asyncio.Semaphore(max_concurrent)
        self.visibility_timeout = visibility_timeout
        self.max_receive_count = max_receive_count
        self._active_tasks: set[asyncio.Task] = set()

    async def run(self, shutdown_event: asyncio.Event) -> None:
        """Main poll loop. Exits cleanly when shutdown_event is set."""
        logger.info("consumer.started", queue_url=self.queue_url)
        try:
            while not shutdown_event.is_set():
                try:
                    messages = await asyncio.to_thread(self._poll)
                    if not messages:
                        continue

                    for msg in messages:
                        task = asyncio.create_task(self._process(msg))
                        self._active_tasks.add(task)
                        task.add_done_callback(self._active_tasks.discard)

                except Exception as e:
                    logger.error("consumer.poll_error", error=str(e))
                    await asyncio.sleep(5)
        finally:
            # Wait for in-flight tasks to complete on shutdown
            if self._active_tasks:
                logger.info("consumer.draining", count=len(self._active_tasks))
                await asyncio.gather(*self._active_tasks, return_exceptions=True)
            await self.execution_port.close()
            logger.info("consumer.stopped")

    def _poll(self) -> list[dict]:
        """Long-poll SQS for messages."""
        response = self.sqs.receive_message(
            QueueUrl=self.queue_url,
            MaxNumberOfMessages=10,
            WaitTimeSeconds=20,
            VisibilityTimeout=self.visibility_timeout,
            AttributeNames=["ApproximateReceiveCount"],
        )
        return response.get("Messages", [])

    async def _process(self, message: dict) -> None:
        """Process a single SQS message with the concurrency semaphore."""
        async with self.semaphore:
            receipt_handle = message["ReceiptHandle"]
            message_id = message.get("MessageId", "unknown")
            receive_count = int(
                message.get("Attributes", {}).get("ApproximateReceiveCount", "1")
            )

            try:
                body = json.loads(message["Body"])
                job_id = body["job_id"]
                job_type = body["type"]
                job_input = body.get("input", {})

                logger.info(
                    "job.processing",
                    job_id=job_id,
                    job_type=job_type,
                    message_id=message_id,
                    receive_count=receive_count,
                )

                # Notify platform-api that we started
                await self.execution_port.start_job(job_id)

                # Execute the handler
                result = await self.router.handle(job_id, job_type, job_input)

                # Notify platform-api of successful completion
                await self.execution_port.complete_job(job_id, result)

                # Delete message from queue
                await asyncio.to_thread(
                    self.sqs.delete_message,
                    QueueUrl=self.queue_url,
                    ReceiptHandle=receipt_handle,
                )
                logger.info("job.completed", job_id=job_id, job_type=job_type)

            except json.JSONDecodeError as e:
                # Malformed message body - delete to avoid infinite retry
                logger.error(
                    "job.malformed_message",
                    message_id=message_id,
                    error=str(e),
                )
                await self._delete_message(receipt_handle)

            except KeyError as e:
                # Missing required fields - poison message
                logger.error(
                    "job.missing_field",
                    message_id=message_id,
                    field=str(e),
                )
                await self._handle_poison_message(
                    message, receipt_handle, f"Missing required field: {e}"
                )

            except Exception as e:
                # Handler or execution port failure
                logger.error(
                    "job.failed",
                    message_id=message_id,
                    error=str(e),
                    receive_count=receive_count,
                )
                await self._handle_failure(
                    message, body if "body" in dir() else {}, receipt_handle, e, receive_count
                )

    async def _handle_failure(
        self,
        message: dict,
        body: dict,
        receipt_handle: str,
        error: Exception,
        receive_count: int,
    ) -> None:
        """Handle job failure: report to execution port, route to DLQ if exceeded max."""
        job_id = body.get("job_id")

        if job_id:
            try:
                await self.execution_port.fail_job(
                    job_id,
                    {
                        "code": type(error).__name__,
                        "message": str(error),
                        "attempt": receive_count,
                    },
                )
            except Exception as report_err:
                logger.error(
                    "job.fail_report_error",
                    job_id=job_id,
                    error=str(report_err),
                )

        # If receive count exceeds max, SQS redrive policy handles DLQ routing.
        # We let the visibility timeout expire so SQS can re-deliver or move to DLQ.
        if receive_count >= self.max_receive_count:
            logger.warning(
                "job.max_retries_exceeded",
                message_id=message.get("MessageId"),
                receive_count=receive_count,
            )

    async def _handle_poison_message(
        self, message: dict, receipt_handle: str, reason: str
    ) -> None:
        """Delete poison messages that can never succeed."""
        logger.warning(
            "job.poison_message",
            message_id=message.get("MessageId"),
            reason=reason,
        )
        await self._delete_message(receipt_handle)

    async def _delete_message(self, receipt_handle: str) -> None:
        """Delete a message from the queue."""
        try:
            await asyncio.to_thread(
                self.sqs.delete_message,
                QueueUrl=self.queue_url,
                ReceiptHandle=receipt_handle,
            )
        except Exception as e:
            logger.error("consumer.delete_error", error=str(e))
