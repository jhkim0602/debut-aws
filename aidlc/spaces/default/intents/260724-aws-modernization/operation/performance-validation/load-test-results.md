# Load Test Results — Performance Validation

## Status: NOT YET EXECUTED

Load tests have not been executed. The shared AWS environment has not yet been provisioned. This document defines pass/fail criteria and provides the result template to be populated during the isolated validation window post-provisioning.

---

## 1. Pass/Fail Criteria

### 1.1 Per-Endpoint Latency Criteria

Routes match the actual NestJS `@Controller()` declarations (no global prefix — `setGlobalPrefix` is absent). Auth is Cognito-managed; JWT tokens are pre-acquired in k6 `setup()` and reused for the test duration — no auth endpoints in the test mix.

| Endpoint | Tag | p95 Threshold | p99 Threshold | Error Rate | Connection Timeout | Pass Condition |
|---|---|---|---|---|---|---|
| `GET /jobs` | job-search | < 500ms | < 1000ms | < 1% | 0% | ALL criteria met |
| `POST /jobs/:id/apply` | job-apply | < 800ms | < 1500ms | < 1% | 0% | ALL criteria met |
| `GET /portfolios/:id` | portfolio-view | < 400ms | < 800ms | < 1% | 0% | ALL criteria met |
| `GET /profile` | profile-read | < 300ms | < 500ms | < 1% | 0% | ALL criteria met |
| `GET /communities/:id/posts` | feed-list | < 300ms | < 500ms | < 1% | 0% | ALL criteria met |
| `GET /notifications` | notification-list | < 300ms | < 500ms | < 1% | 0% | ALL criteria met |
| `POST /communities/:id/posts` | post-create | < 300ms | < 500ms | < 1% | 0% | ALL criteria met |

### 1.2 Aggregate Criteria

| Metric | Threshold | Scope | Pass Condition |
|---|---|---|---|
| All API requests p95 | <= 300ms | Aggregate across all endpoints | 99% of 1-minute windows within target |
| All API requests p99 | <= 500ms | Aggregate | p99 must not breach during steady state |
| HTTP 5xx error rate | < 1% | Per 5-minute window | No window exceeds 1% |
| Connection timeout count | 0 | Entire test duration | Zero TCP connection failures |
| Data loss | 0 | Write operations | All POST requests confirmed persisted |
| Authorization errors | 0 | All authenticated requests | No unauthorized access |

### 1.3 Auto-Scaling Criteria (S2-PEAK Only)

| Criterion | Threshold | Pass Condition |
|---|---|---|
| Scale-out triggered | Within 120s of CPU > 60% | ECS `RunningTaskCount` increases |
| New tasks serving traffic | Within 15s of task RUNNING | ALB marks target healthy |
| Latency during scale-out | Does not breach SLO | No 1-min window p95 > 500ms during scaling |
| Scale-in after ramp-down | Within 300s of load removal | Tasks return toward `desiredCount=2` |

### 1.4 Endurance-Specific Criteria (S3-ENDURANCE Only)

| Criterion | Threshold | Pass Condition |
|---|---|---|
| p95 drift (first 5min vs last 5min) | <= 10% increase | Latency stable over 30 minutes |
| Heap memory growth | < 50MB total RSS increase | No memory leak |
| Event loop lag sustained | < 100ms p99 | No event loop degradation |
| PostgreSQL pool exhaustion | 0 acquire-timeout errors | Pool healthy entire duration |
| OOM kills | 0 | No ECS task restarts due to memory |
| Redis connection drops | 0 | Stable connection throughout |

---

## 2. Failure Protocol

### 2.1 If Any Endpoint Fails p95 Criterion

1. **BLOCK DEPLOYMENT** immediately — do not proceed to production release
2. **File GitHub issue** with label `performance-regression` and severity `S2-HIGH`
3. **Capture evidence**: k6 results JSON, CloudWatch dashboard screenshot, application logs for the failing window
4. **Root cause analysis**: Identify bottleneck using X-Ray traces and event loop lag metrics
5. **Retest**: After fix is applied, re-run the full scenario that failed
6. **Document**: Update this file with retest results

### 2.2 If Error Rate Exceeds 1%

1. **BLOCK DEPLOYMENT**
2. **Immediate investigation**: Categorize errors (5xx vs timeout vs connection refused)
3. **Check resource exhaustion**: PostgreSQL pool (`PgPoolWaiting`), Redis (`EvictedKeys`), ECS CPU/Memory
4. **File GitHub issue** with label `performance-regression`, severity `S1-CRITICAL` if 5xx indicates data loss

### 2.3 If Auto-Scaling Fails to Trigger

1. **BLOCK DEPLOYMENT** (service cannot handle peak load without scaling)
2. **Verify alarm configuration**: Check CloudWatch alarm threshold and evaluation period
3. **Verify IAM**: Confirm ECS service-linked role has `application-autoscaling:*` permissions
4. **Verify target tracking policy**: Confirm policy attached to service

### 2.4 If Endurance Drift Exceeds 10%

1. **Flag as memory leak or resource exhaustion** — file GitHub issue with label `memory-leak`
2. **Capture heap snapshots**: Take snapshots at t=5min, t=15min, t=25min
3. **Check connection pool**: Monitor active/idle connections over time
4. **BLOCK DEPLOYMENT** until drift root cause identified and resolved

---

## 3. Result Template

### 3.1 Scenario Results

#### S1-NORMAL (20 VUs, 5 min steady)

| Field | Value |
|---|---|
| Test Run Date | _NOT YET EXECUTED_ |
| k6 Version | — |
| ALB Target | — |
| ECS Starting Tasks | 2 |
| Duration | 6 min (30s ramp-up + 5m steady + 30s ramp-down) |
| Total Requests | — |
| Iterations Completed | — |

| Endpoint | p50 | p95 | p99 | Error Rate | Pass/Fail |
|---|---|---|---|---|---|
| job-search | — | — | — | — | — |
| job-apply | — | — | — | — | — |
| portfolio-view | — | — | — | — | — |
| profile-read | — | — | — | — | — |
| feed-list | — | — | — | — | — |
| notification-list | — | — | — | — | — |
| post-create | — | — | — | — | — |

| Aggregate Metric | Value | Threshold | Pass/Fail |
|---|---|---|---|
| Overall p95 | — | <= 300ms | — |
| Overall p99 | — | <= 500ms | — |
| Error rate | — | < 1% | — |
| Connection timeouts | — | 0 | — |

**Auto-Scaling Observed**: N/A (not expected at 20 VUs)
**Verdict**: _NOT YET EXECUTED_

---

#### S2-PEAK (50 VUs, 10 min steady)

| Field | Value |
|---|---|
| Test Run Date | _NOT YET EXECUTED_ |
| k6 Version | — |
| ALB Target | — |
| ECS Starting Tasks | 2 |
| Duration | 11 min (30s ramp-up + 10m steady + 30s ramp-down) |
| Total Requests | — |
| Iterations Completed | — |

| Endpoint | p50 | p95 | p99 | Error Rate | Pass/Fail |
|---|---|---|---|---|---|
| job-search | — | — | — | — | — |
| job-apply | — | — | — | — | — |
| portfolio-view | — | — | — | — | — |
| profile-read | — | — | — | — | — |
| feed-list | — | — | — | — | — |
| notification-list | — | — | — | — | — |
| post-create | — | — | — | — | — |

| Aggregate Metric | Value | Threshold | Pass/Fail |
|---|---|---|---|
| Overall p95 | — | <= 300ms | — |
| Overall p99 | — | <= 500ms | — |
| Error rate | — | < 1% | — |
| Connection timeouts | — | 0 | — |

| Auto-Scaling Metric | Value | Expected |
|---|---|---|
| Scale-out triggered at | — | CPU > 60% |
| Time to new task RUNNING | — | < 120s |
| Time to target healthy | — | < 15s after RUNNING |
| Peak task count | — | 3-4 |
| Latency during scale event | — | No SLO breach |
| Scale-in began at | — | ~300s after ramp-down |

**Verdict**: _NOT YET EXECUTED_

---

#### S3-ENDURANCE (20 VUs, 30 min steady)

| Field | Value |
|---|---|
| Test Run Date | _NOT YET EXECUTED_ |
| k6 Version | — |
| ALB Target | — |
| ECS Starting Tasks | 2 |
| Duration | 31 min (30s ramp-up + 30m steady + 30s ramp-down) |
| Total Requests | — |
| Iterations Completed | — |

| Endpoint | p50 | p95 | p99 | Error Rate | Pass/Fail |
|---|---|---|---|---|---|
| job-search | — | — | — | — | — |
| job-apply | — | — | — | — | — |
| portfolio-view | — | — | — | — | — |
| profile-read | — | — | — | — | — |
| feed-list | — | — | — | — | — |
| notification-list | — | — | — | — | — |
| post-create | — | — | — | — | — |

| Aggregate Metric | Value | Threshold | Pass/Fail |
|---|---|---|---|
| Overall p95 | — | <= 300ms | — |
| Overall p99 | — | <= 500ms | — |
| Error rate | — | < 1% | — |
| Connection timeouts | — | 0 | — |

| Endurance Metric | Value | Threshold | Pass/Fail |
|---|---|---|---|
| p95 first 5 min | — | baseline | — |
| p95 last 5 min | — | <= baseline x 1.10 | — |
| Drift % | — | <= 10% | — |
| Heap RSS start | — | — | — |
| Heap RSS end | — | < start + 50MB | — |
| Event loop lag p99 (max sustained) | — | < 100ms | — |
| PG pool acquire timeouts | — | 0 | — |
| OOM kills | — | 0 | — |
| Redis disconnections | — | 0 | — |

**Verdict**: _NOT YET EXECUTED_

---

### 3.2 Summary Verdict

| Scenario | Status | Deployment Gate |
|---|---|---|
| S1-NORMAL | _NOT YET EXECUTED_ | — |
| S2-PEAK | _NOT YET EXECUTED_ | — |
| S3-ENDURANCE | _NOT YET EXECUTED_ | — |
| **Overall** | **NOT YET EXECUTED** | **BLOCKED until all scenarios PASS** |

---

## 4. Execution Log

| Date | Executor | Scenario | Outcome | Notes |
|---|---|---|---|---|
| _Pending_ | — | — | — | Awaiting environment provisioning |

---

## 5. Evidence Links (To Be Populated)

- k6 results JSON: `results/normal-load.json`, `results/peak-load.json`, `results/endurance.json`
- CloudWatch dashboard screenshots: _pending_
- ECS task count timeline: _pending_
- Application logs (query for errors): _pending_
- GitHub issues filed: _pending (only if failures occur)_
