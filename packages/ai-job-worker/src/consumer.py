import asyncio
import json
import boto3
import structlog

from .handlers import JobRouter

logger = structlog.get_logger()


class SQSConsumer:
    def __init__(
        self,
        queue_url: str,
        region: str,
        router: JobRouter,
        max_concurrent: int = 5,
        visibility_timeout: int = 300,
    ):
        self.queue_url = queue_url
        self.sqs = boto3.client("sqs", region_name=region)
        self.router = router
        self.semaphore = asyncio.Semaphore(max_concurrent)
        self.visibility_timeout = visibility_timeout

    async def run(self, shutdown_event: asyncio.Event):
        while not shutdown_event.is_set():
            try:
                messages = await asyncio.to_thread(self._poll)
                tasks = [self._process(msg) for msg in messages]
                await asyncio.gather(*tasks, return_exceptions=True)
            except Exception as e:
                logger.error("poll_error", error=str(e))
                await asyncio.sleep(5)

    def _poll(self):
        response = self.sqs.receive_message(
            QueueUrl=self.queue_url,
            MaxNumberOfMessages=10,
            WaitTimeSeconds=20,
            VisibilityTimeout=self.visibility_timeout,
        )
        return response.get("Messages", [])

    async def _process(self, message: dict):
        async with self.semaphore:
            receipt_handle = message["ReceiptHandle"]
            try:
                body = json.loads(message["Body"])
                job_id = body["job_id"]
                job_type = body["type"]
                job_input = body["input"]

                logger.info("processing_job", job_id=job_id, type=job_type)
                await self.router.handle(job_id, job_type, job_input)

                await asyncio.to_thread(
                    self.sqs.delete_message,
                    QueueUrl=self.queue_url,
                    ReceiptHandle=receipt_handle,
                )
                logger.info("job_completed", job_id=job_id)
            except Exception as e:
                logger.error("job_failed", error=str(e), message_id=message.get("MessageId"))
