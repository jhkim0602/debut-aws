# Scalability Requirements — platform-core

## Upstream Coverage

- Consumes: `inception/requirements-analysis/requirements.md` §NFR-PERF-001 (100 concurrent session baseline)
- Consumes: `inception/requirements-analysis/requirements.md` §NFR-PERF-004 (500 session capacity model — planning only)
- Consumes: `inception/requirements-analysis/requirements.md` §NFR-REL-001 (99.5% availability requires multi-instance)
- Consumes: `inception/requirements-analysis/requirements.md` §NFR-MNT-004 (replaceable adapters at boundaries)
- Consumes: `inception/requirements-analysis/requirements.md` §NFR-MNT-006 (no circular dependencies; feature/domain separation)
- Consumes: `construction/platform-core/nfr-requirements/tech-stack-decisions.md` §4.1 (ECS Fargate; min 2/max 8; CPU 60% target tracking; 100 RPS per target)
- Consumes: `construction/platform-core/nfr-requirements/tech-stack-decisions.md` §3.1 (pg pool max 20/task; statement timeout 5s)
- Consumes: `construction/platform-core/nfr-requirements/tech-stack-decisions.md` §3.3 (Redis ElastiCache Serverless)
- Consumes: `construction/platform-core/nfr-requirements/tech-stack-decisions.md` §4.5 (SQS for async decoupling)
- Consumes: `construction/platform-core/functional-design/domain-entities.md` §5.1 (notifications — partition strategy note at 10M rows)

---

## 1. Horizontal Scaling Requirements

### 1.1 Auto-Scaling Policy (ECS Service)

| Parameter | Value | Rationale |
|---|---|---|
| Scaling target | ECS Service desired count | Fargate tasks are the unit of horizontal scale |
| Minimum tasks | 2 | Availability: survive single-task failure without downtime (NFR-REL-001) |
| Maximum tasks | 8 | Cost bound for 100-session baseline; exceeds 500-session model at ~6 tasks |
| Scale-out cooldown | 60 seconds | Prevent flapping during traffic bursts; allow new tasks to register |
| Scale-in cooldown | 300 seconds | Conservative: avoid premature scale-in causing re-scaling churn |
| Task startup time budget | 15 seconds (health check pass) | New capacity available within 15s of launch decision |

### 1.2 Scaling Triggers

| Trigger | Metric Source | Threshold (Scale-Out) | Threshold (Scale-In) | Priority |
|---|---|---|---|---|
| CPU utilization | ECS Service average | > 60% for 60s | < 30% for 300s | Primary |
| ALB requests per target | ALB target group | > 100 per target for 60s | < 40 per target for 300s | Secondary |
| Event loop lag | Custom CloudWatch metric | > 100ms sustained 30s | N/A (CPU will also trigger) | Safety net |
| PostgreSQL pool exhaustion | Custom metric (acquire timeout count) | > 5 timeouts in 60s | N/A (manual investigation) | Emergency |
| SQS outbox queue depth | CloudWatch `ApproximateNumberOfMessagesVisible` | > 500 messages | N/A | Backpressure signal (not direct ECS scale; alerts operator) |

### 1.3 Scaling Acceptance Criteria

| Criterion | Pass | Fail |
|---|---|---|
| Scale-out triggered within 120s of CPU exceeding 60% sustained | New task launches | No scaling action after 120s |
| New task serves traffic within 15s of RUNNING state | ALB routes requests to new target | Task healthy but receiving no traffic |
| Scale-in does not reduce below minimum (2 tasks) | Minimum maintained | Service drops to 0 or 1 task |
| Scale-out from 2 to 4 tasks handles 200 RPS burst within 90s | p95 remains <=500ms during scale event | Latency spike >500ms for >60s during scale-out |
| No request failures during scale-in (graceful drain) | Zero 5xx from draining task | Connection reset or 502 during drain |

---

## 2. Stateless Design Requirements

### 2.1 Task Instance Statefulness Rules

| Category | Requirement | Enforcement |
|---|---|---|
| Session state | NONE in process memory; session identity derived from JWT on every request | No express-session, no in-memory session store |
| Request affinity | NONE required; any task can serve any request | ALB round-robin (no sticky sessions) |
| File system writes | NONE for application data; ephemeral /tmp only for transient processing | No local file persistence; no SQLite; no write-ahead log |
| In-memory caches | JWKS key cache only (immutable after fetch; identical across all tasks) | Cache content is deterministic — same keys on all instances |
| Background task state | Coordination via SQS (outbox relay) and PostgreSQL (reconciliation); not in-memory locks | No in-process mutex for cross-task coordination |

### 2.2 Shared State Location

| State | Storage | Access Pattern | Consistency Model |
|---|---|---|---|
| User identity and status | PostgreSQL (authoritative) + Redis (cache) | Cache-aside with 300s TTL; immediate invalidation on status change | Strong (PostgreSQL) / Eventual (Redis, <=300s stale on happy path; <=1s on invalidation) |
| Community data (posts, comments, likes) | PostgreSQL only | Direct query per request; no cross-task cache | Strong (single-writer PostgreSQL) |
| Notification state | PostgreSQL only | Index-backed queries per recipient | Strong |
| Rate limiting counters | Redis (shared) | INCR with TTL per window | Eventually consistent (acceptable: off-by-one during concurrent increment is safe) |
| Domain event outbox | PostgreSQL (transactional write) | Relay polls for unpublished; SQS for delivery | Exactly-once write (same TX as business op); at-least-once delivery |

### 2.3 Stateless Acceptance Criteria

| Criterion | Pass | Fail |
|---|---|---|
| Kill any single ECS task mid-request: no data loss for committed transactions | All committed writes preserved in PostgreSQL | Data loss on task termination |
| Route same user's consecutive requests to different tasks: identical behavior | Responses functionally equivalent | Response differs based on which task served it |
| Deploy new task version alongside old version during rolling update: no conflict | Both versions serve requests correctly during overlap | State corruption or conflicting behavior during rollout |
| Redis unavailable: all functionality works (degraded latency, no errors) | Graceful degradation path | Errors or 5xx when Redis is down |

---

## 3. Data Partitioning Approach

### 3.1 Current Scale Strategy (100 Sessions)

| Table | Row Estimate (1 Year) | Partitioning | Rationale |
|---|---|---|---|
| `users` | ~10,000 | None (single table) | Low cardinality; B-tree indexes sufficient |
| `user_profiles` | ~10,000 | None | 1:1 with users; same scale |
| `community_posts` | ~100,000 | None | Partial indexes (status=PUBLISHED) keep active set small |
| `community_post_comments` | ~500,000 | None | Partial index on post_id + status efficient for thread loading |
| `community_post_likes` | ~1,000,000 | None | Composite PK (post_id, user_id) keeps lookup O(log n) |
| `squads` | ~1,000 | None | Negligible scale |
| `squad_memberships` | ~5,000 | None | Negligible scale |
| `notifications` | ~5,000,000 | **Prepared for range partition** (created_at monthly) | Highest volume; domain-entities.md notes partition at 10M rows |
| `content_items` | ~500,000 | None (owned by D5 crawler; read-only for platform-core) | Partial indexes by content_type_tag + enrichment_status |

### 3.2 Partition Readiness — Notifications

| Aspect | Specification |
|---|---|
| Partition key | `created_at` (monthly ranges) |
| Implementation trigger | `notifications` row count exceeds 10M OR single-month query scan exceeds 100ms p95 |
| Partition pruning | Queries always include `created_at` range (enforced by application layer: max 90-day lookback) |
| Maintenance | Monthly partition creation automated via pg_partman or scheduled DDL (owned by data-contracts) |
| Migration path | `ALTER TABLE notifications RENAME TO notifications_legacy; CREATE TABLE notifications (...) PARTITION BY RANGE (created_at); attach legacy as first partition` |
| Current design | Single table with partial index `notifications_recipient_unread_idx` — performant up to 10M rows |

### 3.3 Index Strategy for Scale

| Pattern | Implementation | Scale Behavior |
|---|---|---|
| Cursor-based pagination | `WHERE created_at < :cursor ORDER BY created_at DESC LIMIT 50` | O(log n) regardless of total rows; no OFFSET |
| Partial indexes | All feed/list queries filter by status (WHERE status = 'PUBLISHED') | Only active rows in index; dead rows excluded from scans |
| GIN indexes on JSONB | `jsonb_path_ops` for skills, tags search | Efficient containment queries; no full-table scan |
| Composite indexes | `(author_id, created_at DESC) WHERE status != 'DELETED'` | User-specific queries prune by author first |

### 3.4 Data Growth Acceptance Criteria

| Criterion | Pass | Fail |
|---|---|---|
| Community feed query p95 <=100ms at 100,000 posts | Measured with synthetic seed data | Query exceeds 100ms p95 |
| Notification unread list p95 <=50ms at 5,000,000 notifications | Partial index scan efficient | Full table scan or p95 >50ms |
| No sequential scan on any table for paginated list endpoints | EXPLAIN shows index scan or index-only scan | Seq Scan in query plan |
| Cursor pagination returns consistent results under concurrent writes | No missed or duplicated items | Items skipped or repeated between pages |

---

## 4. Queue-Based Decoupling

### 4.1 SQS Outbox Queue Architecture

```
platform-core (producer)
       |
       v
[PostgreSQL outbox table]  -- same transaction as business write
       |
       v (relay: poll every 1s, batch 50)
[SQS Standard Queue: platform-core-events]
       |
       v
[SQS Dead Letter Queue: platform-core-events-dlq]  -- after 3 failures
       |
       v
[Consumer: notification-worker (separate ECS task or Lambda)]
```

### 4.2 Queue Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Queue type | SQS Standard (not FIFO) | At-least-once sufficient; ordering not required across aggregates; higher throughput |
| Visibility timeout | 30 seconds | Consumer processing time budget per message |
| Message retention | 14 days | Safety net for consumer outages |
| Max receive count (before DLQ) | 3 | Poison messages isolated after 3 attempts |
| DLQ retention | 14 days | Operator review window |
| Delivery delay | 0 seconds | Events should be consumable immediately |
| Long polling wait | 20 seconds | Reduce empty responses; standard SQS best practice |

### 4.3 Backpressure Handling

| Signal | Threshold | Response |
|---|---|---|
| Outbox table row count (unpublished) | > 1000 rows | CloudWatch alarm; investigate relay failure |
| SQS queue depth | > 500 messages visible | CloudWatch alarm; consumer may be down or slow |
| SQS oldest message age | > 300 seconds | CloudWatch alarm; consumer processing lag |
| Relay batch failure rate | > 50% of batches fail in 5 minutes | Circuit breaker: pause relay, alert operator |

### 4.4 Decoupling Benefits

| Coupling Removed | Before (Without Queue) | After (With Queue) |
|---|---|---|
| Post publish notification | Synchronous: post write + notification insert in same request | Async: post write commits; event relayed; notification created by consumer |
| Like notification | Synchronous: like + notification in same transaction | Async: like commits fast; notification eventual |
| User status change propagation | Cache invalidation inline (blocking) | Event published; cache worker invalidates (non-blocking to request) |
| Cross-unit communication | platform-core calls other units directly | Event published to SQS; consumer routes to appropriate unit |

### 4.5 Queue Acceptance Criteria

| Criterion | Pass | Fail |
|---|---|---|
| Business write (post create) completes without waiting for notification delivery | Post response time unaffected by notification system load | Post latency increases when notification consumer is slow |
| Outbox relay delivers 95% of events to SQS within 5 seconds of business write | Measured via trace span timestamps | >5% of events take longer than 5s |
| Consumer failure does not affect producer (platform-core) | Platform-core operates normally with consumer stopped | Platform-core errors or slowdown when consumer is down |
| DLQ messages retain full event payload for debugging | Message body parseable and contains aggregate_id, event_type, timestamp, payload | Truncated or unreadable DLQ messages |
| Zero message loss during normal operation (at-least-once guarantee) | All outbox rows eventually have corresponding SQS delivery | Events written to outbox but never delivered to SQS |

---

## 5. Auto-Scaling Policies (Detailed)

### 5.1 Target Tracking Policies

| Policy Name | Metric | Target Value | Type |
|---|---|---|---|
| `platform-core-cpu-tracking` | `ECSServiceAverageCPUUtilization` | 60% | Target Tracking (primary) |
| `platform-core-alb-request-tracking` | `ALBRequestCountPerTarget` | 100 | Target Tracking (secondary) |

### 5.2 Step Scaling (Emergency)

| Alarm | Threshold | Scaling Action | Cooldown |
|---|---|---|---|
| `platform-core-cpu-critical` | CPU > 85% for 60s | Add 2 tasks immediately | 60s |
| `platform-core-5xx-spike` | 5xx rate > 5% for 30s | Add 1 task | 120s |

### 5.3 Scaling Scenarios

| Scenario | Expected Behavior | Validation Method |
|---|---|---|
| Traffic ramp from 0 to 100 RPS over 5 minutes | Stay at 2 tasks (each handles 50 RPS < 100 threshold) | Load test with linear ramp |
| Traffic spike to 250 RPS sustained | Scale from 2 to 3 tasks within 120s | Burst load test |
| Traffic spike to 500 RPS sustained | Scale from 2 to 5-6 tasks within 5 minutes | Capacity model validation |
| Traffic drops from 200 RPS to 20 RPS | Scale from 3 tasks to 2 tasks after 300s cooldown | Traffic reduction test |
| Single task OOM kill | Remaining task handles all traffic; replacement task launches within 60s | Chaos injection |
| Deployment (rolling update) | Min healthy 50% (1 of 2 tasks minimum); max 200% (4 tasks during deploy) | Deployment under load |

### 5.4 Scaling Cost Boundaries

| Tasks Running | Monthly Fargate Cost (approx) | Scenario |
|---|---|---|
| 2 (minimum) | ~$29/month (0.5 vCPU, 1GB, 730h x 2) | Idle/low traffic baseline |
| 4 (moderate load) | ~$58/month | Sustained 200 RPS |
| 8 (maximum) | ~$116/month | Extreme burst or failure recovery |

### 5.5 Scaling Acceptance Criteria Summary

| Criterion | Pass | Fail |
|---|---|---|
| Horizontal scale from 2 to 4 tasks introduces zero downtime | All requests during scale-out return 2xx/4xx (no 5xx from scaling) | Any 5xx attributable to scaling event |
| Horizontal scale preserves request correctness | No duplicate writes, no lost writes, no stale reads during scale event | Data inconsistency during scale transition |
| Auto-scaling responds within 120s of threshold breach | CloudWatch alarm -> scaling action -> new task RUNNING within 120s | Scaling action delayed beyond 120s |
| Maximum 8 tasks sufficient for 500-session capacity model | P95 <=500ms at 500 RPS with 6-8 tasks | Cannot achieve throughput target within max tasks |
| Scale-in graceful drain: zero in-flight request failures | ALB deregistration drain (300s) completes all active connections | Connection reset or 502 during task drain |

---

## Review

**Reviewer**: aidlc-architect-agent (Opus 4.6)
**Verdict**: READY — Scalability requirements are testable (explicit pass/fail criteria in every section), traceable to upstream NFR-PERF-001/004 and NFR-REL-001, specific to platform-core's ECS Fargate + PostgreSQL + Redis + SQS architecture, and consistent with tech-stack-decisions resource allocations. Stateless design is enforced with clear rules. Data partitioning is deferred appropriately (10M row trigger for notifications). Queue-based decoupling eliminates synchronous coupling for all non-critical-path operations.
