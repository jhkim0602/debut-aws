# Reliability Design: crawler-task

## Upstream Coverage

| Artifact | Path | Consumed Sections |
|---|---|---|
| Reliability Requirements | `construction/crawler-task/nfr-requirements/reliability-requirements.md` | REL-CT-001 to REL-CT-042 |
| Tech Stack Decisions | `construction/crawler-task/nfr-requirements/tech-stack-decisions.md` | tenacity, aiobotocore adaptive retry, ECS Fargate, DynamoDB PITR |
| Functional Design | `construction/crawler-task/functional-design/business-logic-model.md` | Lease CAS, error classification, transaction boundaries |
| Domain Entities | `construction/crawler-task/functional-design/domain-entities.md` | Lifecycle state machines, invariants INV-01 to INV-12 |
| Security Requirements | `construction/crawler-task/nfr-requirements/security-requirements.md` | SEC-DAT-001 to SEC-DAT-005 (data protection at rest for backup) |

---

## 1. Circuit Breaker Configuration

### 1.1 Per-Source Circuit Breaker

This is a persistence-based circuit breaker (state stored in `crawl_source.consecutive_failures`), not an in-memory pattern. State survives across task invocations.

| Parameter | Value | Rationale | REL Req |
|---|---|---|---|
| Failure threshold | 5 consecutive FAILED runs | Allows transient issues to self-heal (e.g., 3-day DNS propagation) while preventing sustained resource waste | REL-CT-005 |
| Failure counting | Increment on status=FAILED only | PARTIAL success (some items ok) does not increment; prevents premature disable on flaky single items | REL-CT-006 |
| Reset condition | Any SUCCESS or PARTIAL result | Single successful run resets counter to 0 | REL-CT-006 |
| Open state behavior | Source `enabled=false`; skipped in source selection query | Zero resource consumption on disabled sources | REL-CT-005 |
| Recovery | Manual operator re-enable only | Forces investigation before retry; prevents auto-retry loops | REL-CT-007 |
| Alert on trip | `source.auto_disabled` structured log event + CloudWatch alarm + SNS | Operator awareness within 5 minutes | REL-CT-008 |

```python
# services/source_health.py

async def update_source_health(
    conn: AsyncConnection,
    source_id: UUID,
    result_status: str,
) -> None:
    """Update source health after processing; trip circuit breaker at threshold."""
    if result_status in ("success", "partial"):
        await conn.execute(
            """UPDATE crawler.crawl_source
               SET consecutive_failures = 0, last_run_status = 'success'
               WHERE source_id = %(sid)s""",
            {"sid": source_id},
        )
    elif result_status == "failed":
        row = await conn.execute(
            """UPDATE crawler.crawl_source
               SET consecutive_failures = consecutive_failures + 1,
                   last_run_status = 'failed'
               WHERE source_id = %(sid)s
               RETURNING consecutive_failures""",
            {"sid": source_id},
        ).fetchone()

        if row and row[0] >= 5:
            await conn.execute(
                """UPDATE crawler.crawl_source
                   SET enabled = false,
                       disabled_reason = 'auto_disabled: 5 consecutive failures'
                   WHERE source_id = %(sid)s""",
                {"sid": source_id},
            )
            logger.warning(
                "source.auto_disabled",
                source_id=str(source_id),
                consecutive_failures=row[0],
            )
```

### 1.2 Bedrock Enrichment Circuit Breaker

Run-level budget-based breaker (resets each new task invocation).

| Parameter | Value | Rationale | REL Req |
|---|---|---|---|
| Sliding window | 10 calls | Large enough to detect sustained throttling; small enough to react quickly | REL-CT-009 |
| Failure threshold | 50% (5 of 10 throttled/failed) | Aggressive cutoff; enrichment is non-critical | REL-CT-009 |
| Open state behavior | Skip remaining enrichments (mark `enrichment_status='skipped'`) | Core crawl pipeline continues unimpeded | REL-CT-009 |
| Per-call timeout | 15,000ms (asyncio.wait_for) | Prevent slow Bedrock responses from blocking run | REL-CT-010 |
| Half-open / Reset | Fresh state each new task invocation (new run_id) | No persistent breaker state for enrichment | REL-CT-011 |

```python
# services/enrichment_budget.py

class EnrichmentBudget:
    """Run-level budget and circuit breaker for Bedrock enrichment."""

    def __init__(self, max_calls: int = 500, max_tokens: int = 500_000):
        self.max_calls = max_calls
        self.max_tokens = max_tokens
        self.calls_used = 0
        self.tokens_used = 0
        self._recent_results: deque[bool] = deque(maxlen=10)  # True=success
        self._tripped = False

    def has_capacity(self) -> bool:
        if self._tripped:
            return False
        if self.calls_used >= self.max_calls:
            return False
        if self.tokens_used >= self.max_tokens:
            return False
        return True

    def record_result(self, success: bool, tokens: int = 0) -> None:
        self.calls_used += 1
        self.tokens_used += tokens
        self._recent_results.append(success)

        # Check sliding window
        if len(self._recent_results) >= 10:
            failure_rate = sum(1 for r in self._recent_results if not r) / 10
            if failure_rate >= 0.5:
                self._tripped = True
                logger.warning("enrichment.budget_exhausted",
                    calls_used=self.calls_used,
                    tokens_used=self.tokens_used,
                    reason="throttle_rate_exceeded")
```

---

## 2. Retry Policy

### 2.1 HTTP Fetch Retry (External Sources)

| Parameter | Value | Configuration Source |
|---|---|---|
| Max retries | 3 (default, configurable per source: 0-3) | `crawl_source.fetch_config.max_retries` |
| Backoff formula | `base_ms * 2^attempt * uniform(0.8, 1.2)` | PERF-CT-013 |
| Base delay | 1,000ms (default, configurable: 200-5000ms) | `crawl_source.fetch_config.backoff_base_ms` |
| Max delay cap | 30,000ms | Prevent single source consuming lease |
| Jitter | +/- 20% (multiplicative) | Prevent thundering herd |
| Retry-After header | Respected up to 60s max | REL-CT-015 |
| Retriable errors | 5xx, 429, ConnectionTimeout, ConnectionReset, DNSTimeout, TLSHandshakeTimeout | REL-CT-012 |
| Non-retriable errors | 400, 401, 403, 404, 405, 410, 451, NXDOMAIN, TLS cert validation failure | REL-CT-014 |

```python
# infrastructure/retry.py
import random

def compute_backoff(attempt: int, base_ms: int) -> float:
    """Exponential backoff with jitter and cap."""
    exponential = base_ms * (2 ** attempt)
    capped = min(exponential, 30_000)
    jitter = random.uniform(0.8, 1.2)
    return capped * jitter / 1000.0  # return seconds
```

### 2.2 AWS Service Retry

| Service | Mode | Max Attempts | Base Backoff | Non-Retriable | REL Req |
|---|---|---|---|---|---|
| DynamoDB | Adaptive (boto3) | 5 | 100ms (auto-adjusted) | ValidationException, ConditionalCheckFailedException | REL-CT-016 |
| SQS | Standard | 3 | 200ms, 400ms, 800ms | InvalidMessageContents, QueueDoesNotExist | REL-CT-017 |
| Secrets Manager | Standard | 3 | 1s, 2s, 4s | ResourceNotFoundException | REL-CT-018 |
| Bedrock | Standard | 2 | 500ms, 1000ms | ValidationException, ModelNotFound | implicit |

```python
# AWS SDK retry configuration
from botocore.config import Config

dynamodb_config = Config(
    retries={"mode": "adaptive", "max_attempts": 5}
)
sqs_config = Config(
    retries={"mode": "standard", "max_attempts": 3}
)
secrets_config = Config(
    retries={"mode": "standard", "max_attempts": 3}
)
bedrock_config = Config(
    retries={"mode": "standard", "max_attempts": 2},
    read_timeout=15,  # match per-call timeout REL-CT-010
)
```

### 2.3 PostgreSQL Retry

| Scenario | Max Retries | Backoff | On Exhaustion | REL Req |
|---|---|---|---|---|
| Connection error (reset, timeout, too many connections) | 3 | 500ms, 1000ms, 2000ms | Source marked FAILED; task continues | REL-CT-019 |
| Serialization failure (40001) | 3 | Immediate (no backoff needed) | Source marked FAILED | REL-CT-020 |
| Deadlock (40P01) | 3 | Immediate | Source marked FAILED | REL-CT-020 |

```python
# infrastructure/pg_retry.py
from psycopg import errors as pg_errors
from tenacity import (
    retry, stop_after_attempt, wait_exponential,
    retry_if_exception_type,
)

pg_connection_retry = retry(
    retry=retry_if_exception_type((
        pg_errors.ConnectionException,
        pg_errors.OperationalError,
    )),
    stop=stop_after_attempt(3),
    wait=wait_exponential(multiplier=0.5, min=0.5, max=2.0),
    reraise=True,
)

pg_serialization_retry = retry(
    retry=retry_if_exception_type((
        pg_errors.SerializationFailure,
        pg_errors.DeadlockDetected,
    )),
    stop=stop_after_attempt(3),
    wait=wait_exponential(multiplier=0, min=0, max=0),  # immediate
    reraise=True,
)
```

---

## 3. Health Check Endpoint Design

crawler-task has no HTTP listener (BR-CT-23). Health is indicated via alternative signals.

### 3.1 Health Signal Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│ Health Signal Sources (no /health endpoint)                           │
│                                                                      │
│  ┌─────────────────────┐  ┌──────────────────────┐                  │
│  │ CloudWatch Logs      │  │ ECS Task State Events │                  │
│  │ (heartbeat events)   │  │ (lifecycle tracking)  │                  │
│  └──────────┬──────────┘  └───────────┬──────────┘                  │
│             │                          │                             │
│             ▼                          ▼                             │
│  ┌──────────────────────────────────────────────────────────────┐   │
│  │ Liveness: Log emission every 60s during processing           │   │
│  │   Alarm: no logs for 120s during active run = HUNG           │   │
│  │                                                              │   │
│  │ Completion: `run.finalized` event with full result summary   │   │
│  │   Alarm: scheduled window passes without finalization = LOST │   │
│  │                                                              │   │
│  │ ECS Monitoring: task state RUNNING -> STOPPED with reason    │   │
│  │   Alarm: stopCode != EssentialContainerExited(0) = CRASH    │   │
│  │                                                              │   │
│  │ Dead-Man Switch: DynamoDB lease TTL expires if task dies     │   │
│  │   Next scheduled run reclaims stale lease automatically      │   │
│  └──────────────────────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────────┘
```

### 3.2 Heartbeat Implementation

```python
# observability/heartbeat.py
import asyncio

class TaskHeartbeat:
    """Emits periodic heartbeat logs for liveness detection."""

    def __init__(self, interval_seconds: int = 60):
        self._interval = interval_seconds
        self._task: asyncio.Task | None = None
        self._sources_processed = 0
        self._items_processed = 0

    async def start(self) -> None:
        self._task = asyncio.create_task(self._heartbeat_loop())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()

    async def _heartbeat_loop(self) -> None:
        while True:
            await asyncio.sleep(self._interval)
            logger.info("heartbeat",
                sources_processed=self._sources_processed,
                items_processed=self._items_processed,
                uptime_seconds=self._elapsed(),
            )

    def update(self, sources: int, items: int) -> None:
        self._sources_processed = sources
        self._items_processed = items
```

### 3.3 Health Metrics and Alarms

| Metric | Dimension | Alarm Condition | Severity | Action | REL Req |
|---|---|---|---|---|---|
| `crawler.run.success_rate` | aggregate | < 90% over 7 days | P2 | SNS notification | REL-CT-025 |
| `crawler.run.duration_ms` (P95) | per-run | > 720,000ms for 3 consecutive | P3 | SNS notification | REL-CT-026 |
| `crawler.source.consecutive_failures` | per-source | >= 3 (pre-disable warning) | P3 | SNS notification | REL-CT-027 |
| `crawler.items.enqueue_failure_rate` | per-run | > 5% | P2 | SNS notification | REL-CT-028 |
| `crawler.dlq.depth` | per-queue | > 0 | P3 | SNS notification | REL-CT-029 |
| Log gap during active run | per-task | No events for 120s | P1 | PagerDuty (task hung) | REL-CT-021 |
| ECS unexpected termination | per-task | stopCode != normal exit | P2 | SNS notification | REL-CT-023 |

---

## 4. Graceful Degradation Behaviors

### 4.1 Degradation Matrix

| Scenario | Detection | Degraded Behavior | Data Impact | User Impact | Recovery |
|---|---|---|---|---|---|
| Bedrock unavailable | Throttle rate > 50% in window | Skip enrichment; store items as-is | Items lack AI tags/summary | Content visible but untagged | Backfill next run (fresh budget) |
| Source endpoint down | HTTP 5xx after 3 retries | Source FAILED; others continue | No new items from that source | Content from that source ages | Auto-retry next run; auto-disable at 5 |
| DynamoDB throttled | SDK adaptive retry handles | Brief duplicate risk (fail-open) | Potential duplicates | None (consumer dedup handles) | Self-resolving (on-demand scales) |
| PostgreSQL failover | Connection error + pool retry | Current source FAILED; others continue | No items persisted for that source | None (existing content served) | Cursor not advanced; retry next run |
| SQS unavailable | SendMessage failure after 3 retries | Items not enqueued; cursor not advanced | Items re-discovered next run | Content delivery delayed 1 cycle | Self-resolving; retry next run |
| Lease deadline approaching | `now() >= deadline` check | Stop starting new sources; finalize | Unprocessed sources delayed | Content from those sources delayed | Next scheduled run picks them up |
| OOM kill | ECS exit code 137 | Task terminates ungracefully | Dirty cursor; dedup may re-process | None (dedup prevents duplicates) | Next run: dirty cursor re-fetch |

### 4.2 Fail-Open vs Fail-Closed Decision

| Component | Strategy | Rationale |
|---|---|---|
| DynamoDB dedup check | Fail-OPEN (treat as new if DynamoDB unavailable) | Consumer idempotency handles duplicates; losing items is worse than duplicating |
| SQS enqueue | Fail-CLOSED (do not advance cursor if enqueue fails) | Prevents item loss; re-discovery on next run is safe |
| Enrichment | Fail-OPEN (skip enrichment, store item anyway) | Enrichment is non-critical; items must reach catalog |
| Lease acquisition | Fail-CLOSED (exit if cannot acquire) | Prevents double-processing; safety critical |
| PostgreSQL write | Fail-CLOSED per source (fail source, continue others) | Per-source isolation; do not lose items silently |

### 4.3 SIGTERM Graceful Shutdown

```python
# core/shutdown.py
import asyncio
import signal

class GracefulShutdown:
    """Handles SIGTERM from ECS with 120s grace period."""

    def __init__(self):
        self._shutdown_requested = False
        self._shutdown_event = asyncio.Event()

    def install(self) -> None:
        loop = asyncio.get_running_loop()
        loop.add_signal_handler(signal.SIGTERM, self._handle_sigterm)

    def _handle_sigterm(self) -> None:
        logger.warning("shutdown.sigterm_received")
        self._shutdown_requested = True
        self._shutdown_event.set()

    @property
    def should_stop(self) -> bool:
        return self._shutdown_requested

    async def finalize(self, run_id: UUID, results: list, lease_token: UUID) -> None:
        """Best-effort finalization within 120s grace period."""
        logger.info("shutdown.finalizing", run_id=str(run_id))
        try:
            async with asyncio.timeout(90):  # Leave 30s buffer
                await finalize_run(run_id, "partial", results)
                await release_lease(run_id, lease_token)
        except TimeoutError:
            logger.error("shutdown.finalization_timeout", run_id=str(run_id))
```

---

## 5. Failover Strategy

### 5.1 Component Failover

| Component | Primary | Failover | RTO | Mechanism |
|---|---|---|---|---|
| ECS Fargate Task | Current task instance | New task (next schedule or retry) | 60s (EventBridge retry) | EventBridge retry policy: 2 retries, 60s apart |
| PostgreSQL (RDS) | Primary instance (AZ-a) | Multi-AZ standby (AZ-b) | 60-120s (automatic failover) | RDS Multi-AZ; connection pool reconnects |
| DynamoDB | Regional table (multi-AZ by default) | N/A (built-in replication) | 0 (transparent) | DynamoDB is multi-AZ by design |
| SQS | Regional service (multi-AZ) | N/A (built-in) | 0 (transparent) | SQS is multi-AZ by design |
| Secrets Manager | Regional service | N/A | 0 (transparent) | Managed service |
| NAT Gateway | AZ-specific | Second NAT in alternate AZ | 0 (route table) | Multi-AZ NAT deployment |

### 5.2 RDS Multi-AZ Failover Handling

```python
# infrastructure/database.py

async def get_connection_with_failover(pool: AsyncConnectionPool):
    """Handle RDS failover by detecting DNS change and reconnecting."""
    try:
        async with pool.connection() as conn:
            yield conn
    except (ConnectionResetError, OperationalError) as e:
        logger.warning("db.connection_reset", error=str(e))
        # Pool automatically discards broken connections
        # Retry will get a fresh connection (potentially to new primary)
        await asyncio.sleep(0.5)  # Brief pause for DNS propagation
        async with pool.connection() as conn:
            yield conn
```

---

## 6. Backup and Restore Strategy

### 6.1 Backup Inventory

| Store | Backup Method | RPO | RTO | Retention | Validation | REL Req |
|---|---|---|---|---|---|---|
| DynamoDB CrawlerDeduplication | Point-in-time recovery (PITR) | 1 second | < 4 hours | 35 days | Monthly automated restore test | REL-CT-037 |
| PostgreSQL crawler schema | RDS automated backup (daily snapshot + WAL) | 5 minutes | < 4 hours | 7 days | Monthly automated restore test | REL-CT-038 |
| SQS messages | N/A (inherent durability) | 0 | 0 | Message-level (14-day retention) | N/A | REL-CT-039 |
| Source configuration (IaC) | Git version control | 0 (committed) | < 1 hour (re-seed) | Indefinite | PR review | REL-CT-040 |

### 6.2 Disaster Recovery Procedure

```
Full DR Scenario: Complete loss of all crawler state

Step 1: Restore PostgreSQL crawler schema (RTO: 2-3 hours)
  - RDS point-in-time restore to last healthy timestamp
  - Verify table integrity (row counts, referential integrity)
  - Update connection endpoint if restored to new instance

Step 2: Restore DynamoDB CrawlerDeduplication (RTO: 1-2 hours)
  - PITR restore to matching timestamp
  - OR: Accept fresh table (dedup records rebuild organically)
  - Consumer idempotency handles one cycle of potential duplicates

Step 3: Re-seed source configuration from IaC (RTO: 30 min)
  - Run seed script from version-controlled source definitions
  - Cursor state lost (acceptable: DynamoDB dedup prevents re-enqueue)
  - consecutive_failures reset to 0

Step 4: Verify recovery (RTO: 30 min)
  - Trigger manual crawl run
  - Verify lease acquisition, source processing, item enqueue
  - Confirm no data loss beyond RPO window

Total DR RTO: < 4 hours (REL-CT-041)
```

### 6.3 Monthly Backup Validation (REL-CT-042)

```
Automated Monthly Test (EventBridge scheduled, separate account/resources):

1. DynamoDB PITR Restore Test:
   - RestoreTableToPointInTime to temp table
   - Query known test records (inserted by previous validation)
   - Verify record count and content integrity
   - Delete temp table

2. PostgreSQL Restore Test:
   - Restore RDS snapshot to temp instance
   - Run integrity queries (row counts, FK validation, constraint checks)
   - Compare with source-of-truth counts from production metrics
   - Terminate temp instance

3. Report:
   - Pass/fail result published to CloudWatch custom metric
   - Failure triggers P2 alert to operator
```
