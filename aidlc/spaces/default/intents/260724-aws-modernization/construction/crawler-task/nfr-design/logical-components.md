# Logical Components: crawler-task

## Upstream Coverage

| Artifact | Path | Consumed Sections |
|---|---|---|
| Functional Design | `construction/crawler-task/functional-design/business-logic-model.md` | All algorithms, sequence diagrams, transaction boundaries |
| Domain Entities | `construction/crawler-task/functional-design/domain-entities.md` | Tables, DynamoDB patterns, entity relationships, invariants |
| Tech Stack Decisions | `construction/crawler-task/nfr-requirements/tech-stack-decisions.md` | Python 3.12, asyncio, libraries, AWS services |
| Security Requirements | `construction/crawler-task/nfr-requirements/security-requirements.md` | SSRF prevention, IAM, network isolation |
| Performance Requirements | `construction/crawler-task/nfr-requirements/performance-requirements.md` | Async pipeline, concurrency bounds, batching |
| Reliability Requirements | `construction/crawler-task/nfr-requirements/reliability-requirements.md` | Circuit breakers, retry, graceful degradation |
| Scalability Requirements | `construction/crawler-task/nfr-requirements/scalability-requirements.md` | Stateless design, queue decoupling |

---

## 1. Logical Component Inventory

### 1.1 Component Map

```
crawler-task (ECS Fargate one-shot process)
├── core/
│   ├── TaskOrchestrator         # Top-level entry point and lifecycle
│   ├── SourceProcessor          # Per-source processing pipeline
│   ├── ItemPipeline             # Per-item dedup+validate+enqueue pipeline
│   └── GracefulShutdown         # SIGTERM handling and finalization
├── services/
│   ├── LeaseManager             # DynamoDB CAS lease acquisition/release
│   ├── DeduplicationService     # DynamoDB existence checks (primary + secondary)
│   ├── EnrichmentService        # Bedrock enrichment with budget/circuit breaker
│   ├── SourceHealthService      # Circuit breaker counter management
│   └── CursorManager            # Source cursor advancement logic
├── adapters/
│   ├── FetchEngine              # HTTP client with SSRF guard and retry
│   ├── ParserRegistry           # RSS/Atom/JSON Feed/HTML Scrape parsers
│   ├── SQSPublisher             # Message formatting and queue publish
│   ├── DynamoDBClient           # DynamoDB operations (dedup + lease)
│   └── PostgreSQLRepository     # psycopg3 pool, queries, batch writes
├── infrastructure/
│   ├── SecretProvider           # Secrets Manager retrieval and caching
│   ├── ConfigLoader             # Environment variable parsing and validation
│   ├── SSRFGuard                # Domain allowlist + IP denylist validation
│   └── DNSPinningResolver       # DNS resolution with IP pinning
└── observability/
    ├── StructuredLogger          # structlog with correlation ID and sanitization
    ├── MetricsPublisher          # OpenTelemetry metrics -> CloudWatch
    ├── TracingProvider           # OpenTelemetry spans -> X-Ray
    └── TaskHeartbeat             # Periodic liveness signal
```

### 1.2 Component Responsibilities

| Component | Responsibility | State Owned | Dependencies |
|---|---|---|---|
| **TaskOrchestrator** | Entry point; env validation; lifecycle coordination; run status determination | Run lifecycle (start -> process -> finalize) | All services, ConfigLoader, SecretProvider |
| **SourceProcessor** | Sequential/parallel source iteration; deadline checks; per-source result aggregation | Current source progress | FetchEngine, ParserRegistry, ItemPipeline, CursorManager, SourceHealthService |
| **ItemPipeline** | Concurrent item processing (dedup -> validate -> persist -> enqueue -> enrich) | In-flight item batch | DeduplicationService, SQSPublisher, PostgreSQLRepository, EnrichmentService |
| **GracefulShutdown** | SIGTERM signal handling; controlled finalization within 120s grace | Shutdown flag | TaskOrchestrator (callback) |
| **LeaseManager** | DynamoDB conditional PutItem/DeleteItem for single-writer guarantee | Lease token (in-memory) | DynamoDBClient |
| **DeduplicationService** | Primary (source+extid) and secondary (hash) existence checks; dedup record writes | None (stateless; state in DynamoDB) | DynamoDBClient |
| **EnrichmentService** | Bedrock InvokeModel with budget tracking and circuit breaker | EnrichmentBudget (run-scoped) | Bedrock client, PostgreSQLRepository |
| **SourceHealthService** | consecutive_failures counter; auto-disable logic; alert emission | None (state in PostgreSQL) | PostgreSQLRepository, StructuredLogger |
| **CursorManager** | Cursor building (ETag/LastModified/highwatermark/pagetoken); cursor writes | None (state in PostgreSQL) | PostgreSQLRepository |
| **FetchEngine** | HTTP GET with redirect handling, SSRF re-validation, timeout enforcement | None (stateless per request) | SSRFGuard, DNSPinningResolver, httpx client |
| **ParserRegistry** | Dispatch to correct parser by source kind; normalize output to RawItem | None (pure transform) | Parser implementations (RSS, Atom, JSON, HTML) |
| **SQSPublisher** | Message serialization (Pydantic); SendMessage/SendMessageBatch to FIFO queue | None (stateless) | SQS client |
| **DynamoDBClient** | Thin wrapper over aiobotocore DynamoDB operations with adaptive retry | None (stateless) | aiobotocore session |
| **PostgreSQLRepository** | Connection pool management; prepared statement caching; batch operations | Connection pool | psycopg3 AsyncConnectionPool |
| **SecretProvider** | One-time secret retrieval at startup; in-memory cache for task lifetime | Cached credentials | Secrets Manager client |
| **ConfigLoader** | Parse/validate environment variables via Pydantic settings | Validated config (immutable) | None |
| **SSRFGuard** | Domain allowlist + IP range denylist + redirect chain validation | Compiled allowlist (immutable) | DNSPinningResolver |
| **DNSPinningResolver** | DNS resolution with result caching per source; IP pinning for SSRF safety | Pinned IPs (per-source) | stdlib socket/asyncio |
| **StructuredLogger** | JSON structured logging; correlation ID propagation; sensitive data sanitization | Logger state | structlog |
| **MetricsPublisher** | Histogram/counter metrics; CloudWatch export | Metric instruments | OpenTelemetry SDK |
| **TracingProvider** | Span creation/propagation; X-Ray export | Trace context | OpenTelemetry SDK |
| **TaskHeartbeat** | Periodic log emission for liveness detection | Counters (sources/items processed) | StructuredLogger |

---

## 2. Service Boundaries and Inter-Component Contracts

### 2.1 Component Interaction Diagram

```
                          ConfigLoader
                              │
                              ▼
┌─────────────────────── TaskOrchestrator ────────────────────────┐
│                              │                                   │
│           ┌──────────────────┼──────────────────┐               │
│           ▼                  ▼                  ▼               │
│    SecretProvider      LeaseManager      GracefulShutdown       │
│           │                  │                                   │
│           │                  │  (lease acquired)                 │
│           ▼                  ▼                                   │
│    ┌─── SourceProcessor ────────────────────────────────────┐   │
│    │           │                                             │   │
│    │     ┌─────┼─────────────┐                              │   │
│    │     ▼     ▼             ▼                              │   │
│    │ FetchEngine  ParserRegistry  SourceHealthService        │   │
│    │     │                        CursorManager             │   │
│    │     │                                                  │   │
│    │     ▼                                                  │   │
│    │  ┌─── ItemPipeline ─────────────────────────────┐      │   │
│    │  │        │           │            │            │      │   │
│    │  │        ▼           ▼            ▼            ▼      │   │
│    │  │  DeduplicationSvc  SQSPublisher  PGRepo  EnrichSvc  │   │
│    │  │        │                                     │      │   │
│    │  │        ▼                                     ▼      │   │
│    │  │  DynamoDBClient                       Bedrock API   │   │
│    │  └──────────────────────────────────────────────────┘  │   │
│    └─────────────────────────────────────────────────────────┘  │
│                                                                  │
│  Cross-cutting: StructuredLogger, MetricsPublisher, TracingProvider, TaskHeartbeat │
└──────────────────────────────────────────────────────────────────┘
```

### 2.2 Key Contracts

| Producer | Consumer | Contract | Data Format | Error Contract |
|---|---|---|---|---|
| TaskOrchestrator | SourceProcessor | `process_sources(sources, run_id, budget, deadline) -> list[SourceRunResult]` | Domain objects | ExceptionGroup (per-source isolation) |
| SourceProcessor | FetchEngine | `fetch(url, config, ssrf_hook) -> HTTPResponse` | URL + FetchConfig | raises FetchError (retriable) or PermanentFetchError |
| SourceProcessor | ParserRegistry | `parse(body, kind, parse_config) -> list[RawItem]` | bytes + kind | raises ParseError |
| SourceProcessor | ItemPipeline | `process_items(items, source, run_id, budget) -> SourceItemResults` | AsyncIterator[RawItem] | Individual item failures accumulated, not raised |
| ItemPipeline | DeduplicationService | `check_duplicate(source_id, external_id, content_hash) -> bool` | UUIDs + strings | raises DynamoDBError (retried internally) |
| ItemPipeline | SQSPublisher | `publish(message: CrawlItemMessage) -> str (message_id)` | Pydantic model | raises SQSPublishError |
| ItemPipeline | PostgreSQLRepository | `insert_item(item: ContentItemRow) -> None` | dataclass | raises DBWriteError |
| ItemPipeline | EnrichmentService | `enrich(item_id, payload, budget) -> EnrichmentOutcome` | UUID + dict | Never raises; returns failure outcome |
| LeaseManager | DynamoDBClient | `acquire(run_id, token, expires) -> LeaseResult` | primitives | returns CONFLICT or ERROR (not exception) |
| SourceHealthService | PostgreSQLRepository | `update_health(source_id, status) -> None` | UUID + enum | Logged and swallowed (best-effort) |

---

## 3. Failure Domain Analysis

### 3.1 Failure Domains

| Domain | Components | Shared Failure Mode | Isolation Boundary |
|---|---|---|---|
| **AWS SDK** | DynamoDBClient, SQSPublisher, SecretProvider, EnrichmentService | AWS regional outage; credential expiration | Per-service retry; adaptive mode |
| **PostgreSQL** | PostgreSQLRepository | RDS unavailability; connection exhaustion | Per-source isolation; pool retry; task continues |
| **External HTTP** | FetchEngine, SSRFGuard, DNSPinningResolver | Internet connectivity loss; NAT GW failure | Per-source isolation; retry with backoff |
| **Compute** | All components (shared process) | OOM kill; CPU starvation | Fargate task replacement; lease TTL recovery |
| **Configuration** | ConfigLoader, SecretProvider | Missing env vars; secret rotation failure | Fail-fast at startup (exit 1) |

### 3.2 Failure Domain Boundaries

```
┌────────────────────────────────────────────────────────────────┐
│ DOMAIN: Compute (ECS Fargate Task)                              │
│ Failure: OOM, CPU, SIGKILL                                     │
│ Impact: Entire task lost                                        │
│ Recovery: Lease TTL expires; next scheduled run acquires        │
│                                                                │
│  ┌───────────────────────────────────────────────────────────┐ │
│  │ DOMAIN: PostgreSQL                                         │ │
│  │ Failure: connection reset, failover, deadlock             │ │
│  │ Impact: Current source FAILED; others may continue        │ │
│  │ Recovery: Pool retry (3x); per-source isolation           │ │
│  │                                                           │ │
│  │  ┌─────────────────────────────────────────────────────┐  │ │
│  │  │ DOMAIN: Per-Source Processing                        │  │ │
│  │  │ Failure: fetch timeout, parse error, validation      │  │ │
│  │  │ Impact: Single source fails; others unaffected       │  │ │
│  │  │ Recovery: consecutive_failures++; retry next run     │  │ │
│  │  │                                                     │  │ │
│  │  │  ┌───────────────────────────────────────────────┐  │  │ │
│  │  │  │ DOMAIN: Per-Item Processing                    │  │  │ │
│  │  │  │ Failure: dedup error, enqueue error            │  │  │ │
│  │  │  │ Impact: Single item fails; others continue     │  │  │ │
│  │  │  │ Recovery: No cursor advance; retry next run    │  │  │ │
│  │  │  └───────────────────────────────────────────────┘  │  │ │
│  │  └─────────────────────────────────────────────────────┘  │ │
│  └───────────────────────────────────────────────────────────┘ │
│                                                                │
│  ┌───────────────────────────────────────────────────────────┐ │
│  │ DOMAIN: Enrichment (Non-Critical)                          │ │
│  │ Failure: Bedrock throttle, timeout, error                 │ │
│  │ Impact: Items stored without enrichment; no data loss     │ │
│  │ Recovery: Budget circuit breaker; backfill next run       │ │
│  └───────────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────┘
```

---

## 4. Blast Radius Mapping

### 4.1 Component Failure Impact

| Failed Component | Direct Impact | Indirect Impact | Blast Radius | Mitigation |
|---|---|---|---|---|
| **TaskOrchestrator** | Entire run fails | No content updates for 24h | Full task | Lease TTL; EventBridge retry |
| **LeaseManager** | Cannot start processing | Run exits 0 (CONFLICT) or 1 (ERROR) | Full task | EventBridge retry in 60s |
| **SecretProvider** | Cannot connect to PostgreSQL | Full task failure (exit 1) | Full task | Retry at SDK level; EventBridge retry |
| **FetchEngine** | Single source cannot be crawled | Source marked FAILED; others continue | Single source | Retry + circuit breaker |
| **ParserRegistry** | Source content unparseable | Source marked FAILED (PARSE_ERROR) | Single source | Error isolation per source |
| **DeduplicationService** | DynamoDB unavailable | Fail-open: items treated as new (potential dup) | Quality degradation (not data loss) | Consumer-side dedup |
| **SQSPublisher** | Items not delivered to consumer | Items not enqueued; cursor not advanced | Per-item; re-try next run | Cursor design ensures no loss |
| **PostgreSQLRepository** | Cannot persist content items | Source marked FAILED | Single source (per-source isolation) | Pool retry; failover |
| **EnrichmentService** | AI enrichment unavailable | Items stored without tags/summary | Zero (non-critical path) | Budget breaker; backfill |
| **SourceHealthService** | Cannot update failure counter | Counter may lag by one run | Near-zero (corrected next run) | Best-effort; non-blocking |
| **CursorManager** | Cannot advance cursor | Source re-fetches next run (dedup prevents dupes) | Performance (redundant fetch) | DynamoDB dedup handles |

### 4.2 External Dependency Failure Impact

| Dependency | Failure Mode | Blast Radius | Data Loss Risk | Recovery Time |
|---|---|---|---|---|
| DynamoDB (total) | Lease acquisition fails | Full task (cannot start) | None | EventBridge retry 60s |
| DynamoDB (throttle) | Dedup checks slow/fail | Potential duplicates (fail-open) | None | Self-resolving (on-demand) |
| PostgreSQL (total) | All sources fail | Full task FAILED status | None (cursor not advanced) | RDS failover 60-120s |
| PostgreSQL (brief) | Current source fails | Single source FAILED | None (cursor not advanced) | Pool retry handles |
| SQS (total) | Items cannot be enqueued | All items fail; run may be FAILED | None (cursor not advanced) | AWS self-resolving |
| Bedrock (total) | Enrichment unavailable | Items lack AI tags | None (items stored) | Backfill on next run |
| NAT Gateway | No outbound internet | All source fetches fail | None (cursor not advanced) | Multi-AZ NAT failover |
| Secrets Manager | Credentials unavailable | Task cannot start | None | EventBridge retry 60s |

---

## 5. Shared Resource Identification

### 5.1 Shared Resources

| Resource | Shared Between | Contention Risk | Isolation Mechanism |
|---|---|---|---|
| **PostgreSQL connection pool (max=10)** | All concurrent source processors within one task | Medium: batch INSERTs can exhaust pool during burst | Pool timeout (10s); bounded concurrency (10 item workers) |
| **DynamoDB CrawlerDeduplication table** | All concurrent tasks (burst mode); also lease lock | Low: on-demand capacity; lease is CAS-guarded | On-demand auto-scaling; conditional expressions |
| **SQS content-ingestion-queue.fifo** | crawler-task (producer) + downstream consumer (consumer) | None: producer/consumer pattern; no contention | SQS manages internally; visibility timeout |
| **RDS instance (shared)** | crawler-task + platform-api + other services | Medium: connection limit shared across services | Dedicated `crawler_writer` role; pool max=10; RDS Proxy (future) |
| **NAT Gateway** | All tasks + other VPC services | Low: NAT supports 55,000 simultaneous connections | Bounded outbound connections (max=5 per task) |
| **CloudWatch Logs** | All services | None: managed, auto-scaling | Independent log groups per service |

### 5.2 Resource Contention Prevention

| Resource | Prevention Strategy |
|---|---|
| PostgreSQL connections | Pool max=10 per task; 5 concurrent tasks max = 50 total; RDS db.t3.medium supports 100+ |
| DynamoDB capacity | On-demand billing; no provisioned limits; burst handles 40K RCU/WCU |
| SQS throughput | FIFO: 3,000 msg/s per MessageGroupId; 300 messages/s per API call; sufficient for 500 items/run |
| Bedrock quotas | Semaphore (max=3 concurrent); budget cap (500K tokens/run) |

---

## 6. NFR Pattern Placement

### 6.1 Pattern Placement Map

| NFR Pattern | Where Applied | Component | Configuration |
|---|---|---|---|
| **Circuit breaker (persistence)** | Source health tracking | SourceHealthService | 5 consecutive failures -> auto-disable |
| **Circuit breaker (budget)** | Bedrock enrichment | EnrichmentService | 50% failure in 10-call window -> skip remaining |
| **Retry (exponential + jitter)** | HTTP fetch | FetchEngine (via tenacity) | 3 attempts; base 1000ms; cap 30s |
| **Retry (adaptive)** | AWS SDK calls | DynamoDBClient, SQSPublisher | boto3 adaptive mode; 5 attempts |
| **Retry (immediate)** | PostgreSQL serialization | PostgreSQLRepository | 3 attempts; no backoff |
| **Cache (in-process)** | DNS, secrets, sources | DNSPinningResolver, SecretProvider | Task-lifetime TTL |
| **Backpressure** | Item processing pipeline | ItemPipeline (asyncio.Queue) | maxsize=20; blocks producer |
| **Concurrency bound** | DynamoDB dedup checks | DeduplicationService (Semaphore) | max=10 concurrent checks |
| **Concurrency bound** | Outbound HTTP | FetchEngine (httpx limits) | max=5 concurrent connections |
| **Concurrency bound** | Bedrock calls | EnrichmentService (Semaphore) | max=3 concurrent invocations |
| **Connection pool** | PostgreSQL access | PostgreSQLRepository | min=2, max=10 |
| **Batch writes** | Content item persistence | PostgreSQLRepository | executemany; batch_size=50 |
| **Deadline guard** | Source processing loop | SourceProcessor | Check before each source; break if <60s remaining |
| **SSRF prevention** | All outbound HTTP | SSRFGuard + DNSPinningResolver | Domain allowlist + IP denylist + redirect re-check |
| **Structured logging** | All components | StructuredLogger (cross-cutting) | JSON; correlation_id=run_id; sensitive redaction |
| **Distributed tracing** | All async operations | TracingProvider (cross-cutting) | OpenTelemetry spans; X-Ray export |
| **Auth check** | AWS SDK initialization | ConfigLoader (startup) | IAM Task Role; no static credentials |
| **Auth check** | PostgreSQL connection | PostgreSQLRepository (startup) | Secrets Manager credentials; sslmode=verify-full |
| **Input validation** | SQS messages, config, items | Pydantic v2 models | strict=True; boundary validation |
| **Graceful degradation** | Enrichment path | EnrichmentService | Never blocks core pipeline; fail-open |
| **Dead-man switch** | Lease management | LeaseManager + DynamoDB TTL | Auto-expire stale leases |

### 6.2 Cross-Cutting Concern Threading

```
Every operation (source fetch, item process, DB write, SQS publish):
  ┌─────────────────────────────────────────────┐
  │ TracingProvider.start_span(operation_name)    │ <- Timing + correlation
  │   │                                         │
  │   ├── StructuredLogger.bind(span_id, ...)   │ <- Log correlation
  │   │                                         │
  │   ├── [Execute Operation]                   │
  │   │                                         │
  │   ├── MetricsPublisher.record(duration)     │ <- Latency histogram
  │   │                                         │
  │   └── TracingProvider.end_span(status)      │ <- Span close
  └─────────────────────────────────────────────┘
```
