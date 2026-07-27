# Logical Components — ai-jobs (U5)

## Upstream Coverage

- Consumes: `construction/ai-jobs/functional-design/business-logic-model.md` (service architecture, handler dispatch)
- Consumes: `construction/ai-jobs/functional-design/domain-entities.md` (entities, contracts, configuration)
- Consumes: `construction/ai-jobs/nfr-requirements/security-requirements.md` (SSRF, IAM, audit)
- Consumes: `construction/ai-jobs/nfr-requirements/performance-requirements.md` (caching, connection pools, latency)
- Consumes: `construction/ai-jobs/nfr-requirements/scalability-requirements.md` (stateless, auto-scaling)
- Consumes: `construction/ai-jobs/nfr-requirements/reliability-requirements.md` (circuit breakers, retry, health)
- Consumes: `construction/ai-jobs/nfr-requirements/tech-stack-decisions.md` (TypeScript, Node.js 20, AWS SDK v3)

---

## 1. Logical Component Inventory

```
ai-jobs (single Node.js process)
├── Entrypoint & Lifecycle
│   ├── [C1] Main Bootstrap
│   └── [C2] Lifecycle Manager
├── Message Consumption
│   ├── [C3] SQS Consumer Loop
│   └── [C4] Message Validator
├── Job Orchestration
│   ├── [C5] Message Router
│   ├── [C6] Lease Manager
│   └── [C7] Heartbeat Scheduler
├── Handlers (Business Logic)
│   ├── [C8] Resume Normalisation Handler
│   ├── [C9] Target Resume Generation Handler
│   ├── [C10] Job Posting URL Import Handler
│   ├── [C11] Portfolio Generation Handler
│   └── [C12] Interview Report Handler
├── AI Integration
│   ├── [C13] Bedrock Invoker
│   ├── [C14] Prompt Template Loader
│   └── [C15] Output Schema Validator
├── External Adapters (Ports)
│   ├── [C16] JobExecutionPort HTTP Adapter
│   ├── [C17] DynamoDB Checkpoint Adapter
│   ├── [C18] S3 Snapshot Store Adapter
│   └── [C19] S3 Report Store Adapter
├── Resilience
│   ├── [C20] Circuit Breaker Registry
│   ├── [C21] Retry Engine
│   └── [C22] Weighted Semaphore
├── Observability
│   ├── [C23] Structured Logger
│   ├── [C24] Metrics Emitter
│   └── [C25] Trace Context Propagator
└── Cross-Cutting
    ├── [C26] Error Classifier
    ├── [C27] Configuration Loader
    └── [C28] Health Server (IPC)
```

---

## 2. Component Responsibilities

| ID | Component | Responsibility | Key Dependencies |
|---|---|---|---|
| C1 | Main Bootstrap | Initialize SDK clients, load config, register handlers, start consumer loop | C27, C3, C28 |
| C2 | Lifecycle Manager | Handle SIGTERM, coordinate graceful shutdown, extend visibility for in-flight | C3, C22 |
| C3 | SQS Consumer Loop | Long-poll SQS, manage message dispatch, enforce backpressure via semaphore | C22, C4, C5 |
| C4 | Message Validator | Parse JSON, validate envelope via Zod, validate payload per type | data-contracts schemas |
| C5 | Message Router | Dispatch validated command to correct handler; deadline and schema pre-checks | C6, C7, C8-C12, C26 |
| C6 | Lease Manager | Call claim() via C16; track active leases; handle claim rejection | C16, C20 |
| C7 | Heartbeat Scheduler | Run periodic progress() calls at 80% of interval; cancel on completion | C16 |
| C8 | Resume Normalisation Handler | Fetch document via SafeFetchPort; invoke Bedrock for structured extraction | C13, content-ingestion |
| C9 | Target Resume Gen Handler | Load snapshots; invoke Bedrock for tailored resume | C13, C18 |
| C10 | Job Posting Import Handler | Delegate to content-ingestion JobPostingUrlImporter | content-ingestion |
| C11 | Portfolio Generation Handler | Run LangGraph portfolio graph with DynamoDB checkpointing | C13, C17, LangGraph |
| C12 | Interview Report Handler | Run LangGraph report graph; store full report to S3 | C13, C17, C18, C19 |
| C13 | Bedrock Invoker | Invoke Bedrock Converse API; handle repair loop; measure latency | C14, C15, C20, C21 |
| C14 | Prompt Template Loader | Load versioned prompt templates from code; build message arrays | Bundled templates |
| C15 | Output Schema Validator | Validate Bedrock JSON output against Zod schemas; report repair needs | Zod schemas |
| C16 | JobExecutionPort HTTP Adapter | HTTP client for U2 (claim, progress, complete, fail); IAM SigV4 signing | C20, C21 |
| C17 | DynamoDB Checkpoint Adapter | LangGraph DynamoDBSaver configuration; table access | C20 |
| C18 | S3 Snapshot Store Adapter | Read immutable input snapshots from S3; verify content_hash | AWS SDK S3 |
| C19 | S3 Report Store Adapter | Write generated reports to S3 with SSE-KMS encryption | AWS SDK S3 |
| C20 | Circuit Breaker Registry | Manage per-dependency circuit breakers (U2, Bedrock Haiku, Bedrock Sonnet, DynamoDB) | C24 |
| C21 | Retry Engine | Execute operations with configurable backoff; respect budgets | C20, C24 |
| C22 | Weighted Semaphore | Enforce per-task concurrency limit with job-type weights | None |
| C23 | Structured Logger | Pino-based JSON logging with PII redaction and correlation context | pino |
| C24 | Metrics Emitter | OpenTelemetry metrics (histograms, gauges, counters) | OTEL SDK |
| C25 | Trace Context Propagator | Propagate correlation_id through all operations; X-Ray compatible | OTEL SDK |
| C26 | Error Classifier | Map exceptions to AppError codes; determine retryability | Error catalog |
| C27 | Configuration Loader | Load WorkerConfig and JobTypeConfig from environment variables | None |
| C28 | Health Server (IPC) | Unix domain socket for healthcheck.mjs; touch poll timestamp file | None |

---

## 3. Service Boundaries and Inter-Component Contracts

### 3.1 External Service Boundaries

```
┌─────────────────────────────────────────────────────────────────────┐
│  ai-jobs Process Boundary                                            │
│                                                                     │
│  INBOUND (pull-only):                                               │
│    SQS ←── [C3] polls via ReceiveMessage                            │
│                                                                     │
│  OUTBOUND:                                                          │
│    [C16] ──→ U2 JobExecutionPort (ALB/HTTPS, IAM SigV4)            │
│    [C13] ──→ Bedrock Runtime (VPC Endpoint, IAM)                    │
│    [C17] ──→ DynamoDB (VPC Gateway Endpoint, IAM)                   │
│    [C18] ──→ S3 Snapshot Bucket (VPC Gateway Endpoint, IAM)         │
│    [C19] ──→ S3 Report Bucket (VPC Gateway Endpoint, IAM)           │
│    [SafeFetchPort] ──→ External URLs (NAT Gateway, HTTPS only)      │
│    [ADOT Sidecar] ──→ X-Ray, CloudWatch (VPC Endpoints)            │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

### 3.2 Internal Contracts (Typed Interfaces)

```typescript
// Contracts between internal components

// C3 → C5: Message dispatch contract
interface MessageDispatch {
  command: JobCommand;          // Validated by C4
  receiptHandle: string;       // For ack/nack
  receiveCount: number;        // For retry budget check
}

// C5 → C8-C12: Handler contract
interface JobHandler {
  readonly jobType: JobType;
  readonly concurrencyWeight: number;
  handle(lease: JobLease, payload: unknown): Promise<JobResultEnvelope>;
}

// C6 → C16: Lease operations contract
interface LeaseOperations {
  claim(request: ClaimRequest): Promise<Result<JobLease, AppError>>;
  progress(lease: JobLease, update: JobProgress): Promise<Result<void, AppError>>;
  complete(lease: JobLease, result: JobResultEnvelope): Promise<Result<void, AppError>>;
  fail(lease: JobLease, error: AppError): Promise<Result<void, AppError>>;
}

// C13 → Bedrock: AI invocation contract
interface AiInvoker {
  invoke(request: AiInvocationRequest): Promise<Result<StructuredOutput, AppError>>;
}

interface AiInvocationRequest {
  capability: string;
  promptVersion: string;
  inputText: string;
  outputSchema: z.ZodType;
  maxRepairAttempts: number;
  modelOverride?: string;
}
```

---

## 4. Failure Domain Analysis

### 4.1 Failure Domains

| Domain | Components | Shared Failure Mode | Isolation Boundary |
|---|---|---|---|
| SQS Connectivity | C3 | SQS endpoint unavailable | Process-level (entire consumer stops) |
| U2 Connectivity | C5, C6, C7, C16 | ALB/U2 unreachable | Circuit breaker C20 (per-task) |
| Bedrock Haiku | C8, C10, C13 | Haiku model unavailable | Circuit breaker (per-model) |
| Bedrock Sonnet | C9, C11, C12, C13 | Sonnet model unavailable | Circuit breaker (per-model) |
| DynamoDB | C11, C12, C17 | Checkpoint writes fail | Circuit breaker (graceful degradation) |
| S3 Snapshots | C8, C9, C12, C18 | Snapshot read fails | Per-job failure (non-contagious) |
| S3 Reports | C12, C19 | Report write fails | Per-job failure (retryable) |
| External Network | C10, SafeFetchPort | NAT Gateway failure | Only URL import jobs affected |
| Process Health | C28, all | OOM, event loop blocked | ECS replaces entire task |

### 4.2 What Fails Together

| Trigger | Components Affected | Components Unaffected |
|---|---|---|
| U2 down | C5 (cannot route), C6 (cannot claim), C7 (heartbeat fails) | C3 (still polls), C13 (Bedrock OK) |
| Bedrock Haiku down | C8 (resume norm), C10 (extraction) | C11 (portfolio uses Sonnet), C12 (report uses Sonnet) |
| Bedrock Sonnet down | C9 (target resume), C11 (portfolio), C12 (report) | C8 (uses Haiku), C10 (uses Haiku) |
| DynamoDB down | C11 (loses checkpointing), C12 (loses checkpointing) | C8, C9, C10 (no DynamoDB dependency) |
| OOM Kill | ALL (process dies) | ADOT sidecar (separate container) |
| Single handler crash | Only that handler's message | All other concurrent handlers |

### 4.3 Isolation Mechanisms

| Mechanism | Protects Against | Implementation |
|---|---|---|
| Weighted Semaphore (C22) | One handler exhausting all resources | Max 5 slots; heavy jobs consume 2 |
| Circuit Breakers (C20) | Cascade from failed dependency | Per-dependency state machine |
| Error Classification (C26) | Retry of non-retryable errors | Deterministic error→code mapping |
| Memory bounds | OOM from large documents | SafeFetchPort max 10 MB; handler memory budget |
| Execution timeout | Runaway handler blocking slot | max_execution_s per job type |
| Process isolation | Handler exception killing process | try/catch at message handler boundary |

---

## 5. Blast Radius Mapping

### 5.1 If ai-jobs Process Crashes

| Affected | Impact | Recovery |
|---|---|---|
| In-flight messages (up to 5) | Delayed by visibility timeout (300s) | SQS redelivers; LangGraph resumes from checkpoint |
| Active leases in U2 | Heartbeat stops; U2 reclaims after interval | U2 marks lease expired; next worker re-claims |
| DynamoDB checkpoints | Last completed step preserved | Resume on next attempt |
| Users | Job status shows "processing" longer than expected | Eventually completes or fails (transparent) |
| U2 (job-control) | Zero impact (decoupled by SQS) | N/A |
| Other services | Zero impact | N/A |

### 5.2 If U2 (Job-Control) Crashes

| Affected | Impact | Recovery |
|---|---|---|
| ai-jobs (this service) | Circuit breaker opens; messages nacked; queue grows | Auto-recovery when U2 returns |
| SQS queue | Messages accumulate (14-day retention) | Drains when U2 recovers |
| Users | Cannot submit new jobs; existing jobs delayed | U2 recovery restores full function |
| DLQ | May receive messages if max retries exceeded during outage | Operator replays after recovery |

### 5.3 If Bedrock Is Unavailable

| Affected | Impact | Recovery |
|---|---|---|
| All AI-dependent handlers (C8-C12) | Jobs fail with DEPENDENCY_BEDROCK_ERROR | SQS retry; eventual DLQ |
| DynamoDB checkpoints | No new writes (no progress to checkpoint) | N/A |
| U2 | Receives fail() calls for each affected job | Retriggers jobs when informed of recovery |
| Users | AI features unavailable; jobs queued for retry | Transparent retry or DLQ notification |
| Queue depth | Grows (jobs fail and redeliver) | Auto-scaling adds tasks (but they also fail) |

---

## 6. Shared Resource Identification

### 6.1 Shared Resources

| Resource | Shared Between | Contention Risk | Mitigation |
|---|---|---|---|
| AWS SDK HTTPS Connection Pool | All components using AWS services | Pool exhaustion under high concurrency | 50 max sockets; per-endpoint limits |
| Node.js Event Loop | All async operations | CPU-bound ops blocking I/O | No CPU-heavy work; all I/O is async |
| Process Memory (2 GB) | All concurrent handlers + SDK + runtime | OOM if handlers hold large buffers | 10 MB cap per handler; 1.5 GB RSS threshold |
| Weighted Semaphore (5 slots) | All handler types compete for slots | Heavy jobs (2 slots) may starve light jobs | Accept trade-off; at most 2 heavy concurrent |
| U2 HTTP Connection Pool (10) | Claim, progress, complete, fail calls | Heartbeat competing with result delivery | Separate heartbeat timeout (5s) from result delivery (10s) |
| DynamoDB Table (shared with all tasks) | All ECS tasks write checkpoints | DynamoDB throttling under high write | On-demand capacity; UUID keys prevent hot partitions |
| SQS Queue (single) | All ECS tasks consume from same queue | No contention (SQS distributes) | Standard queue handles 3000+ msg/sec |

### 6.2 Resource Isolation Between Tasks

| Resource | Isolation Level | Mechanism |
|---|---|---|
| CPU | Hard isolation per task | Fargate 1 vCPU per task |
| Memory | Hard isolation per task | Fargate 2 GB per task |
| Network | Shared VPC but task-level security group | ENI per task |
| Connection pools | Per-task (in-process) | Not shared across tasks |
| Semaphore | Per-task (in-process) | Each task manages own concurrency |
| Circuit breaker state | Per-task (in-process) | Independent failure tracking |

---

## 7. NFR Pattern Placement

### 7.1 Where Circuit Breakers Go

```
C3 (SQS Consumer Loop)
  │
  └─ C5 (Message Router)
       │
       ├─ [CB: U2] ─── C6 (Lease Manager) ─── C16 (JobExecutionPort Adapter)
       │                C7 (Heartbeat)     ─── C16 (through CB)
       │
       └─ Handler (C8-C12)
            │
            ├─ [CB: Bedrock-Haiku] ─── C13 (Bedrock Invoker, Haiku model)
            ├─ [CB: Bedrock-Sonnet] ── C13 (Bedrock Invoker, Sonnet model)
            └─ [CB: DynamoDB] ──────── C17 (Checkpoint Adapter)
```

### 7.2 Where Retry Logic Goes

| Component | Retry Owner | Strategy |
|---|---|---|
| C13 (Bedrock Invoker) | C21 (Retry Engine) | 3 attempts, exponential backoff, full jitter |
| C13 (Output Repair) | C13 internally | 2 repair attempts (BR-AJ-12) |
| C16 (JobExecutionPort) | C21 (Retry Engine) | 2 attempts, 200ms base, full jitter |
| C17 (DynamoDB) | AWS SDK built-in | 3 attempts, SDK exponential |
| C18/C19 (S3) | AWS SDK built-in | 3 attempts, SDK exponential |
| SQS message redelivery | SQS service (external) | Visibility timeout expiry (300s) |

### 7.3 Where Auth Checks Go

| Check | Component | Mechanism |
|---|---|---|
| Service identity | C1 (Bootstrap) | IAM task role loaded at startup |
| Request signing | C16 (JobExecutionPort Adapter) | IAM SigV4 on every HTTP request |
| Domain allowlist | SafeFetchPort (content-ingestion) | Policy-based URL validation |
| IP blocklist | SafeFetchPort (content-ingestion) | DNS resolution validation |
| Scope verification | C6 (Lease Manager) | ServicePrincipal.scopes checked before claim |

### 7.4 Where Caching Goes

| Cache | Component | Purpose |
|---|---|---|
| LangGraph Checkpoints | C17 (DynamoDB Adapter) | Resume interrupted workflows |
| Connection Pool | C1 (Bootstrap, shared Agent) | Amortize TLS handshake |
| Prompt Templates | C14 (loaded once at boot) | Avoid re-reading templates per invocation |
| Configuration | C27 (loaded once at boot) | Immutable per deploy |

### 7.5 Where Observability Goes

| Concern | Component | Mechanism |
|---|---|---|
| Structured logging | C23 (every component calls logger) | pino JSON with correlation_id context |
| Distributed tracing | C25 (wraps all async operations) | OpenTelemetry spans; X-Ray propagation |
| Metrics | C24 (key operations emit metrics) | OTEL histograms and counters |
| Health | C28 (probed by ECS) | IPC socket + poll timestamp + memory check |
| Latency tracking | C13, C16, C18, C19 | Per-operation timing in span attributes |

---

## 8. Component Interaction Diagram

```
┌──────────────────────────────────────────────────────────────────────────┐
│  ai-jobs Process                                                          │
│                                                                          │
│  ┌─────┐  poll   ┌─────┐ validate ┌─────┐ dispatch ┌──────────────────┐ │
│  │ C3  │────────>│ C4  │────────> │ C5  │────────> │ C8/C9/C10/C11/C12│ │
│  │ SQS │<──ack── │Valid.│         │Route│          │    Handlers      │ │
│  │Loop │         └─────┘         │     │          └───────┬──────────┘ │
│  └──┬──┘                         └──┬──┘                  │            │
│     │                                │                     │            │
│     │ ┌─────┐                  ┌────┴────┐           ┌────┴────┐       │
│     │ │ C22 │ ← semaphore ──> │ C6 Lease│           │ C13     │       │
│     │ │ Sem │                  │ Manager │           │ Bedrock │       │
│     │ └─────┘                  └────┬────┘           │ Invoker │       │
│     │                               │                └────┬────┘       │
│     │                          ┌────┴────┐                │            │
│     │                          │ C7 Heart│           ┌────┴────┐       │
│     │                          │ beat    │           │ C15 Out │       │
│     │                          └────┬────┘           │ Validate│       │
│     │                               │                └─────────┘       │
│     │                               │                                  │
│  ───┼───────────────────────────────┼──────────────────────────────── │
│     │  ADAPTERS (outbound only)     │                                  │
│     │                               │                                  │
│     │  ┌─────┐  ┌─────┐  ┌─────┐  ┌┴────┐                           │
│     │  │ C17 │  │ C18 │  │ C19 │  │ C16 │                           │
│     │  │DynDB│  │S3 In│  │S3Out│  │U2   │                           │
│     │  └──┬──┘  └──┬──┘  └──┬──┘  └──┬──┘                           │
│  ───┼─────┼────────┼────────┼────────┼──── CIRCUIT BREAKERS (C20) ── │
│     │     │        │        │        │                                │
└─────┼─────┼────────┼────────┼────────┼────────────────────────────────┘
      │     │        │        │        │
      v     v        v        v        v
    [SQS] [DDB]    [S3]     [S3]    [ALB/U2]
```

---

## 9. Dependency Direction Rules

All dependencies flow INWARD (adapters depend on domain, not vice versa):

1. Handlers (C8-C12) depend on PORT INTERFACES, not concrete adapters
2. C16 (HTTP adapter) implements the LeaseOperations interface
3. C17 (DynamoDB adapter) implements LangGraph's Checkpointer interface
4. C13 (Bedrock Invoker) depends on AiInvoker interface; adapter wraps AWS SDK
5. Circuit breakers (C20) wrap adapters transparently; handlers are unaware
6. Retry logic (C21) wraps individual operations; callers see simple async functions

This hexagonal architecture ensures testability: unit tests mock port interfaces without AWS SDK.
