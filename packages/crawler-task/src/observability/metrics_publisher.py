"""CloudWatch metrics publisher for crawler task."""

from __future__ import annotations

from typing import Any

import structlog

logger = structlog.get_logger()

NAMESPACE = "AWSDebut/CrawlerTask"


class MetricsPublisher:
    """Publishes custom CloudWatch metrics."""

    def __init__(self, client: Any | None = None, namespace: str = NAMESPACE) -> None:
        self._client = client
        self._namespace = namespace
        self._buffer: list[dict[str, Any]] = []

    async def put_metric(
        self,
        name: str,
        value: float,
        unit: str = "Count",
        dimensions: dict[str, str] | None = None,
    ) -> None:
        """Buffer a metric data point."""
        metric: dict[str, Any] = {
            "MetricName": name,
            "Value": value,
            "Unit": unit,
        }
        if dimensions:
            metric["Dimensions"] = [
                {"Name": k, "Value": v} for k, v in dimensions.items()
            ]
        self._buffer.append(metric)

        # Flush if buffer is large
        if len(self._buffer) >= 20:
            await self.flush()

    async def flush(self) -> None:
        """Flush buffered metrics to CloudWatch."""
        if not self._buffer or not self._client:
            self._buffer.clear()
            return

        try:
            await self._client.put_metric_data(
                Namespace=self._namespace,
                MetricData=self._buffer,
            )
        except Exception as e:
            logger.warning("metrics_flush_failed", error=str(e), count=len(self._buffer))
        finally:
            self._buffer.clear()

    async def record_run_metrics(
        self,
        duration_ms: int,
        items_discovered: int,
        items_enqueued: int,
        items_duplicate: int,
        source_failures: int,
    ) -> None:
        """Record end-of-run aggregate metrics."""
        await self.put_metric("CrawlerRunDuration", duration_ms, "Milliseconds")
        await self.put_metric("CrawlerItemsDiscovered", items_discovered, "Count")
        await self.put_metric("CrawlerItemsEnqueued", items_enqueued, "Count")
        await self.put_metric("CrawlerItemsDeduplicated", items_duplicate, "Count")
        await self.put_metric("CrawlerSourceFailures", source_failures, "Count")
        await self.flush()
