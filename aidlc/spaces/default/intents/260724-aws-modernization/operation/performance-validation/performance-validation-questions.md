# Performance Validation — Q&A Derivation Log

## Purpose

This document traces every design decision made during the performance-validation stage to its upstream artifact. No blocking Q&A loop was required because all answers are derivable from the consumed artifacts. Per project.md learned rule (nfr-requirements:c5): Q&A files are generated as derivation logs rather than blocking loops when all decisions are inferable from upstream.

---

## Q1: What are the SLO latency targets per endpoint?

**Answer**: Derived from `operation/observability-setup/slo-config.md` § SLO Definitions.

Routes match NestJS `@Controller()` declarations (no global prefix). Auth is Cognito-managed — no auth endpoints in platform-api.

| Endpoint | SLO p95 |
|---|---|
| `GET /jobs` (job search) | < 500ms |
| `POST /jobs/:id/apply` (job apply) | < 800ms |
| `GET /portfolios/:id` (portfolio view) | < 400ms |
| `GET /profile` (profile read) | < 300ms |
| `GET /communities/:id/posts` (feed list) | < 300ms |
| `GET /notifications` (notification list) | < 300ms |
| `POST /communities/:id/posts` (post create) | < 300ms |

**Rationale**: slo-config.md is the authoritative source for production SLO targets. These map directly to k6 thresholds in the load test plan.

---

## Q2: What VU count represents "normal" vs "peak" load?

**Answer**: Derived from `construction/platform-core/nfr-requirements/performance-requirements.md` §2.1.

- **Normal load**: 100 concurrent sessions at ~1 RPS each = 100 RPS. Mapped to 20 VUs with realistic think times (each VU generates ~5 RPS equivalent iteration rate).
- **Peak load**: 200 RPS burst (2x sustained). Mapped to 50 VUs to approximate 50 concurrent sessions with compressed think times.

**Rationale**: performance-requirements.md defines NFR-PERF-001 as 100 concurrent sessions / 30-min steady state. The 500-session model (NFR-PERF-004) is planning only, not a pass target. Test scenarios use 20 and 50 VUs rather than 100 because each k6 VU iterates faster than a real user session (shorter think time, no page navigation). 20 VUs with 0.5-2.5s think time approximates 100 RPS; 50 VUs approximates 200+ RPS.

---

## Q3: What ramp-up profile should be used?

**Answer**: Derived from industry best practice for ECS Fargate services with 15s cold-start budget.

- **30 seconds linear ramp-up**: Allows ALB to distribute load evenly and gives auto-scaling time to react without artificial spike artifacts.
- **30 seconds ramp-down**: Gradual reduction prevents connection reset errors during in-flight request completion.

**Rationale**: The 15-second cold-start budget (performance-requirements.md §1.3) and 300-second deregistration delay (scalability-design.md §1.2) inform the profile. A 30s ramp is short enough to stress the system but long enough to avoid measuring ramp transients as steady-state performance.

---

## Q4: Which endpoints should be included in load tests?

**Answer**: Derived from `operation/observability-setup/slo-config.md` (endpoints with explicit SLO targets) and `construction/platform-core/nfr-requirements/performance-requirements.md` §1.1 (per-operation latency budgets).

Selection criteria:
1. Every endpoint with an explicit SLO target in slo-config.md (4 endpoints)
2. High-traffic endpoints per the request mix profile in performance-requirements.md §2.2 (feed, profile, notifications)
3. Write operations with transactional outbox dependency (post-create, like-toggle)
4. Token refresh (critical for session continuity)

Excluded: Health check endpoint (validated separately via ALB probe, not user-facing), WebSocket connections (separate test plan for workspace-server, out of platform-core scope).

---

## Q5: What error rate threshold blocks deployment?

**Answer**: Derived from `construction/platform-core/nfr-requirements/performance-requirements.md` §5.4 (NFR-PERF-002).

- HTTP 5xx rate >= 1% in any 5-minute window = FAIL
- Zero data loss = MANDATORY (any lost write is FAIL)
- Zero authorization errors = MANDATORY (any unauthorized access is FAIL)
- Connection timeout count > 0 = FAIL

**Rationale**: NFR-PERF-002 specifies "5xx < 1%; zero data loss/auth errors." The 5-minute window aligns with the CloudWatch period (300s) used for SLI measurement in slo-config.md.

---

## Q6: Should auto-scaling be validated during load tests?

**Answer**: YES. Derived from `construction/platform-core/nfr-design/scalability-design.md` §2.

The S2-PEAK scenario at 50 VUs is expected to drive CPU above the 60% target-tracking threshold, triggering scale-out. Validation confirms:
- Policy fires correctly (CloudWatch alarm transitions to ALARM)
- New task reaches healthy state within 15s (per cold-start budget)
- SLO compliance maintained during the scaling event (no latency spike)
- Scale-in occurs after load removal (cooldown 300s honored)

**Rationale**: scalability-design.md §2.1 defines the exact policies and thresholds. If scaling fails to trigger, the service cannot handle peak load, making it a deployment blocker.

---

## Q7: What test data strategy ensures no real PII is used?

**Answer**: Derived from team.md mandate: "ALWAYS use synthetic data for development, tests, browser and security validation, migration rehearsal, load testing, and demonstrations."

Controls:
- Synthetic users use `@synthetic.test` email domain (non-routable, non-real)
- All profile data generated via faker with no resemblance to real persons
- Test data tagged with `source: 'load-test'` metadata for identification
- Teardown script removes all synthetic data after test completion
- No real names, emails, resumes, interview recordings, or personal content

---

## Q8: Should the endurance test check for memory leaks?

**Answer**: YES. Derived from `construction/platform-core/nfr-requirements/performance-requirements.md` §4.1.

- Task memory allocation: 1024 MB
- Node.js heap limit: 768 MB (`--max-old-space-size=768`)
- OOM kill = ECS task restart = availability impact

The 30-minute endurance test validates:
- Heap RSS does not grow more than 50MB over the test duration
- No ECS task OOM kills (Container Insights)
- Event loop lag does not degrade over time
- Connection pool does not accumulate stale connections

**Rationale**: Memory leaks in long-running Node.js services are a common production failure mode. The 30-minute window is long enough to detect linear growth while short enough for the isolated validation window.

---

## Q9: What is the Redis cache hit rate validation approach?

**Answer**: Derived from `construction/platform-core/nfr-requirements/performance-requirements.md` §3.2.

Target: >= 90% hit rate during steady state (identity cache, TTL=300s).

Validation method: During k6 steady state (after ramp-up), query Redis `INFO stats` for `keyspace_hits` and `keyspace_misses`. The 20 VU scenario with 200 synthetic users and 300s TTL should yield high cache hit rates because VUs reuse the same user tokens within TTL.

If hit rate < 90% during steady state with 200 users and 20 VUs: indicates a cache configuration issue (TTL too short, eviction, or connection failure).

---

## Q10: Where do k6 scripts live in the repository?

**Answer**: Derived from the task specification and `construction/build-and-test/performance-test-instructions.md`.

Scripts location: `packages/tests/performance/`

This separates performance test code from application code while keeping it within the monorepo. The `build-and-test/performance-test-instructions.md` references `packages/platform-api/test/load/` for earlier k6 reference scripts; the performance-validation stage consolidates all load test scripts into the dedicated test package.

---

## Q11: Should load tests run against the shared environment or a dedicated test environment?

**Answer**: Against the shared environment in an **isolated validation window**. Derived from:
- project.md: "one AWS account, one primary Region/VPC, one shared execution environment; does not replicate dev, staging, or production-like resources"
- team.md: "No performance test should run against the shared AWS execution environment without the project owner's prior approval"

Controls:
- Validation window scheduled with no concurrent user traffic
- Project owner written approval required before execution
- Test results represent real infrastructure performance (ALB, ECS Fargate, RDS, ElastiCache)
- Teardown removes all synthetic data after tests

---

## Q12: What availability SLO applies and how is it validated during load tests?

**Answer**: Derived from `operation/observability-setup/slo-config.md`.

- Target: 99.5% availability (30-day rolling, 3.6 hours error budget)
- During load test: validated via the HTTP 5xx rate < 1% criterion
- Post-deployment: validated via CloudWatch ALB metrics (2xx+3xx / total requests)

The load test validates the availability SLO by ensuring the system can sustain traffic without generating errors. The 30-day rolling measurement is a production-phase metric; the load test provides a point-in-time confidence check.

---

## Q13: What is the Bedrock circuit breaker threshold and is it validated here?

**Answer**: NOT validated in this stage. Marked N/A in the validation matrix.

- The Bedrock circuit breaker applies to the `ai-job-worker` unit, not `platform-core`
- `platform-core` does not invoke Bedrock directly
- The ai-job-worker has its own NFR validation scope
- The overflow/circuit-breaker pattern in performance-design.md §3.1 (PostgreSQL pool) IS validated via POOL-03

---

## Q14: How is the SQS message age requirement validated?

**Answer**: Derived from `construction/platform-core/nfr-requirements/performance-requirements.md` §5.4.

- Requirement: Outbox relay delivers domain events to SQS within 5s (p95)
- Validation: During k6 load test, write operations (post-create, like-toggle) produce outbox entries. OTLP trace spans measure the delta from business-write commit to SQS SendMessage acknowledgment.
- CloudWatch alarm: `ApproximateAgeOfOldestMessage` on `platform-core-events` queue should not exceed 60s during the test.

---

## Q15: Why are connection timeout thresholds set to zero tolerance?

**Answer**: Derived from TCP connection establishment expectations for VPC-internal communication.

- ALB to ECS tasks: same VPC, sub-millisecond network path
- Any TCP connection timeout indicates infrastructure misconfiguration (security group, target health, port binding)
- A single timeout in a controlled test environment (no external traffic, known-good infra) is a signal of a real defect
- This is stricter than the 1% error rate tolerance for HTTP errors because connection failures indicate infrastructure-level problems rather than application logic errors
