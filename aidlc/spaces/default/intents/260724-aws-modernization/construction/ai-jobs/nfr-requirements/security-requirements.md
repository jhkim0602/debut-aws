# Security Requirements — ai-jobs (U5)

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for ai-jobs

---

## 1. Authentication Requirements

### 1.1 Service Identity

| Requirement | Specification |
|---|---|
| Identity mechanism | AWS IAM task role attached to ECS Fargate task definition |
| Credential type | Short-lived, auto-rotated by ECS agent (no static keys) |
| Principal format | `ServicePrincipal { service_name: "ai-job-worker", worker_id: "{cluster}:{task_id}" }` |
| Scope claim | `execute:jobs` — required for all JobExecutionPort calls |

### 1.2 Downstream Authentication (to U2 JobExecutionPort)

| Requirement | Specification |
|---|---|
| Auth method | IAM Signature V4 signing on every HTTP request to U2's internal endpoint |
| Mutual verification | U2 verifies the caller's IAM role ARN matches the allowed service principal for job execution |
| Actor context propagation | Every `claim/progress/complete/fail` call includes the original `actor_subject` (Cognito sub) from the SQS message for audit trail, but this does NOT authenticate as the user |

### 1.3 No Inbound Authentication Surface

`ai-jobs` exposes zero TCP listeners (BR-AJ-01). There is no HTTP server, no API Gateway integration, and no WebSocket endpoint. Therefore no inbound authentication surface exists.

**Acceptance Criterion**: Process startup scan confirms zero `net.createServer`, `http.createServer`, or framework listener bindings. Static analysis enforces this via an ESLint rule disallowing `listen()` calls.

---

## 2. Authorization Rules

### 2.1 IAM Policy — Least Privilege

The ECS task role (`ai-job-worker-task-role`) must permit ONLY:

| Permission | Resource Scope | Justification |
|---|---|---|
| `sqs:ReceiveMessage`, `sqs:DeleteMessage`, `sqs:ChangeMessageVisibility` | `arn:aws:sqs:{region}:{account}:ai-jobs-queue` | Consume job commands |
| `sqs:SendMessage` | `arn:aws:sqs:{region}:{account}:ai-jobs-dlq` | Dead-letter failed messages |
| `bedrock:InvokeModel` | `arn:aws:bedrock:{region}::foundation-model/anthropic.claude-*` | AI inference (Haiku and Sonnet only) |
| `dynamodb:PutItem`, `dynamodb:GetItem`, `dynamodb:UpdateItem`, `dynamodb:Query` | `arn:aws:dynamodb:{region}:{account}:table/ai_jobs_langgraph_*` | LangGraph checkpoint persistence |
| `s3:GetObject` | `arn:aws:s3:::{snapshot-bucket}/snapshots/*` | Read immutable input snapshots |
| `s3:PutObject` | `arn:aws:s3:::{report-bucket}/reports/*` | Write generated report outputs |
| `logs:CreateLogStream`, `logs:PutLogEvents` | `/ecs/ai-job-worker` log group | CloudWatch structured logging |
| `xray:PutTraceSegments`, `xray:PutTelemetryRecords` | `*` (X-Ray global) | Distributed tracing |

### 2.2 Explicitly Denied

| Permission | Rationale |
|---|---|
| `rds:*`, `rds-db:*` | No direct database access (BR-AJ-02) |
| `sqs:CreateQueue`, `sqs:DeleteQueue` | Queue lifecycle is IaC-only |
| `iam:*` | No self-privilege escalation |
| `s3:DeleteObject` | Workers are append-only; no deletion |
| `bedrock:InvokeModelWithResponseStream` | Streaming not needed for batch jobs |
| `ec2:*` | No network/compute management |
| `secretsmanager:CreateSecret`, `secretsmanager:DeleteSecret` | Read-only secret consumption |

### 2.3 Resource-Level Authorization

- U2's `JobExecutionPort.claim()` verifies the calling service principal has `execute:jobs` scope before granting a lease.
- The worker cannot access jobs belonging to a different queue or different job types beyond its registered handler set.
- Portfolio auto-save CAS (BR-AJ-14) is enforced by U2, not the worker — the worker has no authority to bypass revision checks.

---

## 3. Data Protection

### 3.1 Data at Rest

| Data Store | Encryption | Key Management |
|---|---|---|
| DynamoDB (LangGraph checkpoints) | AES-256 via AWS-managed key (`aws/dynamodb`) | AWS KMS; auto-rotation enabled |
| S3 (input snapshots, report outputs) | SSE-S3 (AES-256) minimum; SSE-KMS for report bucket | Customer-managed KMS key for report bucket; bucket policy enforces `aws:SecureTransport` |
| CloudWatch Logs | Default encryption with service key | AWS-managed |

### 3.2 Data in Transit

| Path | Encryption | Minimum Version |
|---|---|---|
| Worker to SQS | TLS 1.2+ (enforced by AWS SDK) | TLS 1.2 |
| Worker to Bedrock | TLS 1.2+ (enforced by AWS SDK) | TLS 1.2 |
| Worker to U2 JobExecutionPort | TLS 1.2+ (internal VPC, ALB termination) | TLS 1.2 |
| Worker to DynamoDB | TLS 1.2+ (enforced by AWS SDK) | TLS 1.2 |
| Worker to S3 | TLS 1.2+ (enforced by AWS SDK with `aws:SecureTransport` bucket policy) | TLS 1.2 |

### 3.3 PII Handling (BR-AJ-13, NFR-SEC-007)

| Rule | Implementation |
|---|---|
| No PII in logs | Structured logger with field-level redaction; only `correlation_id`, `job_id`, `job_type`, `actor_subject` (opaque sub) allowed |
| No PII in traces | OpenTelemetry span attributes limited to job metadata; content payloads excluded |
| No PII in DynamoDB `channel_values` | LangGraph state stores only `SnapshotRef` references, never raw document text |
| No PII in Bedrock prompts from user data | Prompt templates are system-generated; user document content passes as structured input, never interpolated into system prompts without template boundaries |
| No resume/transcript in error details | `AppError.details` contains only codes, counts, and correlation IDs |

### 3.4 Data Retention

| Data | Retention | Mechanism |
|---|---|---|
| LangGraph checkpoints | 7 days | DynamoDB TTL on `ttl` attribute |
| Report outputs (S3) | Indefinite (owned by U2 lifecycle) | S3 lifecycle delegated to U2 policy |
| Input snapshots (S3) | 30 days after job completion | S3 lifecycle rule on snapshot bucket |
| CloudWatch logs | 90 days | Log group retention policy |

---

## 4. Network Security

### 4.1 Network Topology

```
VPC Private Subnet (no IGW route)
  |
  +-- ECS Fargate Task (ai-job-worker)
  |     |
  |     +-- [outbound only] VPC Endpoints:
  |           - com.amazonaws.{region}.sqs (Interface)
  |           - com.amazonaws.{region}.bedrock-runtime (Interface)
  |           - com.amazonaws.{region}.dynamodb (Gateway)
  |           - com.amazonaws.{region}.s3 (Gateway)
  |           - com.amazonaws.{region}.logs (Interface)
  |           - com.amazonaws.{region}.xray (Interface)
  |
  +-- NAT Gateway (for U2 JobExecutionPort internal ALB only)
```

### 4.2 Security Group Rules

| Direction | Port | Source/Destination | Justification |
|---|---|---|---|
| Inbound | NONE | — | No listeners (BR-AJ-01) |
| Outbound | 443 | VPC Endpoints (prefix list) | AWS service calls via private link |
| Outbound | 443 | Internal ALB SG | U2 JobExecutionPort |
| Outbound | 443 | NAT Gateway (for content-ingestion SafeFetchPort) | Allowlisted external URL fetch |

### 4.3 SSRF Prevention (BR-AJ-08, BR-AJ-11)

All outbound HTTP to external URLs is mediated by the `content-ingestion` library's `SafeFetchPort`:

| Control | Specification |
|---|---|
| Domain allowlist | Configurable per `policy_id`; default: `*.s3.amazonaws.com` for signed URLs, job-board domains for URL import |
| DNS resolution check | Resolved IPs validated against RFC 1918, RFC 6598, link-local, loopback blocklists BEFORE connection |
| Redirect policy | Max 3 hops for job-board policy; 0 hops for S3 signed URLs; each hop re-validated |
| IP re-validation | DNS result cached per-request; TOCTOU mitigated by connecting only to validated IP |
| Content limits | `max_decompressed_bytes`: 10 MB; `total_timeout_ms`: 30,000; `allowed_content_types` per policy |
| Protocol restriction | HTTPS only; HTTP rejected at policy layer |

---

## 5. Secret Management

### 5.1 Secrets Inventory

| Secret | Storage | Rotation |
|---|---|---|
| AWS credentials (SQS, Bedrock, DynamoDB, S3) | ECS task role (auto-injected, ephemeral) | Automatic (STS session tokens, ~12h) |
| U2 JobExecutionPort endpoint URL | ECS task definition environment variable (non-sensitive) | Deploy-time update |
| Bedrock model ID | ECS task definition environment variable (non-sensitive) | Deploy-time update |
| SQS queue URL | ECS task definition environment variable (non-sensitive) | Deploy-time update |
| DynamoDB table name | ECS task definition environment variable (non-sensitive) | Deploy-time update |

### 5.2 Secret Constraints

- **Zero long-lived credentials**: No API keys, no database passwords, no static AWS access keys.
- **No secrets in code**: ESLint rule (`no-secrets/no-secrets`) and pre-commit hook scan.
- **No secrets in container image**: Multi-stage build; no `.env` files baked into image.
- **No secrets in SQS messages**: Messages contain only job metadata and S3 references, never credentials.
- **Secrets Manager reserved**: If future integrations require third-party API keys, they must go through AWS Secrets Manager with automatic rotation. Current design has zero external secret dependencies.

---

## 6. Compliance & Regulatory

### 6.1 OWASP Top 10 Mapping (2021)

| OWASP Category | Applicability to ai-jobs | Mitigation |
|---|---|---|
| A01 Broken Access Control | Service-to-service only; no user-facing API | IAM role least-privilege; U2 validates service principal |
| A02 Cryptographic Failures | Data at rest and in transit | KMS encryption; TLS 1.2+ enforced |
| A03 Injection | Prompt injection via document content; no SQL | Structured prompt templates with clear boundary markers; no string interpolation of user content into system instructions |
| A04 Insecure Design | SSRF via URL import | SafeFetchPort with allowlist, DNS validation, content limits |
| A05 Security Misconfiguration | Over-privileged IAM; open security groups | IaC-enforced least privilege; zero inbound SG rules |
| A06 Vulnerable Components | npm dependencies | Automated dependency scanning (npm audit, Snyk); lockfile integrity |
| A07 Auth Failures | N/A (no user auth surface) | IAM only; no passwords or sessions |
| A08 Data Integrity Failures | Unsigned SQS messages; tampered S3 objects | SQS server-side encryption; S3 object versioning and content_hash verification |
| A09 Logging Failures | Insufficient audit trail | Structured logging with correlation_id; CloudWatch + X-Ray |
| A10 SSRF | URL import and document fetch | SafeFetchPort with full RFC 1918/6598/loopback/link-local block |

### 6.2 GDPR Considerations

| Principle | Implementation |
|---|---|
| Data minimization | Worker processes only the minimum data needed per job type; no bulk data retention |
| Purpose limitation | Data accessed only for the specific AI job requested by the authenticated user |
| Storage limitation | LangGraph checkpoints TTL 7 days; input snapshots 30 days |
| Right to erasure | Worker has no persistent user data; erasure is handled by U2 (data owner). Checkpoint TTL ensures automatic cleanup |
| Synthetic data mandate (NFR-SEC-007) | All development, testing, and validation uses synthetic data exclusively |

### 6.3 Prompt Injection Prevention

| Control | Detail |
|---|---|
| Template isolation | System prompts are versioned, immutable templates loaded from code; user content is placed in clearly delimited `<document>` blocks |
| No instruction injection | User document content is never placed in the system message; always in a separate user message with explicit role boundary |
| Output schema enforcement | Bedrock responses are validated against strict JSON Schema; free-text fields are bounded by max length |
| Repair loop bounded | Max 2 repair attempts (BR-AJ-12); prevents infinite prompt manipulation |
| Model temperature | Fixed at 0.0 for deterministic output; reduces creative interpretation of injected instructions |

---

## 7. STRIDE Threat Summary

| Threat | Category | Attack Vector | Impact | Mitigation | Residual Risk |
|---|---|---|---|---|---|
| T1: Spoofed job message | Spoofing | Attacker sends crafted SQS message | Unauthorized AI execution; resource exhaustion | SQS queue policy restricts `SendMessage` to U2's IAM role only; messages are encrypted server-side | Low — requires compromised U2 role |
| T2: Leaked AI-generated content | Information Disclosure | Checkpoint data or S3 reports accessed by unauthorized principal | User content exposure | DynamoDB and S3 encryption at rest; IAM resource policies; VPC endpoint policies restrict access to task role | Low |
| T3: SSRF via URL import | Elevation of Privilege | Malicious URL targeting internal services | Internal network scanning; metadata service access | SafeFetchPort DNS validation; private IP block; IMDSv2 enforced on Fargate (no IMDS by default); redirect validation | Low — Fargate has no instance metadata service |
| T4: Prompt injection via document | Tampering | Crafted resume/job posting with embedded instructions | Model produces unintended output; data exfiltration via output | Structured templates; output schema validation; no tool-use or function-calling enabled; temperature 0.0 | Medium — LLM behavior is probabilistic |
| T5: Denial of service via large documents | Denial of Service | Oversized PDF or infinite redirect chain | Worker memory exhaustion; queue backup | `max_decompressed_bytes` (10 MB); `max_pages` (50); `total_timeout_ms` (30s); bounded concurrency semaphore | Low |
| T6: Replay of completed job | Repudiation | SQS delivers duplicate message | Redundant AI invocation; wasted cost | Idempotency via `idempotency_key`; U2 `claim` returns `ALREADY_TERMINAL` for completed jobs (BR-AJ-07) | Low |
| T7: Lease expiry during long execution | Denial of Service | Slow Bedrock response causes heartbeat miss | Job marked failed; user sees error | Heartbeat at 80% of interval; `max_execution_s` timeout; LangGraph checkpoint enables resume | Low |
| T8: DynamoDB poisoning via checkpoint | Tampering | Compromised worker writes malicious checkpoint state | Corrupted report on resume | Single-writer guarantee via U2 lease; `channel_values` schema validated on read; TTL limits blast radius | Low |

---

## 8. Security Test Acceptance Criteria

### 8.1 Static Analysis (CI — pre-integration)

| Check | Tool | Pass Criterion |
|---|---|---|
| No hardcoded secrets | `eslint-plugin-no-secrets` + `gitleaks` | Zero findings |
| No `http://` URLs in code (non-test) | ESLint custom rule | Zero violations |
| No direct `fetch`/`axios`/`got` without SafeFetchPort | ESLint custom rule | Zero violations |
| No TCP listener APIs | ESLint custom rule banning `createServer`, `.listen()` | Zero violations |
| No database client imports | ESLint custom rule banning `pg`, `drizzle-orm`, `@prisma/client` | Zero violations |
| Dependency vulnerabilities | `npm audit --audit-level=high` | Zero high/critical |
| IAM policy analysis | `cfn-lint` + custom CDK aspect for wildcard detection | Zero wildcards without documented exception |

### 8.2 Unit Tests (CI — pre-integration)

| Scenario | Assertion |
|---|---|
| SafeFetchPort blocks private IPs (127.0.0.1, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.169.254) | Returns `INGESTION_PRIVATE_IP_BLOCKED` |
| SafeFetchPort blocks non-allowlisted domains | Returns `INGESTION_DOMAIN_NOT_ALLOWED` |
| Prompt template isolation | User content does not appear in system message; boundary markers present |
| PII redaction in logger | Resume content, transcript text never appears in log output |
| Error classification maps Bedrock 4xx auth to non-retryable | `DEPENDENCY_BEDROCK_ACCESS_DENIED` is non-retryable |
| IAM role has no RDS permissions | CDK snapshot test validates policy document |

### 8.3 Integration Tests (pre-deployment validation window)

| Scenario | Assertion |
|---|---|
| End-to-end job lifecycle with synthetic resume | Job completes with valid structured output within 30s p95 |
| SSRF attempt with `http://169.254.169.254/latest/meta-data/` | Rejected before DNS resolution |
| Bedrock throttling (429 injection) | Retried with exponential backoff; DLQ after budget exhausted |
| SQS message with expired `deadline_at` | Immediately failed without handler invocation |
| Duplicate SQS delivery | Second message acked without redundant AI call |
| Malformed schema_version | Dead-lettered; no parse attempted |
| DynamoDB checkpoint resume after simulated failure | LangGraph resumes from last checkpoint; no data loss |

### 8.4 Security-Specific Tests (pre-deployment validation window)

| Scenario | Assertion |
|---|---|
| Container image scan | Zero critical/high CVEs (Trivy or equivalent) |
| Network connectivity test from worker task | Cannot reach RDS endpoint; cannot reach internet without VPC endpoint or NAT |
| IAM permission boundary test | `aws sts get-caller-identity` shows expected role; `rds:Connect` denied |
| SQS queue policy test | Only U2's role can `SendMessage`; worker role cannot `SendMessage` to main queue |
| Secrets scan on built container | Zero secrets in filesystem layers |
| TLS version test | Connections to all endpoints use TLS 1.2+ |

---

## Review
**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — Security requirements are complete, testable, and internally consistent with the TypeScript tech-stack decision. All eight STRIDE threats have mitigations with residual-risk ratings. OWASP Top 10 mapping covers all applicable categories. IAM least-privilege is specified with both allow and explicit-deny policies. PII handling rules trace to BR-AJ-13 and NFR-SEC-007. Acceptance criteria in Section 8 provide concrete pass/fail gates for static analysis, unit tests, integration tests, and security-specific validation. The Python-notation discrepancy in upstream functional-design is explicitly acknowledged and resolved in tech-stack-decisions.md. No blocking findings.
