# Security Requirements — platform-core

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for platform-core

---

## 1. Authentication Requirements

### 1.1 Token Model

| Requirement | Specification | Acceptance Criterion |
|---|---|---|
| Algorithm | RS256 asymmetric signature only | Reject HS256, RS384, RS512, ES256 tokens with `AUTH_TOKEN_INVALID` |
| Issuer validation | Exact match: `https://cognito-idp.{region}.amazonaws.com/{userPoolId}` | Token with altered issuer rejected |
| Audience validation | Token `aud` must contain at least one configured Cognito App Client ID | Token with unknown audience rejected |
| Expiry enforcement | `exp` claim must be > `now()` with zero clock skew tolerance | Expired token returns `AUTH_TOKEN_EXPIRED` (HTTP 401) |
| Token use | Only `access` and `id` token types accepted | `refresh` tokens or invalid `token_use` rejected |
| Subject presence | `sub` claim must be non-empty UUID format | Empty or malformed sub rejected |
| JWKS rotation | Cache TTL 3600s, grace period 600s, single-flight refresh, max 10 keys | Key rotation transparent to clients within TTL |

### 1.2 JWKS Endpoint Security

| Requirement | Specification |
|---|---|
| Fetch transport | HTTPS only to `cognito-idp.{region}.amazonaws.com` |
| Circuit breaker | Open after 3 consecutive JWKS fetch failures within 30s; half-open after 60s |
| Stale key serving | During circuit-breaker open state, serve cached keys for up to 600s grace |
| Key count limit | Reject JWKS responses with > 10 keys (potential poisoning) |
| KID validation | Key ID must be alphanumeric/hyphen, max 64 chars |

### 1.3 Identity Mapping

| Requirement | Specification |
|---|---|
| Mapping source | Only `D2BootstrapJwtVerifier.verify()` produces a `Principal` |
| Header trust | `X-User-Id`, `X-Forwarded-User`, and all non-Authorization identity headers are ignored |
| Status enforcement | `SUSPENDED` and `DELETED` users rejected after successful JWT verification |
| First-login upsert | Atomic `INSERT ... ON CONFLICT (cognito_sub) DO UPDATE` with `last_login_at` refresh |
| Immutability | `cognito_sub` never appears in UPDATE SET clause after initial INSERT |

### 1.4 Session Cache (Redis)

| Requirement | Specification |
|---|---|
| Cache purpose | Accelerate identity mapping lookup (`cognito_sub` to `user_id` + `status`) |
| TTL | 300 seconds (5 minutes) |
| Invalidation | On user status change (SUSPENDED/DELETED), evict cache entry immediately |
| Transport | TLS in-transit to ElastiCache; AUTH token required |
| Failure mode | Redis unavailable falls through to PostgreSQL lookup (degraded, not broken) |

---

## 2. Authorization Rules

### 2.1 RBAC Model

| Role | Source | Scope | Capabilities |
|---|---|---|---|
| `USER` | Default for all authenticated principals | Own resources | CRUD on own profile, posts, comments, squads, notifications |
| `ADMIN` | Cognito group `admin` mapped to `roles[]` | All U2-owned resources | User suspension, post moderation, squad management, system notifications |
| `OPERATOR` | Cognito group `operator` | System operations | Health checks, manual reconciliation, notification broadcast |

### 2.2 Resource Authorization Rules

| Rule ID | Rule | Enforcement Point |
|---|---|---|
| AZ-01 | Profile read/write: owner only (except PUBLIC visibility profiles) | `CareerProfileModule` service layer |
| AZ-02 | Post create: any authenticated USER | `CommunityModule` service layer |
| AZ-03 | Post edit/delete: author OR ADMIN | `CommunityModule` + `authorizeOwnedResource()` |
| AZ-04 | Comment create: any authenticated USER on PUBLISHED posts | `CommunityModule` service layer |
| AZ-05 | Comment delete: author OR ADMIN | `CommunityModule` + `authorizeOwnedResource()` |
| AZ-06 | Squad create: any authenticated USER | `SquadModule` service layer |
| AZ-07 | Squad settings/disband: OWNER only | `SquadModule` + membership role check |
| AZ-08 | Notification read: recipient only | `NotificationModule` WHERE `recipient_id = principal.subject` |
| AZ-09 | User suspension/deletion: ADMIN only | `IdentityModule` role guard |
| AZ-10 | Content catalog read: any authenticated USER | `ContentCatalogModule` (read-only) |

### 2.3 Authorization Enforcement Pattern

- All authorization checks execute server-side after JWT verification and identity mapping.
- No client-supplied role or permission claim is trusted; roles are derived from `cognito:groups`.
- Authorization failures return `ACCESS_RESOURCE_FORBIDDEN` (HTTP 403) with no resource content leakage.
- Every authorization decision (GRANTED/DENIED) is emitted as a structured audit event with `correlationId`, `principal.subject`, `action`, `resourceType`, `resourceId`, `decision`.

---

## 3. Data Protection

### 3.1 Data at Rest

| Layer | Mechanism | Key Management |
|---|---|---|
| PostgreSQL (RDS) | AES-256 encryption via AWS KMS | AWS-managed CMK (`aws/rds`); rotate annually |
| Redis (ElastiCache) | At-rest encryption enabled | AWS-managed CMK (`aws/elasticache`) |
| S3 (avatar/image assets) | SSE-S3 (AES-256) default bucket encryption | AWS-managed; per-object override with SSE-KMS if needed |
| ECS task filesystem | Ephemeral (no persistent local state) | N/A — stateless |

### 3.2 Data in Transit

| Boundary | Protocol | Certificate |
|---|---|---|
| Client to ALB | TLS 1.2+ (TLS 1.3 preferred) | ACM-managed public certificate |
| ALB to ECS task | HTTP (VPC-internal, security group restricted) | Port 3001 only from ALB SG |
| ECS to RDS | TLS 1.2+ with `sslmode=verify-full` | RDS CA certificate bundle |
| ECS to ElastiCache | TLS 1.2+ in-transit encryption | ElastiCache managed certificate |
| ECS to Cognito JWKS | HTTPS (public endpoint) | AWS-managed |
| ECS to SQS | HTTPS via AWS SDK | AWS-managed |

### 3.3 PII Handling

| Data Category | Classification | Retention | Deletion |
|---|---|---|---|
| `users.email` | PII | Until account deletion | Tombstoned to `deleted_{id}@tombstone.internal` |
| `users.display_name` | PII | Until account deletion | Set to NULL on deletion |
| `users.avatar_url` | PII-adjacent | Until account deletion | S3 object deleted; URL nulled |
| `user_profiles.bio`, `headline`, `location` | PII | Until profile/account deletion | Cascade delete from users FK |
| `user_profiles.social_links` | PII | Until profile/account deletion | Cascade delete |
| Notification `title`/`body` | May reference PII (display names) | Cascade delete with user | FK ON DELETE CASCADE |
| JWT claims in logs | Sensitive | Never logged | Redacted from trace attributes |

### 3.4 Data Minimization

- Telemetry never records: `authorization` header, JWT token body, email, display_name, password fields.
- Structured logs include `correlationId`, `traceId`, `userId` (internal UUID only), `action`, `statusCode`.
- Error responses never include: stack traces, SQL queries, internal service names, or infrastructure details.

---

## 4. Network Security

### 4.1 Network Topology

```
Internet --> CloudFront --> ALB (public subnet, HTTPS:443)
                              |
                              v
                     ECS Tasks (private subnet, port 3001)
                              |
                   +----------+-----------+
                   |          |           |
                   v          v           v
               RDS (private) Redis (private) SQS (VPC endpoint)
```

### 4.2 Security Group Rules

| Resource | Inbound | Outbound |
|---|---|---|
| ALB SG | 443/tcp from CloudFront prefix list | 3001/tcp to ECS SG |
| ECS SG | 3001/tcp from ALB SG only | 5432/tcp to RDS SG; 6379/tcp to Redis SG; 443/tcp to VPC endpoints |
| RDS SG | 5432/tcp from ECS SG only | None (deny all) |
| Redis SG | 6379/tcp from ECS SG only | None (deny all) |

### 4.3 CORS Configuration

| Setting | Value |
|---|---|
| `Access-Control-Allow-Origin` | Explicit allowlist: `https://{domain}`, `https://www.{domain}` |
| `Access-Control-Allow-Methods` | `GET, POST, PUT, PATCH, DELETE, OPTIONS` |
| `Access-Control-Allow-Headers` | `Authorization, Content-Type, X-Correlation-Id, X-Request-Id` |
| `Access-Control-Max-Age` | `86400` (24 hours) |
| Wildcard `*` | NEVER permitted |

### 4.4 Rate Limiting

| Scope | Limit | Window | Action |
|---|---|---|---|
| Per IP (unauthenticated) | 30 requests | 60 seconds | HTTP 429 + `Retry-After` header |
| Per IP (authenticated) | 100 requests | 60 seconds | HTTP 429 + `Retry-After` header |
| Per user (write operations) | 20 requests | 60 seconds | HTTP 429 + `Retry-After` header |
| Per user (auth attempts) | 5 requests | 300 seconds | HTTP 429 + exponential backoff hint |
| Global (all traffic) | 200 RPS sustained | — | ALB connection limiting |

### 4.5 HTTP Security Headers (Helmet)

| Header | Value |
|---|---|
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains; preload` |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `DENY` |
| `X-XSS-Protection` | `0` (disabled; rely on CSP) |
| `Content-Security-Policy` | `default-src 'none'; frame-ancestors 'none'` (API only) |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` |

---

## 5. Secret Management

### 5.1 Secret Inventory

| Secret | Storage | Rotation | Access |
|---|---|---|---|
| Cognito User Pool ID | SSM Parameter Store (standard) | Static (infrastructure config) | ECS task role read-only |
| Cognito App Client ID(s) | SSM Parameter Store (standard) | Static | ECS task role read-only |
| PostgreSQL credentials | AWS Secrets Manager | 90-day automatic rotation | ECS task role `secretsmanager:GetSecretValue` |
| Redis AUTH token | AWS Secrets Manager | 90-day automatic rotation | ECS task role `secretsmanager:GetSecretValue` |
| SQS queue URL | SSM Parameter Store (standard) | Static | ECS task role read-only |
| OpenTelemetry endpoint | SSM Parameter Store (standard) | Static | ECS task role read-only |

### 5.2 Secret Access Rules

- No secret value in source code, environment variable literals, container images, or CI logs.
- Secrets injected at runtime via ECS task definition `secrets` block referencing Secrets Manager ARNs.
- Configuration (non-secret) injected via `environment` block referencing SSM Parameter Store.
- ECS task execution role has `secretsmanager:GetSecretValue` scoped to specific secret ARNs only.
- Secret rotation triggers graceful credential refresh without container restart (Secrets Manager rotation Lambda + application-level credential refresh on next connection failure).

### 5.3 Forbidden Patterns

- Hardcoded connection strings with embedded credentials.
- `.env` files committed to version control.
- Secrets passed as command-line arguments (visible in `ps` output).
- Secrets logged at any log level (including DEBUG).
- Long-lived AWS access keys (static `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`).

---

## 6. Compliance & Regulatory

### 6.1 OWASP Top 10 (2021) Coverage

| OWASP Category | Platform-Core Mitigation |
|---|---|
| A01: Broken Access Control | Server-side RBAC + ownership checks; no client-trusted identity; deny-by-default |
| A02: Cryptographic Failures | TLS in transit; KMS at rest; no plaintext secrets; JWT RS256 only |
| A03: Injection | Parameterized queries (Drizzle ORM); class-validator input whitelist; no raw SQL interpolation |
| A04: Insecure Design | Threat modeling (STRIDE below); business rule enforcement at service layer |
| A05: Security Misconfiguration | Helmet headers; minimal CORS; no default credentials; IaC-enforced config |
| A06: Vulnerable Components | Automated dependency scanning (npm audit, Snyk/Trivy); lockfile integrity |
| A07: Identification & Authentication Failures | Cognito-managed; JWKS RS256; rate limiting on auth endpoints; no custom password storage |
| A08: Software & Data Integrity Failures | Immutable build artifacts; digest verification; SBOM; signed container images |
| A09: Security Logging & Monitoring Failures | Structured audit events; OpenTelemetry traces; CloudWatch alarms on auth failures |
| A10: Server-Side Request Forgery | No user-controlled URL fetching in platform-core; `link_url` stored but not server-fetched |

### 6.2 GDPR Basics for Personal Data

| Principle | Implementation |
|---|---|
| Lawful basis | Legitimate interest (career platform); consent for optional features |
| Data minimization | Only collect fields necessary for declared functionality |
| Storage limitation | PII tombstoned on deletion; 90-day retention for soft-deleted content (moderation) |
| Right to erasure | User self-deletion triggers: PII tombstone, cascade delete, S3 object removal |
| Right to access | Profile GET endpoint returns all stored personal data |
| Data portability | Profile export endpoint (future consideration; not in this unit scope) |
| Breach notification | Audit trail + CloudWatch alarms for anomalous access patterns |

### 6.3 Synthetic Data Mandate

All development, testing, migration rehearsal, and demonstration activities use deterministic synthetic data exclusively. Detection of real PII (email patterns, phone numbers, Korean resident registration numbers) in test fixtures or seed data triggers an immediate halt and privacy gate review per `NFR-SEC-007`.

---

## 7. STRIDE Threat Summary

### 7.1 Spoofing

| Threat | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Forged JWT token | Medium | Critical | RS256 signature verification against Cognito JWKS |
| Stolen JWT (replay) | Medium | High | Token expiry enforcement; no clock skew tolerance; short-lived tokens (1h) |
| Fabricated `X-User-Id` header | Low | Critical | Header completely ignored; only JWT `sub` creates Principal |
| JWKS endpoint spoofing | Low | Critical | HTTPS-only fetch; issuer URL hardcoded; certificate validation |

### 7.2 Tampering

| Threat | Likelihood | Impact | Mitigation |
|---|---|---|---|
| JWT claim modification | Medium | Critical | Signature verification rejects any modification |
| Request body manipulation | Medium | High | class-validator whitelist; type coercion; parameterized queries |
| Like/comment count manipulation | Low | Medium | Atomic transactional counter updates; reconciliation job |
| Optimistic lock bypass | Low | High | `WHERE version = $expected` CAS on all versioned entities |

### 7.3 Repudiation

| Threat | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Deny authorization action | Medium | High | Immutable audit events with correlationId, principal, action, result |
| Deny account deletion request | Low | Medium | Audit trail of deletion event with timestamp and actor |
| Admin action without accountability | Medium | High | All ADMIN actions logged with actor identity and target |

### 7.4 Information Disclosure

| Threat | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Error response leaks internals | Medium | Medium | Global exception filter strips stack traces; stable error codes only |
| Log exposure of PII | Medium | High | Sensitive field redaction in telemetry; no email/token in logs |
| Profile data exposure | Medium | High | Visibility-based query filtering; ownership validation |
| Database credential exposure | Low | Critical | Secrets Manager; no env var literals; no CLI args |

### 7.5 Denial of Service

| Threat | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Auth endpoint flooding | High | High | Rate limiting: 5 attempts / 300s per IP on auth paths |
| Feed pagination abuse | Medium | Medium | Max 50 items per page enforced at app layer; cursor-based pagination |
| Large payload upload | Medium | Medium | Request body size limit (1MB); content-length validation |
| Connection pool exhaustion | Medium | High | pg-pool max 20 connections; statement timeout 5s; queue limit |
| JWKS cache poisoning via rapid kid rotation | Low | High | Max 10 keys accepted; rate-limited refresh (1/min) |

### 7.6 Elevation of Privilege

| Threat | Likelihood | Impact | Mitigation |
|---|---|---|---|
| User self-promotes to ADMIN | Medium | Critical | Roles derived server-side from Cognito groups only; no client-settable role |
| Cross-user resource access | Medium | Critical | `authorizeOwnedResource()` checks `owner_id == principal.subject` |
| Squad member acts as owner | Medium | High | Membership role check at service layer before privileged operations |
| Cross-module table access | Low | Medium | NestJS module boundary; dependency injection scoping |

---

## 8. Security Test Acceptance Criteria

### 8.1 Authentication Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-AUTH-01 | Request without Authorization header | 401 `AUTH_TOKEN_MISSING` |
| SEC-AUTH-02 | Malformed Bearer token (not JWT) | 401 `AUTH_TOKEN_INVALID` |
| SEC-AUTH-03 | JWT with HS256 algorithm | 401 `AUTH_TOKEN_INVALID` |
| SEC-AUTH-04 | JWT with invalid signature (key mismatch) | 401 `AUTH_TOKEN_INVALID` |
| SEC-AUTH-05 | JWT with expired `exp` claim | 401 `AUTH_TOKEN_EXPIRED` |
| SEC-AUTH-06 | JWT with wrong issuer | 401 `AUTH_TOKEN_INVALID` |
| SEC-AUTH-07 | JWT with wrong audience | 401 `AUTH_TOKEN_INVALID` |
| SEC-AUTH-08 | JWT with missing `sub` claim | 401 `AUTH_TOKEN_INVALID` |
| SEC-AUTH-09 | Valid JWT for SUSPENDED user | 403 `ACCESS_RESOURCE_FORBIDDEN` |
| SEC-AUTH-10 | Valid JWT for DELETED user | 403 `ACCESS_RESOURCE_FORBIDDEN` |
| SEC-AUTH-11 | JWKS endpoint unreachable (within grace period) | Auth succeeds with cached keys |
| SEC-AUTH-12 | JWKS endpoint unreachable (grace expired) | 401 for unknown kids; cached kids still work |
| SEC-AUTH-13 | `X-User-Id` header present without JWT | 401 `AUTH_TOKEN_MISSING` |

### 8.2 Authorization Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-AZ-01 | User A reads User B private profile | 403 |
| SEC-AZ-02 | User A edits User B profile | 403 |
| SEC-AZ-03 | User A deletes User B post | 403 |
| SEC-AZ-04 | ADMIN deletes any user post | 200 (permitted) |
| SEC-AZ-05 | Non-owner attempts squad ownership transfer | 403 |
| SEC-AZ-06 | User reads another user notifications | 403 (empty result due to WHERE filter) |
| SEC-AZ-07 | Non-ADMIN attempts user suspension | 403 |
| SEC-AZ-08 | USER role attempts system notification broadcast | 403 |

### 8.3 Input Validation Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-INP-01 | SQL injection in profile `bio` field | Parameterized query; no injection; stored as literal |
| SEC-INP-02 | XSS payload in post `content` | Stored as-is; output encoding at client layer; API returns raw |
| SEC-INP-03 | Oversized request body (>1MB) | 413 Payload Too Large |
| SEC-INP-04 | Unknown fields in request body | Stripped by whitelist transformer |
| SEC-INP-05 | `content` exceeding 5000 chars | 422 `VALIDATION_BODY_INVALID` |
| SEC-INP-06 | `skills` array with 51 entries | 422 `VALIDATION_BODY_INVALID` |
| SEC-INP-07 | Invalid URL in `social_links` | 422 `VALIDATION_BODY_INVALID` |
| SEC-INP-08 | Non-HTTPS `link_url` for LINK post type | 422 `VALIDATION_BODY_INVALID` |

### 8.4 Rate Limiting Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-RL-01 | 31 requests from single IP in 60s (unauth) | 31st request returns 429 |
| SEC-RL-02 | 101 requests from single user in 60s (auth) | 101st request returns 429 with Retry-After |
| SEC-RL-03 | 6 failed auth attempts from single IP in 300s | 6th attempt returns 429 |
| SEC-RL-04 | Rate limit resets after window expires | Request succeeds after window |

### 8.5 Data Protection Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-DP-01 | Error response body inspection | No stack trace, no SQL, no internal service names |
| SEC-DP-02 | Structured log output inspection | No email, no token, no authorization header values |
| SEC-DP-03 | User deletion cascade | PII tombstoned; profile deleted; notifications deleted |
| SEC-DP-04 | DELETED user profile access | 404 (not 403, to avoid enumeration) |

### 8.6 Infrastructure Security Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-INFRA-01 | Direct RDS connection from non-ECS source | Connection refused (SG) |
| SEC-INFRA-02 | Redis connection without AUTH token | Authentication required error |
| SEC-INFRA-03 | HTTP (non-TLS) request to ALB | Redirect to HTTPS or connection refused |
| SEC-INFRA-04 | CORS request from non-allowlisted origin | No `Access-Control-Allow-Origin` header |

---

## Review
**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — Security requirements are complete, testable (41 explicit test scenarios in Section 8), internally consistent with functional-design domain-entities and business-rules, traceable to upstream NFR-SEC/NFR-PERF/NFR-REL/NFR-MNT sections, and paired with a tech-stack-decisions artifact containing thorough alternatives-rejected rationale for all major choices. STRIDE threat model covers all six categories with likelihood/impact ratings. No contradictions with the functional design found. Unit kind (service) matches artifacts produced.
