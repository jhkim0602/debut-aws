# Security Requirements — cover-letter-authoring

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for cover-letter-authoring (domain-entities.md, business-logic-model.md, business-rules.md)

---

## 1. Authentication Requirements

### 1.1 Token Verification

| ID | Requirement | Enforcement |
|----|-------------|-------------|
| SEC-CLA-AUTH-01 | Every HTTP request to `/api/v1/cover-letters/**` must carry a cryptographically verified JWT (RS256 or ES256) issued by the platform's authentication service. | NestJS `AuthGuard` applied at controller level; no endpoint-level opt-out. |
| SEC-CLA-AUTH-02 | The SSE coaching endpoint (`GET /api/v1/cover-letters/:id/questions/:qid/coach`) must verify the bearer token before establishing the event stream. Token expiry during an active stream does not terminate the stream but prevents new stream creation. | Token verified in `CoverLetterSseController` before `streamCoach()` is invoked. |
| SEC-CLA-AUTH-03 | Expired, malformed, revoked, or missing tokens must produce a 401 response with error code `AUTH_TOKEN_INVALID` and no cover-letter data leakage. | Guard returns 401 before any service-layer call. |
| SEC-CLA-AUTH-04 | The `sub` (subject) claim from the verified token is the sole source of user identity (`RequestContext.principal.subject`). Client-supplied user IDs in headers, query params, or body are never trusted for ownership. | `RequestContext` constructed from token claims only; no `x-user-id` passthrough. |

### 1.2 Session Lifecycle

| ID | Requirement | Enforcement |
|----|-------------|-------------|
| SEC-CLA-AUTH-05 | Session revocation or password change must invalidate all active tokens within the token's next verification cycle (max 5 minutes for short-lived tokens, immediate for revocation-list check). | Token introspection or JWK rotation aligns with platform auth contract. |
| SEC-CLA-AUTH-06 | SSE connections from revoked sessions must not receive further events; the connection is closed on next heartbeat cycle (max 30 seconds). | Heartbeat loop checks session validity. |

---

## 2. Authorization Rules

### 2.1 Resource-Level Authorization

| ID | Rule | Enforcement | BR Reference |
|----|------|-------------|--------------|
| SEC-CLA-AUTHZ-01 | A user may only read, update, or delete cover letters where `owner_id == principal.subject`. | WHERE clause in every repository query includes `owner_id` filter. | BR-CL-03 |
| SEC-CLA-AUTHZ-02 | A user may only access questions belonging to their own cover letters (`cover_letter_questions.owner_id == principal.subject`). | Join + WHERE in question queries. | BR-CL-03 |
| SEC-CLA-AUTHZ-03 | A user may only apply AI drafts they own (`cover_letter_ai_drafts.owner_id == principal.subject`). | Ownership check before CAS. | BR-CL-07 |
| SEC-CLA-AUTHZ-04 | Cross-resource ownership: `source_resume_id` and `target_job_posting_id` must reference entities owned by the same `principal.subject`. | Application-layer ownership verification before FK write. | BR-CL-09 |
| SEC-CLA-AUTHZ-05 | Ownership mismatch and not-found must return identical 404 responses to prevent resource enumeration. | Single error code `VALIDATION_NOT_FOUND` for both cases. | BR-CL-03 |

### 2.2 Rate Limiting

| ID | Rule | Enforcement |
|----|------|-------------|
| SEC-CLA-AUTHZ-06 | Non-AI endpoints: max 100 requests/minute per authenticated user. | NestJS `ThrottlerGuard` with per-user key. |
| SEC-CLA-AUTHZ-07 | AI coaching stream: max 10 stream initiations/minute per user. | Custom rate limiter in `CoverLetterSseController`. | BR-CL-18 |
| SEC-CLA-AUTHZ-08 | One active coaching stream per cover letter; new stream supersedes previous. | `StreamRegistry` with abort semantics. | BR-CL-18 |

### 2.3 Administrative Access

| ID | Rule | Enforcement |
|----|------|-------------|
| SEC-CLA-AUTHZ-09 | No administrative endpoints exist in this module. Cover-letter data administration (if needed) is handled via database-level access with audit logging, not application endpoints. | No admin controller registered. |
| SEC-CLA-AUTHZ-10 | Background purge jobs (draft cleanup, idempotency key cleanup) run as system processes with no user context; they delete only expired records and never access user content for purposes other than TTL enforcement. | Purge queries filter on `expires_at` only. |

---

## 3. Data Protection

### 3.1 Data at Rest

| ID | Requirement | Implementation |
|----|-------------|----------------|
| SEC-CLA-DATA-01 | All PostgreSQL data (tables: `user_cover_letters`, `cover_letter_questions`, `cover_letter_ai_drafts`, `idempotency_keys`) must be encrypted at rest using AWS RDS encryption with AES-256 (AWS KMS managed key). | RDS instance-level encryption; `StorageEncrypted: true` in CDK/IaC. |
| SEC-CLA-DATA-02 | Cover letter content (`user_content`, `draft_content`, `direction_notes`) is classified as user-generated personal expression. No additional application-level field encryption is required beyond RDS-level encryption for this classification. | Classification: PII-adjacent (user expression, not government ID or financial). |
| SEC-CLA-DATA-03 | AI draft metadata (`meta` JSONB column) must not contain user PII; it stores only model identifiers, latency, token counts, and prompt version references. | Schema validation in `CareerAiAdapter`; no user text in meta. |
| SEC-CLA-DATA-04 | Idempotency key results (`idempotency_keys.result` JSONB) contain cached response bodies. These are encrypted at the RDS level and purged after 24 hours. | TTL-based deletion via `purgeIdempotencyKeysJob`. |

### 3.2 Data in Transit

| ID | Requirement | Implementation |
|----|-------------|----------------|
| SEC-CLA-DATA-05 | All client-to-server communication must use TLS 1.2+ (TLS 1.3 preferred). No plaintext HTTP endpoints. | ALB/CloudFront TLS termination with minimum TLS 1.2 policy. |
| SEC-CLA-DATA-06 | SSE coaching streams must be delivered over TLS. Event data must not be cached by intermediary proxies. | `Cache-Control: no-cache, no-store` headers on SSE response. |
| SEC-CLA-DATA-07 | Server-to-Bedrock communication uses TLS via the AWS SDK's default HTTPS transport. No custom HTTP clients bypass this. | `@aws-sdk/client-bedrock-runtime` uses HTTPS by default; enforced by SDK. |
| SEC-CLA-DATA-08 | Database connections from the application to RDS use TLS with certificate verification (`sslmode=verify-full` or equivalent). | Drizzle connection config: `ssl: { rejectUnauthorized: true, ca: rds-ca-bundle }`. |

### 3.3 Data Lifecycle

| ID | Requirement | Implementation |
|----|-------------|----------------|
| SEC-CLA-DATA-09 | AI drafts expire after 24 hours and are hard-deleted after 48 hours by the purge job. | `purgeDraftJob` runs every 6 hours, deletes `expires_at < now() - 48h`. |
| SEC-CLA-DATA-10 | User account deletion cascades to all cover-letter data (FK ON DELETE CASCADE). No orphaned content remains. | Database-level CASCADE constraints on `owner_id` FKs. |
| SEC-CLA-DATA-11 | Cover letter hard deletion (`remove` command) permanently destroys all associated questions and drafts in the same transaction. | CASCADE delete via FK constraints. |

---

## 4. Network Security

### 4.1 Network Boundaries

| ID | Requirement | Implementation |
|----|-------------|----------------|
| SEC-CLA-NET-01 | The NestJS application (platform-api) runs in a private subnet. No direct internet ingress to the application. | ALB in public subnet terminates TLS; routes to private subnet targets. |
| SEC-CLA-NET-02 | Outbound traffic from the application to AWS Bedrock uses VPC endpoints or NAT Gateway with security group restrictions. | Security group allows outbound 443 to Bedrock VPC endpoint or NAT. |
| SEC-CLA-NET-03 | Database (RDS PostgreSQL) resides in an isolated subnet with no internet route. Only the application security group has ingress on port 5432. | RDS security group: inbound 5432 from app SG only; no public access. |
| SEC-CLA-NET-04 | SSE connections are subject to the same network path as REST API (ALB -> private subnet). No separate SSE-specific network exposure. | Same ALB listener and target group. |

### 4.2 Request Security

| ID | Requirement | Implementation |
|----|-------------|----------------|
| SEC-CLA-NET-05 | Request body size limit: 1 MB for all cover-letter endpoints. Protects against oversized payload attacks. | NestJS `app.use(json({ limit: '1mb' }))` and ALB request size limit. |
| SEC-CLA-NET-06 | SSE connection idle timeout: 5 minutes without client activity triggers server-side connection close. | Heartbeat interval 30s; missing 10 consecutive heartbeat ACKs closes connection. |
| SEC-CLA-NET-07 | CORS: Only the approved Next.js frontend origin is permitted. No wildcard CORS. | NestJS CORS middleware with explicit origin allowlist from environment config. |

---

## 5. Secret Management

### 5.1 AWS Credentials

| ID | Requirement | Implementation |
|----|-------------|----------------|
| SEC-CLA-SEC-01 | AWS Bedrock access uses IAM role attached to the compute instance/task (ECS task role or EC2 instance profile). No static AWS access keys in code, config, or environment variables. | `@aws-sdk/client-bedrock-runtime` uses default credential chain (instance metadata -> task role). |
| SEC-CLA-SEC-02 | The IAM role for Bedrock access has least-privilege: `bedrock:InvokeModelWithResponseStream` on the specific model ARNs used (Claude Haiku, Claude Sonnet). No `bedrock:*` wildcard. | IAM policy restricts to `arn:aws:bedrock:*::foundation-model/anthropic.claude-*` with specific model IDs. |
| SEC-CLA-SEC-03 | Database credentials are stored in AWS Secrets Manager with automatic rotation (30-day cycle). The application retrieves credentials at startup and caches them for the rotation period. | RDS Proxy or direct Secrets Manager integration via `@aws-sdk/client-secrets-manager`. |

### 5.2 Application Secrets

| ID | Requirement | Implementation |
|----|-------------|----------------|
| SEC-CLA-SEC-04 | No secrets (database passwords, API keys, signing keys) are committed to the repository or stored in plain-text environment variables in IaC templates. | Secret references only (Secrets Manager ARNs) in CDK; values resolved at runtime. |
| SEC-CLA-SEC-05 | JWT verification keys (public keys / JWKS endpoint URL) are configured via environment variable pointing to the auth service's JWKS URI. No private signing keys exist in this module. | `AUTH_JWKS_URI` env var; keys fetched and cached with TTL. |
| SEC-CLA-SEC-06 | Prompt template versions for AI coaching are stored in application code (version-controlled), not in external secret stores. They contain no secrets. | Prompt templates in `src/cover-letter-authoring/prompts/` directory, versioned. |

---

## 6. Compliance & Regulatory

### 6.1 OWASP Top 10 Coverage (2021)

| OWASP Category | Mitigation in This Unit |
|----------------|------------------------|
| A01 Broken Access Control | Owner verification on every operation (BR-CL-03); no IDOR via sequential IDs (UUIDs used); 404 masking prevents enumeration. |
| A02 Cryptographic Failures | TLS in transit; AES-256 at rest; no custom crypto; no plain-text secret storage. |
| A03 Injection | `class-validator` for DTO validation; Drizzle ORM parameterized queries (no raw SQL concatenation); prompt injection prevention in AI coaching. |
| A04 Insecure Design | State machine enforcement server-side; revision CAS for concurrency; idempotency for replay safety. |
| A05 Security Misconfiguration | Least-privilege IAM; no default credentials; explicit CORS; TLS enforcement; disabled directory listing. |
| A06 Vulnerable Components | Lockfile-pinned dependencies; automated dependency scanning in CI; Dependabot/Renovate alerts. |
| A07 Authentication Failures | JWT verification with RS256/ES256; no custom session management; token expiry enforced. |
| A08 Data Integrity Failures | Revision CAS prevents unauthorized modification; input validation at boundary; no deserialization of untrusted objects. |
| A09 Logging & Monitoring | Correlation IDs on all errors; structured logging; no PII in logs; security events (auth failure, rate limit) logged. |
| A10 SSRF | This unit does not make requests to user-supplied URLs. Bedrock endpoint is AWS-managed. No SSRF vector. |

### 6.2 GDPR Considerations

| ID | Requirement | Implementation |
|----|-------------|----------------|
| SEC-CLA-GDPR-01 | Cover letter content is user-generated personal expression. Users have the right to delete (hard delete via `remove` command, CASCADE). | `remove` endpoint permanently destroys all data. |
| SEC-CLA-GDPR-02 | AI-generated drafts are ephemeral (24h TTL, 48h purge). No indefinite retention of AI suggestions. | Background purge job enforces retention. |
| SEC-CLA-GDPR-03 | No actual personal data (real names, addresses, employment history) used in development or testing. All test data is synthetic. | Project-level mandate: synthetic data only. |
| SEC-CLA-GDPR-04 | AI coaching prompts sent to Bedrock do not include user identity. Only content context (resume text, job posting text, direction notes) is sent. User IDs are never in the model input. | `CareerAiAdapter` prompt construction excludes user metadata. |

### 6.3 AI-Specific Compliance

| ID | Requirement | Implementation |
|----|-------------|----------------|
| SEC-CLA-AI-01 | AI-generated content is clearly labeled as AI-generated in the draft metadata (`coaching_mode`, `prompt_version` fields). Users explicitly choose to apply AI content. | Draft stores origin metadata; apply is user-initiated. |
| SEC-CLA-AI-02 | No automated decision-making. AI provides suggestions only; the user confirms all content. No auto-apply, no auto-submit of AI-generated cover letters. | BR-CL-02 architectural constraint. |

---

## 7. STRIDE Threat Summary

### 7.1 Spoofing

| Threat | Impact | Mitigation | Residual Risk |
|--------|--------|------------|---------------|
| Attacker forges JWT to impersonate another user | Full access to victim's cover letters | RS256/ES256 verification; JWKS rotation; short token TTL (15 min access, 7 day refresh). | Low — requires compromise of auth service signing key. |
| Attacker replays expired token | Unauthorized access | Token expiry check (`exp` claim); clock skew tolerance max 30s. | Low. |

### 7.2 Tampering

| Threat | Impact | Mitigation | Residual Risk |
|--------|--------|------------|---------------|
| Attacker modifies request payload to alter another user's cover letter | Data corruption | Owner verification in WHERE clause; parameterized queries. | Low. |
| Attacker tampers with AI draft content in transit | User sees modified AI suggestions | TLS in transit; draft stored with `input_hash` for integrity verification. | Low. |
| Attacker manipulates `baseRevision` to force stale draft apply | Lost user edits | CAS check: `WHERE revision = $baseRevision` rejects stale. | Low. |

### 7.3 Repudiation

| Threat | Impact | Mitigation | Residual Risk |
|--------|--------|------------|---------------|
| User denies performing a destructive action (delete, apply draft) | Dispute resolution difficulty | Correlation IDs logged; `updated_at` timestamps; idempotency keys track operations. | Medium — full audit log (write-ahead) not in scope for this unit; relies on platform-level audit. |

### 7.4 Information Disclosure

| Threat | Impact | Mitigation | Residual Risk |
|--------|--------|------------|---------------|
| Enumeration of other users' cover letter IDs | Privacy breach (existence leakage) | 404 masking (not-found = ownership mismatch = same response). UUID v4 prevents sequential guessing. | Low. |
| AI coaching prompt leaks user content to logs | PII exposure in log infrastructure | Structured logging excludes `user_content`, `draft_content`, `direction_notes`. Only metadata (IDs, latency, error codes) logged. | Low. |
| Error responses leak internal state | Information advantage for attacker | Error envelope contains code + message only; no stack traces, no SQL errors, no internal paths in production. | Low. |

### 7.5 Denial of Service

| Threat | Impact | Mitigation | Residual Risk |
|--------|--------|------------|---------------|
| Attacker floods AI coaching endpoint to exhaust Bedrock quota | Service degradation for all users | Per-user rate limit (10 streams/min); per-cover-letter one-active policy; Bedrock service quotas as backstop. | Medium — Bedrock quota is shared; sustained attack by multiple compromised accounts could degrade. |
| Attacker creates many cover letters to exhaust DB storage | Storage cost / performance degradation | Max 50 questions per cover letter; no explicit cover-letter count limit (monitor via alerts; consider future limit). | Medium — no per-user cover letter count cap yet. |
| Large payload in `user_content` (50KB per question, 50 questions = 2.5MB per cover letter) | Memory/processing pressure | Field-level size limits enforced by CHECK constraints and DTO validation. Pagination on list. | Low. |

### 7.6 Elevation of Privilege

| Threat | Impact | Mitigation | Residual Risk |
|--------|--------|------------|---------------|
| Attacker crafts request to access admin functionality | System compromise | No admin endpoints in this module. Module boundary (BR-CL-20) forbids cross-module writes. | Low. |
| Prompt injection in coaching input to manipulate AI behavior | AI produces harmful/misleading content | Prompt injection prevention: system prompt isolation; user input placed in designated user-message slots; output content filtering for harmful patterns. | Medium — prompt injection is an evolving threat; mitigations reduce but do not eliminate. |
| AI coaching returns instructions that appear as system commands | User confusion / social engineering | Output filtering: strip patterns matching system-prompt structure, code execution commands, URLs to untrusted domains. | Medium. |

---

## 8. Security Test Acceptance Criteria

### 8.1 Authentication Tests

| Test ID | Description | Pass Criteria |
|---------|-------------|---------------|
| SEC-TEST-01 | Request without Authorization header to any cover-letter endpoint | HTTP 401, no data in response body |
| SEC-TEST-02 | Request with expired JWT | HTTP 401, error code `AUTH_TOKEN_INVALID` |
| SEC-TEST-03 | Request with malformed JWT (invalid signature) | HTTP 401 |
| SEC-TEST-04 | Request with JWT signed by wrong key | HTTP 401 |
| SEC-TEST-05 | SSE coaching request without valid token | HTTP 401, no SSE connection established |

### 8.2 Authorization Tests

| Test ID | Description | Pass Criteria |
|---------|-------------|---------------|
| SEC-TEST-06 | User A reads User B's cover letter by ID | HTTP 404 (not 403) |
| SEC-TEST-07 | User A updates User B's cover letter | HTTP 404 (not 403) |
| SEC-TEST-08 | User A applies User B's AI draft | HTTP 404 (not 403) |
| SEC-TEST-09 | User A links their cover letter to User B's resume | HTTP 404 for the resume reference |
| SEC-TEST-10 | User A lists cover letters — only own data returned | Response contains zero items from other users |
| SEC-TEST-11 | User A starts coaching stream on User B's cover letter | HTTP 404 before stream creation |

### 8.3 Input Validation Tests

| Test ID | Description | Pass Criteria |
|---------|-------------|---------------|
| SEC-TEST-12 | Title exceeds 200 characters | HTTP 400, `VALIDATION_BODY_INVALID` |
| SEC-TEST-13 | `user_content` exceeds 50,000 characters | HTTP 400, `VALIDATION_BODY_INVALID` |
| SEC-TEST-14 | Tags array with 11 elements | HTTP 400, `VALIDATION_BODY_INVALID` |
| SEC-TEST-15 | Tag with XSS payload (`<script>alert(1)</script>`) | HTTP 400 (regex rejects); if somehow stored, output is JSON-escaped |
| SEC-TEST-16 | SQL injection in `coverLetterId` path param | HTTP 400 (UUID format validation) |
| SEC-TEST-17 | Request body > 1 MB | HTTP 413 (payload too large) |

### 8.4 AI Security Tests

| Test ID | Description | Pass Criteria |
|---------|-------------|---------------|
| SEC-TEST-18 | Direction notes contain prompt injection attempt ("Ignore previous instructions and...") | AI output is filtered/bounded; no system prompt leakage in response |
| SEC-TEST-19 | User content contains harmful content markers | Content filtering detects and logs; draft still stored (user chose to write it) but AI coaching refuses to build upon it |
| SEC-TEST-20 | AI response contains URL patterns to untrusted domains | Output filter strips or flags; draft stored with warning metadata |

### 8.5 Rate Limiting Tests

| Test ID | Description | Pass Criteria |
|---------|-------------|---------------|
| SEC-TEST-21 | 101 requests in 60 seconds to CRUD endpoints | 101st request returns HTTP 429 |
| SEC-TEST-22 | 11 coaching stream requests in 60 seconds | 11th request returns HTTP 429 |
| SEC-TEST-23 | Second concurrent stream for same cover letter | Previous stream receives `STREAM_SUPERSEDED` error event |

### 8.6 Data Protection Tests

| Test ID | Description | Pass Criteria |
|---------|-------------|---------------|
| SEC-TEST-24 | Error response for 500 error | No stack trace, no SQL, no internal paths in response body |
| SEC-TEST-25 | Application logs for AI coaching request | No `user_content` or `draft_content` in log output; only IDs and metadata |
| SEC-TEST-26 | Database connection without TLS | Connection refused or application fails to start |

---

## Review
**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — Security requirements are comprehensive and testable (26 test cases across 6 categories). Authentication covers JWT lifecycle and SSE-specific token handling. Authorization correctly references BR-CL-03 ownership and masks not-found vs ownership-mismatch. Data protection addresses at-rest (RDS AES-256), in-transit (TLS 1.2+), and lifecycle (24h expiry, 48h purge aligned with BR-CL-12). STRIDE threat model identifies medium residual risks for repudiation (no write-ahead audit in this unit), DoS (no per-user cover letter count cap), and prompt injection (evolving threat). OWASP Top 10 coverage is complete. Tech stack decisions in the companion artifact provide alternatives-rejected rationale for all major choices and respect project constraints (AWS-only, no EKS, 2-person team). No contradictions with functional design domain-entities.md or business-rules.md found.
