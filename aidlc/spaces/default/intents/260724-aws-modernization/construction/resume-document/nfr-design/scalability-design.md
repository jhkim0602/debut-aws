# Scalability Design — resume-document

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Scalability Requirements | `construction/resume-document/nfr-requirements/scalability-requirements.md` |
| Performance Requirements | `construction/resume-document/nfr-requirements/performance-requirements.md` |
| Tech Stack Decisions | `construction/resume-document/nfr-requirements/tech-stack-decisions.md` |
| Domain Entities | `construction/resume-document/functional-design/domain-entities.md` |

---

## 1. Horizontal Scaling Architecture

### 1.1 ECS Service Configuration

```yaml
# Platform-API ECS Service (shared monolith — contains resume-document module)
Service:
  LaunchType: FARGATE
  PlatformVersion: LATEST
  TaskDefinition:
    Cpu: 512        # 0.5 vCPU
    Memory: 1024    # 1 GB
    ContainerDefinitions:
      - Name: platform-api
        Image: {ecr-repo}/platform-api:{sha}
        PortMappings: [{ ContainerPort: 3000 }]
        HealthCheck:
          Command: ["CMD-SHELL", "curl -f http://localhost:3000/health/live || exit 1"]
          Interval: 10
          Timeout: 5
          Retries: 3
          StartPeriod: 120
        Secrets:
          - Name: DATABASE_URL
            ValueFrom: arn:aws:secretsmanager:{region}:{account}:secret:platform-api/database
          - Name: INTERNAL_SERVICE_SECRET
            ValueFrom: arn:aws:secretsmanager:{region}:{account}:secret:platform-api/internal-service
        Environment:
          - Name: NODE_ENV
            Value: production
          - Name: PORT
            Value: "3000"

  DesiredCount: 2
  DeploymentConfiguration:
    MinimumHealthyPercent: 100   # No capacity reduction during deploy
    MaximumPercent: 200          # Full parallel deployment
  DeploymentCircuitBreaker:
    Enable: true
    Rollback: true

  NetworkConfiguration:
    AwsvpcConfiguration:
      Subnets: [private-subnet-a, private-subnet-b]  # Multi-AZ
      SecurityGroups: [sg-platform-api]
      AssignPublicIp: DISABLED
```

### 1.2 Auto-Scaling Policies

**Target Tracking (Primary)**:

| Policy | Metric | Target Value | Scale-Out Cooldown | Scale-In Cooldown |
|---|---|---|---|---|
| CPU tracking | `ECSServiceAverageCPUUtilization` | 70% | 60s | 300s |
| Request tracking | `ALBRequestCountPerTarget` | 100 req/target | 60s | 300s |

**Step Scaling (Emergency Override)**:

| Condition | Action | Cooldown |
|---|---|---|
| CPU > 85% for 1 min | Add 2 tasks | 60s |
| CPU > 95% for 1 min | Add 4 tasks (up to max 8) | 30s |
| ALB TargetResponseTime P99 > 1000ms for 2 min | Add 2 tasks | 60s |
| Custom: pool utilization > 80% for 2 min | Add 2 tasks | 60s |

**Scaling Bounds**:

| Parameter | Value | Rationale |
|---|---|---|
| Min capacity | 2 | Multi-AZ redundancy; zero-downtime deploys |
| Max capacity | 8 | Bounded by RDS max_connections (87) / pool_per_task (10) = 8.7 |
| Scale-out rate limit | +4 tasks/minute | Prevent DB connection stampede |
| Scale-in minimum | Never below 2 | Maintain redundancy |

### 1.3 ALB Target Group Configuration

| Parameter | Value | Notes |
|---|---|---|
| Health check path | `/health/ready` | Verifies DB connectivity + memory |
| Health check interval | 15s | Frequent enough for fast deregistration |
| Healthy threshold | 3 consecutive | Prevents flapping |
| Unhealthy threshold | 2 consecutive | Fast detection of failed tasks |
| Deregistration delay | 30s | Allow in-flight requests to complete |
| Stickiness | Enabled for `/resumes/*/coach/stream` only | Coach SSE streams need session affinity |
| Stickiness cookie duration | 3600s (1 hour) | Matches max stream duration |

### 1.4 Scale-Out Lifecycle

```
Scaling trigger fires
  → ECS launches new task in available AZ
    → Container starts (~15s pull + ~5s start)
      → NestJS bootstraps (~10s)
        → DB pool warms (2 min connections created)
          → JWKS cache primes (1 fetch, ~200ms)
            → Startup probe passes (/health/startup → 200)
              → Readiness probe passes 3x (/health/ready → 200)
                → ALB registers target (receives traffic)

Total: ~60-90s from trigger to serving traffic
Health check grace period: 120s (accommodates slow cold start)
```

---

## 2. Stateless Design Confirmation

### 2.1 Statelessness Verification Matrix

| State Category | Location | Shared? | Impact of Task Loss |
|---|---|---|---|
| User session (auth) | JWT token (client-held) | No server state | Zero — any task validates token |
| JWKS keys | In-memory cache (per-instance) | Independent copies | Next request triggers cache refill (~200ms) |
| Resume count cache | In-memory (per-instance) | Independent, eventually-consistent | DB query on next check (adds ~5ms) |
| Active resume ID cache | In-memory (per-instance) | Independent, eventually-consistent | DB query on next lookup (adds ~5ms) |
| Lock state | PostgreSQL | Shared via DB | Zero — any task reads/writes locks |
| Coach operation ID | PostgreSQL | Shared via DB | Stream disconnects; client reconnects to any task |
| Job dispatch state | PostgreSQL (job-control tables) | Shared via DB | Zero — callback routes to any task |
| File upload state | S3 (presigned URL) | No task involvement | Zero — upload goes directly to S3 |

### 2.2 No Server-Side Session Store

| Check | Status | Evidence |
|---|---|---|
| No express-session | Confirmed | NestJS uses stateless JWT guards only |
| No Redis session store | Confirmed | No Redis dependency in tech stack |
| No in-process session map | Confirmed | `request.user` populated fresh from JWT on each request |
| No sticky sessions (except streams) | Confirmed | ALB round-robin for all non-stream requests |

### 2.3 In-Process Cache Tolerance

| Cache | Stale Window | Worst-Case Impact | Acceptable? |
|---|---|---|---|
| JWKS keys | 10 min | Valid tokens rejected for up to 10 min after key rotation (extremely rare) | Yes — Cognito rotates keys with overlap period |
| Resume count | 60s | One extra resume created (51st) before DB check catches it | Yes — soft limit, not security boundary |
| Active resume ID | 30s | UI shows slightly stale "active" badge | Yes — cosmetic only |

---

## 3. Data Partitioning Strategy

### 3.1 Current Scale Assessment (No Partitioning Required)

| Table | Year 1 Projection | P95 Query Time | Partition Needed? |
|---|---|---|---|
| `resume` | < 100K rows | < 5ms (index scan on user_id) | No |
| `resume_revision_snapshot` | < 2M rows | < 10ms (composite index) | No |
| `resume_export_record` | < 50K rows | < 3ms (index scan) | No |

### 3.2 Partitioning Trigger Conditions

| Trigger | Table | Strategy | Action |
|---|---|---|---|
| `resume` > 1M rows | resume | Range partition by `created_at` (yearly) | DDL migration + constraint exclusion |
| `resume_revision_snapshot` > 10M rows | snapshot | Range partition by `created_at` (monthly) | Enables efficient retention cleanup per partition (DROP vs DELETE) |
| List query P95 > 20ms | resume | Investigate partial/covering indexes first | Add index before partition |
| Retention cleanup > 60s | snapshot | Monthly partitions enable `DROP PARTITION` vs bulk DELETE | Far more efficient for large-scale cleanup |

### 3.3 JSONB Storage Strategy

| Technique | Applied | Notes |
|---|---|---|
| TOAST compression | Automatic (PostgreSQL) | JSONB > 2KB auto-compressed; transparent |
| 512 KB size limit | Application validation | Prevents unbounded growth per row |
| No GIN indexes | Intentional | No queries filter within JSONB paths; full-column read only |
| Statistics tuning | Deferred | Set STATISTICS 1000 on JSONB columns if planner misestimates |

---

## 4. Queue-Based Decoupling Design

### 4.1 Module Interaction Architecture

```
resume-document module
       │
       ├─ SYNCHRONOUS (in-process call)
       │     └─ job-control.submit(jobRequest)
       │           └─ job-control owns SQS interaction
       │              (resume-document NEVER touches SQS directly: BR-RD-27)
       │
       ├─ SYNCHRONOUS (in-process call)
       │     └─ job-application-tracking.validatePosting(ctx, postingId)
       │
       ├─ ASYNCHRONOUS (in-process event)
       │     └─ EventEmitter2: job_posting.deleted → handler clears target links
       │
       └─ ASYNCHRONOUS (callback)
             └─ job-control → HTTP POST to resume-document unlock endpoint
                (service-to-service token authenticated)
```

### 4.2 Decoupling Boundaries and Future Migration Path

| Boundary | Current | Migration Trigger | Target |
|---|---|---|---|
| resume-document → job-control | In-process method call | Modules deploy as separate services | Async via SQS |
| resume-document → career-ai | In-process streaming adapter | career-ai scales independently | gRPC streaming or HTTP/SSE |
| job_posting.deleted event | NestJS EventEmitter2 | Modules deploy as separate services | EventBridge or SQS FIFO |
| Job completion callback | In-process method call | Modules deploy as separate services | SQS callback queue or HTTP webhook |

### 4.3 Message Contract (Job Dispatch)

```typescript
interface ResumeJobRequest {
  type: 'PDF_EXPORT' | 'RESUME_NORMALIZE' | 'GENERATE_TARGET_RESUME';
  resumeId: string;      // UUID
  userId: string;        // UUID (for ownership verification in worker)
  baseRevision: number;  // For stale detection on completion
  correlationId: string; // Distributed tracing
  idempotencyKey: string; // Prevent duplicate dispatch
  payload: {
    // Type-specific payload (template, file reference, options)
  };
}

interface JobAccepted {
  jobId: string;         // UUID assigned by job-control
  estimatedStartMs: number; // Queue depth estimate
}
```

### 4.4 Delivery Guarantees

| Guarantee | Provider | Handling |
|---|---|---|
| At-least-once delivery | SQS (via job-control) | Resume-document handles duplicate callbacks via idempotent unlock |
| Message ordering | Not required | Each job is independent; no ordering dependency |
| Visibility timeout | job-control manages (SQS) | Resume-document unaware; 30-min lock timeout is safety net |
| Dead-letter queue | job-control manages | DLQ threshold: 3 retries; alarm on DLQ messages > 0 |
| Back-pressure | job-control returns 503 | resume-document passes 503 to client with retryAfter |

---

## 5. Auto-Scaling Observability

### 5.1 Custom CloudWatch Metrics for Scaling Decisions

| Metric Name | Namespace | Dimensions | Collection | Use |
|---|---|---|---|---|
| `DBConnectionPoolUtilization` | AWSDebut/ResumeDocument | ServiceName, TaskId | Every 10s via OTel gauge | Scale trigger at 80% |
| `DBConnectionPoolWaiting` | AWSDebut/ResumeDocument | ServiceName, TaskId | Every 10s | Immediate scale indicator |
| `ActiveCoachStreams` | AWSDebut/ResumeDocument | ServiceName, TaskId | On connect/disconnect | Capacity planning |
| `DispatchSemaphoreUtilization` | AWSDebut/ResumeDocument | ServiceName, TaskId | Per request | Back-pressure indicator |
| `PendingJobDispatches` | AWSDebut/ResumeDocument | ServiceName | Per dispatch | Queue pressure |
| `LockTimeoutReconciliations` | AWSDebut/ResumeDocument | ServiceName | Per reconciler run | Health indicator |
| `InFlightRequests` | AWSDebut/ResumeDocument | ServiceName, TaskId | Per request lifecycle | Load indicator |

### 5.2 Scaling Decision Dashboard

| Panel | Metrics Displayed | Purpose |
|---|---|---|
| Task Count vs Load | DesiredCount, RunningCount, ALB RPS | Verify scaling response |
| DB Connection Utilization | Pool active/idle/waiting per task | Detect pool pressure |
| Response Time Distribution | P50, P95, P99 per endpoint | Detect latency degradation |
| Error Rate | 5xx rate, 429 rate, pool timeout rate | Detect capacity issues |
| Scale Events | Scale-out/in events with timestamp | Audit scaling behavior |

### 5.3 Scaling Safety Guards

| Guard | Rule | Action on Violation |
|---|---|---|
| Max scale rate | +4 tasks per 60 seconds | CloudWatch alarm; excess tasks queued |
| RDS connection budget | Total cluster connections < 80 | Prevent scale-out beyond 8 tasks |
| Min tasks during scale-in | Never below 2 | CloudWatch alarm if min violated |
| Deploy + scale collision | Deployment blocks scale-in | ECS deployment circuit breaker |

---

## 6. 500-Session Expansion Path (NFR-PERF-004)

### 6.1 Bottleneck Analysis at 500 Sessions

| Component | 100-Session Capacity | 500-Session Requirement | Gap | Resolution |
|---|---|---|---|---|
| ECS tasks | 2-3 tasks (200-300 RPS) | 6-8 tasks (500+ RPS) | Within max (8) | Scale policy handles |
| RDS connections | 20-30 | 60-80 | Approaches limit (87) | RDS Proxy or instance upgrade to db.t4g.large |
| RDS read IOPS | ~500 | ~2500 | Within gp3 baseline (3000) | No action |
| RDS compute | db.t4g.medium adequate | May saturate 2 vCPU | Monitor | Upgrade to db.r6g.large |
| S3 (exports) | ~50 objects/hour | ~250 objects/hour | Well within limits | No action |
| ALB | Shared, minimal CU usage | Still minimal | No concern | Monitor CU |

### 6.2 Migration Steps at 500 Sessions

| Step | Trigger | Action | Downtime |
|---|---|---|---|
| 1 | Pool utilization > 70% sustained | Deploy RDS Proxy (connection multiplexing) | Zero (add proxy, update endpoint) |
| 2 | RDS CPU > 80% sustained | Upgrade to db.r6g.large (4 vCPU, 32 GB) | ~30s (Multi-AZ failover) |
| 3 | Read RPS > 500 | Add read replica; route list/history queries | Zero (application-level routing) |
| 4 | Resume count cache miss rate > 20% | Evaluate ElastiCache (Redis) for metadata cache | Zero (additive) |
