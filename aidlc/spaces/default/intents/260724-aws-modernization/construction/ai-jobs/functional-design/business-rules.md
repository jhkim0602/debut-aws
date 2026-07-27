# Business Rules — ai-jobs

## Upstream Coverage

- Consumes: `inception/units-generation/unit-of-work.md` §UoW-11
- Consumes: `inception/application-design/components.md` §U5, §8 security
- Consumes: `inception/application-design/component-methods.md` §7 U5, §4.4 JobExecutionPort
- Consumes: `inception/requirements-analysis/requirements.md` §FR-INT-003–008
- Consumes: `construction/ai-jobs/functional-design/domain-entities.md`

## Business Rules

### BR-AJ-01 — No Public HTTP Server

`ai-jobs` must not open any TCP listening port. It is a pure SQS consumer. All communication is via outbound calls to U2's `JobExecutionPort` and AWS services (SQS, Bedrock, S3).

| Criterion | Pass | Fail |
|-----------|------|------|
| No `socket.listen`, `uvicorn`, `gunicorn`, `FastAPI`, or `aiohttp.web.run_app` in process | Clean | Architecture violation |
| No inbound TCP connections accepted | Clean | Architecture violation |

---

### BR-AJ-02 — No Direct Job Table Write

`ai-jobs` must never write directly to any U2-owned database table. All state transitions (claim, progress, complete, fail) go through the `JobExecutionPort` REST API. The ECS task role must not have database credentials.

| Criterion | Pass | Fail |
|-----------|------|------|
| No `sqlalchemy`, `asyncpg`, `psycopg2`, or `drizzle` connection from this service | Clean | Architecture violation |
| Job state changes only via `JobExecutionPort` API calls | Correct | Direct DB write |
| ECS task IAM role has no RDS/Aurora permissions | Correct | Over-privileged role |

---

### BR-AJ-03 — Deadline Enforcement

A job command whose `deadline_at` is in the past at the time of receipt must be failed immediately without attempting execution. The SQS message is acknowledged.

| Criterion | Pass | Fail |
|-----------|------|------|
| `deadline_at >= now()` at message receipt | Proceed to claim | Immediate fail: `JOB_DEADLINE_EXCEEDED` (non-retryable) |
| `deadline_at < now()` | Message acked; `fail` called on port | Execution attempted on stale job |

---

### BR-AJ-04 — Schema Version Enforcement

SQS messages with an unrecognised `schema_version` must be dead-lettered, not retried. The handler does not attempt to parse an unknown schema.

| Criterion | Pass | Fail |
|-----------|------|------|
| `schema_version == "1"` | Message processed | — |
| `schema_version` unknown | Dead-letter + log: `JOB_SCHEMA_VERSION_MISMATCH` | Attempted parse of unknown schema |

---

### BR-AJ-05 — Claim Before Execution

The worker must successfully call `JobExecutionPort.claim` before invoking any handler. A claim failure (e.g. job already terminal or already claimed) causes the message to be acknowledged without execution.

| Criterion | Pass | Fail |
|-----------|------|------|
| `claim` returns `Ok(JobLease)` | Execute handler | — |
| `claim` returns `ALREADY_TERMINAL` | Ack message; no execution | Execution on terminal job |
| `claim` returns `ALREADY_CLAIMED` (duplicate delivery) | Ack message; no execution | Duplicate execution |
| `claim` returns retryable error | Nack message; SQS retries | — |

---

### BR-AJ-06 — Heartbeat Renewal

The worker must call `JobExecutionPort.progress` within `lease.heartbeat_interval_s` seconds throughout execution. Failure to renew allows U2 to reclaim the lease and mark the job as `FAILED`.

| Criterion | Pass | Fail |
|-----------|------|------|
| `progress` called before lease `expires_at` | Lease renewed | U2 reclaims; job fails |
| Long-running step that may exceed interval uses a background heartbeat task | Heartbeat fires | Lease expires during step |
| `progress` call fails with non-retryable error | Worker logs and continues; accepts that U2 may reclaim | Worker stops execution immediately (overly conservative) |

---

### BR-AJ-07 — Idempotent Execution

Handler execution must be idempotent with respect to `input_hash` and `idempotency_key`. If `claim` succeeds (meaning U2 transitioned from `RUNNING` successfully) but execution was already completed by a prior message delivery, the worker detects this via a deterministic output and completes without re-invoking AI.

| Criterion | Pass | Fail |
|-----------|------|------|
| `complete` with same `idempotency_key` on an already-completed job | U2 returns existing terminal state; worker acks | Duplicate AI invocation |
| Handler uses `input_hash` as Bedrock/LangGraph cache key | Cache hit avoids redundant inference | Redundant expensive AI call |

---

### BR-AJ-08 — Approved Domain Fetch Only

`ai-jobs` must only fetch URLs that pass the `content-ingestion` library's allowlist. No arbitrary URL fetch is permitted. This applies to `IMPORT_JOB_POSTING_URL` and any document fetch for `NORMALIZE_RESUME`.

| Criterion | Pass | Fail |
|-----------|------|------|
| All URL fetches use `SafeFetchPort` with a registered `policy_id` | Correct | Direct `requests.get` or `httpx.get` on arbitrary URL |
| URL not in allowlist | `INGESTION_DOMAIN_NOT_ALLOWED` returned; job fails non-retryably | SSRF executed |
| Private IP range reached | `INGESTION_PRIVATE_IP_BLOCKED`; job fails non-retryably | SSRF executed |

---

### BR-AJ-09 — Result Must Not Silently Succeed on AI Failure

A failed AI invocation must not be recorded as a successful result with empty or all-zero content. All AI failures must propagate as `AppError` to the `fail` port call.

| Criterion | Pass | Fail |
|-----------|------|------|
| Bedrock call fails → `fail` called with `DEPENDENCY_BEDROCK_*` | Correct | `complete` called with empty report |
| JSON parse of AI response fails → `fail` called | Correct | Empty sections silently returned |
| Prompt output schema validation fails → `fail` called | Correct | Schema-invalid output accepted |
| All-zero score report generated | — | Silently completed with `0` scores |

---

### BR-AJ-10 — LangGraph Used Only for High-Level Workflow

LangGraph must not be used in the audio frame path (N/A for D4), URL fetch path, or simple normalisation. It is used only for the report generation and full portfolio generation graphs.

| Criterion | Pass | Fail |
|-----------|------|------|
| `GENERATE_INTERVIEW_REPORT` handler uses LangGraph | Correct | Manual state machine without checkpoint |
| `GENERATE_PORTFOLIO` handler uses LangGraph | Correct | — |
| `NORMALIZE_RESUME` uses LangGraph | — | Over-engineering; LangGraph not needed |
| `IMPORT_JOB_POSTING_URL` uses LangGraph | — | Architecture violation |

---

### BR-AJ-11 — Non-retryable Errors Acknowledged Immediately

Certain errors must not trigger SQS retry. The worker must ack the message and call `fail` with `retryable=false`.

| Error Condition | Retryable | Action |
|----------------|-----------|--------|
| Auth/ownership error from `JobExecutionPort` | No | Ack + fail |
| SSRF block (`INGESTION_PRIVATE_IP_BLOCKED`) | No | Ack + fail |
| Input schema invalid (`INGESTION_URL_BLOCKED`, schema mismatch) | No | Ack + fail |
| AI output contract violation (unparseable response) | No | Ack + fail |
| `deadline_at` exceeded | No | Ack + fail |
| Network reset or provider 429 | Yes | Nack with backoff |
| Approved provider 5xx | Yes (within retry budget) | Nack with backoff |

---

### BR-AJ-12 — Retry Budget and DLQ

Each job type has a versioned retry policy defining maximum attempts before dead-lettering.

| Job Type | Max SQS Retries | Max Model JSON Repair Attempts | DLQ Action |
|----------|----------------|-------------------------------|------------|
| `NORMALIZE_RESUME` | 3 | 2 | Fail terminal; U2 DLQ reconciliation |
| `GENERATE_TARGET_RESUME` | 3 | 2 | Fail terminal |
| `IMPORT_JOB_POSTING_URL` | 2 | 1 | Fail terminal |
| `GENERATE_PORTFOLIO` | 3 | 2 | Fail terminal |
| `GENERATE_INTERVIEW_REPORT` | 3 | 2 | Fail terminal |

Model JSON repair retries (prompt-level re-ask for structured output) are counted separately from SQS transport retries.

---

### BR-AJ-13 — No Personal Data in Logs or Traces

Worker logs and OpenTelemetry traces must not contain raw resume content, interview transcript text, or any PII beyond the correlation ID and resource reference.

| Criterion | Pass | Fail |
|-----------|------|------|
| `resume_sections` content not logged | Clean | PII in log |
| Interview turn transcript not logged | Clean | PII in log |
| `actor_subject` (Cognito sub) logged only at INFO level for correlation | Acceptable | Full JWT or email logged |
| Bedrock invocation logs contain only tokens/latency metadata | Clean | Prompt or completion text in log |

---

### BR-AJ-14 — Auto-Save on Portfolio Generation Requires Source Revision Match

For `GENERATE_PORTFOLIO`, the worker completes the job and U2 performs the auto-save only if `source_revision` matches the current portfolio revision. If revisions differ, U2 stores the result as a draft and returns `CONFLICT_VERSION_MISMATCH`. The worker's `complete` call always succeeds; the revision check happens in U2.

| Criterion | Pass | Fail |
|-----------|------|------|
| Worker always calls `complete` regardless of revision | `complete` called | Worker checks revision and fails job (incorrect) |
| U2 performs revision CAS in `complete` handler | U2 detects mismatch | U2 blindly overwrites portfolio |
| Worker result includes `source_revision` in envelope | Present | Missing; U2 cannot perform CAS |

## Review

Verdict: READY (gate: false — per-unit iteration)
