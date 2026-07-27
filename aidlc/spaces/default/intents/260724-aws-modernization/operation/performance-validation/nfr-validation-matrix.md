# NFR Validation Matrix — Performance Validation

## Upstream Coverage

- Consumes: `construction/platform-core/nfr-requirements/performance-requirements.md` (all sections)
- Consumes: `construction/platform-core/nfr-design/performance-design.md` (caching, connection pools, async processing)
- Consumes: `construction/platform-core/nfr-design/scalability-design.md` (auto-scaling, stateless design)
- Consumes: `operation/observability-setup/slo-config.md` (SLO targets, error budgets)
- Consumes: `operation/performance-validation/load-test-plan.md` (test scenarios, thresholds)

---

## 1. Latency SLOs

| NFR ID | Requirement | Source Artifact | Validation Method | Pass Criterion | Status |
|---|---|---|---|---|---|
| SLO-LAT-01 | Job search p95 < 500ms | slo-config.md | k6 load test (S1, S2, S3) | `http_req_duration{name:job-search}` p95 < 500ms across all scenarios | PENDING |
| SLO-LAT-02 | Job apply p95 < 800ms | slo-config.md | k6 load test (S1, S2, S3) | `http_req_duration{name:job-apply}` p95 < 800ms | PENDING |
| SLO-LAT-03 | Auth login p95 < 500ms | slo-config.md | Cognito `InitiateAuth` duration measured in k6 `setup()` | Cognito auth latency p95 < 500ms (external to platform-api; measured separately) | PENDING |
| SLO-LAT-04 | Portfolio view p95 < 400ms | slo-config.md | k6 load test (S1, S2, S3) | `http_req_duration{name:portfolio-view}` p95 < 400ms | PENDING |
| SLO-LAT-05 | Profile read p95 < 300ms | performance-requirements.md §1.2 | k6 load test (S1, S2, S3) | `http_req_duration{name:profile-read}` p95 < 300ms | PENDING |
| SLO-LAT-06 | Aggregate non-streaming API p95 <= 300ms | performance-requirements.md §1.2 | k6 aggregate threshold | 99% of 1-min windows within target during 30-min NFR-PERF-001 test | PENDING |
| SLO-LAT-07 | Aggregate non-streaming API p99 <= 500ms | performance-requirements.md §1.2 | k6 aggregate threshold | p99 does not breach 500ms in steady state | PENDING |
| SLO-LAT-08 | Auth pipeline overhead (cache hit) p95 <= 50ms | performance-requirements.md §1.2 | OpenTelemetry span `auth.pipeline` | Measured separately in k6 + OTLP trace correlation | PENDING |
| SLO-LAT-09 | Profile CRUD p95 <= 60ms | performance-requirements.md §1.1 | k6 `profile-read` tag | p95 < 300ms (outer budget including auth); inner span < 60ms | PENDING |
| SLO-LAT-10 | Community feed list p95 <= 100ms | performance-requirements.md §1.1 | k6 `feed-list` tag + OTLP span | Inner operation span p95 <= 100ms | PENDING |
| SLO-LAT-11 | Notification list p95 <= 50ms | performance-requirements.md §1.1 | k6 `notification-list` tag + OTLP span | Inner operation span p95 <= 50ms | PENDING |
| SLO-LAT-12 | Health check p95 <= 15ms | performance-requirements.md §1.1 | Integration test (ALB health probe response time) | ALB logs `target_processing_time` p95 for /health < 15ms | PENDING |

---

## 2. Availability SLO

| NFR ID | Requirement | Source Artifact | Validation Method | Pass Criterion | Status |
|---|---|---|---|---|---|
| SLO-AVAIL-01 | Platform-API availability 99.5% (30-day rolling) | slo-config.md | CloudWatch ALB metrics (2xx+3xx / total) | No more than 3.6 hours downtime per 30-day window | PENDING |
| SLO-AVAIL-02 | HTTP 5xx rate < 1% during load test | performance-requirements.md §5.4 | k6 `http_req_failed` threshold | `rate < 0.01` across all scenarios | PENDING |
| SLO-AVAIL-03 | Zero data loss during load test | performance-requirements.md §5.4 | k6 write verification (POST followed by GET confirm) | All write operations confirmed persisted | PENDING |
| SLO-AVAIL-04 | Zero authorization errors during load test | performance-requirements.md §5.4 | k6 error categorization (no 401/403 for authenticated requests) | No unexpected auth failures | PENDING |

---

## 3. Connection Pool and Resource Limits

| NFR ID | Requirement | Source Artifact | Validation Method | Pass Criterion | Status |
|---|---|---|---|---|---|
| POOL-01 | PostgreSQL max_connections per task = 20 | performance-requirements.md §4.2 | Unit test (pool config validation) + load test observation | `pg.pool.total` never exceeds 20 per task during load | PENDING |
| POOL-02 | PostgreSQL total connections <= 80 at 4 tasks | performance-requirements.md §2.1 | CloudWatch custom metric `platform-core/PgPoolTotal` | Aggregate across tasks <= 80 | PENDING |
| POOL-03 | PostgreSQL pool utilization <= 80% during load | performance-requirements.md §5.4 | CloudWatch metric + k6 observation | No acquire-timeout errors; pool_waiting < 5 sustained | PENDING |
| POOL-04 | PostgreSQL acquire timeout = 3000ms | performance-requirements.md §4.2 | Unit test (config validation) | Configured value matches spec | PENDING |
| POOL-05 | PostgreSQL statement timeout = 5000ms | performance-requirements.md §4.2 | Integration test (long query killed at 5s) | Query exceeding 5s returns error; does not hang | PENDING |
| POOL-06 | Redis max connections per task = 10 | performance-requirements.md §4.2 | Unit test (config validation) | ioredis config `maxRetriesPerRequest` and connection count verified | PENDING |
| POOL-07 | Redis command timeout = 1000ms | performance-requirements.md §4.2 | Integration test (simulate slow Redis) | Commands exceeding 1s timeout; fallback to PostgreSQL | PENDING |
| RES-01 | Node.js heap limit = 768MB | performance-requirements.md §4.1 | Container start command verification | `--max-old-space-size=768` present in task definition CMD | PENDING |
| RES-02 | Request body size limit = 1MB | performance-requirements.md §4.3 | Integration test (send >1MB body) | HTTP 413 returned; request rejected | PENDING |
| RES-03 | Event loop lag threshold < 100ms | performance-requirements.md §4.3 | k6 endurance test + CloudWatch alarm | `platform-core/EventLoopLag` p99 < 100ms sustained during S3 | PENDING |

---

## 4. Caching Requirements

| NFR ID | Requirement | Source Artifact | Validation Method | Pass Criterion | Status |
|---|---|---|---|---|---|
| CACHE-01 | Redis identity cache hit rate >= 90% steady state | performance-requirements.md §3.2 | Redis INFO stats during k6 load test (S1 steady state) | `keyspace_hits / (keyspace_hits + keyspace_misses)` >= 0.90 | PENDING |
| CACHE-02 | Redis identity cache TTL = 300s | performance-requirements.md §3.2 | Unit test (cache module config) | TTL verified at 300s; key expires after 300s confirmed | PENDING |
| CACHE-03 | Redis cache invalidation on status change < 1s | performance-requirements.md §3.2 | Integration test (suspend user, verify next request denied) | Cache DEL propagation within 1 second | PENDING |
| CACHE-04 | JWKS cache TTL = 3600s | performance-requirements.md §3.1 | Unit test (JWKS cache module config) | Cache entry expires after 3600s; refresh triggered | PENDING |
| CACHE-05 | JWKS cache grace period = 600s (serve stale on fetch failure) | performance-requirements.md §3.1 | Integration test (simulate JWKS endpoint failure) | Auth continues working for 600s with stale keys | PENDING |
| CACHE-06 | JWKS single-flight refresh (no thundering herd) | performance-requirements.md §3.1 | Unit test (concurrent cache miss only triggers 1 fetch) | Single outbound request despite multiple concurrent misses | PENDING |
| CACHE-07 | JWT verification p99 <= 15ms (cached keys) | performance-requirements.md §3.1 | k6 steady-state latency + OTLP `auth.jwt_verify` span | After warmup, span p99 < 15ms | PENDING |
| CACHE-08 | Identity mapping latency: 8ms (cache hit) vs 40ms (miss) | performance-requirements.md §3.2 | OTLP span `auth.identity_cache` with `cache_hit` dimension | Cache hit path p95 < 8ms; miss path p95 < 40ms | PENDING |

---

## 5. Throughput and Capacity

| NFR ID | Requirement | Source Artifact | Validation Method | Pass Criterion | Status |
|---|---|---|---|---|---|
| THRU-01 | 100 concurrent sessions at 100 RPS sustained | performance-requirements.md §2.1 | k6 S2-PEAK (50 VUs at ~2 RPS each = 100 RPS) | System sustains 100 RPS with all SLOs met | PENDING |
| THRU-02 | Peak burst 200 RPS (5-second window) | performance-requirements.md §2.1 | k6 spike embedded in S2-PEAK scenario | 200 RPS burst does not cause errors or SLO breach | PENDING |
| THRU-03 | Cold start: first healthy ALB response within 15s | performance-requirements.md §1.3 | ECS task restart observation (manual or during rolling deploy) | ALB health check passes within 15s of task RUNNING | PENDING |
| THRU-04 | NestJS bootstrap <= 5s | performance-requirements.md §1.3 | Application log timestamp delta (`NestApplication started`) | Measured from container start to server listening | PENDING |
| THRU-05 | First request after bootstrap <= 500ms | performance-requirements.md §1.3 | First ALB request after new task marked healthy | Response within 500ms including JWKS cold fetch | PENDING |

---

## 6. SQS and Async Processing

| NFR ID | Requirement | Source Artifact | Validation Method | Pass Criterion | Status |
|---|---|---|---|---|---|
| SQS-01 | Outbox relay: events reach SQS within 5s (p95) | performance-requirements.md §5.4 | OTLP trace span (business write to SQS ack) during load test | Relay latency p95 < 5s | PENDING |
| SQS-02 | Outbox relay poll interval = 1000ms | performance-requirements.md §5.1 | Unit test (relay service configuration) | Verified interval; no excess polling | PENDING |
| SQS-03 | Outbox batch size = 10 messages | performance-requirements.md §4.4 | Unit test (batch send configuration) | SendMessageBatch called with max 10 | PENDING |
| SQS-04 | DLQ max receive count = 3 | performance-requirements.md §4.4 | Integration test (simulate 3 processing failures) | Message moves to DLQ after 3rd failure | PENDING |
| SQS-05 | SQS message age alarm (ApproximateAgeOfOldestMessage) | performance-requirements.md §5.1 | CloudWatch alarm validation | Alarm fires when oldest message > 60s | PENDING |
| SQS-06 | In-flight message limit per task = 50 | performance-requirements.md §4.4 | Unit test (buffer configuration) | Backpressure engages at 50 buffered messages | PENDING |

---

## 7. Auto-Scaling

| NFR ID | Requirement | Source Artifact | Validation Method | Pass Criterion | Status |
|---|---|---|---|---|---|
| SCALE-01 | ECS min tasks = 2 | scalability-design.md §1.1 | CDK stack inspection + ECS console | `MinCapacity = 2` in scaling config | PENDING |
| SCALE-02 | ECS max tasks = 8 | scalability-design.md §1.1 | CDK stack inspection + ECS console | `MaxCapacity = 8` in scaling config | PENDING |
| SCALE-03 | CPU target tracking: scale-out at 60% | scalability-design.md §2.1 | k6 S2-PEAK triggers scaling; observe CloudWatch alarm | Scale-out fires within 60s of CPU > 60% | PENDING |
| SCALE-04 | ALB request count target: 100/target | scalability-design.md §2.1 | k6 S2-PEAK (observe if secondary policy fires) | Policy triggers when requests/target exceeds 100 | PENDING |
| SCALE-05 | Emergency step scaling: CPU > 85% adds 2 tasks | scalability-design.md §2.1 | Stress test or simulated CPU spike | 2 tasks added within 60s of alarm | PENDING |
| SCALE-06 | 5xx spike scaling: > 5% 5xx adds 1 task | scalability-design.md §2.1 | Simulated error injection | Task added within 120s of 5xx spike | PENDING |
| SCALE-07 | Scale-in cooldown = 300s | scalability-design.md §2.1 | Observe S2-PEAK ramp-down behavior | Tasks do not scale in for 300s after load removal | PENDING |
| SCALE-08 | Task startup to traffic <= 15s | scalability-design.md §1.3 | Observe new task during S2-PEAK scaling event | Time from launch decision to first ALB request served | PENDING |
| SCALE-09 | Deregistration delay = 300s (graceful) | scalability-design.md §1.2 | Observe scale-in; no connection drops | In-flight requests complete during deregistration | PENDING |
| SCALE-10 | Stateless design (no sticky sessions) | scalability-design.md §3.2 | Verify ALB stickiness disabled; requests distributed evenly | Round-robin distribution across tasks confirmed | PENDING |

---

## 8. Bedrock Circuit Breaker (Future — AI Worker)

| NFR ID | Requirement | Source Artifact | Validation Method | Pass Criterion | Status |
|---|---|---|---|---|---|
| CB-01 | Bedrock circuit breaker: OPEN after 5 failures in 60s | performance-design.md §3 (overflow strategy pattern) | Integration test (mock Bedrock 5 consecutive failures) | Circuit opens; subsequent calls fast-fail without invoking Bedrock | N/A (ai-job-worker, not platform-core) |
| CB-02 | Circuit breaker half-open probe interval = 30s | — | Integration test (verify probe after 30s) | Single probe sent after 30s; success closes circuit | N/A (ai-job-worker) |

---

## 9. Validation Status Summary

| Category | Total NFRs | Validated | Pending | N/A |
|---|---|---|---|---|
| Latency SLOs | 12 | 0 | 12 | 0 |
| Availability SLOs | 4 | 0 | 4 | 0 |
| Connection Pools / Resources | 10 | 0 | 10 | 0 |
| Caching | 8 | 0 | 8 | 0 |
| Throughput / Capacity | 5 | 0 | 5 | 0 |
| SQS / Async Processing | 6 | 0 | 6 | 0 |
| Auto-Scaling | 10 | 0 | 10 | 0 |
| Bedrock Circuit Breaker | 2 | 0 | 0 | 2 |
| **Total** | **57** | **0** | **55** | **2** |

---

## 10. Validation Method Legend

| Method | Description | When Executed |
|---|---|---|
| k6 load test | k6 scenario execution against ALB in isolated validation window | Post-provisioning, pre-deployment |
| Unit test | Vitest/Jest test verifying configuration values and module behavior | CI pipeline (every commit) |
| Integration test | Test requiring running services (DB, Redis, application) | CI pipeline or local Docker Compose |
| CloudWatch alarm | AWS CloudWatch alarm configuration verified via CDK/IaC | Post-provisioning stack verification |
| OTLP span analysis | OpenTelemetry trace span duration measured via X-Ray/Tempo | During load test execution |
| CDK stack inspection | Review of synthesized CloudFormation for correct resource configuration | Pre-deployment review |
| Manual observation | Human-verified during load test or deployment event | Isolated validation window |
