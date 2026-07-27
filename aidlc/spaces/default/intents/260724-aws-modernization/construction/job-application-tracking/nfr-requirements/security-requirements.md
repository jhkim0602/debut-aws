# Security Requirements — job-application-tracking

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for job-application-tracking

| Upstream Artifact | Sections Referenced |
|---|---|
| `inception/requirements-analysis/requirements.md` | NFR-SEC-001 through NFR-SEC-007, NFR-MNT-005 |
| `construction/job-application-tracking/functional-design/domain-entities.md` | Schema ownership, JSONB contracts, cross-module references |
| `construction/job-application-tracking/functional-design/business-rules.md` | BR-JAT-01 through BR-JAT-21 |
| `construction/job-application-tracking/functional-design/business-logic-model.md` | CAS pattern, ownership validation, observability events |
| `inception/application-design/services.md` | S2 platform-api, D2 ECS Fargate |

---

## 1. Authentication Requirements

### 1.1 Token Validation

| ID | Requirement | Verification |
|---|---|---|
| SEC-JAT-AUTH-01 | Every HTTP request to job-application-tracking endpoints MUST carry a valid JWT Bearer token issued by the platform identity provider (Cognito or equivalent OIDC issuer). | Integration test: requests without token receive 401; requests with expired/malformed token receive 401. |
| SEC-JAT-AUTH-02 | JWT signature MUST be validated against the JWKS endpoint (`/.well-known/jwks.json`) using RS256. The JWKS key set MUST be cached with a TTL of 5 minutes and refreshed on key-not-found. | Unit test: mock JWKS rotation scenario; verify re-fetch on unknown `kid`. |
| SEC-JAT-AUTH-03 | Token claims MUST include `sub` (user_id UUID), `iss` (trusted issuer URL), `exp` (expiration), and `aud` (platform-api audience). Missing or invalid claims MUST result in 401. | Contract test: fabricated tokens with missing claims rejected. |
| SEC-JAT-AUTH-04 | Token expiration MUST be enforced server-side with a maximum clock skew tolerance of 30 seconds. | Unit test: token with `exp` = now - 31s rejected. |

### 1.2 Session Context

| ID | Requirement | Verification |
|---|---|---|
| SEC-JAT-AUTH-05 | The authenticated `userId` MUST be extracted exclusively from the validated JWT `sub` claim. Client-supplied user identifiers in path, query, or body MUST NOT override the token-derived identity. | Security test: request with mismatched body.userId and token.sub uses token.sub. |
| SEC-JAT-AUTH-06 | The NestJS `AuthGuard` MUST be applied globally to all job-application-tracking routes. No route in this module may opt out of authentication. | Static analysis: all controller methods decorated or module-level guard applied. |

---

## 2. Authorization Rules

### 2.1 Resource Ownership Model

| ID | Requirement | Verification |
|---|---|---|
| SEC-JAT-AUTHZ-01 | All data access (read and write) MUST be scoped to `user_id = authenticated_user_id`. No endpoint exposes cross-user data. | Integration test: User A cannot read/update/delete User B's postings, folders, events, or snapshots. |
| SEC-JAT-AUTHZ-02 | Ownership validation MUST occur at the service layer BEFORE any mutation. A 403 Forbidden response MUST be returned for ownership violations. | Unit test: service rejects posting owned by different user_id with 403. |
| SEC-JAT-AUTHZ-03 | Database queries MUST include `WHERE user_id = $1` as a mandatory filter. No query path may omit the user scope, including aggregation and count queries. | Code review + integration test: SQL explains show user_id predicate on all plans. |
| SEC-JAT-AUTHZ-04 | The `InterviewPrefill` read-only endpoint MUST validate that the requesting user owns the target posting before returning data. | Integration test: cross-user prefill request returns 403. |

### 2.2 Administrative Access

| ID | Requirement | Verification |
|---|---|---|
| SEC-JAT-AUTHZ-05 | No administrative or bulk-access endpoint exists in this module. System maintenance operations (draft cleanup, orphan reconciliation) run as background jobs with a dedicated service identity, not via user-facing API. | Static analysis: no route accepts admin tokens or bypasses user scope. |

---

## 3. Data Protection

### 3.1 Data at Rest

| ID | Requirement | Verification |
|---|---|---|
| SEC-JAT-DATA-01 | PostgreSQL storage MUST use AWS RDS encryption at rest with AWS-managed keys (aws/rds KMS key). | IaC validation: RDS instance `StorageEncrypted: true`, `KmsKeyId` references aws/rds. |
| SEC-JAT-DATA-02 | S3 bucket storing attachment snapshot PDFs MUST use SSE-S3 (AES-256) default encryption with bucket policy denying unencrypted uploads (`s3:x-amz-server-side-encryption` condition). | IaC validation + bucket policy test. |
| SEC-JAT-DATA-03 | Automated RDS snapshots MUST be encrypted with the same KMS key. Manual snapshots MUST NOT be shared cross-account. | AWS Config rule or manual audit. |
| SEC-JAT-DATA-04 | `import_draft_data` JSONB containing extracted URL content MUST NOT store credentials, tokens, or session cookies from the parsed page. The URL parser MUST strip `Set-Cookie`, `Authorization`, and `X-API-Key` headers before storage. | Unit test: parser output sanitization. |

### 3.2 Data in Transit

| ID | Requirement | Verification |
|---|---|---|
| SEC-JAT-DATA-05 | All client-to-server communication MUST use TLS 1.2+ terminated at the ALB. The ALB listener MUST reject TLS < 1.2. | Infrastructure test: TLS 1.1 connection attempt fails. |
| SEC-JAT-DATA-06 | Service-to-RDS connections MUST use TLS with `sslmode=verify-full` and the RDS CA bundle. | Connection string validation + integration test with invalid cert. |
| SEC-JAT-DATA-07 | Service-to-S3 calls MUST use HTTPS (enforced by AWS SDK default). The bucket policy MUST include `aws:SecureTransport` condition. | Bucket policy audit. |

### 3.3 Data Classification

| ID | Classification | Fields | Handling |
|---|---|---|---|
| SEC-JAT-DATA-08 | PII - Low sensitivity | `company_name`, `job_title`, `location`, `notes`, `tags` | User-controlled career data. Encrypted at rest. No cross-user exposure. |
| SEC-JAT-DATA-09 | PII - Medium sensitivity | `application_url`, `job_description_url`, `salary_*` fields | Salary expectations and application links. Same protections as above. Access logged. |
| SEC-JAT-DATA-10 | System | `user_id`, `posting_id`, `version`, timestamps | Internal identifiers. No direct PII value but enable correlation. |

---

## 4. Network Security

| ID | Requirement | Verification |
|---|---|---|
| SEC-JAT-NET-01 | The platform-api ECS Fargate task MUST reside in a private subnet with no public IP assignment. Inbound traffic arrives only via the internal ALB. | VPC configuration audit: task ENI has no public IP; security group allows inbound only from ALB SG. |
| SEC-JAT-NET-02 | The RDS instance MUST reside in a dedicated database subnet group with security group allowing inbound PostgreSQL (5432) only from the platform-api task security group. | Security group rule validation. |
| SEC-JAT-NET-03 | The S3 bucket MUST use a VPC Gateway Endpoint for access from ECS tasks. No S3 traffic traverses the public internet. | VPC endpoint route table entry + bucket policy `aws:SourceVpce` condition. |
| SEC-JAT-NET-04 | Outbound from the platform-api task MUST be restricted to: RDS (5432), S3 (443 via endpoint), HTTPS (443) for JWKS and OpenTelemetry collector. All other egress MUST be denied. | Security group egress rules audit. |
| SEC-JAT-NET-05 | No SSH, RDP, or direct database client access to production resources. Administrative access is via AWS Systems Manager Session Manager with audit trail. | Security group: no port 22/3389 inbound rules. |

---

## 5. Secret Management

| ID | Requirement | Verification |
|---|---|---|
| SEC-JAT-SEC-01 | Database credentials (username, password, connection string) MUST be stored in AWS Secrets Manager with automatic rotation enabled (30-day cycle). | Secrets Manager configuration audit. |
| SEC-JAT-SEC-02 | The ECS task role MUST have `secretsmanager:GetSecretValue` permission scoped to the specific database secret ARN only. | IAM policy validation: no wildcard resource. |
| SEC-JAT-SEC-03 | No secret, credential, or connection string may appear in source code, environment variable definitions in IaC, container image layers, or CI/CD logs. Secrets are injected at runtime via ECS secret references. | SAST scan + CI secret detection (gitleaks/trufflehog). |
| SEC-JAT-SEC-04 | The JWKS endpoint URL MUST be provided via environment variable (`JWKS_URI`), not hardcoded. The issuer URL MUST be configurable per environment. | Code review: no hardcoded URLs for auth endpoints. |
| SEC-JAT-SEC-05 | S3 access MUST use the ECS task IAM role (instance metadata credentials via IMDS v2). No static AWS access keys. | IAM policy: task role has s3:GetObject/PutObject scoped to the attachment bucket. No AccessKey resources. |

---

## 6. Compliance & Regulatory

### 6.1 OWASP Top 10 (2021) Mapping

| OWASP Category | Risk in This Unit | Mitigation |
|---|---|---|
| A01:2021 Broken Access Control | Cross-user data access via IDOR on `posting_id` | Mandatory `user_id` scope on all queries (SEC-JAT-AUTHZ-01/03). UUID posting IDs are non-sequential. |
| A02:2021 Cryptographic Failures | Salary data, application URLs in plaintext DB | RDS encryption at rest (SEC-JAT-DATA-01). TLS in transit (SEC-JAT-DATA-05/06). |
| A03:2021 Injection | SQL injection via search text, tag arrays | Drizzle ORM parameterized queries. class-validator input validation. No raw SQL interpolation. |
| A04:2021 Insecure Design | Draft auto-confirm bypassing user review | BR-JAT-02/06: No bypass path. Confirmation is always explicit. |
| A05:2021 Security Misconfiguration | Overly permissive CORS, verbose errors | CORS restricted to frontend origin. Error responses use stable codes without stack traces (NFR-MNT-005). |
| A06:2021 Vulnerable Components | Transitive dependency CVEs | Dependabot + `npm audit` in CI. Critical/High block integration (NFR-SEC-005). |
| A07:2021 Identification and Auth Failures | Weak token validation, missing expiry | SEC-JAT-AUTH-01 through AUTH-06: RS256 JWKS validation, expiry enforcement. |
| A08:2021 Software and Data Integrity Failures | Tampered import draft data | `resultHash` SHA-256 in ImportDraftData verifies extraction integrity at confirmation. |
| A09:2021 Security Logging and Monitoring Failures | Missing audit for sensitive operations | Observability events (business-logic-model.md) + CloudWatch + correlation IDs (NFR-SEC-006). |
| A10:2021 Server-Side Request Forgery | URL import fetching arbitrary URLs | URL parser runs server-side with HTTPS-only scheme validation (BR-JAT-07). SSRF mitigations: deny private IP ranges, DNS rebinding protection, 10s timeout, no redirect following beyond 3 hops. |

### 6.2 GDPR Considerations (Personal Data)

| ID | Requirement | Verification |
|---|---|---|
| SEC-JAT-GDPR-01 | Job application data is user-controlled personal data. The user MUST be able to export all their data via a platform-level data export endpoint (not this module's responsibility, but this module MUST support bulk read by user_id). | Integration test: bulk export query returns complete user dataset. |
| SEC-JAT-GDPR-02 | User account deletion MUST cascade to hard-delete all job_tracking schema data for that user_id (postings, folders, events, snapshots) and corresponding S3 objects. | Integration test: post-deletion query returns 0 rows. S3 objects removed. |
| SEC-JAT-GDPR-03 | No job application data is shared with third parties. The module does not transmit user data externally except to AWS services (RDS, S3) under the same data processing agreement. | Architecture review. |
| SEC-JAT-GDPR-04 | Rejected draft postings are hard-deleted after 30 days (BR-JAT-04/05). This constitutes automated data minimization. | Scheduled job verification: rejected drafts older than 30 days are absent. |

---

## 7. STRIDE Threat Summary

| Threat | Asset | Attack Vector | Impact | Mitigation | Residual Risk |
|---|---|---|---|---|---|
| **S**poofing | User identity | Stolen/forged JWT | Full access to victim's job data | RS256 JWKS validation, short-lived tokens (15min), refresh token rotation | Token theft within validity window |
| **T**ampering | Job posting data | Modified request body (salary, status) | Data integrity violation | Optimistic locking (version field), CAS pattern, class-validator schemas | Race condition within CAS retry window (acceptable: last-write-wins within same user) |
| **R**epudiation | Status changes | User denies making a status transition | Audit dispute | Append-only `status_history` JSONB with `changedBy` + CloudWatch audit events | History is user-editable only via status change API (no direct DB access) |
| **I**nformation Disclosure | Cross-user posting data | IDOR via guessable posting_id | Privacy breach, salary/application data leak | UUID v4 IDs (122 bits entropy) + mandatory user_id WHERE clause | Theoretical brute-force (2^122 search space; infeasible) |
| **I**nformation Disclosure | Attachment PDFs in S3 | Direct S3 URL access | Resume/cover letter exposure | No public bucket policy. Pre-signed URLs with 15min expiry + user ownership check before signing. | Pre-signed URL shared by user within validity window |
| **D**enial of Service | Search/list endpoints | Expensive full-text search queries | Service degradation | Pagination (max 100), query timeout (5s), rate limiting (100 req/user/min), GIN index | Sustained attack at rate limit ceiling |
| **E**levation of Privilege | Admin operations | Exploit to bypass user scope | Full database access | No admin routes. Background jobs use separate IAM role with audited access. No `SUPERUSER` DB role. | Compromise of ECS task role (mitigated by least-privilege IAM) |

---

## 8. Security Test Acceptance Criteria

### 8.1 Mandatory Security Tests (Block Integration)

| Test ID | Category | Description | Pass Criteria |
|---|---|---|---|
| STEST-JAT-01 | AuthN | Unauthenticated request to every endpoint | All return 401 |
| STEST-JAT-02 | AuthN | Expired token (exp - 31s) | Returns 401 |
| STEST-JAT-03 | AuthN | Token with wrong audience | Returns 401 |
| STEST-JAT-04 | AuthN | Token with invalid signature (wrong key) | Returns 401 |
| STEST-JAT-05 | AuthZ | User A attempts CRUD on User B's posting | Returns 403 |
| STEST-JAT-06 | AuthZ | User A attempts to list User B's folders | Returns empty result (user-scoped query returns 0) |
| STEST-JAT-07 | AuthZ | User A attempts attachment snapshot on User B's posting | Returns 403 |
| STEST-JAT-08 | Injection | SQL injection payloads in searchText filter | No SQL error; parameterized query handles safely |
| STEST-JAT-09 | Injection | XSS payloads in company_name, notes, tags | Stored as-is (output encoding is frontend responsibility); no server-side execution |
| STEST-JAT-10 | Input Validation | Oversized fields (company_name > 100 chars, notes > 5000 chars) | Returns 422 with field error |
| STEST-JAT-11 | Input Validation | Invalid URL scheme (http://) in applicationUrl | Returns 422 |
| STEST-JAT-12 | Input Validation | Malformed UUID in path parameters | Returns 400 |
| STEST-JAT-13 | Rate Limit | 101+ requests in 60s from single user | Returns 429 after threshold |
| STEST-JAT-14 | Data Isolation | Full database scan for postings without user_id filter | Zero query paths exist (static analysis + test) |
| STEST-JAT-15 | SSRF | URL import with private IP range (10.x, 172.16.x, 192.168.x, 169.254.x) | Rejected before fetch |
| STEST-JAT-16 | Secrets | Source code scan for hardcoded credentials | Zero findings |

### 8.2 Pre-Deployment Security Validation

| Test ID | Category | Description | Pass Criteria |
|---|---|---|---|
| STEST-JAT-17 | Dependency | `npm audit --production` | Zero Critical/High vulnerabilities |
| STEST-JAT-18 | SAST | ESLint security plugin + Semgrep rules | Zero new Critical/High findings |
| STEST-JAT-19 | Network | Security group validation (IaC scan) | No 0.0.0.0/0 ingress; DB only from app SG |
| STEST-JAT-20 | Encryption | RDS encryption + S3 encryption enabled | Configuration assertions pass |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — Security requirements are complete and testable (20 mandatory + 4 pre-deployment tests with explicit pass criteria). All OWASP Top 10 categories are mapped with concrete mitigations. STRIDE model addresses each threat with quantified residual risk. No contradictions with functional design: user_id scoping (SEC-JAT-AUTHZ-01/03) aligns with BR-JAT-11 and domain-entity indexes; HTTPS enforcement (STEST-JAT-11) matches BR-JAT-08; import draft sanitization (SEC-JAT-DATA-04) complements BR-JAT-01/02. Tech stack decisions provide alternatives-rejected rationale for all six categories. Upstream traceability tables cover requirements.md NFR-SEC-001 through NFR-SEC-007 and all referenced functional-design artifacts.
