# Scalability Design — platform-core

## Upstream Coverage

- Consumes: `construction/platform-core/nfr-requirements/scalability-requirements.md` §1 (horizontal scaling), §2 (stateless design), §3 (data partitioning), §4 (queue decoupling), §5 (auto-scaling policies)
- Consumes: `construction/platform-core/nfr-requirements/tech-stack-decisions.md` §4.1 (ECS Fargate min 2/max 8; 0.5vCPU/1GB)
- Consumes: `construction/platform-core/nfr-requirements/performance-requirements.md` §2 (throughput targets: 100 RPS sustained, 200 RPS burst)
- Consumes: `construction/platform-core/functional-design/domain-entities.md` §5.1 (notifications partition at 10M rows)

---

## 1. Horizontal Scaling Architecture

### 1.1 ECS Service Task Definition

```
┌────────────────────────────────────────────────────────────────────┐
│                    ECS Service: platform-core-service                │
├────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  Task Definition: platform-core-task (revision-tracked)             │
│  ├─ Container: platform-core-app                                    │
│  │    Image: {ecr-repo}/platform-core:{git-sha}                    │
│  │    CPU: 512 units (0.5 vCPU)                                     │
│  │    Memory: 1024 MB                                               │
│  │    Port: 3001                                                    │
│  │    HealthCheck: GET /health/live (interval 10s, retries 3)       │
│  │    Environment: from SSM Parameter Store                         │
│  │    Secrets: from Secrets Manager                                  │
│  │    Command: ["node", "--max-old-space-size=768", "dist/main.js"] │
│  │                                                                   │
│  └─ Container: adot-sidecar                                         │
│       Image: public.ecr.aws/aws-observability/aws-otel-collector    │
│       CPU: 64 units (shared with task CPU)                          │
│       Memory: 128 MB                                                 │
│       Port: 4317 (OTLP gRPC), 4318 (OTLP HTTP)                     │
│                                                                     │
│  Network Mode: awsvpc                                               │
│  Launch Type: FARGATE                                               │
│  Platform Version: LATEST                                           │
│                                                                     │
├────────────────────────────────────────────────────────────────────┤
│  Service Configuration:                                             │
│    Desired Count: 2 (auto-scaling adjusts)                          │
│    Min: 2 / Max: 8                                                  │
│    Deployment: Rolling Update                                       │
│      minimumHealthyPercent: 50                                      │
│      maximumPercent: 200                                            │
│    DeploymentCircuitBreaker: enabled (auto-rollback)                │
│    Load Balancer: platform-core-tg (ALB target group)               │
│    Health Check Grace Period: 30s                                   │
│    Placement: Spread across AZs                                     │
└────────────────────────────────────────────────────────────────────┘
```

### 1.2 ALB Target Group Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Protocol | HTTP | TLS terminated at ALB; internal VPC traffic |
| Port | 3001 | NestJS Express server port |
| Health check path | `/health` | Readiness probe (checks all dependencies) |
| Health check interval | 30s | Standard; not too aggressive for Fargate cold starts |
| Healthy threshold | 2 | Two consecutive successes to mark healthy |
| Unhealthy threshold | 3 | Three failures before removing from rotation |
| Deregistration delay | 300s | Allow in-flight requests to complete during scale-in |
| Stickiness | DISABLED | Stateless design; any task serves any request |
| Algorithm | Round robin | Even distribution; no session affinity needed |

### 1.3 Task Startup Sequence

```
t=0s   ECS launches Fargate task
t=2-3s Container images pulled (cached in Fargate warm pool)
t=3-4s Node.js process starts; NestJS DI container initializes
t=4-5s PostgreSQL pool establishes min connections (5)
t=5-6s Redis connection established
t=6-7s JWKS initial fetch (cold cache)
t=7-8s NestJS HTTP server listening on port 3001
t=8-10s ALB health check first probe
t=10-15s ALB marks target healthy (2 consecutive successes)
t=15s  Task receiving production traffic
```

Total: 15 seconds from launch decision to serving traffic (within budget).

---

## 2. Auto-Scaling Policy Design

### 2.1 Target Tracking Policies

```
┌────────────────────────────────────────────────────────────────┐
│              Auto-Scaling Configuration                          │
├────────────────────────────────────────────────────────────────┤
│                                                                  │
│  Policy 1 (Primary): CPU Target Tracking                        │
│    Metric: ECSServiceAverageCPUUtilization                      │
│    Target: 60%                                                   │
│    Scale-out cooldown: 60s                                       │
│    Scale-in cooldown: 300s                                       │
│    Disable scale-in: false                                       │
│                                                                  │
│  Policy 2 (Secondary): ALB Request Count Target Tracking        │
│    Metric: ALBRequestCountPerTarget                              │
│    Target: 100 requests per target                               │
│    Scale-out cooldown: 60s                                       │
│    Scale-in cooldown: 300s                                       │
│                                                                  │
│  Policy 3 (Emergency): CPU Step Scaling                          │
│    Alarm: CPU > 85% for 60s                                      │
│    Action: Add 2 tasks immediately                               │
│    Cooldown: 60s                                                 │
│                                                                  │
│  Policy 4 (Emergency): 5xx Spike Step Scaling                   │
│    Alarm: HTTPCode_Target_5XX_Count > 5% for 30s                │
│    Action: Add 1 task                                            │
│    Cooldown: 120s                                                │
│                                                                  │
└────────────────────────────────────────────────────────────────┘
```

### 2.2 Scaling Trigger Decision Matrix

| Condition | Current Tasks | Action | Result |
|---|---|---|---|
| CPU < 30% for 300s AND tasks > 2 | 3+ | Scale-in by 1 | Reduce cost |
| CPU > 60% for 60s | 2-7 | Scale-out by 1 | Handle load increase |
| CPU > 85% for 60s | 2-6 | Scale-out by 2 (emergency) | Rapid capacity |
| RPS > 100/target for 60s | 2-7 | Scale-out by 1 | Per-target load balancing |
| 5xx > 5% for 30s | 2-7 | Scale-out by 1 (emergency) | Error mitigation |
| Any condition AND tasks = 8 | 8 | NO ACTION; alarm operator | Max capacity reached |
| Any condition AND tasks = 2 AND scale-in | 2 | NO ACTION | Minimum preserved |

### 2.3 Custom Scaling Metrics

Published to CloudWatch for observability (not direct scaling triggers):

| Metric | Source | Purpose |
|---|---|---|
| `platform-core/EventLoopLag` | `perf_hooks.monitorEventLoopDelay` | Detect CPU saturation before CPU% catches it |
| `platform-core/PgPoolWaiting` | `pg` pool events | Detect connection exhaustion |
| `platform-core/PgPoolAcquireTimeout` | Error counter | Immediate alert on pool starvation |
| `platform-core/OutboxDepth` | PostgreSQL COUNT query | Detect relay failures or consumer lag |

---

## 3. Stateless Design Confirmation

### 3.1 State Inventory per ECS Task

| State | Location | Shared? | Loss Impact |
|---|---|---|---|
| JWKS key cache | In-process Map | No (per-task) | Next request triggers fresh fetch (100-300ms penalty for first request) |
| PostgreSQL connection pool | In-process | No (per-task) | New task creates own pool; no state lost |
| Redis connection | In-process | No (per-task) | Reconnects automatically; no state in connection object |
| OpenTelemetry batch buffer | In-process | No (per-task) | Some trace spans lost on sudden kill; acceptable |
| Outbox relay cursor | In-process (last poll position) | No (per-task) | SELECT with SKIP LOCKED; other tasks pick up where this one left off |
| Request-scoped AsyncLocalStorage | Per-request | No | Correlation ID lost for in-flight request only |

### 3.2 No Server-Side Session

- No `express-session` middleware
- No in-memory session store
- No sticky sessions on ALB
- Identity derived from JWT on every request (stateless)
- Rate limiting state in Redis (shared, not per-task)

### 3.3 No In-Process Cache (Except JWKS)

The only in-process cache is the JWKS key cache, which is:
- Deterministic: all tasks fetch the same keys from the same endpoint
- Immutable: keys don't change once fetched (only new keys are added)
- Independently rebuildable: any task can cold-fetch at any time
- Not a correctness dependency: stale cache + grace period handles temporary mismatch

### 3.4 Task Fungibility Verification

Any request can be served by any task because:
1. Identity comes from JWT (no session)
2. Authoritative state is in PostgreSQL (shared)
3. Cache is in Redis (shared) or deterministic (JWKS)
4. Background tasks use `SELECT ... FOR UPDATE SKIP LOCKED` (no cross-task coordination)
5. ALB round-robin distributes without affinity

---

## 4. Data Partitioning Strategy

### 4.1 Current Scale — No Partitioning Required

At 100 concurrent sessions (year 1 projections):

| Table | Projected Rows | Strategy | Index Performance |
|---|---|---|---|
| users | ~10K | Single table, B-tree | O(log n) = ~14 comparisons |
| user_profiles | ~10K | Single table | UNIQUE index single-row lookup |
| community_posts | ~100K | Partial indexes on status | Only PUBLISHED rows in feed index |
| community_post_comments | ~500K | Partial index on post_id | Thread loading via composite index |
| community_post_likes | ~1M | Composite PK | Single-row existence check |
| squads | ~1K | Single table | Negligible scale |
| squad_memberships | ~5K | Single table | Negligible scale |
| notifications | ~5M (year 1) | Single table + partial indexes | Unread count via partial index |
| content_items | ~500K | Partial indexes by type/status | Efficient filtered scans |

### 4.2 Partition Readiness — Notifications

**Trigger**: `notifications` row count exceeds 10M OR single-month query scan exceeds 100ms p95.

**Partition scheme** (prepared, not yet activated):

```sql
-- Migration when threshold reached (owned by data-contracts)
ALTER TABLE notifications RENAME TO notifications_legacy;

CREATE TABLE notifications (
  -- same columns --
) PARTITION BY RANGE (created_at);

-- Attach legacy data as first partition
ALTER TABLE notifications ATTACH PARTITION notifications_legacy
  FOR VALUES FROM (MINVALUE) TO ('2027-01-01');

-- Monthly partitions going forward
CREATE TABLE notifications_2027_01 PARTITION OF notifications
  FOR VALUES FROM ('2027-01-01') TO ('2027-02-01');
```

**Application layer support**: All notification queries include `created_at` range (max 90-day lookback enforced at service layer), enabling partition pruning.

### 4.3 Index Strategy for Scale

| Pattern | Current Implementation | Scale Behavior |
|---|---|---|
| Cursor pagination | `WHERE created_at < :cursor ORDER BY created_at DESC LIMIT 50` | O(log n) regardless of total; no OFFSET degradation |
| Partial indexes | `WHERE status = 'PUBLISHED'` on feed index | Only active rows indexed; index grows slower than table |
| GIN on JSONB | `jsonb_path_ops` for skills, tags | Efficient `@>` containment; no full table scan |
| Composite for user-scoped | `(author_id, created_at DESC)` with partial | Fast per-user history without scanning all posts |

---

## 5. Queue-Based Decoupling Design

### 5.1 SQS Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│                     Platform-Core (Producer)                         │
│                                                                      │
│  Business Transaction (e.g., post create):                          │
│    BEGIN TX                                                          │
│      INSERT INTO community_posts ...                                 │
│      INSERT INTO outbox (aggregate_id, event_type, payload, status)  │
│    COMMIT                                                            │
│                                                                      │
│  OutboxRelayService (background, in same ECS task):                 │
│    SELECT FROM outbox WHERE status = 'PENDING'                       │
│      ORDER BY created_at LIMIT 50 FOR UPDATE SKIP LOCKED             │
│    SQS.SendMessageBatch(events)                                      │
│    UPDATE outbox SET status = 'SENT', sent_at = now()                │
│                                                                      │
└──────────────────────────────┬─────────────────────────────────────┘
                               │
                               v
┌────────────────────────────────────────────────────────────────────┐
│           SQS: platform-core-events (Standard Queue)                │
│                                                                      │
│  Visibility timeout: 30s                                             │
│  Message retention: 14 days                                          │
│  Long polling wait: 20s                                              │
│  Max receive count: 3 (before DLQ)                                   │
│                                                                      │
│  → Dead Letter Queue: platform-core-events-dlq                       │
│     Retention: 14 days                                               │
│     Alarm: ApproximateNumberOfMessagesVisible > 0                    │
│                                                                      │
└──────────────────────────────┬─────────────────────────────────────┘
                               │
                               v
┌────────────────────────────────────────────────────────────────────┐
│     Consumer (separate ECS task or Lambda — future unit)             │
│                                                                      │
│  Routes events by type:                                              │
│    PostPublished → create notification for followers                 │
│    PostLiked → create notification for author                        │
│    UserStatusChanged → invalidate caches, downstream propagation    │
│    SquadInviteSent → create notification for invitee                 │
│                                                                      │
└────────────────────────────────────────────────────────────────────┘
```

### 5.2 Outbox Table Design

```sql
CREATE TABLE outbox (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  aggregate_id uuid NOT NULL,           -- e.g., post_id, user_id
  event_type   varchar(64) NOT NULL,    -- e.g., 'PostPublished', 'UserStatusChanged'
  payload      jsonb NOT NULL,          -- Serialized event data
  status       varchar(16) NOT NULL DEFAULT 'PENDING'
               CHECK (status IN ('PENDING', 'SENT', 'FAILED')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  sent_at      timestamptz,
  error_reason varchar(500),
  retry_count  smallint NOT NULL DEFAULT 0
);

CREATE INDEX outbox_pending_idx ON outbox (created_at ASC)
  WHERE status = 'PENDING';
CREATE INDEX outbox_failed_idx ON outbox (created_at ASC)
  WHERE status = 'FAILED';
```

### 5.3 Decoupling Benefits for Scalability

| Before (Synchronous) | After (Queue-Decoupled) | Scalability Impact |
|---|---|---|
| Post create blocks until notification sent | Post create commits in ~25ms; notification async | Write latency independent of notification load |
| Consumer failure blocks producer | Consumer failure: outbox accumulates safely | Producer (platform-core) unaffected by downstream failures |
| Single task handles both business + notification logic | Separate scaling for business API and event consumers | Independent scaling profiles |
| Spike in likes causes spike in notification writes | SQS buffers; consumer processes at own rate | Natural backpressure absorption |

### 5.4 `FOR UPDATE SKIP LOCKED` Multi-Task Relay

When multiple ECS tasks run simultaneously, each task's outbox relay uses `FOR UPDATE SKIP LOCKED`:

```sql
SELECT * FROM outbox
WHERE status = 'PENDING'
ORDER BY created_at ASC
LIMIT 50
FOR UPDATE SKIP LOCKED;
```

This ensures:
- No duplicate processing across tasks
- No cross-task locking contention
- Each task processes a non-overlapping batch
- Throughput scales linearly with task count
