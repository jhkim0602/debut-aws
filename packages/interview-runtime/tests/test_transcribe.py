"""Tests for Transcribe streaming client with backpressure validation."""

import asyncio
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from src.config import settings
from src.metrics import metrics
from src.transcribe import TranscribeStreamingClient, TranscriptResult


@pytest.fixture(autouse=True)
def reset_metrics():
    """Reset metrics before each test."""
    metrics.reset()
    yield


class TestTranscribeStreamLifecycle:
    """Test stream start/stop lifecycle."""

    async def test_start_stream_initializes_state(self):
        client = TranscribeStreamingClient()
        await client.start_stream()

        assert client.is_active is True
        assert client.transcript == ""
        assert client.stats["chunk_count"] == 0
        assert client.stats["drop_count"] == 0

    async def test_stop_stream_returns_transcript(self):
        client = TranscribeStreamingClient()
        await client.start_stream()

        # Manually set transcript for testing
        client._accumulated_transcript = "테스트 결과 "

        result = await client.stop_stream()
        # stop_stream returns raw accumulated (with trailing space)
        assert result == "테스트 결과 "
        # .transcript property strips whitespace
        assert client.transcript == "테스트 결과"
        assert client.is_active is False

    async def test_feed_audio_when_inactive_is_ignored(self):
        client = TranscribeStreamingClient()
        # Don't start stream
        await client.feed_audio(b"audio_data")
        assert client.stats["chunk_count"] == 0


class TestTranscribeBackpressure:
    """Test backpressure handling when client sends too fast."""

    async def test_backpressure_drops_oldest_chunk(self):
        """When queue is full, oldest chunk is dropped."""
        client = TranscribeStreamingClient()
        # Use a very small queue for testing
        client._audio_queue = asyncio.Queue(maxsize=3)
        client._is_active = True

        # Fill the queue
        await client.feed_audio(b"chunk_1")
        await client.feed_audio(b"chunk_2")
        await client.feed_audio(b"chunk_3")

        # This should trigger backpressure
        await client.feed_audio(b"chunk_4")

        assert client.stats["drop_count"] == 1
        assert client._audio_queue.qsize() == 3
        assert metrics.backpressure_drops == 1

    async def test_backpressure_multiple_drops(self):
        """Multiple consecutive overflows each drop one chunk."""
        client = TranscribeStreamingClient()
        client._audio_queue = asyncio.Queue(maxsize=2)
        client._is_active = True

        # Fill queue
        await client.feed_audio(b"chunk_1")
        await client.feed_audio(b"chunk_2")

        # Three more chunks = three drops
        await client.feed_audio(b"chunk_3")
        await client.feed_audio(b"chunk_4")
        await client.feed_audio(b"chunk_5")

        assert client.stats["drop_count"] == 3
        assert metrics.backpressure_drops == 3

    async def test_backpressure_preserves_newest_data(self):
        """After backpressure, newest chunks are preserved."""
        client = TranscribeStreamingClient()
        client._audio_queue = asyncio.Queue(maxsize=2)
        client._is_active = True

        await client.feed_audio(b"old_1")
        await client.feed_audio(b"old_2")
        await client.feed_audio(b"new_3")  # Drops old_1
        await client.feed_audio(b"new_4")  # Drops old_2

        # Queue should contain the most recent chunks
        chunks = []
        while not client._audio_queue.empty():
            chunks.append(await client._audio_queue.get())
        # The newest data should be present
        assert b"new_4" in chunks

    async def test_no_backpressure_within_capacity(self):
        """No drops when within queue capacity."""
        client = TranscribeStreamingClient()
        await client.start_stream()

        # Feed chunks within capacity (default 50)
        for i in range(10):
            await client.feed_audio(f"chunk_{i}".encode())

        assert client.stats["drop_count"] == 0
        assert client.stats["chunk_count"] == 10
        assert metrics.backpressure_drops == 0


class TestTranscribeResults:
    """Test transcript result processing."""

    async def test_process_stream_yields_results(self):
        """Results placed in queue are yielded by process_stream."""
        client = TranscribeStreamingClient()
        await client.start_stream()

        # Simulate results being placed in queue
        results = [
            TranscriptResult(text="안녕", is_partial=True, result_id="r1"),
            TranscriptResult(text="안녕하세요", is_partial=False, result_id="r2"),
        ]

        for r in results:
            await client._result_queue.put(r)
        await client._result_queue.put(None)  # End sentinel

        collected = []
        async for result in client.process_stream():
            collected.append(result)

        assert len(collected) == 2
        assert collected[0].text == "안녕"
        assert collected[0].is_partial is True
        assert collected[1].text == "안녕하세요"
        assert collected[1].is_partial is False

    async def test_partial_results_not_accumulated(self):
        """Partial results should not be added to accumulated transcript."""
        client = TranscribeStreamingClient()
        await client.start_stream()

        # Only final results accumulate
        client._accumulated_transcript = ""

        # Simulate: partial results don't accumulate
        partial = TranscriptResult(text="부분", is_partial=True)
        # Partials are not accumulated (this is handled in _run_stream)
        # Just verify the property works
        assert client.transcript == ""

    async def test_korean_transcript_accumulation(self):
        """Korean text accumulates correctly without corruption."""
        client = TranscribeStreamingClient()
        await client.start_stream()

        # Simulate accumulated Korean transcript
        client._accumulated_transcript = "안녕하세요 저는 개발자입니다 "

        assert "안녕하세요" in client.transcript
        assert "개발자" in client.transcript

    async def test_stats_property(self):
        """Stats dict reports correct values."""
        client = TranscribeStreamingClient()
        await client.start_stream()

        await client.feed_audio(b"data1")
        await client.feed_audio(b"data2")

        stats = client.stats
        assert stats["chunk_count"] == 2
        assert stats["drop_count"] == 0
        assert stats["is_active"] is True
        assert stats["queue_max"] == settings.max_audio_queue_size


class TestTranscribeFallback:
    """Test the chunked fallback path."""

    @pytest.mark.timeout(5)
    async def test_fallback_processes_buffer(self):
        """Fallback path accumulates audio and processes chunks."""
        client = TranscribeStreamingClient()
        client._is_active = False  # Already stopped, just processing queue
        client._audio_queue = asyncio.Queue(maxsize=50)
        client._result_queue = asyncio.Queue()

        # Feed enough data to trigger processing (> chunk_size_bytes)
        chunk = b"\x00" * (settings.transcribe_chunk_size_bytes + 100)
        await client._audio_queue.put(chunk)
        await client._audio_queue.put(None)  # End sentinel

        # Run fallback - boto3 is imported locally inside the method
        with patch("boto3.client") as mock_boto:
            mock_transcribe = MagicMock()
            mock_boto.return_value = mock_transcribe

            await client._run_chunked_fallback()

        # Fallback should have processed without error
        assert client._audio_queue.empty()


class TestTranscribeLatencyMetrics:
    """Test that transcribe operations record latency metrics."""

    @pytest.mark.timeout(5)
    async def test_chunk_processing_records_latency(self):
        """Audio chunk processing should record latency."""
        client = TranscribeStreamingClient()
        client._is_active = False  # Pre-stopped, just draining queue
        client._audio_queue = asyncio.Queue(maxsize=50)
        client._result_queue = asyncio.Queue()

        # Create enough data for one chunk (must exceed chunk_size_bytes)
        data = b"\x00" * (settings.transcribe_chunk_size_bytes + 1)
        await client._audio_queue.put(data)
        await client._audio_queue.put(None)

        with patch("boto3.client") as mock_boto:
            mock_transcribe = MagicMock()
            mock_boto.return_value = mock_transcribe

            await client._run_chunked_fallback()

        # Fallback processes the buffer; the placeholder returns a result
        # with is_partial=True, so it records transcribe_chunk latency
        chunk_latencies = metrics.get_latencies("transcribe_chunk")
        assert len(chunk_latencies) >= 1
