"""Latency and throughput metrics for interview runtime POC validation."""

import time
from collections import deque
from dataclasses import dataclass, field
from typing import Any


@dataclass
class LatencyRecord:
    """A single latency measurement."""

    operation: str
    duration_ms: float
    timestamp: float = field(default_factory=time.time)
    metadata: dict[str, Any] = field(default_factory=dict)


class MetricsCollector:
    """Collects latency and throughput metrics for POC validation.

    Tracks per-operation latencies and provides percentile analysis.
    Thread-safe via append-only deque.
    """

    def __init__(self, max_records: int = 10000) -> None:
        self._records: deque[LatencyRecord] = deque(maxlen=max_records)
        self._backpressure_drops: int = 0

    def record_latency(
        self, operation: str, duration_ms: float, **metadata: Any
    ) -> None:
        """Record a latency measurement."""
        self._records.append(
            LatencyRecord(
                operation=operation,
                duration_ms=duration_ms,
                metadata=metadata,
            )
        )

    def record_backpressure_drop(self) -> None:
        """Increment the backpressure drop counter."""
        self._backpressure_drops += 1

    @property
    def backpressure_drops(self) -> int:
        return self._backpressure_drops

    def get_latencies(self, operation: str) -> list[float]:
        """Get all latency values for an operation."""
        return [r.duration_ms for r in self._records if r.operation == operation]

    def get_percentile(self, operation: str, percentile: float) -> float | None:
        """Calculate percentile latency for an operation.

        Args:
            operation: Operation name to filter by.
            percentile: Percentile value (0-100).

        Returns:
            Percentile value in ms, or None if no data.
        """
        values = sorted(self.get_latencies(operation))
        if not values:
            return None
        idx = int(len(values) * percentile / 100)
        idx = min(idx, len(values) - 1)
        return values[idx]

    def get_summary(self, operation: str) -> dict[str, Any]:
        """Get summary statistics for an operation."""
        values = self.get_latencies(operation)
        if not values:
            return {"count": 0}

        sorted_values = sorted(values)
        return {
            "count": len(values),
            "min_ms": sorted_values[0],
            "max_ms": sorted_values[-1],
            "mean_ms": sum(values) / len(values),
            "p50_ms": self.get_percentile(operation, 50),
            "p95_ms": self.get_percentile(operation, 95),
            "p99_ms": self.get_percentile(operation, 99),
        }

    def get_all_summaries(self) -> dict[str, dict[str, Any]]:
        """Get summaries for all recorded operations."""
        operations = set(r.operation for r in self._records)
        result = {}
        for op in sorted(operations):
            result[op] = self.get_summary(op)
        result["_backpressure_drops"] = {"count": self._backpressure_drops}
        return result

    def reset(self) -> None:
        """Clear all collected metrics."""
        self._records.clear()
        self._backpressure_drops = 0


class LatencyTimer:
    """Context manager for measuring operation latency."""

    def __init__(self, collector: MetricsCollector, operation: str, **metadata: Any):
        self._collector = collector
        self._operation = operation
        self._metadata = metadata
        self._start: float = 0.0
        self.duration_ms: float = 0.0

    def __enter__(self) -> "LatencyTimer":
        self._start = time.perf_counter()
        return self

    def __exit__(self, *_: Any) -> None:
        elapsed = time.perf_counter() - self._start
        self.duration_ms = elapsed * 1000
        self._collector.record_latency(
            self._operation, self.duration_ms, **self._metadata
        )


# Global metrics instance for the POC
metrics = MetricsCollector()
