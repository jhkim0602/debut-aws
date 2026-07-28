"""Tests for observability modules (structured logging and metrics)."""

from __future__ import annotations

from unittest.mock import AsyncMock

import pytest
import structlog

from src.observability.structured_logger import configure_logging, _sanitize_sensitive_data
from src.observability.metrics_publisher import MetricsPublisher


class TestStructuredLogger:
    """Tests for structured logging configuration."""

    def test_configure_logging_no_run_id(self):
        """configure_logging works without run_id."""
        configure_logging()
        # Should be able to get a logger after configuration
        logger = structlog.get_logger()
        assert logger is not None

    def test_configure_logging_with_run_id(self):
        """configure_logging binds run_id as trace_id."""
        configure_logging(run_id="test-run-123")
        # Reset to prevent cross-test contamination
        structlog.contextvars.unbind_contextvars("trace_id")

    def test_sanitize_removes_password(self):
        """Sensitive keys are redacted."""
        event_dict = {"event": "test", "password": "secret123", "user": "admin"}
        result = _sanitize_sensitive_data(None, "", event_dict)
        assert result["password"] == "[REDACTED]"
        assert result["user"] == "admin"

    def test_sanitize_removes_token(self):
        """Token fields are redacted."""
        event_dict = {"event": "test", "auth_token": "abc"}
        result = _sanitize_sensitive_data(None, "", event_dict)
        assert result["auth_token"] == "[REDACTED]"

    def test_sanitize_removes_api_key(self):
        """API key fields are redacted."""
        event_dict = {"event": "test", "x_api_key": "key123"}
        result = _sanitize_sensitive_data(None, "", event_dict)
        assert result["x_api_key"] == "[REDACTED]"

    def test_sanitize_leaves_normal_fields(self):
        """Non-sensitive fields are untouched."""
        event_dict = {"event": "test", "source_id": "src-1", "count": 5}
        result = _sanitize_sensitive_data(None, "", event_dict)
        assert result == {"event": "test", "source_id": "src-1", "count": 5}


class TestMetricsPublisher:
    """Tests for CloudWatch metrics publisher."""

    @pytest.mark.asyncio
    async def test_put_metric_buffers(self):
        """put_metric adds to buffer."""
        mock_client = AsyncMock()
        publisher = MetricsPublisher(mock_client, namespace="Test")
        await publisher.put_metric("ItemsProcessed", 5, unit="Count")
        assert len(publisher._buffer) == 1
        assert publisher._buffer[0]["MetricName"] == "ItemsProcessed"
        assert publisher._buffer[0]["Value"] == 5

    @pytest.mark.asyncio
    async def test_flush_sends_to_cloudwatch(self):
        """Flush pushes buffered metrics to CloudWatch."""
        mock_client = AsyncMock()
        mock_client.put_metric_data = AsyncMock()
        publisher = MetricsPublisher(mock_client, namespace="Test")
        await publisher.put_metric("ItemsProcessed", 10, unit="Count")
        await publisher.put_metric("FetchLatency", 250, unit="Milliseconds")
        await publisher.flush()
        mock_client.put_metric_data.assert_called_once()
        assert len(publisher._buffer) == 0

    @pytest.mark.asyncio
    async def test_flush_empty_buffer_noop(self):
        """Flush with no metrics clears buffer without API call."""
        mock_client = AsyncMock()
        mock_client.put_metric_data = AsyncMock()
        publisher = MetricsPublisher(mock_client, namespace="Test")
        await publisher.flush()
        mock_client.put_metric_data.assert_not_called()

    @pytest.mark.asyncio
    async def test_flush_no_client_noop(self):
        """Flush without a client clears buffer silently."""
        publisher = MetricsPublisher(None, namespace="Test")
        publisher._buffer.append({"MetricName": "Test", "Value": 1, "Unit": "Count"})
        await publisher.flush()
        assert len(publisher._buffer) == 0

    @pytest.mark.asyncio
    async def test_put_metric_with_dimensions(self):
        """Metrics can include dimensions."""
        mock_client = AsyncMock()
        publisher = MetricsPublisher(mock_client, namespace="Test")
        await publisher.put_metric(
            "SourceErrors", 1, unit="Count", dimensions={"SourceId": "src-123"}
        )
        assert publisher._buffer[0]["Dimensions"] == [
            {"Name": "SourceId", "Value": "src-123"}
        ]

    @pytest.mark.asyncio
    async def test_flush_error_non_fatal(self):
        """CloudWatch API errors don't crash the publisher."""
        mock_client = AsyncMock()
        mock_client.put_metric_data = AsyncMock(side_effect=RuntimeError("API Error"))
        publisher = MetricsPublisher(mock_client, namespace="Test")
        await publisher.put_metric("Test", 1, unit="Count")
        # Should not raise
        await publisher.flush()
        # Buffer cleared even on error
        assert len(publisher._buffer) == 0

    @pytest.mark.asyncio
    async def test_auto_flush_at_20(self):
        """Buffer auto-flushes at 20 metrics."""
        mock_client = AsyncMock()
        mock_client.put_metric_data = AsyncMock()
        publisher = MetricsPublisher(mock_client, namespace="Test")
        for i in range(20):
            await publisher.put_metric(f"Metric{i}", i, unit="Count")
        # Should have flushed automatically
        mock_client.put_metric_data.assert_called_once()
        assert len(publisher._buffer) == 0

    @pytest.mark.asyncio
    async def test_record_run_metrics(self):
        """record_run_metrics publishes aggregate metrics."""
        mock_client = AsyncMock()
        mock_client.put_metric_data = AsyncMock()
        publisher = MetricsPublisher(mock_client, namespace="Test")
        await publisher.record_run_metrics(
            duration_ms=5000,
            items_discovered=50,
            items_enqueued=40,
            items_duplicate=10,
            source_failures=1,
        )
        mock_client.put_metric_data.assert_called()
