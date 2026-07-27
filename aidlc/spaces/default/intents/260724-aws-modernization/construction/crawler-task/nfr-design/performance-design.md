# Performance Design: crawler-task

## Upstream Coverage

| Artifact | Path | Consumed Sections |
|---|---|---|
| Performance Requirements | `construction/crawler-task/nfr-requirements/performance-requirements.md` | PERF-CT-001 to PERF-CT-035 |
| Tech Stack Decisions | `construction/crawler-task/nfr-requirements/tech-stack-decisions.md` | asyncio, psycopg3 pool, DynamoDB on-demand, SQS Standard, ECS 1vCPU/2GB |
| Functional Design | `construction/crawler-task/functional-design/business-logic-model.md` | Concurrency model, transaction boundaries, enrichment pipeline |
| Domain Entities | `construction/crawler-task/functional-design/domain-entities.md` | Table indexes, DynamoDB access patterns, JSONB contracts |

---

## 1. Caching Architecture

### 1.1 Cache Tier Inventory

crawler-task is a one-shot batch process (max 900s lifetime). No external cache tier (Redis/ElastiCache) is used. All caching is in-process and bounded to the task lifetime.

| Cache | Tier | Scope | TTL | Invalidation | Requirement |
|---|---|---|---|---|---|
| DNS resolution results | In-process (httpx transport) | Per-source (pinned for SSRF safety) | Source processing duration (~60s) | Fresh resolution per new source | PERF-CT-016 |
| Secrets Manager credentials | In-process dict | Task lifetime | 900s max (task exits) | New task invocation | PERF-CT-017 |
| Source registry (crawl_source rows) | In-process list | Task lifetime | 900s max (one-shot) | Not needed; sources static for run | PERF-CT-018 |
| PostgreSQL prepared statements | Connection-level (psycopg3) | Connection lifetime | Connection recycle | Pool connection eviction | PERF-CT-020 |
| DynamoDB dedup lookups | NOT CACHED (intentional) | N/A | N/A | N/A | PERF-CT-019 |

### 1.2 DNS Cache with SSRF-Safe Pinning

```python
# infrastructure/dns_pinning.py
import asyncio
import socket
from typing import Dict, Tuple

class PinnedDNSResolver:
    """Resolves DNS once per source, pins IP for all requests within that source."""

    def __init__(self):
        self._pinned: Dict[str, Tuple[str, ...]] = {}

    async def resolve_and_pin(self, hostname: str) -> Tuple[str, ...]:
        """Resolve hostname; validate IPs; pin for reuse within source."""
        loop = asyncio.get_running_loop()
        infos = await loop.getaddrinfo(hostname, 443, type=socket.SOCK_STREAM)
        ips = tuple(set(info[4][0] for info in infos))
        # Validate all IPs against SSRF denylist before pinning
        for ip in ips:
            validate_resolved_ip(ip)  # raises SSRFBlockedError
        self._pinned[hostname] = ips
        return ips

    def clear(self) -> None:
        """Clear pinned entries between sources."""
        self._pinned.clear()
```

### 1.3 Secret Caching Strategy

```python
# Single retrieval at startup; held in memory for task lifetime
# Task lifetime: max 900s (one-shot)
# No refresh needed: if secret rotates mid-task, current credentials remain valid
# (Secrets Manager rotation creates new version but old version stays valid during rotation window)

class CachedSecretProvider:
    _instance: dict | None = None

    async def get_once(self) -> dict:
        if self._instance is None:
            self._instance = await self._fetch_from_sm()
        return self._instance
```

---

## 2. Latency Budget Allocation

### 2.1 Per-Source Processing Budget (Target: 12s P50 per source)

```
Source Processing Pipeline (P50 targets):
┌──────────────────────────────────────────────────────────────────┐
│                                                                  │
│  DNS + TLS + Fetch          Parse          Dedup + Enqueue       │
│  ├── 2,000ms (P50) ──┤ ├── 50ms ──┤ ├── 50ms/item × N ──┤     │
│                                                                  │
│  For 10-item source:                                             │
│  2,000ms + 50ms + (50ms × 10) = 2,550ms per source (P50)       │
│                                                                  │
│  For 20-item source:                                             │
│  2,000ms + 50ms + (50ms × 20) = 3,050ms per source (P50)       │
│                                                                  │
└──────────────────────────────────────────────────────────────────┘
```

### 2.2 Latency Measurement Strategy

| Operation | Span Name | P50 | P95 | P99 | Measurement |
|---|---|---|---|---|---|
| HTTP fetch (full round-trip) | `source.fetch` | 2,000ms | 5,000ms | 10,000ms | OpenTelemetry span duration |
| Feed parsing + canonicalization | `source.parse` | 50ms | 200ms | 500ms | OpenTelemetry span duration |
| DynamoDB dedup GetItem (single) | `item.dedup` | 5ms | 10ms | 25ms | aiobotocore latency metric |
| SQS SendMessage (single) | `item.enqueue` | 10ms | 30ms | 100ms | aiobotocore latency metric |
| DynamoDB dedup PutItem (single) | `item.dedup_write` | 5ms | 15ms | 50ms | aiobotocore latency metric |
| PostgreSQL INSERT (single row) | `item.persist` | 3ms | 10ms | 30ms | psycopg3 query timing |
| Bedrock enrichment (single) | `item.enrich` | 1,500ms | 3,000ms | 8,000ms | bedrock invoke timing |
| Full run (50 sources, 500 items) | `run.total` | 300,000ms | 600,000ms | 900,000ms | Task start to finalization |
| Task startup | `run.startup` | 15,000ms | 30,000ms | 60,000ms | Entry to first source |

### 2.3 CloudWatch Metric Publication

```python
# observability/metrics.py
from opentelemetry import metrics

meter = metrics.get_meter("crawler-task")

fetch_duration = meter.create_histogram(
    "crawler.fetch.duration_ms",
    description="HTTP fetch round-trip latency",
    unit="ms",
)
parse_duration = meter.create_histogram(
    "crawler.parse.duration_ms",
    description="Feed parsing latency",
    unit="ms",
)
dedup_duration = meter.create_histogram(
    "crawler.dedup.duration_ms",
    description="DynamoDB dedup check latency",
    unit="ms",
)
run_duration = meter.create_histogram(
    "crawler.run.duration_ms",
    description="Total run duration",
    unit="ms",
)
```

---

## 3. Connection Pooling Configuration

### 3.1 PostgreSQL Connection Pool

| Parameter | Value | Rationale |
|---|---|---|
| `min_size` | 2 | Maintain baseline connections for sequential source processing |
| `max_size` | 10 | Headroom for concurrent batch INSERTs without exhausting RDS limits |
| `max_idle` | 300s | Task max 900s; connections stay alive for task duration |
| `max_lifetime` | 900s | Match task lifetime; no connection recycling within a run |
| `connection_timeout` | 10s | Fail fast on DB unavailability; trigger per-source retry |
| `statement_timeout` | 30s | Prevent unbounded queries; matches longest expected batch INSERT |

```python
# infrastructure/database.py
from psycopg_pool import AsyncConnectionPool

async def create_pool(dsn: str) -> AsyncConnectionPool:
    pool = AsyncConnectionPool(
        conninfo=dsn,
        min_size=2,
        max_size=10,
        max_idle=300.0,
        max_lifetime=900.0,
        timeout=10.0,  # connection acquisition timeout
        open=False,
    )
    await pool.open()
    # Set statement_timeout per connection
    await pool.execute("SET statement_timeout = '30s'")
    return pool
```

### 3.2 HTTP Connection Pool (outbound crawling)

| Parameter | Value | Rationale |
|---|---|---|
| `max_connections` | 5 | PERF-CT-024: prevent overwhelming sources; bound NAT GW flows |
| `max_keepalive_connections` | 2 | Reuse for same-host redirects within a source |
| `keepalive_expiry` | 30s | Short-lived; new connections per source acceptable |
| `connect_timeout` | 10s | Fail fast on unreachable sources |
| `read_timeout` | 30s | Match fetch timeout per PERF-CT-001 |

```python
# infrastructure/http_client.py
import httpx

def create_crawl_client() -> httpx.AsyncClient:
    limits = httpx.Limits(
        max_connections=5,
        max_keepalive_connections=2,
        keepalive_expiry=30.0,
    )
    timeout = httpx.Timeout(
        connect=10.0,
        read=30.0,
        write=5.0,
        pool=10.0,
    )
    return httpx.AsyncClient(
        limits=limits,
        timeout=timeout,
        follow_redirects=False,  # manual redirect handling for SSRF re-check
        verify=True,
        http2=False,  # HTTP/1.1 for broad compatibility with crawl sources
    )
```

### 3.3 AWS SDK Connection Management

boto3/aiobotocore manages connections internally. Configuration:

| Service | Max Connections | Connect Timeout | Read Timeout | Retry Mode |
|---|---|---|---|---|
| DynamoDB | 10 (default) | 5s | 10s | adaptive |
| SQS | 10 (default) | 5s | 10s | adaptive |
| Secrets Manager | 2 | 5s | 10s | standard (3 attempts) |
| Bedrock | 3 | 5s | 15s | standard (2 attempts) |

---

## 4. Async Processing Design

### 4.1 Concurrency Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│ asyncio Event Loop (single, uvloop-accelerated)                  │
│                                                                 │
│  ┌─────────────────────────────────────────────────────────┐    │
│  │ Source Processing (sequential by default)                │    │
│  │ MAX_CONCURRENT_SOURCES=1 (configurable up to 3)         │    │
│  │                                                         │    │
│  │  ┌──────────────────────────────────────────────────┐   │    │
│  │  │ Per-Source Item Pipeline                          │   │    │
│  │  │                                                  │   │    │
│  │  │  Parser ──> Queue(20) ──> Workers(10) ──> Output │   │    │
│  │  │              ▲              │                     │   │    │
│  │  │              │              ├─ dedup (semaphore=10)   │    │
│  │  │              │              ├─ persist (pool conn)    │    │
│  │  │              │              ├─ enqueue (SQS)      │   │    │
│  │  │              │              └─ enrich (fire-forget)   │    │
│  │  │              │                                   │   │    │
│  │  │         backpressure                             │   │    │
│  │  └──────────────────────────────────────────────────┘   │    │
│  └─────────────────────────────────────────────────────────┘    │
│                                                                 │
│  ┌──────────────────────────────┐                               │
│  │ Background: Enrichment Tasks │ (fire-and-forget post-enqueue)│
│  │ max_concurrent=3 (Bedrock)   │                               │
│  └──────────────────────────────┘                               │
└─────────────────────────────────────────────────────────────────┘
```

### 4.2 Producer-Consumer Pipeline Implementation

```python
# core/pipeline.py
import asyncio
from collections.abc import AsyncIterator

async def process_source_items(
    items: AsyncIterator[RawItem],
    source: CrawlSource,
    run_id: uuid.UUID,
    budget: EnrichmentBudget,
) -> SourceItemResults:
    """Process items with bounded concurrency and backpressure."""
    queue: asyncio.Queue[RawItem | None] = asyncio.Queue(maxsize=20)
    results = SourceItemResults()
    dedup_semaphore = asyncio.Semaphore(10)

    async def producer():
        async for item in items:
            await queue.put(item)  # blocks if queue full (backpressure)
        # Signal workers to stop
        for _ in range(10):
            await queue.put(None)

    async def worker():
        while True:
            item = await queue.get()
            if item is None:
                break
            async with dedup_semaphore:
                await process_single_item(item, source, run_id, budget, results)

    async with asyncio.TaskGroup() as tg:
        tg.create_task(producer())
        for _ in range(10):
            tg.create_task(worker())

    return results
```

### 4.3 Backpressure Mechanisms

| Level | Mechanism | Trigger | Effect |
|---|---|---|---|
| Item queue | `asyncio.Queue(maxsize=20)` | Queue full (20 pending items) | Parser blocks until worker consumes |
| DynamoDB concurrency | `asyncio.Semaphore(10)` | 10 concurrent dedup checks | 11th check waits for a slot |
| HTTP connections | httpx pool limit (5) | 5 active connections | 6th request queues in pool |
| PostgreSQL | Connection pool (max=10) | All connections busy | Next query waits up to 10s timeout |
| Bedrock | Semaphore (max=3) | 3 concurrent InvokeModel | 4th enrichment waits |
| Source-level | Deadline check before each source | `now() >= deadline` | Loop breaks; run finalizes as PARTIAL |

### 4.4 Batch Write Optimization

```python
# repository/content_repo.py
from psycopg import AsyncConnection, sql

async def batch_insert_items(
    conn: AsyncConnection,
    items: list[ContentItemRow],
    batch_size: int = 50,
) -> int:
    """Insert content items in batches of 50 using executemany + pipeline mode."""
    inserted = 0
    async with conn.pipeline():
        for batch_start in range(0, len(items), batch_size):
            batch = items[batch_start:batch_start + batch_size]
            await conn.executemany(
                """
                INSERT INTO crawler.content_item (
                    item_id, source_id, run_id, external_id, content_hash,
                    title, url, published_at, raw_payload, payload_truncated,
                    enrichment_status, deduplication_method
                ) VALUES (
                    %(item_id)s, %(source_id)s, %(run_id)s, %(external_id)s,
                    %(content_hash)s, %(title)s, %(url)s, %(published_at)s,
                    %(raw_payload)s, %(payload_truncated)s,
                    %(enrichment_status)s, %(deduplication_method)s
                )
                """,
                [item.to_params() for item in batch],
            )
            inserted += len(batch)
    return inserted
```

---

## 5. Query Optimization Strategy

### 5.1 Index Usage by Access Pattern

| Query | Table | Index Used | Expected Performance |
|---|---|---|---|
| Load enabled sources ordered by health | `crawl_source` | `ix_crawl_source_enabled_failures` | Index scan; <5ms for 100 rows |
| Check single-running constraint | `crawl_run` | `uq_crawl_run_single_running` (partial) | Index-only scan; <1ms |
| Recent runs dashboard | `crawl_run` | `ix_crawl_run_scheduled_at` | Index scan DESC; <10ms for 30 days |
| Source history | `source_run_result` | `ix_source_run_result_source_id` | Composite index; <5ms per source |
| Enrichment backfill candidates | `content_item` | `ix_content_item_enrichment` (partial) | Partial index on pending only; <10ms |
| Archive candidates (>90 days) | `content_item` | `ix_content_item_created_at` | Range scan; <50ms for 1000 rows |

### 5.2 DynamoDB Access Patterns

| Pattern | Operation | Key | Expected Latency | RCU |
|---|---|---|---|---|
| Primary dedup check | GetItem | `pk=SRC#{source_id}`, `sk=EXT#{ext_id}` | <5ms P50 | 0.5 RCU (eventual) |
| Cross-source dedup | GetItem | `pk=HASH#{hash}`, `sk=META` | <5ms P50 | 0.5 RCU (eventual) |
| Write dedup record | PutItem | `pk=SRC#{source_id}`, `sk=EXT#{ext_id}` | <5ms P50 | 1 WCU |
| Lease acquire | PutItem (conditional) | `pk=LEASE#active`, `sk=CURRENT` | <10ms P50 | 1 WCU |
| Lease release | DeleteItem (conditional) | `pk=LEASE#active`, `sk=CURRENT` | <5ms P50 | 1 WCU |

### 5.3 Parallel DynamoDB Dedup Checks

```python
# services/dedup_service.py
import asyncio

async def batch_dedup_check(
    items: list[RawItem],
    source_id: str,
    dynamo_client,
    semaphore: asyncio.Semaphore,
) -> dict[str, bool]:
    """Check dedup status for multiple items concurrently (bounded by semaphore)."""
    results = {}

    async def check_one(item: RawItem) -> tuple[str, bool]:
        async with semaphore:
            # Primary check
            resp = await dynamo_client.get_item(
                TableName="CrawlerDeduplication",
                Key={"pk": {"S": f"SRC#{source_id}"}, "sk": {"S": f"EXT#{item.external_id}"}},
                ConsistentRead=False,
            )
            if "Item" in resp:
                return (item.external_id, True)  # duplicate

            # Secondary check
            content_hash = compute_content_hash(item)
            resp = await dynamo_client.get_item(
                TableName="CrawlerDeduplication",
                Key={"pk": {"S": f"HASH#{content_hash}"}, "sk": {"S": "META"}},
                ConsistentRead=False,
            )
            return (item.external_id, "Item" in resp)

    tasks = [check_one(item) for item in items]
    for coro in asyncio.as_completed(tasks):
        ext_id, is_dup = await coro
        results[ext_id] = is_dup

    return results
```

---

## 6. Resource Utilization Targets

| Resource | Limit | Normal Target | Alert Threshold | Measurement |
|---|---|---|---|---|
| CPU (1 vCPU) | 100% | <60% sustained | >80% for 2 min | ECS Container Insights |
| Memory (2 GB) | 2048 MiB | <1.2 GB | >1.5 GB (75%) | ECS Container Insights |
| DB connections | 10 pool max | 3-4 active | >8 active | psycopg3 pool stats |
| Outbound HTTP | 5 concurrent | 1-2 active | N/A (self-limiting) | httpx pool stats |
| Ephemeral disk | 20 GB | <5 GB | >10 GB (50%) | df via metrics |
| DynamoDB RCU/run | ~2000 burst | ~1000 typical | Throttling events | CloudWatch DynamoDB |
| DynamoDB WCU/run | ~1500 burst | ~1000 typical | Throttling events | CloudWatch DynamoDB |
