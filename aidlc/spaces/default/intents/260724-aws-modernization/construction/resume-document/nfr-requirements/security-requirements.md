# Security Requirements — resume-document

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for resume-document (domain-entities.md, business-rules.md, business-logic-model.md)

| Requirement ID | Applicable Section |
|---|---|
| NFR-SEC-001 | §1, §2, §8 — Input validation at boundary |
| NFR-SEC-002 | §3 — TLS in transit, AWS-managed encryption at rest |
| NFR-SEC-003 | §4, §5 — Least-privilege IAM, short-lived credentials |
| NFR-SEC-004 | §5 — OIDC, no static keys |
| NFR-SEC-005 | §6, §8 — Security scan gates |
| NFR-SEC-006 | §2, §8 — Audit events for sensitive operations |
| NFR-SEC-007 | §6, §8 — No real PII in dev/test |
| FR-CAR-002 | §1, §2 — Resume CRUD authorization |
| FR-IAM-002 | §1 — Authenticated principal required |
| FR-IAM-003 | §1 — Consistent identity across boundaries |
| FR-IAM-004 | §2 — Server-side ownership verification |

---

## 1. Authentication Requirements

### 1.1 Token Validation

| ID | Requirement | Verification |
|---|---|---|
| SEC-RD-AUTH-01 | Every resume-document HTTP endpoint (except health check) requires a valid JWT Bearer token issued by AWS Cognito User Pool. Token is validated via JWKS endpoint with RS256. | Reject 401 on missing, malformed, expired, revoked, wrong-audience, wrong-issuer tokens |
| SEC-RD-AUTH-02 | The `JwtStrategy` caches JWKS keys with `jwks-rsa` (rate-limited to 10 requests/minute). Key rotation at Cognito is transparent. | Key rotation test: rotate signing key, verify new tokens validate within cache TTL (10 min) |
| SEC-RD-AUTH-03 | Token `exp` claim is enforced. Clock skew tolerance is 0 seconds (no leeway). | Expired token by 1 second is rejected |
| SEC-RD-AUTH-04 | Token `aud` must match the configured `COGNITO_CLIENT_ID`. Tokens issued for other clients are rejected. | Cross-client token rejection test |

### 1.2 Principal Extraction

| ID | Requirement | Verification |
|---|---|---|
| SEC-RD-AUTH-05 | The authenticated principal is extracted from JWT claims: `sub` (immutable user ID), `email`, `cognito:username`. The `sub` claim is the sole identity anchor for all ownership checks. | Verify principal.subject maps to JWT sub claim |
| SEC-RD-AUTH-06 | No user identity information is accepted from request headers, query params, or body. The `x-user-id` pattern is forbidden. | Injection test: supply x-user-id header with different user, verify it is ignored |

### 1.3 Service-to-Service Authentication

| ID | Requirement | Verification |
|---|---|---|
| SEC-RD-AUTH-07 | Internal callbacks from job-control (job completion events) authenticate via a service-to-service token (short-lived, scoped to `resume:unlock`). No anonymous internal calls are accepted. | Replay expired service token: rejected. Missing token: rejected. |
| SEC-RD-AUTH-08 | Domain event listeners (e.g., `job_posting.deleted`) validate the event source signature before processing. Unsigned or malformed events are logged and discarded. | Event with invalid signature: discarded with observability event |

---

## 2. Authorization Rules

### 2.1 Resource Ownership Model

| ID | Requirement | Verification |
|---|---|---|
| SEC-RD-AUTHZ-01 | All resume operations enforce `ctx.principal.subject === resume.user_id` as the FIRST check after entity load. There is no delegated, shared, or admin read path at the application layer. (BR-RD-24) | Cross-user access: returns 403 `ACCESS_RESOURCE_FORBIDDEN`, no data leaked in response body |
| SEC-RD-AUTHZ-02 | List queries filter by `user_id = ctx.principal.subject` at the SQL level. No client-supplied filter can override or widen this scope. | SQL injection via sort/filter params cannot access other users' data |
| SEC-RD-AUTHZ-03 | PDF export presigned URLs are scoped to the user's S3 prefix. Guessing or manipulating the URL path cannot yield access to another user's exports. | S3 key structure: `exports/{userId}/{exportId}/{filename}.pdf` — validated at URL generation |

### 2.2 Operation-Level Controls

| ID | Requirement | Verification |
|---|---|---|
| SEC-RD-AUTHZ-04 | `DELETE` is only permitted on DRAFT resumes (BR-RD-02). Attempting to delete an ACTIVE resume returns `CONFLICT_ACTIVE_CANNOT_DELETE`. | Deletion attempt on ACTIVE: 409 returned, row unchanged |
| SEC-RD-AUTHZ-05 | Job dispatch operations (export, import, target-generate) validate ownership before lock acquisition and job submission. | Non-owner dispatch attempt: 403, no job created, no lock acquired |
| SEC-RD-AUTHZ-06 | The resume count limit (50 per user) prevents resource exhaustion attacks. | Automated creation beyond 50: returns 422 `VALIDATION_RESUME_LIMIT_REACHED` |

### 2.3 Cross-Module Authorization

| ID | Requirement | Verification |
|---|---|---|
| SEC-RD-AUTHZ-07 | `linkTarget` validates the posting exists AND is owned by the same user via a cross-module call to job-application-tracking. Cross-user posting linkage is rejected with `ACCESS_RESOURCE_FORBIDDEN`. (BR-RD-22) | Link to another user's posting: rejected |
| SEC-RD-AUTHZ-08 | Posting deletion event handler clears `target_posting_id` only for resumes belonging to the posting's owner (double validation). | Event for posting owned by user A does not affect user B's resumes |

---

## 3. Data Protection

### 3.1 Encryption at Rest

| ID | Requirement | Verification |
|---|---|---|
| SEC-RD-DATA-01 | PostgreSQL 16 (RDS) uses AWS-managed encryption (AES-256) via KMS for storage volumes, automated backups, and snapshots. | RDS instance `StorageEncrypted: true`, KMS key audit |
| SEC-RD-DATA-02 | S3 bucket for PDF exports uses SSE-S3 (AES-256) with bucket-level default encryption enforced. No unencrypted PutObject is permitted. | Bucket policy denies `s3:PutObject` without `x-amz-server-side-encryption` |
| SEC-RD-DATA-03 | JSONB columns containing personal info (name, email, phone, addresses, career history) are stored encrypted via PostgreSQL's underlying volume encryption. No application-layer field-level encryption is required at current threat model. | Verify RDS encryption enabled; document that field-level encryption is a future consideration if multi-tenant or key isolation is needed |

### 3.2 Encryption in Transit

| ID | Requirement | Verification |
|---|---|---|
| SEC-RD-DATA-04 | All client-to-server communication uses TLS 1.2+ enforced at the ALB/CloudFront layer. HTTP is redirected to HTTPS. | TLS scan: no TLS 1.0/1.1 negotiation accepted |
| SEC-RD-DATA-05 | Application-to-RDS connections use TLS with `sslmode=verify-full` and the RDS CA certificate bundle. Plaintext database connections are rejected. | Connection attempt without TLS: refused by RDS pg_hba.conf and application config |
| SEC-RD-DATA-06 | Application-to-S3 uses HTTPS (AWS SDK default). The bucket policy denies `aws:SecureTransport = false`. | Bucket policy condition verified |

### 3.3 Data Classification

| ID | Requirement | Verification |
|---|---|---|
| SEC-RD-DATA-07 | Resume content is classified as **Confidential/Personal**: names, emails, phones, employment history, education, skills. It must never appear in logs, error responses, or observability payloads. | Log output audit: no PII in structured logs. Error responses contain only error codes and correlation IDs. |
| SEC-RD-DATA-08 | `resume_revision_snapshot.snapshot_data` contains full personal data. Retention policy (90 days) limits exposure window. Snapshot deletion is irreversible. | Retention cleanup job verifies deletion; no soft-delete |
| SEC-RD-DATA-09 | PDF export artifacts in S3 are classified as **Confidential/Personal**. Object lifecycle: 30 days TTL after creation. Expired objects are permanently deleted. | S3 lifecycle rule verification; object count after expiry = 0 |

---

## 4. Network Security

### 4.1 Network Boundaries

| ID | Requirement | Verification |
|---|---|---|
| SEC-RD-NET-01 | The platform-api (containing resume-document module) runs in a private subnet. It is not directly internet-accessible. All traffic enters via ALB in a public subnet. | Security group: no 0.0.0.0/0 ingress to ECS task; only ALB SG allowed |
| SEC-RD-NET-02 | RDS instance is in an isolated subnet group with no public accessibility. Security group allows ingress only from the platform-api SG on port 5432. | RDS `PubliclyAccessible: false`; SG audit |
| SEC-RD-NET-03 | S3 access for PDF exports uses a VPC endpoint (Gateway type). No S3 traffic traverses the public internet. | VPC endpoint route table verification |
| SEC-RD-NET-04 | Outbound internet access (for Cognito JWKS, job-control callbacks) uses a NAT Gateway. Egress security group restricts to HTTPS (443) only. | SG outbound rules: 443 only to 0.0.0.0/0 |

### 4.2 Rate Limiting

| ID | Requirement | Verification |
|---|---|---|
| SEC-RD-NET-05 | PDF export endpoint: max 10 requests per hour per user (FR-CAR-002 requirement). Enforced at the application layer with a sliding-window counter keyed by `userId`. | 11th export request within 1 hour: returns 429 `RATE_LIMIT_EXPORT_EXCEEDED` |
| SEC-RD-NET-06 | Resume creation/import: max 20 requests per hour per user. Prevents automated resume generation abuse. | 21st create request: returns 429 |
| SEC-RD-NET-07 | Global API rate limit: 100 RPS sustained per instance, enforced at ALB/API Gateway level. Per-user: 50 req/min for write operations, 200 req/min for reads. | Load test exceeding limits: 429 responses with `Retry-After` header |

---

## 5. Secret Management

### 5.1 Runtime Secrets

| ID | Requirement | Secret | Storage | Rotation |
|---|---|---|---|---|
| SEC-RD-SEC-01 | Database connection string | `DATABASE_URL` (host, port, user, password, dbname) | AWS Secrets Manager | 90-day automatic rotation via Lambda |
| SEC-RD-SEC-02 | Cognito configuration | `COGNITO_USER_POOL_ID`, `COGNITO_REGION`, `COGNITO_CLIENT_ID` | SSM Parameter Store (SecureString) | On Cognito pool recreation (rare) |
| SEC-RD-SEC-03 | S3 bucket name for exports | `RESUME_EXPORT_BUCKET` | SSM Parameter Store (String) | N/A — infrastructure config |
| SEC-RD-SEC-04 | Service-to-service signing key | `INTERNAL_SERVICE_SECRET` | AWS Secrets Manager | 30-day rotation |

### 5.2 Secret Handling Rules

| ID | Requirement | Verification |
|---|---|---|
| SEC-RD-SEC-05 | No secrets in source code, Dockerfiles, CI config, or environment variable defaults. All secrets injected at runtime via ECS task definition referencing Secrets Manager/SSM. | `git secrets --scan` passes; no hardcoded values in committed code |
| SEC-RD-SEC-06 | Secret values are never logged, returned in API responses, or included in error messages. | Log audit: no secret substring matches |
| SEC-RD-SEC-07 | IAM task role uses `secretsmanager:GetSecretValue` and `ssm:GetParameter` with resource-scoped ARNs (no wildcard). | IAM policy review: exact ARNs specified |
| SEC-RD-SEC-08 | GitHub Actions uses OIDC federation to assume a deploy role. No static AWS access keys stored in repository secrets. | Repository secrets audit: no `AWS_ACCESS_KEY_ID` |

---

## 6. Compliance and Regulatory

### 6.1 OWASP Top 10 Coverage (2021)

| OWASP Category | resume-document Mitigation |
|---|---|
| A01:2021 Broken Access Control | Owner-only access (SEC-RD-AUTHZ-01), SQL-level filtering (SEC-RD-AUTHZ-02), no IDOR via UUIDs |
| A02:2021 Cryptographic Failures | TLS 1.2+ in transit, AES-256 at rest, no custom crypto |
| A03:2021 Injection | Parameterized queries via Drizzle ORM (no raw SQL interpolation), class-validator on all DTOs |
| A04:2021 Insecure Design | CAS concurrency control, lock protocol, rate limiting, count limits |
| A05:2021 Security Misconfiguration | Secrets Manager, no default credentials, security headers via ALB |
| A06:2021 Vulnerable and Outdated Components | Dependabot/Snyk scanning, lock file integrity, Critical/High blocks merge |
| A07:2021 Identification and Authentication Failures | Cognito JWKS validation, no client-side identity trust, token expiry |
| A08:2021 Software and Data Integrity Failures | Immutable build artifacts with digest, SBOM, signed deploy |
| A09:2021 Security Logging and Monitoring Failures | Correlation IDs, audit events for state changes, CloudWatch alerts |
| A10:2021 Server-Side Request Forgery | No user-controlled URLs fetched by resume-document module (PDF rendering uses snapshotted content only) |

### 6.2 Personal Data (GDPR Principles)

| Principle | Implementation |
|---|---|
| Lawfulness & Purpose Limitation | Resume data processed solely for user's career management. No secondary use. |
| Data Minimization | Only career-relevant fields collected. No tracking beyond functional needs. |
| Accuracy | User controls all content; versioned history enables correction. |
| Storage Limitation | Revision snapshots: 90 days. PDF exports: 30 days. User can delete entire resume. |
| Integrity & Confidentiality | Encryption at rest/transit, ownership model, audit trail. |
| Right to Erasure | `DELETE /api/resumes/:id` cascades to snapshots and export records. S3 objects deleted. User-initiated. |
| Right to Access/Portability | `GET /api/resumes/:id` returns full structured data. PDF export provides portable format. |

### 6.3 Synthetic Data Mandate

| ID | Requirement | Verification |
|---|---|---|
| SEC-RD-COMP-01 | All development, testing, load testing, and demo environments use deterministic synthetic resume data. No real personal information is used. (NFR-SEC-007) | Data source audit: all fixtures reference synthetic data factory |
| SEC-RD-COMP-02 | If real PII is detected in any environment (via automated scanning), processing halts and a privacy gate review is triggered. | Automated PII scanner runs in CI; detection blocks pipeline |

---

## 7. STRIDE Threat Summary

| Threat | Attack Vector | Impact | Mitigation | Residual Risk |
|---|---|---|---|---|
| **S**poofing | Forged JWT, stolen token, replay | Unauthorized access to victim's resumes | Cognito JWKS validation, short token TTL (1h), no refresh token in API layer | Token theft within TTL window (mitigated by HTTPS-only) |
| **T**ampering | Request body manipulation, JSONB injection, presigned URL manipulation | Corrupt resume data, access to other users' PDFs | class-validator DTOs, Drizzle parameterized queries, user-scoped S3 key paths | Logic bugs in validation (mitigated by 80%+ test coverage) |
| **R**epudiation | User denies resume changes, admin denies operational action | Disputed state, compliance failure | Append-only revision snapshots with `changed_by_subject` and `correlation_id`, immutable audit events | Clock skew between services (mitigated by NTP sync) |
| **I**nformation Disclosure | SQL error messages, verbose logs, S3 bucket misconfiguration, IDOR | Personal data exposure | Error envelope with codes only, no PII in logs, private subnet, bucket policy, ownership checks | Side-channel timing attacks on UUID existence (mitigated by consistent response time) |
| **D**enial of Service | Resume creation spam, PDF export flood, large payload | Service degradation, cost spike | Count limit (50), rate limits (10 exports/hr, 20 creates/hr), payload size limit (1MB), max concurrent PDF (5/instance) | Distributed attack from many accounts (mitigated by ALB rate limiting) |
| **E**levation of Privilege | Exploit admin path, service token leakage, cross-user posting link | Access other users' data, trigger unauthorized jobs | No admin path in app layer, service tokens scoped and short-lived, cross-module ownership validation | Compromised service token (mitigated by 30-day rotation, scope restriction) |

---

## 8. Security Test Acceptance Criteria

### 8.1 Authentication Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-TEST-01 | Request without Authorization header | 401 Unauthorized |
| SEC-TEST-02 | Request with malformed Bearer token | 401 Unauthorized |
| SEC-TEST-03 | Request with expired JWT (by 1 second) | 401 Unauthorized |
| SEC-TEST-04 | Request with JWT signed by wrong key | 401 Unauthorized |
| SEC-TEST-05 | Request with JWT for wrong audience (client_id) | 401 Unauthorized |
| SEC-TEST-06 | Request with valid JWT, wrong issuer | 401 Unauthorized |
| SEC-TEST-07 | Request with `x-user-id` header set to different user + valid own JWT | Operation uses JWT sub, ignores header |

### 8.2 Authorization Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-TEST-08 | GET /resumes/:id where resume belongs to different user | 403 Forbidden, no data in body |
| SEC-TEST-09 | DELETE /resumes/:id where resume belongs to different user | 403 Forbidden, row unchanged |
| SEC-TEST-10 | POST /resumes/:id/export where resume belongs to different user | 403 Forbidden, no job created |
| SEC-TEST-11 | GET /resumes with filter param attempting to list all users | Only own resumes returned |
| SEC-TEST-12 | POST /resumes/:id/link-target with posting owned by different user | 403 Forbidden |
| SEC-TEST-13 | Attempt to access S3 presigned URL with manipulated path | 403 from S3 |
| SEC-TEST-14 | 51st resume creation attempt | 422 VALIDATION_RESUME_LIMIT_REACHED |

### 8.3 Input Validation Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-TEST-15 | Resume title with SQL injection payload | Stored as literal text, no execution |
| SEC-TEST-16 | PersonalInfo.email with XSS payload | Rejected by RFC 5322 validation |
| SEC-TEST-17 | WorkExperience array with 21 entries | Rejected: max 20 |
| SEC-TEST-18 | Summary field with 2001 characters | Rejected: max 2000 |
| SEC-TEST-19 | URL field with `http://` scheme | Rejected: HTTPS only |
| SEC-TEST-20 | URL field with `javascript:` scheme | Rejected: HTTPS only |
| SEC-TEST-21 | JSONB payload exceeding 1MB | Rejected: payload too large |
| SEC-TEST-22 | Null byte in string fields | Rejected or stripped |
| SEC-TEST-23 | Unicode control characters in text fields | Rejected |

### 8.4 Rate Limiting Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-TEST-24 | 11th PDF export within 1 hour | 429 RATE_LIMIT_EXPORT_EXCEEDED |
| SEC-TEST-25 | 21st create/import within 1 hour | 429 |
| SEC-TEST-26 | Burst of 100 read requests in 1 second | Served (within per-user read limit) |
| SEC-TEST-27 | 51 write requests in 1 minute | 429 after 50th |

### 8.5 Data Protection Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-TEST-28 | Inspect application logs after resume CRUD | No PII (name, email, phone) in log output |
| SEC-TEST-29 | Trigger validation error with PII in payload | Error response contains field path and code only, not the submitted value |
| SEC-TEST-30 | Query RDS connection without TLS | Connection refused |
| SEC-TEST-31 | S3 PutObject without server-side encryption | Denied by bucket policy |
| SEC-TEST-32 | PDF S3 object after 30 days | Object deleted (lifecycle rule) |

### 8.6 SAST/DAST/Dependency Gates

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-TEST-33 | Snyk/npm audit on resume-document dependencies | 0 Critical, 0 High (or accepted with owner/expiry) |
| SEC-TEST-34 | ESLint security rules (no-eval, no-implied-eval, etc.) | Pass |
| SEC-TEST-35 | SAST scan for hardcoded secrets | 0 findings |
| SEC-TEST-36 | DAST probe against resume endpoints in isolated validation | No Critical/High findings |

---

## Review
**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — Security requirements are comprehensive (8 sections, 36 test scenarios), fully testable with explicit pass/fail criteria, traceable to upstream NFR-SEC and FR-IAM requirements, consistent with functional design (domain-entities.md array limits, business-rules.md ownership model and state guards all correctly reflected). OWASP Top 10 and STRIDE coverage are complete. Tech-stack-decisions.md provides alternatives-rejected rationale for all 5 major decisions. No contradictions with functional design found.
