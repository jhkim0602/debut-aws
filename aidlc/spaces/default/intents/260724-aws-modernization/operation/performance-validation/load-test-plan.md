# Load Test Plan — Performance Validation

## Upstream Coverage

- Consumes: `construction/platform-core/nfr-requirements/performance-requirements.md` (latency budgets, throughput targets, acceptance criteria)
- Consumes: `construction/platform-core/nfr-design/performance-design.md` (caching architecture, connection pool config, event loop monitoring)
- Consumes: `construction/platform-core/nfr-design/scalability-design.md` (auto-scaling policies, ECS min 2/max 8)
- Consumes: `construction/build-and-test/performance-test-instructions.md` (k6 setup, script structure)
- Consumes: `operation/observability-setup/slo-config.md` (SLO targets, SLI measurement)

---

## 1. Test Infrastructure

### 1.1 Test Runner

| Component | Value |
|---|---|
| Tool | k6 v0.50+ (Grafana Labs) |
| Script language | TypeScript (compiled to ES6 via k6-bundler) |
| Script location | `packages/tests/performance/` |
| Execution target | ALB endpoint (retrieved from SSM `/platform/shared/alb-dns`) |
| Execution environment | Isolated validation window — NO concurrent production traffic |
| Metrics export | k6 Cloud or InfluxDB + Grafana (for detailed histogram analysis) |

### 1.2 Prerequisites

Before any load test execution:

1. **Environment provisioned**: ECS cluster `platform-cluster` running with at least `desiredCount=2` tasks for `platform-core-service`
2. **ALB healthy**: `platform-alb` reports all targets healthy; base URL confirmed via `aws ssm get-parameter --name /platform/shared/alb-dns`
3. **Database seeded**: PostgreSQL seeded with synthetic test data (see section 5)
4. **Redis available**: ElastiCache Serverless endpoint reachable from test runner network
5. **Secrets Manager values set**: All application secrets configured per environment-inventory.md
6. **No external traffic**: Validation window confirmed; no other clients hitting the ALB
7. **CloudWatch dashboards active**: Custom metrics emitting; observability baseline confirmed
8. **Project owner approval**: Written approval for load test execution in shared environment

### 1.3 Test Data Strategy

All test data is **synthetic** (mandated by team.md: NEVER use real PII).

| Data Type | Seed Volume | Generation Method |
|---|---|---|
| Users (Cognito) | 200 synthetic users | Cognito Admin API with synthetic emails (`loadtest+{n}@synthetic.test`) |
| User profiles | 200 profiles | Direct PostgreSQL seed script with faker-generated data |
| Community posts | 5,000 PUBLISHED posts | Seed script with lorem ipsum content |
| Notifications | 10,000 records | Seed script; 2,000 unread per synthetic user (batched across 50 users) |
| Content items | 2,000 items | Seed script with synthetic job/learning content |
| JWT tokens | Pre-generated per VU | Cognito `InitiateAuth` in setup phase; tokens cached for test duration |

Seed scripts: `packages/tests/performance/fixtures/seed-synthetic-data.ts`

---

## 2. Test Scenarios

### 2.1 Normal Load (Baseline)

| Parameter | Value |
|---|---|
| Scenario ID | `S1-NORMAL` |
| Virtual Users (VUs) | 20 |
| Ramp-up | 30 seconds (0 to 20 VUs linear) |
| Steady state | 5 minutes |
| Ramp-down | 30 seconds (20 to 0 VUs linear) |
| Total duration | 6 minutes |
| Request mix | 82% read, 18% write (auth handled via Cognito in setup(), not in the request mix) |
| Purpose | Verify SLO compliance under expected baseline traffic |
| Pass criteria | All SLO thresholds met; zero errors; no auto-scaling triggered |

### 2.2 Peak Load (Capacity Verification)

| Parameter | Value |
|---|---|
| Scenario ID | `S2-PEAK` |
| Virtual Users (VUs) | 50 |
| Ramp-up | 30 seconds (0 to 50 VUs linear) |
| Steady state | 10 minutes |
| Ramp-down | 30 seconds (50 to 0 VUs linear) |
| Total duration | 11 minutes |
| Request mix | 82% read, 18% write (auth handled via Cognito in setup(), not in the request mix) |
| Purpose | Verify SLO compliance under peak traffic; confirm auto-scaling triggers correctly |
| Pass criteria | All SLO thresholds met; error rate < 1%; auto-scaling from 2 to 3+ tasks observed |

### 2.3 Endurance (Soak)

| Parameter | Value |
|---|---|
| Scenario ID | `S3-ENDURANCE` |
| Virtual Users (VUs) | 20 |
| Ramp-up | 30 seconds (0 to 20 VUs linear) |
| Steady state | 30 minutes |
| Ramp-down | 30 seconds (20 to 0 VUs linear) |
| Total duration | 31 minutes |
| Request mix | 82% read, 18% write (auth handled via Cognito in setup(), not in the request mix) |
| Purpose | Detect memory leaks, connection pool exhaustion, event loop degradation over time |
| Pass criteria | Latency p95 does not degrade >10% between first and last 5 minutes; no OOM kills; heap growth < 50MB total |

---

## 3. Target Endpoints

### 3.1 Endpoint Inventory

Routes are registered without a global prefix (`setGlobalPrefix` is absent from `main.ts`). Paths below match the actual NestJS `@Controller()` declarations in `packages/platform-api/src/`.

Auth is Cognito-managed (no `/auth/login` or `/auth/refresh` routes in platform-api). JWT tokens are acquired via Cognito Admin SDK in k6 `setup()` and reused for the test duration. Auth latency is measured separately via Cognito's `InitiateAuth` call duration in `setup()`.

| Endpoint | Method | Tag Name | SLO p95 | Weight in Mix |
|---|---|---|---|---|
| `/jobs` | GET | `job-search` | < 500ms | 35% (read) |
| `/jobs/:id/apply` | POST | `job-apply` | < 800ms | 10% (write) |
| `/portfolios/:id` | GET | `portfolio-view` | < 400ms | 20% (read) |
| `/profile` | GET | `profile-read` | < 300ms | 15% (read) |
| `/communities/:id/posts` | GET | `feed-list` | < 300ms | 12% (read) |
| `/notifications` | GET | `notification-list` | < 300ms | 5% (read) |
| `/communities/:id/posts` | POST | `post-create` | < 300ms | 3% (write) |

### 3.2 Aggregate Threshold

| Metric | Threshold | Source |
|---|---|---|
| All non-streaming API p95 | <= 300ms | performance-requirements.md section 1.2 |
| All non-streaming API p99 | <= 500ms | performance-requirements.md section 1.2 |
| HTTP error rate (5xx) | < 1% | NFR-PERF-002 |
| Connection timeout rate | 0% | Zero tolerance for TCP connection failures |

---

## 4. k6 Script Structure

### 4.1 File Layout

```
packages/tests/performance/
  |-- k6.config.ts              # Shared options, thresholds, env vars
  |-- scenarios/
  |   |-- normal-load.ts        # S1-NORMAL scenario
  |   |-- peak-load.ts          # S2-PEAK scenario
  |   |-- endurance.ts          # S3-ENDURANCE scenario
  |-- lib/
  |   |-- auth.ts               # Token acquisition and refresh helpers
  |   |-- endpoints.ts          # Endpoint URL builders
  |   |-- data-generators.ts    # Synthetic payload generators (no PII)
  |   |-- thresholds.ts         # SLO threshold constants
  |-- fixtures/
  |   |-- seed-synthetic-data.ts    # DB + Cognito seed script
  |   |-- synthetic-users.json      # Pre-generated user credentials
  |-- run.sh                    # Execution wrapper with SSM lookup
```

### 4.2 Threshold Configuration

```typescript
// packages/tests/performance/lib/thresholds.ts

export const SLO_THRESHOLDS = {
  // Per-endpoint p95 thresholds (from slo-config.md; auth is Cognito-side, measured in setup())
  'http_req_duration{name:job-search}': ['p(95)<500', 'p(99)<1000'],
  'http_req_duration{name:job-apply}': ['p(95)<800', 'p(99)<1500'],
  'http_req_duration{name:portfolio-view}': ['p(95)<400', 'p(99)<800'],
  'http_req_duration{name:profile-read}': ['p(95)<300', 'p(99)<500'],
  'http_req_duration{name:feed-list}': ['p(95)<300', 'p(99)<500'],
  'http_req_duration{name:notification-list}': ['p(95)<300', 'p(99)<500'],
  'http_req_duration{name:post-create}': ['p(95)<300', 'p(99)<500'],

  // Aggregate thresholds — all non-streaming API p95 <= 300ms (performance-requirements.md §1.2)
  'http_req_duration': ['p(95)<300', 'p(99)<500'],
  'http_req_failed': ['rate<0.01'],        // < 1% error rate
  'http_req_connecting': ['p(99)<100'],     // No connection timeouts > 100ms
} as const;
```

### 4.3 Normal Load Script (Reference)

```typescript
// packages/tests/performance/scenarios/normal-load.ts

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';
import { SLO_THRESHOLDS } from '../lib/thresholds';
import { getAuthToken } from '../lib/auth';
import { randomEndpoint } from '../lib/endpoints';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';

export const options = {
  scenarios: {
    normal_load: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '30s', target: 20 },   // Ramp-up
        { duration: '5m', target: 20 },    // Steady state
        { duration: '30s', target: 0 },    // Ramp-down
      ],
      gracefulRampDown: '10s',
    },
  },
  thresholds: SLO_THRESHOLDS,
};

export function setup() {
  // Pre-authenticate all synthetic users (one token per VU range)
  const tokens: string[] = [];
  for (let i = 0; i < 20; i++) {
    tokens.push(getAuthToken(BASE_URL, i));
  }
  return { tokens };
}

export default function (data: { tokens: string[] }) {
  const token = data.tokens[__VU % data.tokens.length];
  const headers = { Authorization: `Bearer ${token}` };

  // Weighted random endpoint selection (82% read, 18% write per section 3.1)
  const endpoint = randomEndpoint();

  const res = http.request(endpoint.method, `${BASE_URL}${endpoint.path}`, endpoint.body, {
    headers,
    tags: { name: endpoint.tag },
  });

  check(res, {
    'status is 2xx': (r) => r.status >= 200 && r.status < 300,
    'no server errors': (r) => r.status < 500,
  });

  sleep(Math.random() * 2 + 0.5); // 0.5-2.5s think time (realistic user pacing)
}
```

### 4.4 Execution Commands

```bash
# Retrieve ALB DNS from SSM
export BASE_URL="http://$(aws ssm get-parameter \
  --name /platform/shared/alb-dns \
  --query 'Parameter.Value' --output text)"

# S1: Normal Load
k6 run --out json=results/normal-load.json \
  packages/tests/performance/scenarios/normal-load.ts

# S2: Peak Load
k6 run --out json=results/peak-load.json \
  packages/tests/performance/scenarios/peak-load.ts

# S3: Endurance
k6 run --out json=results/endurance.json \
  packages/tests/performance/scenarios/endurance.ts
```

---

## 5. Synthetic Data Seeding

### 5.1 Seed Script

```typescript
// packages/tests/performance/fixtures/seed-synthetic-data.ts
// Executed ONCE before load test runs; idempotent (uses ON CONFLICT DO NOTHING)

// Users: 200 synthetic Cognito users with pre-generated passwords
// Profiles: 200 profiles with faker-generated names, skills[], social_links{}
// Posts: 5,000 community posts (status: PUBLISHED) spread across 100 authors
// Notifications: 10,000 (200 per first 50 users; half unread)
// Content items: 2,000 (500 jobs, 500 courses, 500 articles, 500 projects)
```

### 5.2 Token Pre-generation

Tokens are generated in the k6 `setup()` function via Cognito `InitiateAuth` (USER_PASSWORD_AUTH flow). Each VU reuses a pre-authenticated token. Authentication is Cognito-managed — there are no auth endpoints in the request mix; token acquisition and refresh are handled entirely in `setup()` and are not counted in the endpoint latency measurements.

### 5.3 Data Isolation

- Synthetic users use email domain `@synthetic.test` (non-routable)
- All test data is tagged with `source: 'load-test'` metadata
- Teardown script removes all synthetic data after test completion
- Test data NEVER includes real names, emails, resumes, or any PII

---

## 6. Auto-Scaling Validation

### 6.1 Expected Scaling Behavior

| Scenario | Starting Tasks | Expected Behavior | Validation |
|---|---|---|---|
| S1-NORMAL (20 VUs) | 2 | No scaling; CPU remains < 60% | ECS task count stays at 2 |
| S2-PEAK (50 VUs) | 2 | Scale-out triggered; CPU > 60% | ECS scales to 3-4 tasks within 120s |
| S3-ENDURANCE (20 VUs, 30 min) | 2 | No scaling; stable resource usage | No task count change; no memory growth |

### 6.2 Scaling Metrics to Observe

- `ECSServiceAverageCPUUtilization` — primary scaling signal
- `ALBRequestCountPerTarget` — secondary scaling signal (target: 100/target)
- ECS `RunningTaskCount` — confirms scaling events
- ECS scale-out latency (time from alarm to new task receiving traffic)

---

## 7. Observability During Tests

### 7.1 Metrics to Capture

| Metric | Source | Alert Threshold |
|---|---|---|
| p95/p99 latency per endpoint | ALB access logs + custom metric | Exceeds SLO threshold |
| HTTP 5xx rate | ALB metrics | >= 1% over any 5-min window |
| Event loop lag (p99) | Custom metric `platform-core/EventLoopLag` | > 100ms sustained 30s |
| PostgreSQL pool waiting | Custom metric `platform-core/PgPoolWaiting` | > 5 for 60s |
| Redis cache hit rate | Redis INFO stats | < 80% |
| Heap memory (RSS) | Container Insights | Growth > 50MB during endurance |
| Outbox pending depth | Custom metric `platform-core/OutboxDepth` | > 1000 rows |

### 7.2 Post-Test Analysis

After each scenario execution:
1. Export k6 results JSON for archival
2. Capture CloudWatch dashboard screenshot for the test window
3. Verify no ECS task OOM-kills occurred (Container Insights)
4. Verify no PostgreSQL connection pool exhaustion errors in application logs
5. Compare p95 between first 5 minutes and last 5 minutes (drift detection for endurance)
6. Record ECS task count timeline for auto-scaling validation

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent  
**Iteration**: 3  
**Date**: 2026-07-28

### Iteration 2 Issues — Verification

1. **nfr-validation-matrix.md auth tags** — FIXED: SLO-LAT-03 now states validation method as "Cognito `InitiateAuth` duration measured in k6 `setup()`" with pass criterion "Cognito auth latency p95 < 500ms (external to platform-api; measured separately)". SLO-LAT-05 now validates `http_req_duration{name:profile-read}` p95 < 300ms via k6 load test. Neither row references nonexistent auth k6 tags.

2. **performance-validation-questions.md Q1 paths** — FIXED: Q1 table now shows bare NestJS routes (`GET /jobs`, `POST /jobs/:id/apply`, `GET /portfolios/:id`, `GET /profile`, `GET /communities/:id/posts`, `GET /notifications`, `POST /communities/:id/posts`) matching load-test-plan.md section 3.1. No `/api/` prefix, no auth-login endpoint.

3. **k6 script comment** — FIXED: Section 4.3 line 218 now reads "82% read, 18% write per section 3.1", consistent with the scenario descriptions in sections 2.1-2.3.

### Cross-Artifact Consistency Check

All 4 artifacts consistently reference the same 7 endpoints with correct bare paths and matching k6 tag names (job-search, job-apply, portfolio-view, profile-read, feed-list, notification-list, post-create). Auth is uniformly described as Cognito-managed via `setup()` with no platform-api auth routes. Thresholds (p95/p99) are consistent across load-test-plan.md section 3.1, nfr-validation-matrix.md section 1, and load-test-results.md section 1.1.

### New Issues

None. Minor observation: Q4 and Q14 in the derivation log mention "like-toggle" as a historical selection criterion and outbox producer, but since the derivation log is explanatory context (not an operational artifact) and like-toggle does not appear in any endpoint table, threshold, or script, this does not affect implementability.

### Verdict: READY
