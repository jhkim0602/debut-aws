# Security Requirements -- job-control

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for job-control

| Artifact | Section | Reference |
|---|---|---|
| Requirements | NFR-SEC-001~007, NFR-REL-001~005, NFR-MNT-005~006 | `inception/requirements-analysis/requirements.md` |
| Business Rules | BR-JC-25~27, BR-JC-30~32 | `construction/job-control/functional-design/business-rules.md` |
| Domain Entities | INV-01~15, §1.4 job_event_log | `construction/job-control/functional-design/domain-entities.md` |
| Business Logic | CancelJob authz, GetJobStatus authz, service principal | `construction/job-control/functional-design/business-logic-model.md` |
| Component Methods | 4.4 JobApplication, JobExecutionPort | `inception/application-design/component-methods.md` |

---

## 1. Authentication Requirements

### 1.1 User-Facing API Authentication (JobApplication surface)

| ID | Requirement | Enforcement | Verification |
|---|---|---|---|
| SEC-JC-AUTH-01 | All JobApplication endpoints (submit, cancel, getStatus, listJobs) require a valid JWT bearer token issued by the platform's Cognito User Pool or equivalent OIDC IdP. | NestJS `@UseGuards(JwtAuthGuard)` on controller; token signature verified via JWKS endpoint with key rotation support. | Expired/malformed/missing token returns 401; valid token proceeds. |
| SEC-JC-AUTH-02 | JWT `sub` claim is the canonical actor identity. The `tenant_id` claim is extracted server-side and used for all data-scoping. Client-supplied `x-user-id` or `x-tenant-id` headers are never trusted. | Guard extracts claims from verified JWT only; no header-passthrough for identity. | Forged `x-user-id` header with valid JWT; system uses JWT claims, ignores header. |
| SEC-JC-AUTH-03 | Token expiry (`exp` claim) is enforced. Requests with expired tokens are rejected with 401 and `TOKEN_EXPIRED` error code. | `passport-jwt` strategy with `ignoreExpiration: false` (default). | Token expired by 1 second returns 401. |
| SEC-JC-AUTH-04 | Token audience (`aud`) and issuer (`iss`) are validated against configured allowed values. Tokens from other pools or issuers are rejected. | `passport-jwt` strategy configuration with explicit `audience` and `issuer` validation. | Token from different Cognito pool returns 401. |

### 1.2 Service-to-Service Authentication (JobExecutionPort surface)

| ID | Requirement | Enforcement | Verification |
|---|---|---|---|
| SEC-JC-AUTH-05 | JobExecutionPort endpoints (claim, progress, complete, fail, acknowledgeCancel) require a service principal token with `execute:jobs` scope. User JWTs are rejected with 403. | Dedicated `ServiceAuthGuard` checks `token_use=access` + required scope claim. Separate from user JWT guard. | User JWT to /execution/claim returns 403; service token with correct scope returns 200/409. |
| SEC-JC-AUTH-06 | Interview-runtime (D3) submits report jobs via `submitInterviewReport()` using a service token with `submit:interview-report` scope. | Scope validation on the specific endpoint; rejects tokens lacking this scope. | Service token without `submit:interview-report` scope returns 403. |
| SEC-JC-AUTH-07 | Service tokens are short-lived (max 1 hour expiry) and issued via AWS STS AssumeRoleWithWebIdentity or Cognito machine-to-machine client_credentials flow. No long-lived service keys. | Token expiry check; IAM role trust policy restricts issuance. | Token with 25-hour expiry rejected; 1-hour token accepted. |

### 1.3 Background Process Authentication

| ID | Requirement | Enforcement | Verification |
|---|---|---|---|
| SEC-JC-AUTH-08 | Outbox relay, lease-expiry reconciler, and DLQ reconciler run within the same NestJS process as internal scheduled tasks. They do not authenticate via JWT but are restricted to the module's DB role and SQS IAM role. | No external credential; execution is process-local via `@nestjs/schedule`. | No network endpoint exposes reconciler triggers; only cron-based internal invocation. |
| SEC-JC-AUTH-09 | SQS operations (SendMessage, ReceiveMessage, DeleteMessage) authenticate via the ECS task role attached to the Fargate task. No static AWS keys in code, config, or environment variables. | `@aws-sdk/client-sqs` default credential chain resolves task role. AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY must not exist in environment. | `env | grep AWS_SECRET` returns empty; SQS calls succeed via task role. |

---

## 2. Authorization Rules

### 2.1 Tenant Isolation (BR-JC-25)

| ID | Requirement | Enforcement | Verification |
|---|---|---|---|
| SEC-JC-AUTHZ-01 | Every query and mutation is scoped to the authenticated user's `tenant_id`. A user cannot view, cancel, or list jobs belonging to another tenant. | Repository layer appends `WHERE tenant_id = :authenticated_tenant_id` to all queries. No endpoint accepts tenant_id as a request parameter. | Cross-tenant getStatus returns 404 (not 403, to prevent enumeration). |
| SEC-JC-AUTHZ-02 | Job cancellation requires the requesting user's tenant to match the job's `tenant_id`. Additionally, only the job's `actor_subject` (original requester) or a user with `admin:jobs` scope may cancel. | Application-layer ownership check before CAS. | User B in same tenant but not the actor receives 403 for cancel (unless admin). |

### 2.2 Role-Based Access

| ID | Requirement | Enforcement | Verification |
|---|---|---|---|
| SEC-JC-AUTHZ-03 | DLQ resolution (requeue, abandon, manual-fix) requires `operator:jobs` scope. Regular users and standard service principals cannot resolve DLQ records. | `@Roles('operator:jobs')` guard on DLQ resolution endpoints. | User JWT or standard service token to /dlq/resolve returns 403. |
| SEC-JC-AUTHZ-04 | Listing all jobs across tenants (operator view) requires `admin:jobs` scope. The standard listJobs endpoint always scopes to the caller's tenant. | Separate admin endpoint with scope guard; standard endpoint is tenant-scoped. | Admin token can list cross-tenant; user token sees only own tenant. |

### 2.3 Least-Privilege Principle

| ID | Requirement | Enforcement | Verification |
|---|---|---|---|
| SEC-JC-AUTHZ-05 | The ECS task IAM role for job-control permits only: `sqs:SendMessage` on the specific job queue ARNs, `sqs:ReceiveMessage`/`sqs:DeleteMessage` on DLQ ARN, `sqs:GetQueueAttributes`. No `sqs:*` wildcard. | CDK IAM policy with explicit ARN-based resource grants. | IAM policy simulator confirms deny on `sqs:CreateQueue`, `sqs:PurgeQueue`. |
| SEC-JC-AUTHZ-06 | The PostgreSQL role used by job-control has INSERT/UPDATE/SELECT on `async_job`, `job_outbox`, `job_dlq_record`, and INSERT/SELECT on `job_event_log`. No DELETE on `job_event_log`. No DDL permissions. No access to tables owned by other modules. | Database role grant statements; no `SUPERUSER`, no `CREATE TABLE`. | `DELETE FROM job_event_log` returns permission denied. `DROP TABLE` returns permission denied. |

---

## 3. Data Protection

### 3.1 Data at Rest

| ID | Requirement | Enforcement | Verification |
|---|---|---|---|
| SEC-JC-DATA-01 | PostgreSQL storage uses AWS RDS encryption at rest with AWS-managed KMS key (aws/rds). All data written to `async_job`, `job_outbox`, `job_dlq_record`, `job_event_log` is encrypted transparently. | RDS instance `StorageEncrypted: true`, KMS key alias `aws/rds`. | RDS describe-db-instances shows `StorageEncrypted: true`. |
| SEC-JC-DATA-02 | SQS messages at rest are encrypted with AWS-managed SSE-SQS (aws/sqs KMS key). | SQS queue attribute `SqsManagedSseEnabled: true` or `KmsMasterKeyId: alias/aws/sqs`. | GetQueueAttributes confirms encryption enabled. |
| SEC-JC-DATA-03 | Large payloads stored in S3 (when `payloadRef = 'S3'`) use S3 default encryption with SSE-S3 or SSE-KMS. | S3 bucket `BucketEncryption` with AES-256 or aws:kms. | PutObject without encryption header still results in encrypted object. |
| SEC-JC-DATA-04 | Job result data containing user-generated content (resume sections, portfolio content) is stored only in `async_job.result` JSONB. No separate unencrypted cache or file store. | Architecture constraint; no Redis or file-based result cache. | Code review: result data path ends at DB write only. |

### 3.2 Data in Transit

| ID | Requirement | Enforcement | Verification |
|---|---|---|---|
| SEC-JC-DATA-05 | All client-to-service communication uses TLS 1.2+ (enforced by ALB/NLB listener). Plaintext HTTP redirects to HTTPS. | ALB HTTPS listener with TLS 1.2 minimum policy. HTTP:80 listener with redirect action. | `curl http://...` returns 301 to https://. `openssl s_client` confirms TLS 1.2+. |
| SEC-JC-DATA-06 | Service-to-RDS connections use TLS with `sslmode=verify-full` and the RDS CA certificate bundle. | Drizzle/pg connection config: `ssl: { rejectUnauthorized: true, ca: rds-ca-bundle }`. | Connection attempt without TLS fails; `pg_stat_ssl` shows all connections encrypted. |
| SEC-JC-DATA-07 | Service-to-SQS communication uses HTTPS endpoints (default for AWS SDK). | `@aws-sdk/client-sqs` uses HTTPS by default; no custom endpoint override to HTTP. | Network capture shows only port 443 traffic to SQS endpoints. |

### 3.3 Data Classification and Handling

| ID | Requirement | Enforcement | Verification |
|---|---|---|---|
| SEC-JC-DATA-08 | Job payloads may contain references to user resumes, portfolios, and interview sessions. These are classified as CONFIDENTIAL (user-owned PII-adjacent). Payloads must not be logged at DEBUG level in production. | Log level gate: payload content logged only at TRACE (disabled in production). Structured logs include `jobId`, `jobType`, `tenantId` but not payload body. | Production log grep for payload content returns zero matches. |
| SEC-JC-DATA-09 | `job_event_log.detail` JSONB must not store full payload copies. It stores only state transition metadata (from_status, to_status, reason codes, timing). | Application code review; event emission function strips payload before logging. | Insert into job_event_log: detail field never exceeds 4 KB or contains `request` key. |
| SEC-JC-DATA-10 | Error messages returned to clients never expose internal stack traces, SQL errors, or infrastructure details. Only stable error codes and safe reason strings are returned. | Global exception filter maps all errors to `{ code, message, correlationId }` envelope. | Trigger SQL constraint violation; response contains only `VALIDATION_ERROR` code, not SQL text. |

---

## 4. Network Security

| ID | Requirement | Enforcement | Verification |
|---|---|---|---|
| SEC-JC-NET-01 | The job-control module runs within private subnets of the VPC. No direct internet ingress. Traffic enters only via the internal ALB or API Gateway. | ECS service `assignPublicIp: DISABLED`; security group allows ingress only from ALB SG. | nmap from internet to task IP returns no open ports. |
| SEC-JC-NET-02 | SQS access uses VPC endpoints (Interface type) to keep traffic within the AWS network. No SQS traffic traverses the public internet. | VPC endpoint for `com.amazonaws.<region>.sqs`; route tables direct SQS traffic to endpoint. | VPC Flow Logs show SQS traffic via vpce-* ENI, not NAT gateway. |
| SEC-JC-NET-03 | RDS instance is in isolated subnets (no route to internet). Security group allows ingress only from the ECS task security group on port 5432. | RDS subnet group with no internet route; SG rule: source = ECS task SG, port 5432. | Connection from non-ECS SG instance to RDS returns timeout. |
| SEC-JC-NET-04 | Outbound traffic from the ECS task is restricted to: RDS (port 5432), SQS VPC endpoint (port 443), CloudWatch/X-Ray endpoints (port 443), and S3 gateway endpoint. No unrestricted egress. | Egress security group rules enumerate allowed destinations. NAT gateway allows only listed prefixes. | Attempt to curl external URL from task container fails or is blocked. |

---

## 5. Secret Management

| ID | Requirement | Enforcement | Verification |
|---|---|---|---|
| SEC-JC-SEC-01 | Database connection credentials (username, password, host, port, database) are stored in AWS Secrets Manager with automatic rotation enabled (30-day rotation schedule). | SecretsManager secret with rotation Lambda; ECS task retrieves at startup. | Secret version rotates; application reconnects without downtime. |
| SEC-JC-SEC-02 | No secrets (DB passwords, API keys, tokens) appear in source code, Dockerfiles, environment variable definitions in CDK, or CI pipeline logs. | Pre-commit secret scanning (gitleaks/trufflehog); CI SAST secret detection. | `git log --all -p | grep -i password` returns zero matches. Secret scan CI step passes. |
| SEC-JC-SEC-03 | JWT verification uses JWKS URI (public key endpoint). No private signing keys are present in the job-control deployment. | `passport-jwt` configured with `secretOrKeyProvider` using `jwks-rsa` library pointing to Cognito JWKS URI. | No PEM/private key files in container image or environment. |
| SEC-JC-SEC-04 | SQS queue URLs are stored as configuration (SSM Parameter Store or environment variable from CDK). Queue URLs are not secrets but are parameterized to avoid hardcoding account/region. | CDK outputs queue URLs to SSM; ECS task definition references SSM parameters. | Changing queue URL in SSM and redeploying picks up new URL without code change. |
| SEC-JC-SEC-05 | The ECS task role ARN and trust policy are managed exclusively via CDK. No manual IAM console changes. | CDK stack defines task role; drift detection alerts on manual changes. | CloudFormation drift detection shows no drift on task role. |

---

## 6. Compliance & Regulatory

### 6.1 OWASP Top 10 Mapping (2021)

| OWASP Category | Job-Control Relevance | Mitigation |
|---|---|---|
| A01:2021 Broken Access Control | Tenant isolation, role-based authz, execution port separation | SEC-JC-AUTHZ-01~06; BR-JC-25~27 |
| A02:2021 Cryptographic Failures | Data at rest/in transit, credential rotation | SEC-JC-DATA-01~07, SEC-JC-SEC-01 |
| A03:2021 Injection | JSONB payload stored via parameterized queries (Drizzle ORM). No raw SQL concatenation. | Drizzle ORM parameterized queries; payload validated before INSERT |
| A04:2021 Insecure Design | State machine enforces allowed transitions only; CAS prevents race conditions | BR-JC-04~06; INV-01~15 |
| A05:2021 Security Misconfiguration | Least-privilege IAM, no default credentials, security group restrictions | SEC-JC-AUTHZ-05~06, SEC-JC-NET-01~04 |
| A06:2021 Vulnerable Components | Dependency scanning in CI; locked versions; automated alerts | NFR-SEC-005 compliance; lockfile integrity |
| A07:2021 Identification and Authentication Failures | JWT validation with expiry/audience/issuer; no session fixation | SEC-JC-AUTH-01~09 |
| A08:2021 Software and Data Integrity Failures | Immutable container images with digest; signed SQS messages via IAM | Artifact digest verification; no user-controlled deserialization |
| A09:2021 Security Logging and Monitoring Failures | Append-only job_event_log; structured CloudWatch logs; correlation IDs | SEC-JC-DATA-08~09; NFR-SEC-006 |
| A10:2021 Server-Side Request Forgery | Job-control does not make outbound HTTP calls to user-supplied URLs. URL import is handled by a separate crawler module. | No SSRF vector in this unit |

### 6.2 GDPR Considerations

| Requirement | Implementation |
|---|---|
| Data minimization | Payload stores only references (resumeId, portfolioId) not full content. Result size capped at 256 KB. |
| Purpose limitation | Job data used only for its declared job_type processing purpose. |
| Right to erasure | When user requests deletion, cascade removes all async_job records for that tenant via the data-lifecycle service (external to this module, triggers DELETE with owner verification). |
| Data retention | job_event_log: 90 days hot, 365 days archive. async_job terminal records: configurable TTL (default 90 days). |
| Audit trail | job_event_log provides immutable evidence of all state transitions with actor attribution. |
| Data portability | Job status and results available via standard JSON API for user export. |

### 6.3 NFR-SEC-007 Compliance (Synthetic Data Only)

| ID | Requirement | Verification |
|---|---|---|
| SEC-JC-COMPL-01 | All test fixtures, load test payloads, and development seed data use deterministic synthetic data. No real PII, resumes, interview recordings, or user-identifiable content. | Test data factory generates synthetic UUIDs, names, and content. CI check scans fixtures for PII patterns. |
| SEC-JC-COMPL-02 | Payload validation rejects fields resembling real PII formats (SSN, passport numbers) in non-production environments via configurable PII detector. | Environment-gated PII detector in validation pipeline (dev/test only). |

---

## 7. STRIDE Threat Summary

| Threat | Attack Vector | Impact | Likelihood | Risk | Mitigation | Residual |
|---|---|---|---|---|---|---|
| **S**poofing | Forged JWT to access another tenant's jobs | Unauthorized data access | Medium | High | JWT signature verification via JWKS (SEC-JC-AUTH-01~04); tenant extraction from verified claims only | Low |
| **S**poofing | Service token impersonation to drive job execution | Unauthorized state transitions; data corruption | Low | High | Separate service auth guard with scope validation (SEC-JC-AUTH-05~07); short-lived tokens | Low |
| **T**ampering | Direct DB write from compromised adjacent service | State machine corruption; bypass of CAS invariants | Low | Critical | DB role separation -- only job-control role has DML rights (SEC-JC-AUTHZ-06, BR-JC-30) | Low |
| **T**ampering | SQS message injection from unauthorized sender | Rogue job execution | Low | High | SQS queue policy restricts SendMessage to job-control task role ARN only; FIFO dedup prevents replay | Low |
| **R**epudiation | State transition without audit trail | Cannot prove who changed job state | Medium | Medium | Append-only job_event_log with actor/actor_type/correlation_id (INV-10, NFR-SEC-006) | Low |
| **I**nformation Disclosure | Cross-tenant job enumeration | Privacy violation; competitive intelligence leak | Medium | High | 404 response for cross-tenant access (BR-JC-25); no existence-revealing error codes | Low |
| **I**nformation Disclosure | Payload/result data in logs | PII exposure in log aggregation | Medium | Medium | TRACE-only payload logging; production log level INFO minimum (SEC-JC-DATA-08) | Low |
| **D**enial of Service | Flood of job submissions exhausting DB connections | Service unavailability for legitimate users | Medium | Medium | Rate limiting at API Gateway/ALB level; connection pool limits; payload size cap (BR-JC-29) | Low |
| **D**enial of Service | Outbox relay overwhelmed by stuck entries | Jobs permanently in QUEUE_PENDING | Low | Medium | Max relay attempts with terminal escalation (BR-JC-19); monitoring alert on QUEUE_FAILED count | Low |
| **E**levation of Privilege | User JWT used on execution port endpoints | User drives job state transitions directly | Medium | High | Separate guard rejects user tokens on execution port (SEC-JC-AUTH-05) | Low |
| **E**levation of Privilege | Horizontal privilege escalation via tenant_id manipulation | Access to other tenant's jobs | Medium | Critical | tenant_id sourced exclusively from verified JWT claim (SEC-JC-AUTH-02, SEC-JC-AUTHZ-01) | Low |

---

## 8. Security Test Acceptance Criteria

### 8.1 Authentication Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| ST-AUTH-01 | Request to /jobs without Authorization header | 401 Unauthorized, error code: `MISSING_TOKEN` |
| ST-AUTH-02 | Request with expired JWT (exp - 60s) | 401 Unauthorized, error code: `TOKEN_EXPIRED` |
| ST-AUTH-03 | Request with JWT signed by wrong key (different JWKS) | 401 Unauthorized, error code: `INVALID_SIGNATURE` |
| ST-AUTH-04 | Request with JWT containing wrong audience claim | 401 Unauthorized, error code: `INVALID_AUDIENCE` |
| ST-AUTH-05 | User JWT to /execution/claim endpoint | 403 Forbidden, error code: `INSUFFICIENT_SCOPE` |
| ST-AUTH-06 | Service token without `execute:jobs` scope to /execution/claim | 403 Forbidden, error code: `INSUFFICIENT_SCOPE` |
| ST-AUTH-07 | Service token with `execute:jobs` scope to /execution/claim | 200 or 409 (business logic response) |

### 8.2 Authorization Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| ST-AUTHZ-01 | User A (tenant-1) queries job owned by tenant-2 | 404 Not Found (not 403) |
| ST-AUTHZ-02 | User A (tenant-1) cancels job owned by tenant-2 | 404 Not Found |
| ST-AUTHZ-03 | User B (same tenant, not actor) cancels job without admin scope | 403 Forbidden |
| ST-AUTHZ-04 | User with `admin:jobs` lists jobs across tenants | 200 with cross-tenant results |
| ST-AUTHZ-05 | User without `operator:jobs` resolves DLQ record | 403 Forbidden |
| ST-AUTHZ-06 | DB role for adjacent module attempts INSERT on async_job | Permission denied error |

### 8.3 Data Protection Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| ST-DATA-01 | Trigger SQL constraint violation via invalid payload | Response contains generic error code, no SQL/stack trace |
| ST-DATA-02 | Submit job with 300 KB payload | 413 Payload Too Large |
| ST-DATA-03 | Check production logs after job submission | No payload body in log entries (only jobId, jobType, tenantId) |
| ST-DATA-04 | Verify RDS encryption status | `StorageEncrypted: true` on describe-db-instances |
| ST-DATA-05 | Verify SQS queue encryption | Queue attributes show SSE enabled |

### 8.4 Network Security Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| ST-NET-01 | Port scan ECS task from internet | No open ports reachable |
| ST-NET-02 | Attempt DB connection from non-approved security group | Connection timeout |
| ST-NET-03 | Verify VPC endpoint for SQS in use | Flow logs show vpce traffic, not NAT |

### 8.5 Injection and Input Validation Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| ST-INJ-01 | Submit job with SQL injection in idempotencyKey field | 422 validation error (field format rejected) |
| ST-INJ-02 | Submit job with script tags in payload string fields | Stored as-is (JSONB, not rendered); no XSS vector since job-control has no HTML rendering |
| ST-INJ-03 | Submit job with deeply nested JSON payload (50 levels) | 422 validation error (max depth exceeded) |
| ST-INJ-04 | Submit job with null bytes in string fields | 422 validation error |

---

## Review
**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — Security requirements are complete across all STRIDE categories with 28 testable acceptance scenarios; tech-stack decisions document 7 alternatives-rejected with criterion tables; upstream traceability is explicit to requirements.md, business-rules BR-JC-25~32, domain-entities INV-01~15, and component-methods 4.4; no contradictions with functional design detected (SEC-JC-AUTHZ-02 owner restriction is legitimate hardening atop BR-JC-25 tenant isolation; GDPR erasure handled via external data-lifecycle service avoiding conflict with job_event_log no-DELETE grant).
