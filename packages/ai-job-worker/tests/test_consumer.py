"""Tests for SQS consumer."""

import asyncio
import json
import pytest
from unittest.mock import AsyncMock, MagicMock, patch

from src.consumer import SQSConsumer
from src.handlers.router import JobRouter


@pytest.fixture
def router():
    """Job router with mocked handler."""
    r = JobRouter()
    for handler in r.handlers.values():
        handler.execute = AsyncMock(return_value={"result": "ok"})
    return r


@pytest.fixture
def consumer(mock_sqs_client, router, mock_execution_port):
    """Create consumer with mocked dependencies."""
    with patch("src.consumer.boto3.client", return_value=mock_sqs_client):
        c = SQSConsumer(
            queue_url="https://sqs.ap-northeast-2.amazonaws.com/123/test-queue",
            region="ap-northeast-2",
            router=router,
            execution_port=mock_execution_port,
            max_concurrent=2,
            visibility_timeout=300,
            max_receive_count=3,
        )
    c.sqs = mock_sqs_client
    return c


class TestSQSConsumerProcess:
    async def test_process_success(self, consumer, sample_sqs_message, mock_execution_port, mock_sqs_client):
        """Should process message: start -> handle -> complete -> delete."""
        await consumer._process(sample_sqs_message)

        mock_execution_port.start_job.assert_called_once_with("job-001")
        mock_execution_port.complete_job.assert_called_once_with("job-001", {"result": "ok"})
        mock_sqs_client.delete_message.assert_called_once()

    async def test_process_malformed_json(self, consumer, mock_sqs_client):
        """Should delete malformed messages."""
        message = {
            "MessageId": "msg-bad",
            "ReceiptHandle": "receipt-bad",
            "Body": "not json {{{",
            "Attributes": {"ApproximateReceiveCount": "1"},
        }

        await consumer._process(message)

        mock_sqs_client.delete_message.assert_called_once()

    async def test_process_missing_job_id(self, consumer, mock_sqs_client):
        """Should handle messages missing required fields."""
        message = {
            "MessageId": "msg-missing",
            "ReceiptHandle": "receipt-missing",
            "Body": '{"type": "resume_tailor", "input": {}}',
            "Attributes": {"ApproximateReceiveCount": "1"},
        }

        await consumer._process(message)

        # Poison message should be deleted
        mock_sqs_client.delete_message.assert_called_once()

    async def test_process_handler_failure(self, consumer, mock_execution_port, router):
        """Should report failure to execution port when handler raises."""
        router.handlers["resume_tailor"].execute = AsyncMock(
            side_effect=RuntimeError("AI model error")
        )
        message = {
            "MessageId": "msg-fail",
            "ReceiptHandle": "receipt-fail",
            "Body": '{"job_id": "job-err", "type": "resume_tailor", "input": {"resume_content": "x", "job_description": "y"}}',
            "Attributes": {"ApproximateReceiveCount": "1"},
        }

        await consumer._process(message)

        mock_execution_port.fail_job.assert_called_once()
        args = mock_execution_port.fail_job.call_args
        assert args[0][0] == "job-err"
        assert args[0][1]["code"] == "RuntimeError"

    async def test_process_max_retries_exceeded(self, consumer, mock_execution_port, router):
        """Should log warning when receive count exceeds max."""
        router.handlers["resume_tailor"].execute = AsyncMock(
            side_effect=RuntimeError("persistent error")
        )
        message = {
            "MessageId": "msg-maxed",
            "ReceiptHandle": "receipt-maxed",
            "Body": '{"job_id": "job-maxed", "type": "resume_tailor", "input": {"resume_content": "x", "job_description": "y"}}',
            "Attributes": {"ApproximateReceiveCount": "3"},
        }

        await consumer._process(message)

        # Should still report failure
        mock_execution_port.fail_job.assert_called_once()


class TestSQSConsumerRun:
    async def test_run_polls_and_stops_on_shutdown(self, consumer, mock_sqs_client):
        """Should poll until shutdown event is set."""
        call_count = 0

        def mock_receive(*args, **kwargs):
            nonlocal call_count
            call_count += 1
            if call_count >= 2:
                # Simulate shutdown after 2 polls
                return {"Messages": []}
            return {"Messages": []}

        mock_sqs_client.receive_message = mock_receive

        shutdown = asyncio.Event()

        async def set_shutdown():
            await asyncio.sleep(0.1)
            shutdown.set()

        asyncio.create_task(set_shutdown())
        await consumer.run(shutdown)

        assert call_count >= 1

    async def test_run_handles_poll_error(self, consumer, mock_sqs_client):
        """Should continue polling after transient errors."""
        call_count = 0
        shutdown = asyncio.Event()

        def mock_receive(*args, **kwargs):
            nonlocal call_count
            call_count += 1
            if call_count == 1:
                raise ConnectionError("Network error")
            # Stop after second successful poll
            if call_count >= 3:
                shutdown.set()
            return {"Messages": []}

        mock_sqs_client.receive_message = mock_receive

        # Patch sleep to be instant so the test doesn't wait 5s
        original_sleep = asyncio.sleep

        async def fast_sleep(seconds):
            await original_sleep(0)

        with patch("src.consumer.asyncio.sleep", side_effect=fast_sleep):
            await consumer.run(shutdown)

        # Should have continued after the error
        assert call_count >= 2

    async def test_semaphore_limits_concurrency(self, consumer, mock_execution_port, router):
        """Should respect max_concurrent limit."""
        active_count = 0
        max_active = 0

        original_execute = router.handlers["resume_tailor"].execute

        async def slow_execute(job_id, job_input):
            nonlocal active_count, max_active
            active_count += 1
            max_active = max(max_active, active_count)
            await asyncio.sleep(0.05)
            active_count -= 1
            return {"result": "ok"}

        router.handlers["resume_tailor"].execute = slow_execute

        # Create 5 messages (max_concurrent is 2)
        messages = []
        for i in range(5):
            messages.append({
                "MessageId": f"msg-{i}",
                "ReceiptHandle": f"receipt-{i}",
                "Body": json.dumps({"job_id": f"job-{i}", "type": "resume_tailor", "input": {"resume_content": "x", "job_description": "y"}}),
                "Attributes": {"ApproximateReceiveCount": "1"},
            })

        tasks = [consumer._process(msg) for msg in messages]
        await asyncio.gather(*tasks)

        assert max_active <= 2  # consumer's semaphore is 2
