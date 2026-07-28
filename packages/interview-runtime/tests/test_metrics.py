"""Tests for metrics collection and latency analysis."""

import time

import pytest

from src.metrics import LatencyTimer, MetricsCollector


@pytest.fixture
def collector():
    """Fresh metrics collector for each test."""
    return MetricsCollector()


class TestMetricsCollector:
    """Test metrics collection and percentile calculation."""

    def test_record_single_latency(self, collector):
        collector.record_latency("test_op", 100.0)
        assert collector.get_latencies("test_op") == [100.0]

    def test_record_multiple_latencies(self, collector):
        for i in range(5):
            collector.record_latency("op", float(i * 10))

        latencies = collector.get_latencies("op")
        assert len(latencies) == 5
        assert latencies == [0.0, 10.0, 20.0, 30.0, 40.0]

    def test_get_latencies_filters_by_operation(self, collector):
        collector.record_latency("op_a", 10.0)
        collector.record_latency("op_b", 20.0)
        collector.record_latency("op_a", 30.0)

        assert collector.get_latencies("op_a") == [10.0, 30.0]
        assert collector.get_latencies("op_b") == [20.0]

    def test_get_latencies_empty_operation(self, collector):
        assert collector.get_latencies("nonexistent") == []

    def test_percentile_p50(self, collector):
        for v in [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]:
            collector.record_latency("op", float(v))

        p50 = collector.get_percentile("op", 50)
        # Nearest-rank: index = int(10 * 50/100) = 5 -> sorted[5] = 60
        assert p50 == 60.0

    def test_percentile_p95(self, collector):
        for v in range(1, 101):
            collector.record_latency("op", float(v))

        p95 = collector.get_percentile("op", 95)
        # Nearest-rank: index = int(100 * 95/100) = 95 -> sorted[95] = 96
        assert p95 == 96.0

    def test_percentile_p99(self, collector):
        for v in range(1, 101):
            collector.record_latency("op", float(v))

        p99 = collector.get_percentile("op", 99)
        # Nearest-rank: index = int(100 * 99/100) = 99 -> sorted[99] = 100
        assert p99 == 100.0

    def test_percentile_empty_returns_none(self, collector):
        assert collector.get_percentile("empty", 50) is None

    def test_percentile_single_value(self, collector):
        collector.record_latency("op", 42.0)
        assert collector.get_percentile("op", 50) == 42.0
        assert collector.get_percentile("op", 99) == 42.0

    def test_get_summary(self, collector):
        for v in [100, 200, 300, 400, 500]:
            collector.record_latency("op", float(v))

        summary = collector.get_summary("op")
        assert summary["count"] == 5
        assert summary["min_ms"] == 100.0
        assert summary["max_ms"] == 500.0
        assert summary["mean_ms"] == 300.0
        assert summary["p50_ms"] is not None
        assert summary["p95_ms"] is not None
        assert summary["p99_ms"] is not None

    def test_get_summary_empty(self, collector):
        summary = collector.get_summary("nonexistent")
        assert summary == {"count": 0}

    def test_get_all_summaries(self, collector):
        collector.record_latency("bedrock", 100.0)
        collector.record_latency("polly", 50.0)
        collector.record_latency("bedrock", 200.0)

        summaries = collector.get_all_summaries()
        assert "bedrock" in summaries
        assert "polly" in summaries
        assert summaries["bedrock"]["count"] == 2
        assert summaries["polly"]["count"] == 1
        assert "_backpressure_drops" in summaries

    def test_backpressure_counter(self, collector):
        assert collector.backpressure_drops == 0
        collector.record_backpressure_drop()
        collector.record_backpressure_drop()
        assert collector.backpressure_drops == 2

    def test_reset(self, collector):
        collector.record_latency("op", 100.0)
        collector.record_backpressure_drop()

        collector.reset()
        assert collector.get_latencies("op") == []
        assert collector.backpressure_drops == 0

    def test_max_records_limit(self):
        """Collector respects max_records to prevent memory growth."""
        collector = MetricsCollector(max_records=5)
        for i in range(10):
            collector.record_latency("op", float(i))

        assert len(collector.get_latencies("op")) == 5

    def test_metadata_stored_with_record(self, collector):
        collector.record_latency("op", 100.0, text_length=50, chunk_index=3)
        # Metadata is stored but not exposed via get_latencies
        # It's available on the raw records
        assert len(collector._records) == 1
        assert collector._records[0].metadata == {"text_length": 50, "chunk_index": 3}


class TestLatencyTimer:
    """Test the context manager latency timer."""

    def test_timer_records_duration(self, collector):
        with LatencyTimer(collector, "timed_op") as timer:
            time.sleep(0.01)  # 10ms minimum

        assert timer.duration_ms >= 10.0
        latencies = collector.get_latencies("timed_op")
        assert len(latencies) == 1
        assert latencies[0] >= 10.0

    def test_timer_with_metadata(self, collector):
        with LatencyTimer(collector, "op", key="value"):
            pass

        assert collector._records[0].metadata == {"key": "value"}

    def test_timer_records_on_exception(self, collector):
        """Timer should still record even if body raises."""
        try:
            with LatencyTimer(collector, "op"):
                raise ValueError("test error")
        except ValueError:
            pass

        assert len(collector.get_latencies("op")) == 1

    def test_nested_timers(self, collector):
        """Multiple timers can be nested."""
        with LatencyTimer(collector, "outer"):
            with LatencyTimer(collector, "inner"):
                time.sleep(0.005)

        outer = collector.get_latencies("outer")
        inner = collector.get_latencies("inner")
        assert len(outer) == 1
        assert len(inner) == 1
        assert outer[0] >= inner[0]


class TestLatencyValidation:
    """Tests that validate POC latency targets are measurable."""

    def test_bedrock_latency_target_measurable(self, collector):
        """Verify we can measure against the 5000ms Bedrock p95 target."""
        # Simulate realistic latency distribution
        latencies = [800, 1200, 1500, 900, 2000, 1100, 3000, 1800, 950, 1300]
        for lat in latencies:
            collector.record_latency("bedrock_invoke", float(lat))

        p95 = collector.get_percentile("bedrock_invoke", 95)
        # This test verifies the measurement infrastructure works
        assert p95 is not None
        assert p95 <= 5000  # Target: p95 < 5000ms

    def test_polly_latency_target_measurable(self, collector):
        """Verify we can measure against the 2000ms Polly p95 target."""
        latencies = [200, 300, 250, 400, 180, 350, 500, 280, 320, 450]
        for lat in latencies:
            collector.record_latency("polly_synthesize", float(lat))

        p95 = collector.get_percentile("polly_synthesize", 95)
        assert p95 is not None
        assert p95 <= 2000  # Target: p95 < 2000ms

    def test_transcribe_latency_target_measurable(self, collector):
        """Verify we can measure against the 500ms Transcribe p95 target."""
        latencies = [50, 80, 60, 120, 90, 70, 150, 100, 45, 110]
        for lat in latencies:
            collector.record_latency("transcribe_chunk", float(lat))

        p95 = collector.get_percentile("transcribe_chunk", 95)
        assert p95 is not None
        assert p95 <= 500  # Target: p95 < 500ms
