# Logical Components -- job-control

## Upstream Coverage

| Artifact | Path |
|---|---|
| Business Logic Model | `construction/job-control/functional-design/business-logic-model.md` |
| Domain Entities | `construction/job-control/functional-design/domain-entities.md` |
| Security Requirements | `construction/job-control/nfr-requirements/security-requirements.md` |
| Performance Requirements | `construction/job-control/nfr-requirements/performance-requirements.md` |
| Reliability Requirements | `construction/job-control/nfr-requirements/reliability-requirements.md` |
| Scalability Requirements | `construction/job-control/nfr-requirements/scalability-requirements.md` |
| Tech Stack Decisions | `construction/job-control/nfr-requirements/tech-stack-decisions.md` |

---

## 1. Logical Component Inventory

### 1.1 Component Map

```
job-control (NestJS Module)
|
+-- [HTTP Layer]
|   +-- JobApplicationController      (user-facing REST API)
|   +-- JobExecutionController         (service-facing REST API)
|   +-- JobAdminController             (operator REST API)
|
+-- [Auth Layer]
|   +-- JwtAuthGuard                   (user token validation)
|   +-- ServiceAuthGuard               (service token validation)
|   +-- RolesGuard                     (scope-based access control)
|
+-- [Application Layer]
|   +-- JobSubmissionService           (create job orchestration)
|   +-- JobQueryService                (read operations)
|   +-- JobCancellationService         (cancel orchestration)
|   +-- JobExecutionService            (worker lease/complete/fail)
|   +-- DlqResolutionService           (operator DLQ workflows)
|
+-- [Domain Layer]
|   +-- AsyncJobAggregate              (state machine + invariants)
|   +-- JobTypeConfigProvider          (immutable configuration)
|   +-- IdempotencyService             (dedup enforcement)
|
+-- [Infrastructure Layer]
|   +-- JobRepository                  (async_job CRUD + CAS)
|   +-- OutboxRepository               (job_outbox CRUD)
|   +-- EventLogRepository             (job_event_log append)
|   +-- DlqRecordRepository            (job_dlq_record CRUD)
|   +-- SqsClient                      (AWS SQS wrapper)
|   +-- S3Client                       (large payload storage)
|
+-- [Background Processes]
|   +-- OutboxRelayService             (2s polling, SQS dispatch)
|   +-- LeaseExpiryReconciler          (30s scan, expired lease recovery)
|   +-- DlqReconciler                  (60s poll, DLQ ingestion)
|
+-- [Cross-Cutting]
|   +-- SqsCircuitBreaker             (per-queue circuit breaker)
|   +-- DbCircuitBreaker              (database circuit breaker)
|   +-- CorrelationInterceptor        (propagate/generate correlation IDs)
|   +-- GlobalExceptionFilter         (error envelope + sanitization)
|   +-- TracingInterceptor            (OpenTelemetry span creation)
|   +-- MetricsService                (CloudWatch custom metrics)
|   +-- SecretsProvider               (Secrets Manager integration)
|   +-- HealthController              (liveness/readiness/detailed)
```

### 1.2 Component Responsibility Matrix

| Component | Primary Responsibility | Secondary Responsibility |
|---|---|---|
| JobApplicationController | HTTP routing for user-facing job API | Request DTO validation via ValidationPipe |
| JobExecutionController | HTTP routing for worker execution port | Lease token extraction and validation routing |
| JobAdminController | HTTP routing for operator/admin endpoints | Admin scope enforcement |
| JwtAuthGuard | User JWT signature/expiry/audience verification | Claims extraction to request context |
| ServiceAuthGuard | Service token scope validation | Reject user tokens on execution endpoints |
| RolesGuard | Scope-based access control | Combine with auth guards for layered authz |
| JobSubmissionService | Orchestrate atomic job creation (DB + outbox) | Idempotency check, payload validation delegation |
| JobQueryService | Tenant-scoped job status and list queries | Response projection (hide internal fields) |
| JobCancellationService | Cancel orchestration (pre-relay/queued/running) | Ownership verification before CAS |
| JobExecutionService | Lease management (claim/heartbeat/complete/fail) | Retry eligibility determination |
| DlqResolutionService | Operator DLQ resolution workflows | Requeue/abandon/manual-fix state transitions |
| AsyncJobAggregate | State machine enforcement + invariant validation | CAS condition generation |
| JobTypeConfigProvider | Immutable per-type configuration | Zero-cost config lookups (in-memory map) |
| IdempotencyService | Dedup via partial unique index check | Idempotent response return for duplicate requests |
| JobRepository | async_job table access with CAS | Tenant-scoped query building |
| OutboxRepository | job_outbox CRUD with row locking | SKIP LOCKED coordination for multi-instance |
| EventLogRepository | Append-only event insertion | Correlation-based query for debugging |
| DlqRecordRepository | DLQ record lifecycle | Unresolved record queries for operator UI |
| SqsClient | SQS SendMessage/ReceiveMessage/Delete | Batch operations, response parsing |
| S3Client | Large payload PUT/GET (claim-check pattern) | Lifecycle-managed cleanup |
| OutboxRelayService | Poll outbox, send to SQS, update state | Circuit breaker integration, batch processing |
| LeaseExpiryReconciler | Detect expired leases, transition state | Retry scheduling for expired jobs |
| DlqReconciler | Ingest SQS DLQ messages to DB | Create DLQ records, update job state |
| SqsCircuitBreaker | Per-queue failure isolation | State transition metrics emission |
| DbCircuitBreaker | Database failure detection + fail-fast | Health probe during half-open state |
| CorrelationInterceptor | Generate/propagate X-Correlation-ID header | Set correlation on request context |
| GlobalExceptionFilter | Map exceptions to safe error envelopes | Suppress stack traces and internal details |
| TracingInterceptor | Create OpenTelemetry spans per request | Attach job.type, operation, tenant attributes |
| MetricsService | Emit custom CloudWatch metrics | Pool stats, outbox depth, circuit breaker state |
| SecretsProvider | Fetch DB credentials from Secrets Manager | Handle rotation (re-fetch on auth failure) |
| HealthController | Liveness/readiness/detailed endpoints | Dependency health aggregation |

---

## 2. Service Boundaries and Inter-Component Contracts

### 2.1 Internal Contracts (Within job-control Module)

```
Controller -> Application Service
  Contract: Validated DTO + AuthenticatedUser context
  Returns: Domain result or throws typed exception
  Example: JobApplicationController.submit(SubmitJobDto, AuthenticatedUser) -> AsyncJobSnapshot

Application Service -> Domain Aggregate
  Contract: Domain command with business parameters
  Returns: State transition result or invariant violation
  Example: AsyncJobAggregate.create(CreateJobCommand) -> AsyncJob

Application Service -> Repository
  Contract: Typed query/mutation with tenant scope
  Returns: Entity or null (not found)
  Example: JobRepository.findByIdForTenant(jobId, tenantId) -> AsyncJob | null

Application Service -> Repository (CAS)
  Contract: Entity + expected version + new state
  Returns: success (true) or conflict (false)
  Example: JobRepository.casUpdate(jobId, version, updates) -> boolean

Background Process -> Repository
  Contract: Batch query with FOR UPDATE SKIP LOCKED
  Returns: Array of locked entries
  Example: OutboxRepository.claimPendingBatch(taskId, limit) -> OutboxEntry[]

Background Process -> SqsClient
  Contract: Queue URL + message body + dedup/group IDs
  Returns: MessageId or throws SQS error
  Example: SqsClient.sendMessage(params) -> { MessageId }
```

### 2.2 External Contracts (Cross-Unit Boundaries)

| Direction | Contract | Protocol | Auth |
|---|---|---|---|
| User -> job-control | REST API (JobApplication surface) | HTTPS via ALB | User JWT (Cognito) |
| Worker -> job-control | REST API (JobExecutionPort surface) | HTTPS via ALB | Service token (execute:jobs scope) |
| Interview-runtime -> job-control | REST API (submitInterviewReport) | HTTPS via ALB | Service token (submit:interview-report scope) |
| job-control -> SQS | AWS SDK (SendMessage) | HTTPS via VPC endpoint | ECS task IAM role |
| job-control -> RDS | PostgreSQL wire protocol | TLS via private subnet | DB user/password (Secrets Manager) |
| job-control -> S3 | AWS SDK (PutObject/GetObject) | HTTPS via gateway endpoint | ECS task IAM role |
| Operator -> job-control | REST API (DLQ resolution) | HTTPS via ALB | User JWT with operator:jobs scope |

### 2.3 Event Contracts (Outbound)

| Event | Destination | Schema | Consumer |
|---|---|---|---|
| job.completed | CloudWatch Logs + EventBridge | `{ jobId, jobType, tenantId, durationMs, result_summary }` | Analytics, notification service |
| job.failed | CloudWatch Logs + EventBridge | `{ jobId, jobType, tenantId, errorCode, attemptCount }` | Alert system, retry dashboard |
| dlq.record.created | CloudWatch Logs + EventBridge | `{ jobId, jobType, failureReason }` | Operator dashboard, alert |

---

## 3. Failure Domain Analysis

### 3.1 Failure Domains

```
+---------------------------------------------------+
| Failure Domain A: HTTP Request Processing         |
|                                                   |
|  JobApplicationController                         |
|  JobExecutionController                           |
|  JobAdminController                               |
|  JwtAuthGuard / ServiceAuthGuard / RolesGuard     |
|  JobSubmissionService                             |
|  JobQueryService                                  |
|  JobCancellationService                           |
|  JobExecutionService                              |
|  DlqResolutionService                             |
|  AsyncJobAggregate                                |
|  JobRepository (request path)                     |
|  EventLogRepository (request path)                |
|  DbCircuitBreaker                                 |
|  CorrelationInterceptor                           |
|  GlobalExceptionFilter                            |
|  TracingInterceptor                               |
|                                                   |
|  Shared resource: PostgreSQL pool (15 of 20 conn) |
|  Failure impact: User/service requests fail       |
|  Isolation: Circuit breaker fail-fast on DB issue |
+---------------------------------------------------+

+---------------------------------------------------+
| Failure Domain B: Outbox Relay                    |
|                                                   |
|  OutboxRelayService                               |
|  OutboxRepository                                 |
|  SqsClient (SendMessage)                          |
|  SqsCircuitBreaker (per-queue)                    |
|  JobRepository (status update to QUEUED)          |
|                                                   |
|  Shared resource: PostgreSQL pool (3 of 20 conn)  |
|  Shared resource: SQS FIFO queues                 |
|  Failure impact: Job dispatch delayed             |
|  Isolation: try/catch per cycle; next cycle runs  |
+---------------------------------------------------+

+---------------------------------------------------+
| Failure Domain C: Lease Expiry Reconciler         |
|                                                   |
|  LeaseExpiryReconciler                            |
|  JobRepository (lease scan + CAS update)          |
|  EventLogRepository (transition events)           |
|                                                   |
|  Shared resource: PostgreSQL pool (1 of 20 conn)  |
|  Failure impact: Expired leases not reclaimed     |
|  Isolation: try/catch; self-heals next 30s cycle  |
+---------------------------------------------------+

+---------------------------------------------------+
| Failure Domain D: DLQ Reconciler                  |
|                                                   |
|  DlqReconciler                                    |
|  SqsClient (ReceiveMessage, DeleteMessage)        |
|  DlqRecordRepository                              |
|  JobRepository (status update to FAILED)          |
|                                                   |
|  Shared resource: PostgreSQL pool (1 of 20 conn)  |
|  Shared resource: SQS DLQ queues                  |
|  Failure impact: DLQ messages unprocessed (temp)  |
|  Isolation: try/catch; retries next 60s cycle     |
+---------------------------------------------------+
```

### 3.2 Cross-Domain Failure Propagation Prevention

| From Domain | To Domain | Prevention Mechanism |
|---|---|---|
| B (Outbox Relay) -> A (HTTP) | Relay error crashes process | try/catch wraps entire relay cycle; unhandled exceptions logged, next cycle proceeds |
| C (Lease Reconciler) -> A (HTTP) | Reconciler holds connections | statement_timeout: 10s; max 1 connection budgeted |
| D (DLQ Reconciler) -> A (HTTP) | DLQ processing blocks pool | statement_timeout: 10s; max 1 connection budgeted |
| A (HTTP) -> B (Outbox Relay) | Pool exhaustion starves relay | Relay uses SKIP LOCKED (no waiting); 3-connection budget reserved |
| External (SQS) -> B (Relay) | SQS timeout blocks relay cycle | Circuit breaker opens after 5 failures; relay skips that queue |
| External (RDS) -> All | DB unavailable | Circuit breaker: fail-fast 503 for HTTP; skip cycle for background |

---

## 4. Blast Radius Mapping

### 4.1 Component Failure Impact

| Failed Component | Direct Impact | Indirect Impact | Blast Radius |
|---|---|---|---|
| JobApplicationController | User submissions and queries fail | None (other surfaces unaffected) | Small: user API only |
| JobExecutionController | Workers cannot claim/complete/fail jobs | Jobs stuck in QUEUED until lease expires | Medium: worker operations |
| JobSubmissionService | New job creation fails | No new outbox entries; existing relay continues | Small: new submissions only |
| JobRepository | All read/write operations fail | All services depending on job data | Large: entire module |
| OutboxRelayService | Jobs not dispatched to SQS | Workers idle; jobs pile up in QUEUE_PENDING | Medium: dispatch pipeline |
| LeaseExpiryReconciler | Expired leases not reclaimed | Jobs stuck in RUNNING past lease; workers may complete anyway | Small: self-heals |
| DlqReconciler | DLQ messages untracked | Messages accumulate on SQS DLQ | Small: operator workflow only |
| SqsCircuitBreaker | N/A (failure isolation component) | Without it: relay retries indefinitely, wastes resources | Infrastructure: no direct blast |
| DbCircuitBreaker | N/A (failure isolation component) | Without it: pool exhaustion cascades to all domains | Infrastructure: no direct blast |
| PostgreSQL (RDS) | All operations fail | Entire module unavailable | Critical: total outage |
| SQS (all queues) | Relay cannot dispatch | Jobs accumulate; no processing | Large: dispatch + workers |
| SQS (single queue) | Relay cannot dispatch for one type | Only that job type affected | Small: single type |

### 4.2 Cascading Failure Scenarios

**Scenario 1: Pool Exhaustion Cascade**

```
Trigger: Slow DB queries (missing index or lock contention)
  |
  v Pool connections held longer
  v Pool waiting count increases
  v HTTP requests queue for pool acquisition (5s timeout)
  v Some requests timeout -> 503
  v Outbox relay competes for connections
  v Relay slowed -> outbox depth grows
  |
  PREVENTION:
  - statement_timeout: 10s (kill slow queries)
  - Reserved connection budget: relay=3, reconcilers=2
  - Pool waiting alarm -> scale-out
  - DB circuit breaker: if 3 timeouts -> fail-fast (stop pool pressure)
```

**Scenario 2: SQS Failure Cascade**

```
Trigger: SQS service degradation (high latency or errors)
  |
  v Outbox relay attempts timeout or fail
  v Relay retry loop consumes cycles
  v After 5 failures: circuit OPEN per affected queue
  |
  NO CASCADE:
  - Circuit breaker prevents infinite retry (resource waste)
  - HTTP submissions succeed (outbox pattern decouples)
  - Healthy queues unaffected (per-queue breaker)
  - Outbox entries preserved in DB (durable)
  - Auto-recovery when SQS returns
```

---

## 5. Shared Resource Identification

### 5.1 Shared Resources

| Resource | Consumers | Contention Risk | Mitigation |
|---|---|---|---|
| PostgreSQL connection pool (20 max) | HTTP handlers (15), Outbox relay (3), Lease reconciler (1), DLQ reconciler (1) | High under load: 50 RPS + 3 background processes | Budget allocation; statement_timeout; scale-out distributes load |
| SQS FIFO queues (3) | Outbox relay (producer), External workers (consumers) | Low: 300 msg/s per queue capacity vs ~50 msg/s demand | Per-queue circuit breaker; batching available |
| RDS CPU/IOPS | All DB operations | Medium at scale: CAS writes + index scans | gp3 baseline 3000 IOPS; RDS instance upgrade trigger at 60% CPU |
| CloudWatch Logs | All components (structured logging) | Low: async emission via ADOT | PutLogEvents batched; no blocking |
| ECS task vCPU (0.5) | HTTP + all background processes | Medium: relay + reconcilers share CPU with request handling | CPU alarm at 60% -> scale-out |
| ECS task memory (1 GB) | Node.js heap (512 MB) + OS overhead (512 MB) | Low: job payloads capped at 256 KB; max 50 concurrent in relay | OOM protection via Fargate hard limit |

### 5.2 Resource Isolation Strategy

```typescript
// Connection pool budget enforcement
class PoolBudgetManager {
  private readonly requestBudget = 15;
  private readonly relayBudget = 3;
  private readonly reconcilerBudget = 2;

  // Relay and reconcilers check available budget before acquiring
  async acquireForRelay(): Promise<PoolClient> {
    const available = this.pool.idleCount;
    const relayActive = this.relayActiveCount;
    if (relayActive >= this.relayBudget) {
      // Skip this cycle; don't starve HTTP handlers
      throw new BudgetExceededError('relay');
    }
    return this.pool.connect();
  }
}
```

---

## 6. NFR Pattern Placement

### 6.1 Pattern-to-Component Mapping

| NFR Pattern | Placed At | Rationale |
|---|---|---|
| **Circuit Breaker (DB)** | DbCircuitBreaker (wraps pool.connect) | Protects all consumers from cascading pool exhaustion during RDS failover |
| **Circuit Breaker (SQS)** | SqsCircuitBreaker (wraps SqsClient.send) | Per-queue isolation; prevents relay from wasting cycles on unavailable queue |
| **Retry (DB connection)** | JobRepository (wrapper around pool operations) | Transparent reconnection on failover; limited to 3 attempts |
| **Retry (CAS conflict)** | JobSubmissionService, JobExecutionService | Business-level: re-read state, re-evaluate, retry once |
| **Retry (SQS SDK)** | AWS SDK built-in (3 retries, exponential backoff) | Network-level transient failures |
| **Rate Limiting** | API Gateway or ALB WAF rules (external to this module) | Per-tenant 100 RPS cap; module receives only accepted traffic |
| **Auth Check (User)** | JwtAuthGuard (controller level) | First check in pipeline; rejects before business logic |
| **Auth Check (Service)** | ServiceAuthGuard (controller level) | Separate pipeline for execution port |
| **Tenant Scoping** | JobRepository (every query method) | Defense in depth: even if guard bypassed, queries are scoped |
| **CAS (Optimistic Lock)** | AsyncJobAggregate + JobRepository | State machine integrity; prevents concurrent mutation |
| **Correlation Propagation** | CorrelationInterceptor (global) | Attaches to every request; flows to logs, spans, events |
| **Error Sanitization** | GlobalExceptionFilter (global) | Last line of defense; no internal details leak |
| **Input Validation** | ValidationPipe (global) + custom validators | First processing step after auth; reject malformed input early |
| **Health Checks** | HealthController (dedicated endpoints) | ALB integration: liveness (ECS restart), readiness (traffic routing) |
| **Graceful Shutdown** | AppModule.onApplicationShutdown | Ordered: stop accepting -> drain -> close pools -> exit |
| **Structured Logging** | All components (via NestJS Logger + OpenTelemetry) | Uniform format; correlation ID on every log line |
| **Metrics Emission** | MetricsService (scheduled + event-driven) | Custom CloudWatch metrics for scaling decisions |
| **Tracing** | TracingInterceptor + auto-instrumentation | Spans for every HTTP handler + DB query + SQS call |

### 6.2 Request Flow with NFR Patterns

```
Client Request
  |
  [1. TLS Termination] .............. ALB
  [2. Rate Limiting] ................ ALB/WAF
  |
  v NestJS Pipeline
  |
  [3. Correlation ID] ............... CorrelationInterceptor (generate/propagate)
  [4. Tracing Span] ................. TracingInterceptor (start span)
  [5. Authentication] ............... JwtAuthGuard (JWT verify)
  [6. Authorization] ................ RolesGuard (scope check)
  [7. Input Validation] ............. ValidationPipe (DTO validation)
  |
  v Controller -> Application Service
  |
  [8. Tenant Scoping] ............... Repository layer (WHERE tenant_id=?)
  [9. Circuit Breaker Check] ........ DbCircuitBreaker (is DB available?)
  [10. Connection Acquire] ........... Pool (with 5s timeout)
  [11. CAS Operation] ................ AsyncJobAggregate + versioned UPDATE
  [12. Event Log Append] ............. EventLogRepository (audit trail)
  |
  v Response
  |
  [13. Error Sanitization] ........... GlobalExceptionFilter (if error)
  [14. Tracing Span End] ............. TracingInterceptor (close span)
  [15. Structured Log] ............... Logger (emit request log)
  |
  v Client Response (JSON envelope)
```

### 6.3 Background Process NFR Patterns

```
Outbox Relay (every 2s)
  |
  [1. DB Circuit Breaker] ........... Check before pool acquire
  [2. SKIP LOCKED] .................. Multi-instance coordination
  [3. SQS Circuit Breaker] .......... Per-queue; skip if OPEN
  [4. Retry Tracking] ............... relay_attempts counter
  [5. Escalation] ................... QUEUE_FAILED after 5 attempts
  [6. try/catch] .................... Isolate from HTTP domain
  [7. Metrics] ...................... outbox_depth, relay_duration
  |
Lease Expiry Reconciler (every 30s)
  |
  [1. DB Circuit Breaker] ........... Skip cycle if DB down
  [2. statement_timeout] ............ 10s max per cycle
  [3. CAS Update] ................... Safe concurrent reclamation
  [4. try/catch] .................... Never crash main process
  [5. Metrics] ...................... expired_leases_reclaimed
  |
DLQ Reconciler (every 60s)
  |
  [1. SQS Circuit Breaker] .......... Skip if DLQ receive fails
  [2. Idempotency Check] ............ Skip if DLQ record exists
  [3. Atomic DB+SQS] ................ Create record then delete message
  [4. try/catch] .................... Never crash main process
  [5. Alert Emission] ............... dlq.record.created event
```
