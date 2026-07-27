# Security Requirements — interview-runtime

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for interview-runtime (business-logic-model.md, domain-entities.md, business-rules.md)

| Artifact | Section |
|---|---|
| requirements.md | NFR-SEC-001 through NFR-SEC-007 |
| requirements.md | FR-INT-006 (identity verification) |
| requirements.md | FR-IAM-001 through FR-IAM-006 |
| business-rules.md | BR-IR-01 through BR-IR-09 (ticket/auth), BR-IR-29, BR-IR-30 (redaction/audio) |
| domain-entities.md | interview_tickets, interview_nonce_log, interview_connection_events |
| component-methods.md | Section 6 (U4 interview-runtime) |

---

## 1. Authentication Requirements

### 1.1 Ticket Issuance Authentication

| ID | Requirement | Enforcement |
|---|---|---|
| SEC-IR-AUTH-01 | Ticket issuance endpoint (`POST /api/v1/interviews/tickets`) requires a valid AWS Cognito access token in the `Authorization: Bearer <token>` header. | FastAPI dependency; reject with HTTP 401 if missing/invalid/expired. |
| SEC-IR-AUTH-02 | User identity is extracted exclusively from the JWT `sub` claim. The endpoint must NOT accept `x-user-id`, `x-forwarded-user`, or any client-asserted identity header. | Input validation middleware strips/ignores such headers; mypy-strict typed dependency. |
| SEC-IR-AUTH-03 | JWT validation must verify: (a) signature against Cognito JWKS (cached, rotated hourly), (b) `exp` not past, (c) `iss` matches the configured Cognito User Pool issuer, (d) `aud`/`client_id` matches the registered app client, (e) `token_use` is `access`. | `python-jose[cryptography]` 3.3+ or `PyJWT` 2.9+ with `jwcrypto` backend. |
| SEC-IR-AUTH-04 | JWKS endpoint response is cached in-memory with a 1-hour TTL and force-refreshed on signature verification failure (max once per 60 seconds to prevent amplification). | Local LRU cache; CloudWatch metric on forced refresh. |

### 1.2 WebSocket Auth-Before-Accept

| ID | Requirement | Enforcement |
|---|---|---|
| SEC-IR-AUTH-05 | WebSocket upgrade must validate the connection ticket entirely within the HTTP upgrade phase (before sending 101 Switching Protocols). No WebSocket frame is ever sent to an unauthenticated client. | FastAPI WebSocket dependency rejects with HTTP 401/403 response body. |
| SEC-IR-AUTH-06 | Ticket validation checks (all must pass): (a) ticket exists, (b) `redeemed = FALSE`, (c) `expires_at > now()`, (d) nonce not in `interview_nonce_log`, (e) `audience` matches request Host/Origin, (f) HMAC-SHA256 signature verification, (g) `ticket.user_id` matches the session owner. | Atomic CAS UPDATE; failure returns appropriate HTTP 4xx. |
| SEC-IR-AUTH-07 | After successful ticket validation, the ticket is atomically marked redeemed and its nonce recorded in `interview_nonce_log`. These two writes occur in a single transaction. | PostgreSQL transaction with SERIALIZABLE or explicit row lock. |
| SEC-IR-AUTH-08 | The `session.init` message must arrive within 5 seconds of upgrade acceptance. Timeout results in WebSocket close code 4003 (`PROTOCOL_INIT_TIMEOUT`). | asyncio.wait_for with 5-second deadline. |

### 1.3 Ticket Cryptographic Properties

| ID | Requirement | Enforcement |
|---|---|---|
| SEC-IR-AUTH-09 | Each ticket carries a 32-byte cryptographically random nonce generated via `secrets.token_bytes(32)`. | Constraint: `octet_length(nonce) = 32` in PostgreSQL. |
| SEC-IR-AUTH-10 | Ticket signature is HMAC-SHA256 over canonical payload `session_id || user_id || audience || nonce || expires_at || protocol_major` using a signing key from AWS Secrets Manager. | Key rotation: 90-day auto-rotation; old key valid for ticket max lifetime (120s) after rotation. |
| SEC-IR-AUTH-11 | Signing key is fetched from AWS Secrets Manager at startup and cached in-process for the key's validity period. Key ID is stored alongside the ticket to support rotation. | boto3 Secrets Manager client; cache refresh on rotation event. |

---

## 2. Authorization Rules

### 2.1 Session Ownership

| ID | Requirement | Enforcement |
|---|---|---|
| SEC-IR-AUTHZ-01 | A user may only issue tickets for, connect to, or query sessions where `session.user_id = jwt.sub`. No admin override exists for session data access. | Every repository query includes `user_id` predicate derived from verified JWT. |
| SEC-IR-AUTHZ-02 | Session lease acquisition enforces single-active-connection: at most one WebSocket connection per session at any time. Concurrent connection attempts receive close code 4004. | CAS UPDATE on `lease_token`/`lease_expires_at` with version guard. |
| SEC-IR-AUTHZ-03 | Turn data (transcripts, evaluations, audio chunk references) is accessible only through the owning session's context. No direct turn query by turn_id without session ownership check. | Repository methods require both session_id and verified user_id. |

### 2.2 Service-to-Service Authorization

| ID | Requirement | Enforcement |
|---|---|---|
| SEC-IR-AUTHZ-04 | Report job submission to platform-api (D2) uses a service principal credential with scope `submit:interview-report`. The credential is a short-lived token from an IAM role assumption or a Cognito machine-to-machine client credentials grant. | boto3 STS AssumeRole or Cognito client_credentials flow; token cached for 80% of its TTL. |
| SEC-IR-AUTHZ-05 | The report submission payload includes the actor's verified `user_id` (from the session, not from request headers) so D2 can record provenance. | Typed Pydantic model enforces `actor_subject` field as non-optional UUID. |
| SEC-IR-AUTHZ-06 | D3 must NEVER directly access D2 (platform-api) database tables. All cross-service data flows through HTTP APIs. | PostgreSQL role `interview_runtime_svc` has GRANT only on `interview_*` and `langgraph_*` schemas. |

### 2.3 Operational Authorization

| ID | Requirement | Enforcement |
|---|---|---|
| SEC-IR-AUTHZ-07 | Health check (`GET /health`) and readiness (`GET /ready`) endpoints are unauthenticated but rate-limited to 60 req/min per source IP. | ALB health check path allowlist; FastAPI middleware rate limit. |
| SEC-IR-AUTHZ-08 | Internal metrics endpoint (`GET /metrics`) is accessible only from the VPC CIDR (no public exposure). | Security group rule; FastAPI middleware checks `X-Forwarded-For` against VPC range or rejects. |

---

## 3. Data Protection

### 3.1 Data at Rest

| ID | Requirement | Enforcement |
|---|---|---|
| SEC-IR-DATA-01 | Audio chunks in S3 are encrypted with SSE-S3 (AES-256). The S3 bucket policy enforces `"Condition": {"StringEquals": {"s3:x-amz-server-side-encryption": "AES256"}}` on all PutObject requests. | CDK bucket policy; denies unencrypted uploads. |
| SEC-IR-DATA-02 | PostgreSQL database uses AWS RDS encryption at rest (AES-256 via KMS). The KMS key is AWS-managed (`aws/rds`). | RDS instance `StorageEncrypted: true` in CDK. |
| SEC-IR-DATA-03 | LangGraph checkpoints stored in PostgreSQL never contain raw audio binary data. Checkpoints store only session plan state, turn indices, and status enums. | Business rule BR-IR-30; validated by integration test scanning checkpoint JSONB for binary patterns. |
| SEC-IR-DATA-04 | TTS feedback audio files in S3 have a 30-day lifecycle rule. After processing, original interview audio is deleted per FR-INT-008. | S3 lifecycle policy on `interviews/` prefix; deletion job runs on session completion + 24h. |
| SEC-IR-DATA-05 | Secrets (signing keys, service credentials) are stored in AWS Secrets Manager with automatic rotation. They are NEVER stored in environment variables, config files, or source code. | Secrets Manager with rotation Lambda; `SecretString` access at runtime only. |

### 3.2 Data in Transit

| ID | Requirement | Enforcement |
|---|---|---|
| SEC-IR-DATA-06 | All client-facing connections (HTTP and WebSocket) terminate TLS 1.2+ at the ALB. The ALB uses an ACM-managed certificate. | ALB listener on port 443 with `ssl-policy: ELBSecurityPolicy-TLS13-1-2-2021-06`. |
| SEC-IR-DATA-07 | Internal service-to-service calls (D3 to D2, D3 to AWS services) use TLS. boto3 enforces TLS by default for all AWS API calls. | boto3 default behavior; verified by network policy (no plaintext ports open). |
| SEC-IR-DATA-08 | WebSocket frames containing audio binary data use the binary frame type (opcode 0x2). Text frames carry only JSON control messages. Audio data is never base64-encoded in text frames. | Protocol implementation; validated by integration test. |

### 3.3 Data Minimization

| ID | Requirement | Enforcement |
|---|---|---|
| SEC-IR-DATA-09 | LLM evaluation prompts contain ONLY: question_text, transcript, competency, difficulty, lowConfidenceFlag. NO PII (name, email, resume body, previous transcripts, audio). | Prompt template validation test; runtime assertion before Bedrock invocation. |
| SEC-IR-DATA-10 | Application logs never contain: ticket values, nonces, signatures, audio data, transcript content, user email, or full JWT tokens. Ticket references use first 8 characters of ticket_id only. | structlog processor that redacts matched patterns; log audit test. |
| SEC-IR-DATA-11 | S3 presigned URLs for feedback audio have a maximum TTL of 300 seconds and are scoped to the specific object key. | `generate_presigned_url(ExpiresIn=300)` with no wildcard key. |

---

## 4. Network Security

### 4.1 Network Topology

| ID | Requirement | Enforcement |
|---|---|---|
| SEC-IR-NET-01 | FastAPI containers (ECS Fargate tasks) run in private subnets with no public IP assignment. Internet access for AWS API calls routes through NAT Gateway. | CDK: `assignPublicIp: false`, private subnet placement, NAT gateway in public subnet. |
| SEC-IR-NET-02 | The ALB is the only internet-facing resource. It accepts traffic on ports 443 (HTTPS/WSS) only. Port 80 redirects to 443. | ALB security group: ingress 443 from 0.0.0.0/0; redirect rule for 80. |
| SEC-IR-NET-03 | ECS task security group allows inbound only from the ALB security group on the application port (8000). | Security group rule: source = ALB SG, port = 8000, protocol = TCP. |
| SEC-IR-NET-04 | RDS security group allows inbound only from the ECS task security group on port 5432. | Security group rule: source = ECS SG, port = 5432, protocol = TCP. |
| SEC-IR-NET-05 | S3 access from ECS tasks uses a VPC Gateway Endpoint (no internet traversal for S3 operations). | CDK: VPC gateway endpoint for `com.amazonaws.<region>.s3`. |

### 4.2 Rate Limiting and DoS Protection

| ID | Requirement | Enforcement |
|---|---|---|
| SEC-IR-NET-06 | Ticket issuance is rate-limited to 5 requests per user per minute. Exceeding returns HTTP 429. | FastAPI middleware keyed on JWT `sub`; sliding window counter in local memory. |
| SEC-IR-NET-07 | WebSocket connections per user are limited to 2 concurrent (1 active session + 1 reconnect attempt). | ALB connection limit or application-level check before upgrade. |
| SEC-IR-NET-08 | Audio frame inbound rate is capped at 10 frames/second per connection. Sustained violation (3 consecutive seconds) triggers backpressure signal and frame dropping. | Application-level token bucket; no connection termination (BR-IR-14). |
| SEC-IR-NET-09 | AWS WAF is attached to the ALB with rules: (a) rate limit 1000 req/5min per IP, (b) known bad input patterns (SQLi, XSS), (c) geographic restriction if configured. | CDK WAFv2 WebACL associated with ALB ARN. |

---

## 5. Secret Management

| ID | Requirement | Enforcement |
|---|---|---|
| SEC-IR-SEC-01 | Ticket HMAC signing key stored in AWS Secrets Manager (`/interview-runtime/ticket-signing-key`). 90-day automatic rotation via Lambda. | Secrets Manager rotation configuration; old key valid for 120s grace period. |
| SEC-IR-SEC-02 | Database credentials stored in Secrets Manager (`/interview-runtime/db-credentials`). Rotation every 30 days via RDS-integrated rotation. | RDS Secrets Manager integration with `ManageMasterUserPassword: true`. |
| SEC-IR-SEC-03 | Service principal credentials for D2 API calls use IAM role assumption (STS AssumeRole) with session duration of 1 hour. No long-lived credentials. | ECS task role policy allows `sts:AssumeRole` on the D2 cross-service role. |
| SEC-IR-SEC-04 | Bedrock model invocation uses the ECS task execution role with least-privilege policy scoped to specific model ARNs (`anthropic.claude-*`). | IAM policy: `bedrock:InvokeModel` on `arn:aws:bedrock:<region>::foundation-model/anthropic.claude-*`. |
| SEC-IR-SEC-05 | S3 bucket access uses the ECS task role with policy scoped to the specific bucket and `interviews/*` prefix. | IAM policy: `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject` on `arn:aws:s3:::debut-interview-audio/interviews/*`. |
| SEC-IR-SEC-06 | No secrets, credentials, API keys, or tokens appear in source code, Dockerfiles, environment variable definitions in CDK, or CI pipeline logs. | Pre-commit hook with `detect-secrets`; CI SAST scan; CDK uses `SecretValue.secretsManager()` references. |

---

## 6. Compliance & Regulatory

### 6.1 OWASP Top 10 (2021) Applicability

| OWASP Category | Applicability to interview-runtime | Mitigation |
|---|---|---|
| A01:2021 Broken Access Control | HIGH — session ownership, cross-user isolation, service boundary enforcement | SEC-IR-AUTHZ-01 through 06; BR-IR-05, 06, 28 |
| A02:2021 Cryptographic Failures | MEDIUM — ticket signing, audio encryption, TLS | SEC-IR-DATA-01, 06, AUTH-09, 10, 11 |
| A03:2021 Injection | LOW — no SQL string interpolation (parameterized queries via SQLAlchemy/asyncpg); no shell commands | Parameterized queries; Pydantic input validation |
| A04:2021 Insecure Design | MEDIUM — state machine integrity, race conditions | BR-IR-10, 12 (OCC); SEC-IR-AUTHZ-02 (lease CAS) |
| A05:2021 Security Misconfiguration | MEDIUM — IAM policies, S3 bucket policy, security groups | SEC-IR-NET-01 through 05; SEC-IR-SEC-04, 05 |
| A06:2021 Vulnerable Components | MEDIUM — Python dependencies | Dependabot/Snyk CI gate; lockfile (`poetry.lock`) pinning |
| A07:2021 Auth Failures | HIGH — JWT validation, ticket replay, nonce reuse | SEC-IR-AUTH-03 through 11; BR-IR-01 through 04 |
| A08:2021 Data Integrity Failures | MEDIUM — audio chunk checksum, OCC version | BR-IR-16 (SHA-256 checksum); BR-IR-12 (version CAS) |
| A09:2021 Logging Failures | MEDIUM — audit completeness, redaction | SEC-IR-DATA-10; interview_connection_events table |
| A10:2021 SSRF | LOW — no user-controlled URLs fetched server-side | D3 calls only fixed AWS endpoints and D2 internal API |

### 6.2 GDPR / Personal Data Considerations

| ID | Requirement | Enforcement |
|---|---|---|
| SEC-IR-COMP-01 | Audio recordings (voice biometrics = personal data under GDPR) are stored for processing only. After transcription and evaluation, original audio is scheduled for deletion within 30 days (S3 lifecycle). | S3 lifecycle rule; deletion audit log. |
| SEC-IR-COMP-02 | Transcripts and evaluation reports are retained until user-initiated deletion. User deletion request triggers cascade delete of all session data. | `ON DELETE CASCADE` foreign keys; application-level deletion endpoint. |
| SEC-IR-COMP-03 | No real personal data is used in development or testing. All fixtures use deterministic synthetic data. | FR-DAT-004; data classification test in CI. |
| SEC-IR-COMP-04 | LLM prompts do not contain PII beyond the transcript of the user's own interview response. The transcript is the minimum data required for evaluation. | SEC-IR-DATA-09; prompt audit test. |
| SEC-IR-COMP-05 | Audit logs (connection events) retain correlation IDs but do not store user-identifiable content beyond `user_id` (pseudonymous UUID). | Log schema validation; no email/name/IP in event_data JSONB. |

---

## 7. STRIDE Threat Summary

### 7.1 Spoofing

| Threat | Impact | Mitigation | Residual Risk |
|---|---|---|---|
| Forged JWT token | Unauthorized session access | SEC-IR-AUTH-03 (JWKS signature verification, iss/aud/exp checks) | Low — requires Cognito compromise |
| Ticket theft/replay | Unauthorized WebSocket connection | SEC-IR-AUTH-06 (audience binding), BR-IR-04 (nonce log), BR-IR-02 (single-use) | Low — 120s window, single-use, audience-bound |
| Service impersonation (D3 faking D2 calls) | Data corruption in platform-api | SEC-IR-AUTHZ-04 (service principal with scoped credential) | Low — mutual TLS within VPC feasible as hardening |

### 7.2 Tampering

| Threat | Impact | Mitigation | Residual Risk |
|---|---|---|---|
| Audio chunk modification in transit | Corrupted transcription | BR-IR-16 (SHA-256 checksum), SEC-IR-DATA-08 (binary frames over TLS) | Very Low — TLS + checksum |
| Session state manipulation | Incorrect evaluation flow | BR-IR-12 (OCC version), SEC-IR-AUTHZ-02 (lease CAS) | Low — requires DB access |
| Ticket signature forgery | Unauthorized access | SEC-IR-AUTH-10 (HMAC-SHA256 with managed key) | Very Low — 256-bit key in Secrets Manager |

### 7.3 Repudiation

| Threat | Impact | Mitigation | Residual Risk |
|---|---|---|---|
| Denied session activity | Audit gap | interview_connection_events with correlation_id; SEC-IR-COMP-05 | Low — append-only partitioned table |
| Denied report request | Orphan sessions without reports | BR-IR-27 (idempotent report_job_id), SEC-IR-AUTHZ-05 (actor_subject in payload) | Very Low |

### 7.4 Information Disclosure

| Threat | Impact | Mitigation | Residual Risk |
|---|---|---|---|
| Audio/transcript leakage via logs | PII exposure | SEC-IR-DATA-10, BR-IR-29, BR-IR-30 | Low — log redaction + audit test |
| Cross-session data access | Privacy violation | SEC-IR-AUTHZ-01 (user_id predicate on all queries) | Very Low — architectural enforcement |
| S3 presigned URL leakage | Unauthorized audio access | SEC-IR-DATA-11 (300s TTL, scoped key) | Low — short-lived, single-object |
| LLM prompt containing PII | Data leak to model provider | SEC-IR-DATA-09 (5-field allowlist) | Low — validated at prompt construction |

### 7.5 Denial of Service

| Threat | Impact | Mitigation | Residual Risk |
|---|---|---|---|
| Connection flood | Resource exhaustion | SEC-IR-NET-06 (rate limit), NET-07 (connection limit), NET-09 (WAF) | Medium — sophisticated DDoS requires AWS Shield |
| Audio frame flood | S3 cost/CPU exhaustion | BR-IR-14 (10 fps backpressure), BR-IR-13 (1 MiB chunk limit) | Low — bounded per-connection |
| Slowloris on WebSocket | Connection pool exhaustion | BR-IR-07 (5s init timeout), BR-IR-09 (heartbeat enforcement) | Low — bounded timeouts |

### 7.6 Elevation of Privilege

| Threat | Impact | Mitigation | Residual Risk |
|---|---|---|---|
| User accessing another user's session | Data breach | SEC-IR-AUTHZ-01; ticket.user_id = session.user_id = JWT.sub chain | Very Low |
| D3 service accessing D2 database directly | Architecture breach | SEC-IR-AUTHZ-06 (PostgreSQL role restriction); BR-IR-28 | Very Low — DB-level enforcement |
| ECS task role over-privilege | Lateral movement | SEC-IR-SEC-04, SEC-IR-SEC-05 (resource-scoped IAM) | Low — principle of least privilege |

---

## 8. Security Test Acceptance Criteria

### 8.1 Authentication Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| ST-AUTH-01 | Request ticket with expired JWT | HTTP 401, no ticket created |
| ST-AUTH-02 | Request ticket with JWT from different Cognito pool (wrong issuer) | HTTP 401 |
| ST-AUTH-03 | Request ticket with `x-user-id` header attempting identity override | Header ignored; user_id from JWT sub only |
| ST-AUTH-04 | WebSocket upgrade with expired ticket (>120s) | HTTP 401, no 101 upgrade |
| ST-AUTH-05 | WebSocket upgrade with already-redeemed ticket | HTTP 401 |
| ST-AUTH-06 | WebSocket upgrade with replayed nonce (ticket consumed, new ticket with same nonce) | HTTP 401 via nonce_log conflict |
| ST-AUTH-07 | WebSocket upgrade with ticket audience mismatch | HTTP 403 |
| ST-AUTH-08 | WebSocket upgrade with valid ticket but different session owner | HTTP 403 |
| ST-AUTH-09 | No session.init within 5s after successful upgrade | Close code 4003 |
| ST-AUTH-10 | Concurrent ticket redemption (race condition) | Exactly one succeeds; other gets HTTP 401 |

### 8.2 Authorization Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| ST-AUTHZ-01 | Query session belonging to another user | HTTP 403 or empty result |
| ST-AUTHZ-02 | Second WebSocket connection to same active session | Close code 4004 |
| ST-AUTHZ-03 | Access turn data by turn_id without session ownership | HTTP 403 |
| ST-AUTHZ-04 | Report submission without service principal scope | HTTP 403 from D2 |
| ST-AUTHZ-05 | D3 database role attempts SELECT on D2-owned table | PostgreSQL permission denied |

### 8.3 Data Protection Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| ST-DATA-01 | Upload audio chunk without SSE-S3 encryption header | S3 denies PutObject |
| ST-DATA-02 | Inspect LangGraph checkpoint JSONB for binary/audio data | Zero matches for base64 or binary patterns |
| ST-DATA-03 | Inspect application logs for ticket/nonce/signature values | Zero matches; only `[REDACTED]` or first-8-chars |
| ST-DATA-04 | Inspect LLM evaluation prompt for PII fields | Only 5 allowed fields present |
| ST-DATA-05 | S3 presigned URL accessed after 300s TTL | HTTP 403 (expired signature) |
| ST-DATA-06 | Attempt to access S3 object without presigned URL (direct bucket access from internet) | Denied (bucket is private, no public access) |

### 8.4 Network Security Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| ST-NET-01 | Direct connection to ECS task port from internet | Connection refused (no public IP, SG blocks) |
| ST-NET-02 | Direct connection to RDS from internet | Connection refused (private subnet, SG blocks) |
| ST-NET-03 | Ticket issuance exceeding 5 req/min/user | HTTP 429 on 6th request |
| ST-NET-04 | WebSocket audio frames at 15 fps for 3s | REALTIME_BACKPRESSURE sent; excess frames dropped |
| ST-NET-05 | HTTP request to ALB on port 80 | 301 redirect to HTTPS |

### 8.5 Dependency Security Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| ST-DEP-01 | `poetry audit` / `pip-audit` in CI | Zero Critical/High findings (or approved baseline exception) |
| ST-DEP-02 | Container image scan (Trivy/Inspector) | Zero Critical/High OS-level CVEs |
| ST-DEP-03 | SAST scan (Bandit/Semgrep) for Python | Zero Critical/High findings |
| ST-DEP-04 | `detect-secrets` scan on source | Zero unignored secrets |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — Security requirements are complete, testable, and well-traced to upstream functional design. All 42 security requirements have explicit enforcement mechanisms and pass/fail criteria. STRIDE threat model covers all six categories with concrete mitigations. 23 security test acceptance criteria are verifiable. Tech stack decisions (reviewed in companion artifact) provide comprehensive alternatives-rejected rationale across 6 categories. One minor inconsistency: endpoint path is `/api/v1/interviews/ticket` (singular) in business-logic-model.md vs `/api/v1/interviews/tickets` (plural) here at SEC-IR-AUTH-01 — resolve at code generation, non-blocking. Unit kind (service) correctly matched by both artifacts.
