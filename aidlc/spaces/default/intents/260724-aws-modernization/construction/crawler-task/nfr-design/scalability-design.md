# Scalability Design: crawler-task

## Upstream Coverage

| Artifact | Path | Consumed Sections |
|---|---|---|
| Scalability Requirements | `construction/crawler-task/nfr-requirements/scalability-requirements.md` | SCAL-CT-001 to SCAL-CT-028 |
| Tech Stack Decisions | `construction/crawler-task/nfr-requirements/tech-stack-decisions.md` | ECS Fargate one-shot, DynamoDB on-demand, SQS Standard, EventBridge Scheduler |
| Performance Requirements | `construction/crawler-task/nfr-requirements/performance-requirements.md` | PERF-CT-021 to PERF-CT-028 (resource bounds) |
| Functional Design | `construction/crawler-task/functional-design/business-logic-model.md` | Lease CAS, source processing loop, cursor design |
| Domain Entities | `construction/crawler-task/functional-design/domain-entities.md` | DynamoDB partition patterns, PostgreSQL partition strategy |

---

## 1. Horizontal Scaling Architecture

### 1.1 Scaling Topology

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Scaling Triggers                                                          │
│                                                                          │
│  ┌─────────────────────┐     ┌──────────────────────────────────┐       │
│  │ EventBridge         │     │ CloudWatch Alarm                  │       │
│  │ Scheduler           │     │ SQS Depth > 100 for 2 min        │       │
│  │ (daily 02:00 UTC)   │     │                                  │       │
│  └─────────┬───────────┘     └──────────────┬───────────────────┘       │
│            │                                 │                           │
│            │ Primary trigger                 │ Burst trigger             │
│            │ (exactly 1 task)                │ (up to max - running)     │
│            ▼                                 ▼                           │
│  ┌─────────────────────────────────────────────────────────────┐        │
│  │                    ECS RunTask (Fargate)                      │        │
│  │                                                             │        │
│  │   Task 1 (scheduled)  Task 2 (burst)  ...  Task 5 (burst)  │        │
│  │   ┌──────────────┐   ┌──────────────┐     ┌──────────────┐ │        │
│  │   │ Source batch  │   │ SQS consumer │     │ SQS consumer │ │        │
│  │   │ (50 sources)  │   │ (from queue) │     │ (from queue) │ │        │
│  │   └──────────────┘   └──────────────┘     └──────────────┘ │        │
│  └─────────────────────────────────────────────────────────────┘        │
│                                                                          │
│  Max concurrent tasks: 5                                                 │
│  Scale-in: automatic (one-shot tasks exit on completion)                │
│  Zero cost between runs                                                  │
└──────────────────────────────────────────────────────────────────────────┘
```

### 1.2 ECS Task Definition (Scaling-Relevant)

```json
{
  "family": "crawler-task",
  "networkMode": "awsvpc",
  "requiresCompatibilities": ["FARGATE"],
  "cpu": "1024",
  "memory": "2048",
  "runtimePlatform": {
    "cpuArchitecture": "X86_64",
    "operatingSystemFamily": "LINUX"
  },
  "containerDefinitions": [{
    "name": "crawler",
    "essential": true,
    "stopTimeout": 120,
    "environment": [
      { "name": "MAX_RUN_DURATION", "value": "900" },
      { "name": "MAX_CONCURRENT_SOURCES", "value": "1" },
      { "name": "DB_POOL_MAX", "value": "10" },
      { "name": "ENRICHMENT_ENABLED", "value": "false" }
    ],
    "logConfiguration": {
      "logDriver": "awslogs",
      "options": {
        "awslogs-group": "/ecs/crawler-task",
        "awslogs-stream-prefix": "crawler",
        "awslogs-region": "${Region}"
      }
    }
  }],
  "ephemeralStorage": { "sizeInGiB": 21 }
}
```

### 1.3 Scaling Policies

**No ECS Service Auto-Scaling** is configured because crawler-task is NOT a long-running ECS Service. It is a one-shot Fargate Task triggered by events. Scaling is achieved by launching additional task instances.

| Policy | Trigger | Action | Cooldown | Limit |
|---|---|---|---|---|
| Time-based (primary) | EventBridge cron `0 2 * * ? *` | RunTask x1 | 24h (schedule-based) | 1 task |
| Queue-depth (burst) | CW Alarm: `ApproximateNumberOfMessagesVisible > 100` for 2 min | RunTask x(max - running) | 5 min | 5 total |
| Scaling alert | CW Alarm: P50 duration > 720s for 3 consecutive days | SNS notification to operator | N/A | Advisory only |

### 1.4 Burst Scaling EventBridge Rule

```json
{
  "Name": "crawler-task-burst-trigger",
  "EventPattern": {
    "source": ["aws.cloudwatch"],
    "detail-type": ["CloudWatch Alarm State Change"],
    "detail": {
      "alarmName": ["crawler-queue-depth-alarm"],
      "state": { "value": ["ALARM"] }
    }
  },
  "Targets": [{
    "Id": "run-burst-tasks",
    "Arn": "arn:aws:ecs:${Region}:${Account}:cluster/${Cluster}",
    "RoleArn": "arn:aws:iam::${Account}:role/crawler-burst-trigger-role",
    "EcsParameters": {
      "TaskDefinitionArn": "arn:aws:ecs:${Region}:${Account}:task-definition/crawler-task",
      "TaskCount": 1,
      "LaunchType": "FARGATE",
      "NetworkConfiguration": { "...": "private subnets" }
    }
  }]
}
```

---

## 2. Specific Scaling Triggers

| Metric | Source | Threshold | Evaluation | Action | SCAL Req |
|---|---|---|---|---|---|
| `ApproximateNumberOfMessagesVisible` | SQS CloudWatch | > 100 | 2 x 1-min periods | Launch additional tasks | SCAL-CT-001 |
| `crawler.run.duration_ms` (P50) | Custom CW metric | > 720,000ms | 3 consecutive runs | Alert: recommend parallelism increase | SCAL-CT-003 |
| ECS RunningTaskCount | ECS CloudWatch | >= 5 | Instant | Block new launches (ceiling) | SCAL-CT-004 |
| DynamoDB `ConsumedReadCapacityUnits` | DynamoDB CloudWatch | Throttling events | 1 x 1-min period | Alert (should not occur with on-demand) | SCAL-CT-006 |

---

## 3. Stateless Design Confirmation

### 3.1 Statelessness Guarantees

| Aspect | Status | Evidence | SCAL Req |
|---|---|---|---|
| No server-side session | Confirmed | No HTTP listener; no session store; no sticky state | SCAL-CT-007 |
| No in-process cache persisted | Confirmed | All caches bounded to task lifetime; ephemeral storage only | SCAL-CT-008 |
| No shared filesystem | Confirmed | No EBS/EFS mounts; each task has isolated ephemeral storage | SCAL-CT-010 |
| No IPC between tasks | Confirmed | Tasks communicate only via SQS (work distribution) and DynamoDB (lease) | SCAL-CT-010 |
| Identity via run_id + lease_token | Confirmed | ECS_RUN_ID env var + UUID lease_token; no hostname/IP dependency | SCAL-CT-009 |
| Config via environment | Confirmed | 12-factor; env vars + Secrets Manager; no baked-in config | SCAL-CT-011 |
| Reconstructible state | Confirmed | Source list from PG; cursor from crawl_source; lease from DynamoDB | SCAL-CT-008 |

### 3.2 Work Distribution Without Coordination

```
Daily Scheduled Run (single task):
  - Task loads all enabled sources from PostgreSQL
  - Processes sequentially (no contention)
  - Lease prevents double-execution

Burst Mode (multiple tasks):
  - Primary task enqueues source URLs to SQS
  - Burst tasks consume from SQS (no source overlap via visibility timeout)
  - Each task holds independent lease (different run_id)
  - DynamoDB dedup prevents duplicate item processing across tasks
  - No coordination protocol needed beyond SQS + DynamoDB
```

---

## 4. Data Partitioning Strategy

### 4.1 DynamoDB Partition Distribution

| Pattern | Partition Key | Distribution | Hot Partition Risk | Mitigation |
|---|---|---|---|---|
| A: Source+ExternalId dedup | `SRC#{source_id}` | Even across 10-100 sources | Low (each source is a separate partition) | Natural distribution by source_id |
| B: ContentHash dedup | `HASH#{sha256}` | Uniform (SHA-256 distribution) | None (cryptographic hash) | Inherent uniformity |
| C: Run lease | `LEASE#active` | Single key (hot by design) | Acceptable: 2 ops per 24h run | N/A; access frequency is negligible |

**Capacity estimation at 500 sources:**
- Pattern A: 500 partition key prefixes x avg 100 items/source = 50,000 items across 500 logical partitions
- Pattern B: 50,000 unique hashes uniformly distributed
- DynamoDB auto-splits partitions at 10GB or 3,000 RCU/1,000 WCU per partition
- At 50,000 items (~500 bytes each): ~25MB total; no partition splits needed

### 4.2 PostgreSQL Partitioning Plan

```
Phase 1 (Launch, <1M rows): Single unpartitioned content_item table
  - Index-based performance sufficient
  - No partition maintenance overhead

Phase 2 (>1M rows, ~Year 6 at current volume): Quarterly range partitioning
  - Migration via pg_partman (non-blocking)
  - Partition by created_at
  - Hot partition: current quarter (active INSERTs + queries)
  - Cold partitions: read-only, archived quarterly

CREATE TABLE crawler.content_item (
    ...
) PARTITION BY RANGE (created_at);

CREATE TABLE crawler.content_item_2027q1 PARTITION OF crawler.content_item
    FOR VALUES FROM ('2027-01-01') TO ('2027-04-01');
```

### 4.3 Archive Strategy

```
┌─────────────────────────────────────────────────────────┐
│ Daily Archive Job (pg_cron, 04:00 UTC)                   │
│                                                         │
│  content_item (hot, <90 days)                           │
│       │                                                 │
│       │  batch of 1000 rows per iteration               │
│       │  WHERE created_at < now() - interval '90 days'  │
│       ▼                                                 │
│  content_item_archive (cold, read-only)                 │
│       │                                                 │
│       │  No FK constraints                              │
│       │  Same schema, different retention               │
│       │  Queried only for audit/investigation           │
│       ▼                                                 │
│  Annual purge: archive > 2 years deleted                │
└─────────────────────────────────────────────────────────┘
```

---

## 5. Queue-Based Decoupling Design

### 5.1 Queue Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│                                                                  │
│  crawler-task                    Downstream Consumers            │
│  ┌───────────┐                   ┌─────────────────┐            │
│  │ Source    │  enqueue items    │ content-ingestion│            │
│  │ Processor │ ────────────────> │ worker           │            │
│  └───────────┘                   └────────┬────────┘            │
│                                           │                     │
│                     content-ingestion-queue.fifo                 │
│                     ┌──────────────────────────┐                │
│                     │ MessageGroupId: source_id │                │
│                     │ Dedup: item_id (5 min)    │                │
│                     │ Visibility: 300s          │                │
│                     │ Retention: 14 days        │                │
│                     │ SSE-SQS enabled           │                │
│                     └───────────┬──────────────┘                │
│                                 │ maxReceiveCount=3             │
│                                 ▼                               │
│                     ┌──────────────────────────┐                │
│                     │ content-ingestion-dlq     │                │
│                     │ (Standard queue)          │                │
│                     │ Alarm: depth > 0          │                │
│                     └──────────────────────────┘                │
│                                                                  │
└──────────────────────────────────────────────────────────────────┘
```

### 5.2 Message Contract

```python
# models/sqs_message.py
from pydantic import BaseModel, Field
from uuid import UUID
from datetime import datetime

class CrawlItemMessage(BaseModel):
    """SQS FIFO message body for content-ingestion queue."""
    model_config = ConfigDict(strict=True, frozen=True)

    item_id: UUID
    source_id: UUID
    run_id: UUID
    external_id: str = Field(max_length=2048)
    content_hash: str = Field(pattern=r"^[a-f0-9]{64}$")
    title: str | None = Field(default=None, max_length=1024)
    url: str = Field(pattern=r"^https?://")
    published_at: datetime | None = None
    raw_payload: dict  # max 64KB enforced at serialization
    source_kind: str
    correlation_id: UUID  # = run_id for tracing
    enqueued_at: datetime
```

### 5.3 Decoupling Properties

| Property | Design | Benefit |
|---|---|---|
| **Producer independence** | Crawler enqueues at its own rate; no synchronous wait for consumer | Crawler speed independent of downstream processing speed |
| **Consumer independence** | Consumer processes at its own rate; visibility timeout protects in-flight | Consumer can be scaled independently |
| **Failure isolation** | DLQ captures consumer failures; crawler unaffected | Crawler reliability unaffected by consumer bugs |
| **Schedule decoupling** | EventBridge parameter change; no code deploy needed | Operational flexibility |
| **Enrichment decoupling** | content_item.enrichment_status serves as backfill work queue | Enrichment runs on independent schedule |

---

## 6. Growth Capacity Planning

### 6.1 Linear Scaling Table

| Sources | Items/Day | Tasks Needed | Duration | Monthly Cost (est.) |
|---|---|---|---|---|
| 10 | ~100 | 1 (daily schedule) | ~120s | ~$2 |
| 50 | ~500 | 1 (daily schedule) | ~600s | ~$5-10 |
| 100 | ~1,000 | 2 (schedule + 1 burst) | ~600s per task | ~$10-15 |
| 250 | ~2,500 | 3-4 tasks | ~600s per task | ~$20-25 |
| 500 | ~5,000 | 5 tasks (max) | ~600s per task | ~$30-40 |

### 6.2 Architectural Ceiling

The current architecture supports up to 500 sources / 5,000 items per day without structural changes (SCAL-CT-025). Beyond this:

| Threshold | Bottleneck | Resolution (future, not in scope) |
|---|---|---|
| >500 sources | 5 tasks x 100 sources x 15min each | Multiple scheduled windows (morning + evening) |
| >5,000 items/day | SQS throughput (3,000 msg/s FIFO per group) | Multiple message groups or Standard queue |
| >50 concurrent PostgreSQL connections | RDS max_connections | RDS Proxy or larger instance |
| >40,000 DynamoDB WCU burst | On-demand burst limit | Request limit increase or provisioned capacity |
