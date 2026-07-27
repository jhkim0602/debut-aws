# Tech Stack Decisions: crawler-task

## Document Status

- **Unit**: UoW-15 `crawler-task`
- **Phase**: Construction / NFR Requirements
- **Depth**: Comprehensive
- **Parent**: U5/U6 (D5 ECS one-shot Fargate Task)
- **Date**: 2026-07-27

---

## 1. Runtime & Language

### Python 3.12

| Aspect | Detail |
|---|---|
| **Version** | Python 3.12.x (latest patch at build time) |
| **Rationale** | Crawl4AI is Python-native; asyncio performance improvements in 3.12 (task groups, ExceptionGroup); content-ingestion library (UoW-02) is Python; team has Python expertise for ai-jobs (D4) |
| **AWS alignment** | Native boto3/aiobotocore support; AWS Lambda and ECS both support Python 3.12 runtimes |
| **Type checking** | mypy strict mode (`--strict`) enforced in CI; Pydantic v2 for runtime validation |
| **Constraint** | Project mandates mypy strict (NFR-MNT-002); Python chosen over Node.js to share content-ingestion library with ai-jobs worker |

### asyncio Event Loop

| Aspect | Detail |
|---|---|
| **Version** | stdlib asyncio (Python 3.12 built-in) with uvloop 0.21+ as optional performance accelerator |
| **Rationale** | Crawl4AI is async-native; concurrent page fetches within rate limits; non-blocking DynamoDB/SQS calls via aiobotocore |
| **Pattern** | Single event loop per task invocation; structured concurrency via TaskGroup for per-source parallelism |

---

## 2. Framework & Libraries

### Crawl4AI 0.x

| Aspect | Detail |
|---|---|
| **Version** | Crawl4AI 0.6.x (latest 0.x stable) |
| **Rationale** | Purpose-built async web crawler with built-in: JavaScript rendering (Playwright), content extraction, structured output, rate limiting hooks. Eliminates need to build crawler infrastructure from scratch. |
| **Usage** | Page fetching, HTML content extraction, JavaScript-rendered page support, content chunking |
| **Constraint** | SSRF prevention is NOT delegated to Crawl4AI; content-ingestion library validates URLs before passing to crawler |
| **Lock** | Pinned in `requirements.txt` / `uv.lock` with hash verification |

### content-ingestion (UoW-02, internal library)

| Aspect | Detail |
|---|---|
| **Version** | Internal, version-controlled alongside crawler-task |
| **Rationale** | Shared with ai-jobs (UoW-11); encapsulates: safe fetch with SSRF prevention, HTML/JSON-LD parsing, canonical content model, deduplication (content hash), provenance tracking |
| **Boundary** | crawler-task uses content-ingestion as a library import; it does not call content-ingestion via HTTP |

### boto3 / aiobotocore

| Aspect | Detail |
|---|---|
| **Version** | boto3 1.35.x, aiobotocore 2.15.x (compatible pair) |
| **Rationale** | AWS SDK for SQS, DynamoDB, Bedrock, Secrets Manager, CloudWatch. aiobotocore for async DynamoDB and SQS calls within the event loop |
| **Usage** | SQS message receive/delete/send, DynamoDB cursor read/write, Bedrock InvokeModel (enrichment), Secrets Manager GetSecretValue, CloudWatch PutMetricData |

### psycopg 3.2.x

| Aspect | Detail |
|---|---|
| **Version** | psycopg 3.2.x (async support via psycopg[binary] or psycopg[c]) |
| **Rationale** | Modern PostgreSQL adapter with native async support, connection pooling, prepared statements, binary protocol. Replaces psycopg2. Used by content-ingestion library for content storage. |
| **TLS** | Configured with `sslmode=verify-full` and AWS RDS CA bundle |
| **Pool** | AsyncConnectionPool with min=2, max=10 connections per task instance |

### Pydantic v2

| Aspect | Detail |
|---|---|
| **Version** | Pydantic 2.9.x |
| **Rationale** | Runtime data validation for: crawl task messages (SQS), DynamoDB items, content models, configuration. 5-50x faster than Pydantic v1. Integrates with mypy plugin for static type checking. |
| **Usage** | SQS message deserialization, content model validation, configuration schema, error payloads |

### Additional Libraries

| Library | Version | Purpose |
|---|---|---|
| `structlog` | 24.4.x | Structured logging with correlation IDs, JSON output for CloudWatch |
| `opentelemetry-sdk` | 1.28.x | Distributed tracing (OTLP export to CloudWatch/X-Ray) |
| `opentelemetry-instrumentation-*` | 0.49.x | Auto-instrumentation for psycopg, boto, httpx |
| `tenacity` | 9.0.x | Configurable retry with exponential backoff for transient failures |
| `httpx` | 0.28.x | HTTP client for content-ingestion (SSRF-safe wrapper); used instead of requests for async support |
| `robotexclusionrulesparser` | 1.7.x | robots.txt parsing and compliance |
| `ruff` | 0.8.x | Linting + formatting (replaces flake8 + black + isort) |

---

## 3. Database & Storage

### AWS DynamoDB (Crawl State & Cursor)

| Aspect | Detail |
|---|---|
| **Purpose** | Distributed crawl state: per-source cursor position, last successful crawl timestamp, retry counters, source health status |
| **Table design** | Partition key: `source_id` (string); Sort key: `cursor_type` (string). GSI on `next_crawl_at` for scheduling queries. |
| **Capacity** | On-demand (PAY_PER_REQUEST) -- cost-effective for bursty one-shot workload |
| **Rationale over PostgreSQL** | Crawl state is high-frequency read/write during task execution, benefits from single-digit-ms latency, does not need relational joins, and should not contend with content queries on PostgreSQL |
| **Encryption** | AWS-managed SSE (aws/dynamodb KMS key) |
| **Backup** | Point-in-time recovery enabled; 35-day retention |

### PostgreSQL 16 (Content Storage via content-ingestion)

| Aspect | Detail |
|---|---|
| **Version** | PostgreSQL 16.x (managed, exact product decided in Infrastructure Design) |
| **Purpose** | Persistent storage of normalized crawled content (articles, docs, job postings) with full-text search capability |
| **Schema ownership** | Owned by data-contracts (UoW-01); crawler-task has INSERT/UPDATE on `content.*` schema only |
| **Connection** | psycopg3 async, TLS verify-full, dedicated `crawler_writer` DB role |
| **Rationale** | Content is relational (provenance, deduplication hash, tags, source metadata); consumed by platform-api for user-facing content catalog; shared DB per architecture decision |

### AWS SQS (Task Distribution)

| Aspect | Detail |
|---|---|
| **Purpose** | Task queue for distributing crawl jobs across multiple worker instances; DLQ for permanently failed URLs |
| **Queue type** | Standard queue (at-least-once, best-effort ordering is acceptable for crawl tasks) |
| **Visibility timeout** | 900 seconds (15 minutes, matching max single-page processing time) |
| **DLQ** | Separate DLQ with maxReceiveCount=3; alerts on DLQ depth > 0 |
| **Message format** | JSON validated by Pydantic: `{ source_id, url, priority, attempt, correlation_id }` |
| **Encryption** | SSE-SQS enabled |

---

## 4. AWS Services

### ECS Fargate (Execution)

| Aspect | Detail |
|---|---|
| **Launch type** | Fargate one-shot task (not a long-running service) |
| **CPU/Memory** | 1 vCPU / 2 GB (sufficient for async crawler with Playwright headless browser) |
| **Timeout** | ECS StopTimeout: 120s; application-level task timeout: 900s (15 min per batch) |
| **Platform version** | LATEST (1.4.0+) for ephemeral storage encryption and VPC networking |
| **Scaling** | Multiple concurrent tasks triggered by SQS queue depth (CloudWatch alarm -> EventBridge -> RunTask). Default: 1 task per scheduled invocation; burst: up to 5 concurrent tasks. |

### EventBridge Scheduler (Trigger)

| Aspect | Detail |
|---|---|
| **Schedule** | Daily at 02:00 UTC (configurable via IaC parameter) |
| **Target** | ECS RunTask with the crawler-task task definition |
| **Retry policy** | 2 retries with 60s between; failure alert via SNS/CloudWatch |
| **Rationale** | Managed cron replacement; no always-on scheduler service needed; native IAM integration |

### DynamoDB (State Management)

| Aspect | Detail |
|---|---|
| **Table** | `crawler-state` |
| **Access pattern** | GetItem (read cursor), UpdateItem (advance cursor), Query on GSI (find due sources) |
| **Latency target** | < 10ms p99 for single-item operations |
| **Cost model** | On-demand -- one-shot task pattern means zero cost between executions |

### Secrets Manager (Credentials)

| Aspect | Detail |
|---|---|
| **Secrets stored** | PostgreSQL connection credentials, optional GitHub API token |
| **Rotation** | Automatic, 30-day maximum interval |
| **Access** | Task IAM role, GetSecretValue on specific secret ARN |

### CloudWatch (Observability)

| Aspect | Detail |
|---|---|
| **Logs** | Structured JSON via awslogs driver; 30-day retention |
| **Metrics** | Custom metrics: pages_crawled, pages_failed, pages_deduplicated, crawl_duration_ms, source_health |
| **Traces** | OpenTelemetry -> X-Ray via OTLP collector sidecar or direct SDK export |
| **Alarms** | DLQ depth > 0, task failure rate > 10%, zero pages crawled (staleness), task timeout |

### Bedrock (Optional Enrichment)

| Aspect | Detail |
|---|---|
| **Model** | Claude 3.5 Haiku (cost-optimized for classification/tagging) |
| **Purpose** | Optional content tagging, categorization, summary generation |
| **Failure mode** | Enrichment failure does NOT fail the crawl; content is stored with `enrichment_status = PENDING` |
| **Rationale over external AI** | AWS-only target state; no external API keys; IAM-native auth; data stays in-region |

---

## 5. Testing Stack

### Unit Testing

| Tool | Version | Purpose |
|---|---|---|
| pytest | 8.3.x | Test runner, fixtures, parametrize |
| pytest-asyncio | 0.24.x | Async test support for asyncio code |
| pytest-cov | 6.0.x | Coverage measurement (target: 80% line coverage) |
| moto | 5.0.x | AWS service mocking (SQS, DynamoDB, Secrets Manager) |
| respx | 0.22.x | HTTPX mock for content-ingestion fetch tests |
| factory-boy | 3.3.x | Test data factories for content models |

### Integration Testing

| Tool | Version | Purpose |
|---|---|---|
| testcontainers-python | 4.8.x | PostgreSQL container for DB integration tests |
| localstack | 4.0.x (via testcontainers) | SQS, DynamoDB, Secrets Manager local simulation |
| pytest-docker | 3.1.x | Docker Compose orchestration for multi-service tests |

### Security Testing

| Tool | Version | Purpose |
|---|---|---|
| bandit | 1.8.x | Python SAST |
| pip-audit | 2.7.x | Dependency vulnerability scanning |
| ruff | 0.8.x | Security-related lint rules (S-prefixed) |
| trivy | 0.58.x | Container image CVE scan |
| gitleaks | 8.21.x | Secret detection in source |

### Performance Testing

| Tool | Version | Purpose |
|---|---|---|
| pytest-benchmark | 5.1.x | Micro-benchmarks for parse operations (< 500ms target) |
| Custom async harness | N/A | Crawl throughput validation: 100 pages/min per worker |

---

## 6. Alternatives Rejected

### Language: Node.js / TypeScript

| Criterion | Python 3.12 (chosen) | Node.js 22 (rejected) |
|---|---|---|
| Crawl4AI compatibility | Native | Not available |
| content-ingestion library sharing | Direct import (same language as ai-jobs D4) | Would require separate implementation or IPC |
| Async model | asyncio TaskGroup | Native promises (comparable) |
| AWS SDK | boto3/aiobotocore (mature) | @aws-sdk v3 (comparable) |
| ML/AI library ecosystem | Superior (Bedrock, LangChain, etc.) | Limited |
| **Decision** | **Selected** | Rejected: library sharing and Crawl4AI availability |

### State Store: Redis

| Criterion | DynamoDB (chosen) | Redis (rejected) |
|---|---|---|
| Operational overhead | Zero (serverless) | Requires ElastiCache management |
| Cost for one-shot workload | Pay per request (zero between runs) | Always-on cost even when idle |
| Durability | Built-in, with PITR | Requires persistence config, risk of data loss |
| Team constraint | 2 engineers, minimize managed services | Adds operational surface |
| **Decision** | **Selected** | Rejected: unnecessary operational burden for periodic workload |

### State Store: PostgreSQL (for crawl state)

| Criterion | DynamoDB (chosen) | PostgreSQL (rejected for state) |
|---|---|---|
| Latency | Single-digit ms, consistent | Depends on connection pool, query plan |
| Contention | Isolated from content queries | Shares connections/locks with content writes |
| Schema coupling | Independent table, no migration coordination | Tied to data-contracts migration cycle |
| **Decision** | **Selected** | Rejected: isolation and latency benefits outweigh schema simplicity |

### Crawler: Scrapy

| Criterion | Crawl4AI (chosen) | Scrapy (rejected) |
|---|---|---|
| JavaScript rendering | Built-in (Playwright) | Requires splash/playwright middleware |
| Async model | Native asyncio | Twisted-based (different event loop) |
| Content extraction | Built-in structured extraction | Manual via selectors |
| Learning curve | Simpler API for our use case | More framework overhead |
| **Decision** | **Selected** | Rejected: JS rendering built-in, asyncio-native aligns with our stack |

### Queue: Amazon MQ / RabbitMQ

| Criterion | SQS (chosen) | Amazon MQ (rejected) |
|---|---|---|
| Operational overhead | Serverless, zero management | Broker instance management |
| Cost | Pay per request | Always-on broker cost |
| AWS-native | Yes, IAM auth, VPC endpoint | Partially (managed but separate auth) |
| Features needed | Simple queue + DLQ | Routing/exchange overkill for this use case |
| **Decision** | **Selected** | Rejected: SQS sufficient; lower ops burden; AWS-native |

### Scheduler: cron on ECS / Lambda

| Criterion | EventBridge Scheduler (chosen) | ECS cron / Lambda (rejected) |
|---|---|---|
| Always-on cost | Zero (serverless scheduler) | ECS: always-on container; Lambda: viable but adds deployment unit |
| IAM integration | Native RunTask with role | Lambda adds another execution role + function |
| Flexibility | Rate/cron expressions, retry, DLQ | Comparable |
| Simplicity | Single AWS resource | Lambda requires packaging, deployment, monitoring |
| **Decision** | **Selected** | Rejected: EventBridge is purpose-built for this pattern with zero idle cost |

---

## Upstream Coverage

Consumes: requirements.md SS NFR-PERF, SS NFR-SEC, SS NFR-REL, SS NFR-MNT; functional-design artifacts for crawler-task; application-design components.md (D5 definition), services.md (S5 specification), decisions.md; unit-of-work.md UoW-15 and UoW-02 constraints.

Specific decision traceability:
- NFR-PERF: 100 pages/min throughput -> asyncio + Crawl4AI concurrency + SQS distribution
- NFR-PERF: HTML parse < 500ms -> content-ingestion library benchmark target
- NFR-PERF: DynamoDB < 10ms p99 -> On-demand DynamoDB with single-item access patterns
- NFR-SEC: No static keys -> IAM Task Role + OIDC (SEC-AUTH-001)
- NFR-SEC: TLS everywhere -> psycopg3 verify-full + AWS SDK HTTPS + SSRF allowlist HTTPS-only
- NFR-REL: 99% crawl completion -> Retry 3x + DLQ + checkpoint cursor + partial failure isolation
- NFR-MNT: Mypy strict + single dependency authority -> ruff + mypy + uv.lock
- Project constraint: AWS-only target -> All services are AWS-native (no external SaaS)
- Project constraint: No EKS -> ECS Fargate one-shot task
- Project constraint: Single shared environment -> Single-region deployment, IaC-parameterized for future separation

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY
