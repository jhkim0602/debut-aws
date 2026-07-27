# Performance Requirements — ai-jobs (U5)

## Upstream Coverage

Consumes: requirements.md §NFR-PERF-001, §NFR-PERF-002, §NFR-PERF-005, §NFR-MNT-004, §NFR-MNT-005; tech-stack-decisions.md §4.1–4.3; business-rules.md BR-AJ-03, BR-AJ-06, BR-AJ-12; domain-entities.md §7.2

---

## 1. Latency Budgets

### 1.1 End-to-End Job Processing Latency (submission-to-completion)

These targets measure wall-clock time from SQS message receipt to `JobExecutionPort.complete()` or `.fail()` call. Bedrock inference latency is the dominant variable; internal processing overhead is bounded separately.

| Job Type | P50 Target | P95 Target | P99 Target | Hard Timeout (`max_execution_s`) |
|---|---|---|---|---|
| `NORMALIZE_RESUME` | 8s | 15s | 25s | 120s |
| `GENERATE_TARGET_RESUME` | 12s | 25s | 40s | 180s |
| `IMPORT_JOB_POSTING_URL` | 3s | 8s | 15s | 60s |
| `GENERATE_PORTFOLIO` | 30s | 60s | 120s | 300s |
| `GENERATE_INTERVIEW_REPORT` | 25s | 50s | 100s | 300s |

**Acceptance Criteria**:
- P95 latency per job type measured over a 1-hour window during sustained load (100 jobs/min) must not exceed the P95 target.
- No job may exceed its `max_execution_s` hard timeout; violation raises `JOB_EXECUTION_TIMEOUT`.

### 1.2 Internal Processing Overhead (excluding Bedrock and external fetch)

Internal overhead covers: SQS message deserialization, schema validation, claim HTTP call, heartbeat calls, result serialization, and complete/fail HTTP call.

| Operation | P50 Target | P95 Target | Budget Justification |
|---|---|---|---|
| SQS message parse + Zod validation | 5ms | 15ms | CPU-bound JSON parse; bounded input size |
| `JobExecutionPort.claim()` HTTP round-trip | 50ms | 200ms | Internal ALB; network within VPC |
| `JobExecutionPort.progress()` HTTP round-trip | 30ms | 150ms | Lightweight heartbeat update |
| `JobExecutionPort.complete()` HTTP round-trip | 80ms | 300ms | Payload includes full result envelope |
| `JobExecutionPort.fail()` HTTP round-trip | 40ms | 150ms | Lightweight error envelope |
| S3 GetObject (snapshot read) | 50ms | 200ms | VPC Gateway Endpoint; object < 10MB |
| S3 PutObject (report write) | 80ms | 300ms | VPC Gateway Endpoint; report < 5MB |
| DynamoDB checkpoint write | 20ms | 80ms | On-demand; single-digit ms at low WCU |
| DynamoDB checkpoint read (resume) | 15ms | 50ms | Consistent read; small items |

**Acceptance Criteria**:
- Total internal overhead (excluding Bedrock and SafeFetchPort external calls) must remain below 1,000ms P95 per job execution.
- If internal overhead exceeds 2,000ms at P99, an alert fires.

### 1.3 Bedrock Inference Latency (NFR-PERF-005 separation)

Bedrock latency is measured and reported separately from internal processing per NFR-PERF-005. These are observational budgets for alerting, not hard targets under worker control.

| Model | Operation | Expected P50 | Alert Threshold (P95) |
|---|---|---|---|
| Claude Haiku | Resume normalization (4096 max tokens) | 3s | 8s |
| Claude Sonnet | Report/portfolio generation (8192 max tokens) | 8s | 20s |
| Claude Haiku | Job posting extraction (4096 max tokens) | 2s | 6s |
| Claude Sonnet | Interview report (8192 max tokens) | 10s | 25s |

**Acceptance Criteria**:
- Custom CloudWatch metric `BedrockLatencyP95` emitted per model per job type.
- Alert fires when P95 Bedrock latency exceeds threshold for 3 consecutive 5-minute windows.
- Bedrock latency never counted against the worker's internal overhead budget.

---

## 2. Throughput Targets

### 2.1 Sustained Throughput

| Metric | Target | Derivation |
|---|---|---|
| Jobs processed per minute (cluster-wide) | 100 jobs/min sustained | NFR-PERF-001: 10 concurrent AI interview sessions plus resume/portfolio workload |
| Jobs processed per task (single ECS task) | 15-20 jobs/min | 5 concurrent slots x 3-4 short jobs/min average |
| Peak burst (5-minute window) | 200 jobs/min | 2x sustained for job submission spikes |
| SQS messages consumed per second per task | 1-2 ReceiveMessage calls/sec | Long-poll 20s with batch size 5; overlap with processing |

### 2.2 Concurrency Model

| Parameter | Value | Justification |
|---|---|---|
| Per-task concurrency semaphore | 5 slots | WorkerConfig.concurrency_limit; prevents memory exhaustion |
| Concurrency weight: light jobs | 1 slot | NORMALIZE_RESUME, GENERATE_TARGET_RESUME, IMPORT_JOB_POSTING_URL |
| Concurrency weight: heavy jobs | 2 slots | GENERATE_PORTFOLIO, GENERATE_INTERVIEW_REPORT (LangGraph multi-step) |
| Effective heavy-job concurrency per task | 2 concurrent | 5 slots / 2 weight = 2 heavy jobs max |
| Cluster-wide concurrency at min scale (2 tasks) | 10 slots | 2 tasks x 5 slots |
| Cluster-wide concurrency at max scale (10 tasks) | 50 slots | 10 tasks x 5 slots |

**Acceptance Criteria**:
- Under sustained 100 jobs/min load, cluster processes all messages with SQS `ApproximateAgeOfOldestMessage` remaining below 60 seconds at P95.
- No message waits in queue longer than 300 seconds (visibility timeout) without being consumed.
- Semaphore never exceeded: at most `concurrency_limit` handlers execute simultaneously per task.

---

## 3. Caching Requirements

### 3.1 LangGraph Checkpoint Cache (DynamoDB)

| Aspect | Specification |
|---|---|
| Purpose | Resume interrupted LangGraph workflows (GENERATE_PORTFOLIO, GENERATE_INTERVIEW_REPORT) |
| Cache key | `{graph_name}:{job_id}` (thread_id) |
| TTL | 7 days from last write |
| Invalidation | Automatic via DynamoDB TTL; no manual invalidation needed |
| Hit scenario | Worker crash/restart during multi-step graph; new task resumes from last checkpoint |
| Miss scenario | First execution of a job; cold start |

### 3.2 Bedrock Response Deduplication (Idempotency)

| Aspect | Specification |
|---|---|
| Purpose | Avoid redundant Bedrock invocations on SQS duplicate delivery (BR-AJ-07) |
| Cache key | `input_hash` (SHA-256 of canonical job input) |
| Mechanism | U2's `claim()` returns `ALREADY_TERMINAL` for completed jobs; no local cache needed |
| Worker-side check | LangGraph checkpoint existence check before re-invoking Bedrock |
| Cost savings | Eliminates duplicate Bedrock calls ($0.003-$0.015 per invocation) |

### 3.3 AWS SDK Connection Reuse

| Aspect | Specification |
|---|---|
| Purpose | Amortize TLS handshake and connection setup across messages |
| Mechanism | AWS SDK v3 `NodeHttpHandler` with keep-alive enabled (default) |
| Connection pool size (per service endpoint) | 50 max sockets |
| Keep-alive timeout | 5,000ms |
| Scope | Process-lifetime; shared across all concurrent handlers |

### 3.4 No Application-Level Result Cache

ai-jobs does NOT cache job results locally. Rationale:
- Results are stored by U2 (job-control) as the data owner.
- Worker processes are ephemeral; local caches do not survive scaling events.
- Idempotency is enforced by U2's `claim()` semantics, not worker-side caching.
- DynamoDB checkpoints serve the resumability need, not result caching.

**Acceptance Criteria**:
- DynamoDB checkpoint read latency for resume: P95 < 50ms.
- Duplicate SQS message for completed job: resolved via `claim()` without Bedrock invocation in P99 < 500ms.
- AWS SDK connection reuse rate > 90% under sustained load (measured via custom metric).

---

## 4. Resource Bounds

### 4.1 ECS Task Resource Allocation

| Resource | Limit | Justification |
|---|---|---|
| CPU | 1 vCPU (1024 CPU units) | I/O-bound workload; CPU used for JSON parse/validation only |
| Memory | 2 GB | Node.js heap + 5 concurrent handlers + document buffers (10MB each max) |
| Ephemeral storage | 20 GB (Fargate default) | No local disk usage beyond container image layers |

### 4.2 Memory Budget Per Handler

| Component | Budget | Enforcement |
|---|---|---|
| Document buffer (per handler) | 10 MB max | `max_decompressed_bytes` in SafeFetchPort |
| Bedrock response buffer (per handler) | 2 MB max | 8192 output tokens x ~4 bytes/token + JSON overhead |
| LangGraph graph state (per handler) | 5 MB max | Channel values are references (SnapshotRef), not content |
| Result envelope (per handler) | 1 MB max | Structured JSON with bounded field lengths |
| Overhead (runtime, SDK, logger, OTEL) | 300 MB | Baseline process memory |
| Total per-handler working set | ~18 MB max | 5 handlers x 18MB = 90MB concurrent maximum |
| Total process memory ceiling | 1.5 GB | 300MB base + 90MB handlers + 200MB SDK pools + margin |

### 4.3 Connection Pool Sizes

| Pool | Max Connections | Target |
|---|---|---|
| HTTP to U2 JobExecutionPort (via Node.js Agent) | 10 | 5 concurrent handlers x 2 (claim + heartbeat overlap) |
| AWS SDK SQS endpoint | 5 | 1-2 ReceiveMessage + DeleteMessage/ChangeVisibility |
| AWS SDK Bedrock Runtime endpoint | 10 | Up to 5 concurrent Bedrock invocations |
| AWS SDK DynamoDB endpoint | 10 | Checkpoint writes concurrent with reads |
| AWS SDK S3 endpoint | 10 | Concurrent snapshot reads and report writes |

### 4.4 Node.js Runtime Constraints

| Parameter | Value | Justification |
|---|---|---|
| `--max-old-space-size` | 1536 (MB) | Leave 512MB for new-space, native buffers, OS overhead |
| Event loop lag alert threshold | 100ms | Sustained lag indicates CPU saturation or blocked I/O |
| Garbage collection pause alert | 500ms | Major GC pauses affect heartbeat timing |

**Acceptance Criteria**:
- Process RSS never exceeds 1.8 GB (90% of 2 GB task memory); OOM kill is a Critical incident.
- Event loop lag P95 < 50ms under sustained 100 jobs/min load.
- No handler allocates more than 10 MB for document content.
- Connection pools do not exhaust: socket wait time P95 < 100ms.

---

## 5. Async Processing Requirements

### 5.1 SQS Consumer Loop

| Parameter | Value | Justification |
|---|---|---|
| Long-poll wait time | 20 seconds | Maximum allowed; reduces empty responses and cost |
| Batch size | 5 messages | Matches concurrency_limit for optimal throughput |
| Visibility timeout | 300 seconds | Must exceed max_execution_s of heaviest job type |
| Receive-process overlap | Yes | Next ReceiveMessage issued when semaphore has free slots |
| Graceful shutdown timeout | 60 seconds | Time to finish in-flight handlers before SIGKILL |
| Shutdown behavior | Stop polling; await in-flight handlers; extend visibility for incomplete | No message loss on deploy |

### 5.2 Heartbeat Background Task

| Parameter | Value | Justification |
|---|---|---|
| Heartbeat firing interval | 80% of `heartbeat_interval_s` | Margin for network jitter (BR-AJ-06) |
| Heartbeat timeout | 5 seconds | Fail-fast if U2 unreachable; handler continues |
| Heartbeat retry | 1 retry with 1s delay | Single retry before accepting potential lease expiry |
| Heartbeat concurrency | 1 per active handler | Independent `setInterval` per handler execution |

### 5.3 Message Acknowledgment Timing

| Scenario | Ack Timing | Justification |
|---|---|---|
| Successful completion | After `complete()` returns 2xx | Ensures U2 has recorded the result |
| Non-retryable failure | After `fail()` returns 2xx | Ensures U2 has recorded the failure |
| Retryable failure | Message NOT acked (visibility expires, SQS redelivers) | Leverages SQS retry mechanism |
| Dead-letter decision | After sending to DLQ explicitly | Prevents double-delivery |
| Deadline exceeded | After `fail()` returns 2xx | Fast path; no handler invocation |

### 5.4 Backpressure Mechanism

| Condition | Response | Recovery |
|---|---|---|
| Semaphore full (5 slots occupied) | ReceiveMessage paused; no new messages fetched | Resume when slot freed |
| SQS queue depth > 500 messages | No worker-side action; ECS auto-scaling handles it | Scale-out triggered externally |
| Bedrock throttling (429) sustained | Individual handler retries with SDK backoff; other handlers unaffected | Handler fails after 3 retries; slot freed |
| Memory pressure (RSS > 1.5 GB) | Log warning; no new messages fetched until RSS drops | GC cycle frees memory; resume polling |
| Event loop lag > 200ms sustained | Log warning; reduce batch size to 1 temporarily | Recover when lag drops below 50ms |

**Acceptance Criteria**:
- Under backpressure (all 5 slots occupied), no new SQS messages are received until a slot frees.
- Graceful shutdown completes within 60 seconds with zero message loss for in-flight jobs.
- Heartbeat fires within the configured interval for 99.9% of active handler durations under load.
- No message is acknowledged before its terminal outcome (complete or fail) is confirmed by U2.

---

## 6. Performance Monitoring and Alerting

### 6.1 Custom CloudWatch Metrics

| Metric | Dimensions | Unit | Emission Frequency |
|---|---|---|---|
| `JobProcessingDuration` | JobType, Outcome (success/failure) | Milliseconds | Per job completion |
| `BedrockInvocationLatency` | ModelId, JobType | Milliseconds | Per Bedrock call |
| `InternalOverheadDuration` | JobType | Milliseconds | Per job (total - Bedrock - external) |
| `SemaphoreUtilization` | — | Percent | Every 30 seconds |
| `SQSMessageAge` | — | Seconds | Per message received |
| `HeartbeatSuccess` | — | Count (1/0) | Per heartbeat attempt |
| `EventLoopLag` | — | Milliseconds | Every 10 seconds |
| `ProcessRSSBytes` | — | Bytes | Every 30 seconds |

### 6.2 Alerting Thresholds

| Alert | Condition | Severity | Action |
|---|---|---|---|
| Job latency breach | P95 `JobProcessingDuration` > 2x target for 10 min | Warning | Investigate Bedrock throttling or queue backup |
| Bedrock throttle spike | Throttle rate > 10% over 5 min | Warning | Consider provisioned throughput |
| Memory critical | ProcessRSS > 1.8 GB for 2 min | Critical | Immediate investigation; potential OOM |
| Event loop saturation | Lag P95 > 100ms for 5 min | Warning | Check for CPU-bound operations or blocked I/O |
| Queue aging | `ApproximateAgeOfOldestMessage` > 120s | Warning | Scale-out or investigate stuck handlers |
| Heartbeat failures | > 5% heartbeat failures in 5 min | Warning | Network or U2 health issue |

**Acceptance Criteria**:
- All metrics emit within 60 seconds of the measured event.
- Alerts fire within 2 evaluation periods of threshold breach.
- Zero Critical alerts during sustained 100 jobs/min load test with healthy dependencies.

---

## Review

**Reviewer**: aidlc-quality-agent
**Verdict**: READY — Performance requirements are specific to ai-jobs workload characteristics (SQS consumer, Bedrock-bound, LangGraph checkpoints). Latency budgets separate internal overhead from external Bedrock dependency per NFR-PERF-005. Throughput targets derive from NFR-PERF-001 (10 concurrent AI sessions). Resource bounds match ECS Fargate allocation in tech-stack-decisions.md. All criteria are testable with explicit pass/fail thresholds.
