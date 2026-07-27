# Tech Stack Decisions — ai-jobs (U5)

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for ai-jobs

---

## 1. Runtime & Language

### 1.1 Language: TypeScript 5.x (strict mode)

| Attribute | Value |
|---|---|
| Version | TypeScript 5.7+ (latest stable at build time) |
| Strict mode | `"strict": true`, `"noUncheckedIndexedAccess": true`, `"exactOptionalPropertyTypes": true` |
| Module system | ESM (`"type": "module"` in package.json) |
| Target | ES2022 (Node.js 20 supports all features natively) |

**Rationale**: The broader project uses TypeScript across all packages (web-shell, platform-api, data-contracts, workspace-server, infra). A single language across the monorepo enables shared type definitions from U7 `data-contracts`, eliminates cross-language serialization mismatches, and allows the 2-person team to maintain one toolchain. TypeScript's type system catches contract violations at compile time rather than runtime.

**Decision over Python**: The functional design pseudocode uses Python syntax for readability, but the implementation language is TypeScript. This decision aligns with:
- Monorepo-wide TypeScript consistency (NFR-MNT-002, NFR-MNT-004)
- Shared generated types from U7 `data-contracts` without cross-language codegen
- Team skill concentration (2-person team; single language reduces context-switching)
- Shared ESLint/Prettier/tsc toolchain with zero additional setup

### 1.2 Runtime: Node.js 20 LTS

| Attribute | Value |
|---|---|
| Version | 20.x LTS (Active LTS until April 2026; Maintenance until April 2027) |
| Container base | `node:20-alpine` (minimal attack surface) |
| Memory model | Single-threaded event loop; concurrency via async I/O and bounded semaphore |
| Process model | Single long-running process per ECS task (SQS long-poll loop) |

**Rationale**: Node.js 20 LTS provides stable async I/O for the SQS consumer pattern, native `fetch` API, structured clone, and full ES2022 support. The event-loop model is well-suited for I/O-bound workloads (SQS polling, Bedrock API calls, S3 reads/writes) without thread management overhead. Alpine base minimizes CVE surface.

---

## 2. Framework & Libraries

### 2.1 Core Dependencies

| Package | Version | Purpose | Justification |
|---|---|---|---|
| `@aws-sdk/client-sqs` | 3.x (latest) | SQS message consumption and visibility management | Official AWS SDK v3; tree-shakeable; TypeScript-native |
| `@aws-sdk/client-bedrock-runtime` | 3.x (latest) | Bedrock model invocation (Converse API) | Official SDK; supports Converse API for structured output |
| `@aws-sdk/client-dynamodb` | 3.x (latest) | LangGraph checkpoint persistence | Low-level client for DynamoDB operations |
| `@aws-sdk/lib-dynamodb` | 3.x (latest) | DynamoDB document marshalling | Simplifies DynamoDB item serialization |
| `@aws-sdk/client-s3` | 3.x (latest) | Snapshot reads and report writes | Official SDK with streaming support |
| `@aws-sdk/s3-request-presigner` | 3.x (latest) | Pre-signed URL generation for internal transfers | Secure temporary access without exposing credentials |
| `zod` | 3.x (latest stable) | Runtime schema validation for SQS messages and Bedrock output | TypeScript-first; compile-time type inference; zero-dependency |
| `pino` | 9.x | Structured JSON logging | Fastest Node.js logger; structured fields; redaction support |
| `pino-pretty` | 11.x (dev only) | Human-readable log formatting in development | Dev convenience; not included in production image |
| `@opentelemetry/api` | 1.x | Distributed tracing API | Vendor-neutral; AWS X-Ray compatible |
| `@opentelemetry/sdk-node` | 1.x | Tracing SDK auto-instrumentation | Automatic span creation for AWS SDK calls |
| `@opentelemetry/exporter-trace-otlp-http` | 0.5x | OTLP trace export | Sends traces to AWS X-Ray via ADOT collector sidecar |
| `@langgraph/core` | 0.3.x | Multi-step workflow graphs (report + portfolio generation) | Checkpointable graph execution; DynamoDB saver |
| `@langgraph/checkpoint-dynamodb` | 0.1.x | DynamoDB-backed LangGraph checkpointer | Persistence for resumable workflows |
| `content-ingestion` | workspace (internal) | SafeFetchPort, URL parsing, document extraction | Shared library (U6); SSRF prevention built-in |
| `data-contracts` | workspace (internal) | Generated types, schemas, error catalog | Shared contract authority (U7) |

### 2.2 No Web Framework

This service has NO web framework dependency. No Express, Fastify, NestJS, or Hono. The process entrypoint is a plain `main()` function that starts the SQS consumer loop. This enforces BR-AJ-01 (no public HTTP server) at the dependency level.

### 2.3 Document Parsing (via content-ingestion library)

| Format | Library (within content-ingestion) | Version |
|---|---|---|
| PDF | `pdf-parse` | 1.x |
| DOCX | `mammoth` | 1.x |
| HTML | `cheerio` | 1.x |
| Plain text | Built-in (`Buffer.toString`) | N/A |

These are transitive dependencies consumed via the `content-ingestion` library's extraction ports. `ai-jobs` does not import them directly.

---

## 3. Database & Storage

### 3.1 DynamoDB (LangGraph Checkpoints Only)

| Attribute | Value |
|---|---|
| Tables | `ai_jobs_langgraph_checkpoints`, `ai_jobs_langgraph_writes` |
| Capacity mode | On-demand (pay-per-request) |
| TTL | Enabled on `ttl` attribute; 7-day expiry |
| Encryption | AWS-managed KMS key |
| Purpose | Checkpoint state for resumable LangGraph workflows only |

**Not used for**: Job state, user data, configuration, caching, or any business entity storage.

### 3.2 S3 (Object Storage)

| Bucket | Purpose | Access Pattern |
|---|---|---|
| `{prefix}-snapshots` | Immutable input data snapshots (read-only by worker) | `GetObject` with version_id verification |
| `{prefix}-reports` | Generated full report output (write-only by worker) | `PutObject` with server-side encryption |

### 3.3 No PostgreSQL

`ai-jobs` has NO database connection (BR-AJ-02). All persistent state is owned by U2 `job-control` and accessed exclusively through the `JobExecutionPort` REST API. The ECS task role has no RDS/Aurora permissions.

---

## 4. AWS Services

### 4.1 Compute: ECS Fargate

| Attribute | Value |
|---|---|
| Launch type | Fargate (serverless; no EC2 management) |
| CPU | 1 vCPU (1024 CPU units) |
| Memory | 2 GB |
| Platform version | 1.4.0 (latest; supports EFS, VPC endpoints) |
| Desired count | 2 (minimum for availability; scales based on SQS ApproximateNumberOfMessages) |
| Max count | 10 (cost-bounded; reviewed at capacity planning) |
| Auto-scaling metric | SQS `ApproximateNumberOfMessagesVisible` > 50 for 2 minutes |
| Scale-in cooldown | 300 seconds (avoid thrashing) |
| Health check | ECS container health via process liveness (non-HTTP; `CMD ["node", "healthcheck.mjs"]`) |

**Decision over Lambda**: ECS Fargate was chosen over Lambda because:
- LangGraph checkpointed workflows can run up to 300s (exceeds Lambda's practical timeout with cold starts)
- Long-poll SQS consumer pattern is more cost-efficient than Lambda's per-invocation model at sustained load
- Connection pooling to DynamoDB and internal ALB is reused across messages
- Bounded concurrency semaphore is process-level state that Lambda cannot maintain
- Container-level observability (sidecar ADOT collector) is simpler on ECS

### 4.2 Messaging: Amazon SQS

| Queue | Type | Visibility Timeout | Max Receive Count | DLQ |
|---|---|---|---|---|
| `ai-jobs-queue` | Standard | 300s (5 min) | 3 | `ai-jobs-dlq` |
| `ai-jobs-dlq` | Standard | N/A | N/A | None (terminal) |

- Long-poll wait: 20 seconds
- Message retention: 14 days (both queues)
- Server-side encryption: SSE-SQS
- Batch size: up to 5 messages per `ReceiveMessage`

### 4.3 AI: Amazon Bedrock

| Attribute | Value |
|---|---|
| Primary model | `anthropic.claude-sonnet-4-20250514` (structured extraction, report generation) |
| Secondary model | `anthropic.claude-haiku-4-20250514` (resume normalization, lightweight tasks) |
| API | Converse API (not legacy InvokeModel) |
| Region | Same as deployment region (single-region) |
| Throughput mode | On-demand (no provisioned throughput initially) |
| Max tokens | Per-capability: 4096 (normalization), 8192 (report/portfolio) |
| Temperature | 0.0 (deterministic; required for schema-valid output) |
| Retry | SDK-level 3 retries with exponential backoff for throttling |

### 4.4 Observability

| Service | Purpose |
|---|---|
| CloudWatch Logs | Structured JSON logs via `pino`; 90-day retention |
| AWS X-Ray (via ADOT sidecar) | Distributed tracing; correlation across SQS, Bedrock, DynamoDB, S3, U2 calls |
| CloudWatch Metrics | Custom metrics: `JobsProcessed`, `JobsFailed`, `BedrockLatencyP95`, `DLQDepth` |
| CloudWatch Alarms | DLQ depth > 0; job error rate > 5%; Bedrock throttle rate > 10% |

### 4.5 Networking

| Resource | Purpose |
|---|---|
| VPC Interface Endpoint (SQS) | Private connectivity; no internet traversal |
| VPC Interface Endpoint (Bedrock Runtime) | Private Bedrock access |
| VPC Gateway Endpoint (DynamoDB) | Private DynamoDB access |
| VPC Gateway Endpoint (S3) | Private S3 access |
| NAT Gateway | External URL fetch via content-ingestion SafeFetchPort |

---

## 5. Testing Stack

### 5.1 Unit Testing

| Tool | Version | Purpose |
|---|---|---|
| `vitest` | 3.x | Test runner (fast, TypeScript-native, ESM) |
| `@vitest/coverage-v8` | 3.x | Code coverage via V8 (80% floor enforced) |
| `vitest-mock-extended` | 2.x | Type-safe mocking for ports and adapters |

### 5.2 Integration Testing

| Tool | Version | Purpose |
|---|---|---|
| `testcontainers` | 10.x | LocalStack container for SQS, DynamoDB, S3 |
| `@testcontainers/localstack` | 10.x | Pre-configured LocalStack module |
| `nock` | 14.x | HTTP interception for U2 JobExecutionPort mocking |

### 5.3 Contract Testing

| Tool | Version | Purpose |
|---|---|---|
| `zod` (shared schemas from U7) | 3.x | Contract validation between ai-jobs and U2/U7 |
| `@pact-foundation/pact` | 13.x | Consumer-driven contract tests against U2 JobExecutionPort |

### 5.4 Security Testing

| Tool | Version | Purpose |
|---|---|---|
| `eslint-plugin-no-secrets` | 1.x | Static secret detection |
| `gitleaks` | 8.x (CI) | Git history secret scanning |
| `trivy` | 0.5x (CI) | Container image vulnerability scanning |
| `npm audit` | built-in | Dependency vulnerability detection |

### 5.5 Coverage Requirements

| Metric | Target | Enforcement |
|---|---|---|
| Line coverage | >= 80% | CI gate (vitest --coverage) |
| Branch coverage | >= 75% | CI gate |
| Changed-code coverage | >= baseline | CI ratchet (no regression) |
| Critical path coverage (job lifecycle) | 100% | Manual review checklist |

---

## 6. Alternatives Rejected

### 6.1 Python (Original Design Language)

| Factor | Python | TypeScript (Selected) |
|---|---|---|
| Monorepo consistency | Adds second language and toolchain | Single toolchain with all other packages |
| Type sharing with U7 | Requires codegen from JSON Schema | Direct import of generated TS types |
| Team overhead (2 people) | Dual linting, testing, CI pipelines | One set of tools |
| LangGraph maturity | Python LangGraph is more mature | JS/TS LangGraph supports DynamoDB checkpointer |
| Performance (I/O-bound) | Comparable (asyncio vs Node.js event loop) | Comparable |

**Decision**: TypeScript. The marginal benefit of Python's LangGraph maturity does not outweigh the operational cost of maintaining a second language in a 2-person team on a 4-8 week timeline.

### 6.2 AWS Lambda (Compute)

| Factor | Lambda | ECS Fargate (Selected) |
|---|---|---|
| Cold start | 1-3s (Node.js); impacts p95 latency | None (long-running process) |
| Max execution time | 15 minutes | Unlimited |
| Concurrency control | Per-function; hard to share semaphore | Process-level semaphore |
| LangGraph checkpointing | Works but cold-start on resume adds latency | Connection pool reused |
| Cost at steady load | Higher at sustained 100 jobs/min | Lower (per-second billing, shared process) |
| SQS integration | Native event source mapping | Manual long-poll (more control over visibility) |

**Decision**: ECS Fargate. LangGraph workflows up to 300s, bounded concurrency semaphore, and cost at sustained throughput favor a long-running process.

### 6.3 Redis/ElastiCache (Caching)

| Factor | Redis | DynamoDB Only (Selected) |
|---|---|---|
| LangGraph checkpoints | Fast but volatile | Durable with TTL |
| Operational overhead | Cluster management, patching | Fully serverless |
| Cost | Minimum $13/mo for cache.t3.micro | On-demand; sub-$1/mo at expected volume |
| Team expertise | Additional ops burden | Covered by existing DynamoDB familiarity |

**Decision**: DynamoDB only. LangGraph checkpoints are durable state (must survive worker restart); Redis volatility is unacceptable. DynamoDB on-demand pricing is negligible at expected checkpoint volume.

### 6.4 Provisioned Bedrock Throughput

| Factor | Provisioned | On-Demand (Selected) |
|---|---|---|
| Cost | $XX,XXX/month minimum commitment | Pay per token |
| Latency | Guaranteed; no throttling | Subject to throttling at peak |
| Scale | Fixed capacity | Elastic |
| Current load | ~100 jobs/min = ~2 invocations/sec | Well within on-demand limits |

**Decision**: On-demand. Current throughput (100 jobs/min with not all requiring Bedrock) is well within on-demand limits. Provisioned throughput reserved for future scale if throttle rate exceeds 10% sustained.

### 6.5 Express/Fastify Sidecar for Health Checks

| Factor | HTTP Health Server | Process Health Script (Selected) |
|---|---|---|
| Complexity | Adds HTTP listener (violates BR-AJ-01) | Simple script checking process liveness |
| Security | Opens a port; adds attack surface | No network surface |
| ECS compatibility | ALB health check | Container health command |

**Decision**: Process health script (`healthcheck.mjs`). A simple script that checks if the main process is responsive via IPC or PID file. No TCP listener means zero attack surface (BR-AJ-01 compliance).

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY
