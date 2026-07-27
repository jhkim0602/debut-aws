# Reliability Requirements — ai-jobs (U5)

## Upstream Coverage

Consumes: requirements.md §NFR-REL-001, §NFR-REL-002, §NFR-REL-003, §NFR-REL-004, §NFR-REL-005, §NFR-MNT-005; tech-stack-decisions.md §4.1 (ECS Fargate HA), §4.2 (SQS retry), §4.3 (Bedrock retry); business-rules.md BR-AJ-03 through BR-AJ-12; domain-entities.md §5 (AppError, error codes)

---

## 1. Availability Target

### 1.1 Service Availability SLO

| Metric | Target | Measurement Window |
|---|---|---|
| Job processing availability | 99.5% monthly (30-day rolling) | Per NFR-REL-001 |
| SLI definition | (Successful job completions + correctly identified non-retryable failures) / Total jobs submitted | Measured at U2's job terminal state |
| Numerator includes | Jobs completed successfully; jobs correctly failed with non-retryable error (schema mismatch, deadline exceeded, auth failure) | All valid terminal outcomes |
| Numerator excludes | Jobs stuck in RUNNING beyond 2x max_execution_s; jobs lost (no terminal state recorded) | Availability failures |
| Denominator | All job commands received by ai-jobs from SQS | Including retries |
| Permitted downtime | 3.6 hours per 30-day window | 0.5% of 720 hours |

### 1.2 Availability Exclusions

| Exclusion | Justification |
|---|---|
| Planned maintenance windows (pre-approved, labeled) | Per NFR-REL-001 |
| Intentional chaos/failure training (pre-approved) | Per NFR-REL-001 |
| NOT excluded: Bedrock throttling causing job failure | Worker responsibility to handle gracefully |
| NOT excluded: Deploy failures | Worker deploys must be zero-downtime |
| NOT excluded: ECS task crashes | Auto-recovery is required |

### 1.3 Multi-AZ Availability

| Aspect | Specification |
|---|---|
| ECS task placement | Spread across 2+ Availability Zones |
| Single-AZ failure tolerance | At least 1 task in each AZ at minimum scale (2 tasks) |
| AZ failover time | Automatic; ECS replaces failed tasks within 2 minutes |
| SQS availability | Regional service (multi-AZ by default; 99.9% SLA) |
| DynamoDB availability | Regional service (multi-AZ by default; 99.99% SLA) |

**Acceptance Criteria**:
- Measured over 30-day test window: job processing availability >= 99.5%.
- Single AZ failure: service continues processing without manual intervention within 2 minutes.
- Zero "lost" jobs (submitted but never reaching terminal state) during normal operation.

---

## 2. Circuit Breaker Settings

### 2.1 Circuit Breaker: U2 JobExecutionPort

| Parameter | Value | Justification |
|---|---|---|
| Failure threshold (to OPEN) | 5 consecutive failures OR > 50% failure rate in 10-request window | U2 likely down or network issue |
| Half-open window | 30 seconds | Probe interval to check recovery |
| Half-open probe count | 2 requests | Confirm recovery before full re-open |
| Recovery threshold (to CLOSED) | 2 consecutive successes in half-open | Confirmed recovery |
| Failure definition | HTTP 5xx, connection refused, timeout (>10s) | NOT 4xx (client errors indicate logic bugs, not service failure) |
| OPEN state behavior | Nack SQS messages (let visibility timeout expire for retry); do not call claim/complete/fail | Messages re-enter queue for processing when circuit closes |
| Circuit scope | Per-task (not shared across tasks) | Each task monitors its own connection health |
| Metric emission | `CircuitBreakerState` (CLOSED=0, HALF_OPEN=1, OPEN=2) every 10s | Alerting on circuit open |

### 2.2 Circuit Breaker: Bedrock Runtime

| Parameter | Value | Justification |
|---|---|---|
| Failure threshold (to OPEN) | 10 consecutive failures OR > 30% failure rate in 30-request window | Bedrock outage or sustained throttling |
| Half-open window | 60 seconds | Bedrock recovery may be slower than internal services |
| Half-open probe count | 1 request | Single probe sufficient (Bedrock is stateless) |
| Recovery threshold (to CLOSED) | 3 consecutive successes in half-open | Confirmed sustained recovery |
| Failure definition | HTTP 5xx, ServiceUnavailableException, InternalServerError; NOT ThrottlingException (handled by retry) | Distinguishes outage from throttle |
| OPEN state behavior | Fail jobs immediately with `DEPENDENCY_BEDROCK_ERROR` (non-retryable while circuit open); nack message for SQS retry | Jobs will retry when circuit recovers |
| Circuit scope | Per-model (separate circuits for Haiku and Sonnet) | One model may be healthy while other is degraded |

### 2.3 Circuit Breaker: DynamoDB (LangGraph Checkpoints)

| Parameter | Value | Justification |
|---|---|---|
| Failure threshold (to OPEN) | 5 consecutive failures in 60-second window | DynamoDB is highly available; 5 failures is abnormal |
| Half-open window | 15 seconds | DynamoDB recovers quickly from transient issues |
| OPEN state behavior | LangGraph graphs run WITHOUT checkpointing (fire-and-forget mode); log warning | Jobs complete without resumability rather than failing entirely |
| Degraded behavior | Non-checkpointed jobs that fail cannot resume; they restart from scratch on retry | Acceptable trade-off vs. total failure |

**Acceptance Criteria**:
- Circuit breaker transitions from CLOSED to OPEN within 10 seconds of meeting failure threshold.
- In OPEN state, no calls are made to the failed dependency (verified via trace absence).
- Circuit breaker transitions to HALF_OPEN exactly at the configured window time (+/- 1s).
- Recovery to CLOSED occurs within 2 probe cycles of dependency recovery.
- CloudWatch alarm fires within 1 minute of any circuit breaker opening.

---

## 3. Retry Policy

### 3.1 SQS Transport-Level Retry (Message Redelivery)

| Job Type | Max Receive Count | Retry Mechanism | Backoff |
|---|---|---|---|
| `NORMALIZE_RESUME` | 3 | SQS visibility timeout expiry | 300s visibility = natural delay |
| `GENERATE_TARGET_RESUME` | 3 | SQS visibility timeout expiry | 300s visibility |
| `IMPORT_JOB_POSTING_URL` | 2 | SQS visibility timeout expiry | 300s visibility |
| `GENERATE_PORTFOLIO` | 3 | SQS visibility timeout expiry | 300s visibility |
| `GENERATE_INTERVIEW_REPORT` | 3 | SQS visibility timeout expiry | 300s visibility |

After max receive count exceeded: message moves to DLQ automatically (SQS redrive policy).

### 3.2 Application-Level Retry (Within Single Message Processing)

#### 3.2.1 Bedrock API Retry

| Parameter | Value | Justification |
|---|---|---|
| Max retries | 3 (AWS SDK default) | Standard SDK retry for transient errors |
| Retryable errors | ThrottlingException, ServiceUnavailableException, InternalServerError | Transient provider issues |
| Non-retryable errors | AccessDeniedException, ValidationException, ModelNotReadyException | Configuration or auth errors |
| Base delay | 500ms | AWS SDK exponential backoff base |
| Max delay | 20 seconds | Cap to prevent excessive wait |
| Jitter | Full jitter (SDK default) | Prevents thundering herd on throttle recovery |
| Budget | Total retry time bounded by job's `max_execution_s` | Hard timeout always wins |

#### 3.2.2 Bedrock Output Repair Retry (JSON Schema Validation)

| Parameter | Value | Justification |
|---|---|---|
| Max repair attempts | 2 (per BR-AJ-12) | Bounded prompt re-ask for schema-valid output |
| Retry condition | Bedrock output fails Zod schema validation | Structural parse failure |
| Non-retryable condition | Output is empty or unparseable JSON | Cannot repair; fail immediately |
| Strategy | Re-invoke with original prompt + error description appended | Model self-correction |
| Budget | Each attempt adds ~5-10s; bounded by max_execution_s | Hard timeout wins |

#### 3.2.3 JobExecutionPort HTTP Retry

| Parameter | Value | Justification |
|---|---|---|
| Max retries | 2 | Quick retry for transient network issues |
| Retryable errors | Connection refused, ECONNRESET, timeout, HTTP 502/503/504 | Transient network/load balancer issues |
| Non-retryable errors | HTTP 400, 401, 403, 404, 409, 422 | Logic or auth errors; retry will not help |
| Base delay | 200ms | Internal VPC; fast recovery expected |
| Max delay | 2 seconds | Do not delay excessively for internal calls |
| Jitter | Full jitter | Standard practice |
| Timeout per attempt | 10 seconds | WorkerConfig.job_execution_port_timeout_s |

#### 3.2.4 S3 and DynamoDB Retry

| Service | Max Retries | Strategy | Justification |
|---|---|---|---|
| S3 GetObject | 3 | AWS SDK standard retry | Standard SDK; transient network |
| S3 PutObject | 3 | AWS SDK standard retry | Standard SDK; transient network |
| DynamoDB operations | 3 | AWS SDK standard retry with exponential backoff | Handles transient throttles |

### 3.3 Retry Decision Matrix

| Error Code | SQS Retry? | In-Process Retry? | Terminal Action |
|---|---|---|---|
| `JOB_DEADLINE_EXCEEDED` | No | No | Ack + fail(non-retryable) |
| `JOB_SCHEMA_VERSION_MISMATCH` | No | No | Ack + DLQ |
| `JOB_ALREADY_TERMINAL` | No | No | Ack (success path) |
| `JOB_ALREADY_CLAIMED` | No | No | Ack (duplicate) |
| `JOB_LEASE_EXPIRED` | Yes | No | Nack; SQS redelivers |
| `DEPENDENCY_BEDROCK_THROTTLED` | Yes (if budget remains) | Yes (SDK retry) | DLQ after max receive |
| `DEPENDENCY_BEDROCK_ERROR` | Yes (if budget remains) | Yes (SDK retry) | DLQ after max receive |
| `DEPENDENCY_BEDROCK_ACCESS_DENIED` | No | No | Ack + fail(non-retryable) |
| `DEPENDENCY_AI_OUTPUT_INVALID` | No | Yes (repair retry x2) | Ack + fail after repair budget |
| `INGESTION_FETCH_TIMEOUT` | Yes | No | DLQ after max receive |
| `PORT_NETWORK_ERROR` | Yes | Yes (2 retries) | Nack if all retries fail |
| `PORT_TIMEOUT` | Yes | Yes (2 retries) | Nack if all retries fail |
| `INTERNAL_UNEXPECTED` | Yes | No | DLQ after max receive |

**Acceptance Criteria**:
- Retryable errors are retried up to the configured maximum before escalating.
- Non-retryable errors are never retried (message acknowledged immediately).
- Total retry wall-time for any single job never exceeds `max_execution_s`.
- DLQ receives messages only after exhausting all configured retry budgets.
- Retry backoff includes jitter (verified via trace timing distribution).

---

## 4. Health Check Endpoints and Monitoring

### 4.1 Container Health Check (ECS)

ai-jobs has no HTTP listener (BR-AJ-01). Health is assessed via a non-network container health command.

| Parameter | Value |
|---|---|
| Command | `CMD ["node", "healthcheck.mjs"]` |
| Interval | 30 seconds |
| Timeout | 5 seconds |
| Retries | 3 (ECS marks unhealthy after 3 consecutive failures) |
| Start period | 60 seconds (allow process initialization) |

### 4.2 Health Check Script Logic (`healthcheck.mjs`)

The script verifies process liveness via these checks:

| Check | Method | Failure Interpretation |
|---|---|---|
| Process alive | PID file exists and process responds to signal 0 | Process crashed; ECS should replace task |
| Event loop responsive | IPC message to main process returns within 2s | Event loop blocked; task is stuck |
| Last SQS poll within 60s | Timestamp file updated on each poll cycle | Consumer loop stopped; task is dead |
| Memory below 90% of limit | Read from `/sys/fs/cgroup/memory/memory.usage_in_bytes` | Memory leak; pre-emptive restart |

### 4.3 Liveness Indicators (CloudWatch)

| Indicator | Emission | Absence Interpretation |
|---|---|---|
| `WorkerHeartbeat` metric | Every 30s per task | Task is unresponsive |
| `SQSPollSuccess` metric | After each successful ReceiveMessage | Consumer loop has stopped |
| `LastProcessedTimestamp` | Updated on each job completion | Task is stuck on a single job |

### 4.4 Health State Machine

```
STARTING (boot, loading config, SDK init)
    |
    | healthcheck.mjs passes after start_period
    v
HEALTHY (polling SQS, processing messages)
    |
    | 3 consecutive health check failures
    v
UNHEALTHY (ECS marks for replacement)
    |
    | ECS stops task, launches replacement
    v
DRAINING (SIGTERM received; finish in-flight; extend visibility)
    |
    | graceful_shutdown_timeout_s elapsed OR all handlers complete
    v
STOPPED (task exits 0)
```

**Acceptance Criteria**:
- Healthy task: health check script exits 0 within 2 seconds, 100% of the time.
- Stuck event loop (simulated): health check fails within 30 seconds; ECS replaces task within 2 minutes.
- Memory leak (simulated): health check detects > 90% memory within 30 seconds; task replaced before OOM.
- New replacement task begins processing within 10 seconds of reaching RUNNING state.

---

## 5. Graceful Degradation Behaviors

### 5.1 Degradation Hierarchy

When dependencies fail, ai-jobs degrades gracefully in this priority order (higher priority = more critical to preserve):

| Priority | Capability | Degradation Behavior |
|---|---|---|
| 1 (highest) | Message acknowledgment correctness | NEVER ack a message whose outcome is uncertain. If unsure, let visibility timeout expire for SQS retry. |
| 2 | Job state consistency (U2 records) | If `complete()` or `fail()` call to U2 fails: extend SQS visibility; retry port call; eventually nack for SQS retry. U2's idempotency handles duplicate calls. |
| 3 | LangGraph checkpoint durability | If DynamoDB write fails: continue processing WITHOUT checkpoint (fire-and-forget mode). Job still completes but cannot resume if interrupted. |
| 4 | Observability (logs/traces/metrics) | If CloudWatch/X-Ray fails: continue processing; buffer events locally up to 1000 entries; retry on recovery. |
| 5 (lowest) | Detailed Bedrock metadata | If token counting or latency measurement fails: report `0` values in `AiInvocationMeta`; do not fail the job. |

### 5.2 Dependency Failure Degradation Matrix

| Dependency | Failure Mode | Degraded Behavior | User Impact | Recovery |
|---|---|---|---|---|
| U2 JobExecutionPort | HTTP 503 / timeout | Circuit breaker opens; messages nacked for SQS retry | Jobs delayed (queue aging) | Automatic when U2 recovers |
| Bedrock | Sustained throttling | Circuit breaker opens; Bedrock-dependent jobs nacked | AI jobs delayed | Automatic when throttle lifts |
| Bedrock | Total outage (5xx) | Immediate fail with `DEPENDENCY_BEDROCK_ERROR`; SQS retries | Jobs fail after 3 SQS retries → DLQ | Manual DLQ replay after recovery |
| DynamoDB | Throttling | Retry with backoff; if persistent, disable checkpointing | Jobs lose resumability but still complete | Automatic after throttle resolves |
| DynamoDB | Outage | Disable checkpointing entirely; process without persistence | Same as above; multi-step jobs cannot resume | Automatic on recovery |
| S3 (snapshots) | Access denied / not found | Job fails with non-retryable error | Specific job fails permanently | Operator investigation required |
| S3 (reports) | Write failure | Retry 3x; if persistent, fail job as retryable | Job retries via SQS | Automatic on S3 recovery |
| CloudWatch Logs | Write failure | Buffer locally (ring buffer 1000 events); continue processing | Temporary observability gap | Flush buffer when connection restored |
| NAT Gateway (external URLs) | Failure | IMPORT_JOB_POSTING_URL fails; other job types unaffected | URL import jobs fail | Automatic on NAT recovery |

### 5.3 Partial Completion Handling

| Scenario | Behavior | Result |
|---|---|---|
| LangGraph graph partially completes (3 of 5 steps) then fails | Checkpoint persisted at step 3; job failed with retryable error; SQS retry resumes from checkpoint | User sees retry; eventual completion |
| Bedrock returns valid but low-confidence output (< 0.6) | Complete with warning in `warnings` field; U2 records with quality flag | User sees result with quality indicator |
| Document extraction partial (some pages failed) | Complete with `partial_sections` populated; confidence_score reduced | User sees partial result with explanation |
| Heartbeat fails but handler succeeds | Complete called (may race with U2 lease expiry); idempotency handles | Possible duplicate work but no data loss |

**Acceptance Criteria**:
- During U2 outage (60 seconds): zero messages permanently lost; all resume processing within 10 minutes of recovery.
- During Bedrock outage (5 minutes): only Bedrock-dependent jobs fail; non-Bedrock jobs (if any future types) process normally.
- During DynamoDB failure: jobs complete without checkpointing; alert fires; resumability restored on recovery.
- Observability gap during CloudWatch failure: buffered events flushed within 60 seconds of recovery; zero data loss for up to 1000 events.
- No degradation scenario produces a false-positive completion (empty results reported as success — per BR-AJ-09).

---

## 6. Backup and Restore Requirements

### 6.1 DynamoDB (LangGraph Checkpoints)

| Aspect | Specification |
|---|---|
| Backup method | DynamoDB Point-in-Time Recovery (PITR) enabled |
| Recovery window | 35 days (DynamoDB PITR maximum) |
| RPO | < 1 second (continuous backup stream) |
| RTO for table restore | < 4 hours (per NFR-REL-002) |
| Restore target | New table; rename and redirect traffic |
| Data loss tolerance | High — checkpoints are ephemeral (7-day TTL); losing them means jobs restart from scratch rather than resume |
| Restore frequency | On-demand (corruption or accidental deletion only) |

### 6.2 SQS Messages

| Aspect | Specification |
|---|---|
| Backup method | Not applicable — SQS is transient messaging |
| Message retention | 14 days (both main queue and DLQ) |
| Recovery approach | Messages in flight are protected by visibility timeout; unprocessed messages remain in queue |
| DLQ recovery | Operator replays DLQ messages to main queue after root cause resolution |

### 6.3 S3 Objects (Snapshots and Reports)

| Aspect | Specification |
|---|---|
| Versioning | Enabled on both buckets (immutability guarantee) |
| Backup method | S3 Cross-Region Replication NOT required (single-region per scope); versioning provides recovery |
| RPO | 0 (versioning preserves all writes) |
| Recovery method | Restore previous version of corrupted/deleted objects |
| Lifecycle | Snapshots: 30-day expiry; Reports: managed by U2 lifecycle policy |

### 6.4 Container Image (Application Artifact)

| Aspect | Specification |
|---|---|
| Registry | Amazon ECR with image immutability enabled |
| Retention | Last 10 tagged images retained; untagged images expire after 14 days |
| Recovery | Roll back ECS task definition to previous image digest |
| RTO for rollback | < 5 minutes (ECS rolling update to previous task definition) |

### 6.5 Configuration (IaC)

| Aspect | Specification |
|---|---|
| Source | Version-controlled IaC (CDK/Terraform) |
| Recovery | Re-deploy from any Git commit |
| Drift detection | IaC drift check in CI; alert on detected drift |

**Acceptance Criteria**:
- DynamoDB PITR restore tested quarterly: table restored to target timestamp within 4 hours; data integrity verified.
- S3 object deletion recovery tested: deleted object restored from version history within 5 minutes.
- ECS rollback tested: previous task definition deployed and processing messages within 5 minutes.
- DLQ replay tested: operator successfully replays messages from DLQ to main queue; messages processed correctly.
- Full disaster recovery scenario (all tasks terminated, DynamoDB table deleted): service fully operational within 4 hours (NFR-REL-002 RTO).

---

## 7. Failure Detection and Recovery Automation

### 7.1 Automated Recovery Actions

| Failure | Detection | Automated Recovery | Escalation (if recovery fails) |
|---|---|---|---|
| Single task crash | ECS health check failure | ECS auto-replaces task (< 2 min) | Alert if replacement also fails |
| All tasks crash | SQS message age > 120s + zero healthy tasks | ECS desired count forces replacement | Page operator after 5 min |
| DLQ depth > 0 | CloudWatch alarm on `ApproximateNumberOfMessagesVisible` | Alert only (no auto-replay) | Operator investigates root cause |
| Job error rate > 5% (5 min window) | CloudWatch alarm on custom `JobsFailed` metric | Alert; circuit breakers may activate | Operator investigation |
| Bedrock sustained throttle > 10% | CloudWatch alarm on `BedrockThrottleRate` | Circuit breaker opens; jobs queue | Evaluate provisioned throughput |
| Memory leak (RSS trending up) | Custom metric + threshold | ECS health check triggers task replacement | Investigate memory leak in code |

### 7.2 Recovery Time Objectives

| Scenario | RTO Target | Mechanism |
|---|---|---|
| Single task failure | < 2 minutes | ECS auto-replacement |
| Multi-task failure (AZ outage) | < 5 minutes | ECS cross-AZ placement + auto-scaling |
| Complete service failure | < 15 minutes | ECS recreation + SQS message backlog processing |
| Dependency recovery (Bedrock/U2) | < 5 minutes after dependency recovers | Circuit breaker half-open probe |
| Data corruption (DynamoDB) | < 4 hours | PITR restore per NFR-REL-002 |
| Configuration rollback | < 5 minutes | ECS task definition rollback |

**Acceptance Criteria**:
- Single task crash: replacement task processing messages within 2 minutes (measured from crash to first message processed by replacement).
- AZ failure simulation: service continues with remaining AZ; no message loss; capacity restored within 5 minutes.
- Circuit breaker recovery: within 90 seconds of dependency recovery, circuit closes and normal processing resumes.
- DLQ alarm fires within 60 seconds of first message entering DLQ.
- Error rate alarm fires within 5 minutes of error rate exceeding 5%.

---

## 8. Data Consistency and Durability

### 8.1 Message Processing Guarantees

| Guarantee | Mechanism | Failure Mode |
|---|---|---|
| At-least-once delivery | SQS standard queue + visibility timeout | Duplicate delivery handled by idempotency (BR-AJ-07) |
| No message loss | Ack only after terminal outcome confirmed by U2 | Visibility expires → SQS redelivers |
| Exactly-once processing (logical) | U2 `claim()` + `idempotency_key` deduplication | Second delivery resolved without redundant AI work |
| Ordered completion not guaranteed | SQS standard (not FIFO); job completion order is non-deterministic | Acceptable: each job is independent |

### 8.2 Checkpoint Durability

| Guarantee | Mechanism |
|---|---|
| Checkpoint survives task crash | DynamoDB write completes before handler advances to next step |
| Checkpoint survives AZ failure | DynamoDB multi-AZ replication (automatic) |
| Checkpoint enables resume | LangGraph `DynamoDBSaver` reads last checkpoint on `claim()` if thread_id exists |
| Checkpoint does not outlive usefulness | 7-day TTL ensures cleanup of abandoned checkpoints |

### 8.3 Result Delivery Guarantee

| Scenario | Guarantee |
|---|---|
| `complete()` succeeds | U2 records result; message acked; job is terminal |
| `complete()` fails (network) | Message NOT acked; SQS redelivers; handler re-executes; U2 idempotency returns existing result |
| `complete()` fails (U2 returns 409 CONFLICT) | Revision mismatch; U2 stores as draft; worker acks (success from worker perspective) |
| Worker crashes after Bedrock but before `complete()` | Message redelivered; LangGraph checkpoint avoids re-invocation; `complete()` retried |

**Acceptance Criteria**:
- Zero messages permanently lost in any failure scenario (task crash, AZ failure, deploy).
- No job reaches terminal state in U2 without the message being acknowledged in SQS.
- Duplicate SQS delivery of a completed job results in zero additional Bedrock invocations.
- LangGraph checkpoint resume produces identical output to uninterrupted execution (verified with deterministic test input).

---

## 9. Reliability Test Scenarios

### 9.1 Failure Injection Tests (Pre-Deployment Validation)

| Scenario | Injection Method | Expected Behavior | Pass Criteria |
|---|---|---|---|
| Single task SIGKILL | `kill -9` on ECS task | ECS replaces; in-flight messages redelivered | Replacement processing within 2 min; zero lost jobs |
| Bedrock 503 for 60 seconds | HTTP fault injection (nock) | Circuit breaker opens; messages nacked; recovery on clear | All queued jobs complete within 5 min of recovery |
| U2 unreachable for 30 seconds | Network partition simulation | Circuit breaker opens; messages nacked | Zero false completions; resume within 90s of recovery |
| DynamoDB write throttle for 30 seconds | Injected 400 ProvisionedThroughputExceeded | Retry with backoff; degrade to non-checkpointed mode | Jobs complete; alert fires; resumability restored after |
| S3 GetObject 500 for 10 seconds | Mock response injection | Job retry via SDK; fail after 3 retries; SQS redelivers | Job succeeds on next SQS delivery |
| Memory exhaustion (document exceeds 10MB) | Oversized test document | SafeFetchPort rejects at content limit; job fails non-retryable | No OOM; other concurrent handlers unaffected |
| Long GC pause (> 500ms) | Forced allocation pressure | Heartbeat may miss; lease may expire; job retried | SQS redelivers; LangGraph resumes from checkpoint |
| Graceful shutdown during processing | SIGTERM to task with 3 active handlers | Handlers complete or extend visibility; clean exit | Zero lost messages; exit within 60s |
| Network partition (VPC endpoint failure) | Security group rule change | All AWS calls fail; circuit breakers open; messages nack | Full recovery within 5 min of partition heal |
| Clock skew (NTP drift simulated) | Container time offset | Deadline check uses monotonic comparison where possible | No false deadline expirations from clock drift |

### 9.2 Chaos Test Schedule

| Test | Frequency | Environment | Automation |
|---|---|---|---|
| Single task kill | Every deployment (pre-deployment validation) | Ephemeral test resource | Automated |
| Multi-AZ failure | Monthly | Isolated validation window | Semi-automated |
| Dependency outage simulation | Every deployment | Ephemeral test resource | Automated (nock/fault injection) |
| Full disaster recovery | Quarterly | Isolated validation window | Manual with runbook |
| DLQ replay | Every deployment | Ephemeral test resource | Automated |

---

## Review

**Reviewer**: aidlc-quality-agent
**Verdict**: READY — Reliability requirements cover the full failure taxonomy for a stateless SQS consumer: task crashes, AZ failures, dependency outages, message loss prevention, and checkpoint durability. Circuit breaker settings are specific per dependency with distinct thresholds reflecting their reliability profiles. Retry policies align with BR-AJ-11 (non-retryable) and BR-AJ-12 (retry budget). Graceful degradation hierarchy preserves message correctness above all other concerns. RTO/RPO targets trace directly to NFR-REL-002/003. All criteria are testable with explicit failure injection scenarios.
