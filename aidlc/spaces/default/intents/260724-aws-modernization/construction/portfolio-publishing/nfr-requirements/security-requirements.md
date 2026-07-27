# Security Requirements -- portfolio-publishing

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for portfolio-publishing

| Artifact | Path |
|---|---|
| Requirements | `inception/requirements-analysis/requirements.md` (NFR-SEC-001 through NFR-SEC-007, NFR-REL-*, NFR-PERF-*) |
| Domain Entities | `construction/portfolio-publishing/functional-design/domain-entities.md` |
| Business Logic | `construction/portfolio-publishing/functional-design/business-logic-model.md` |
| Business Rules | `construction/portfolio-publishing/functional-design/business-rules.md` |
| Unit of Work | `inception/units-generation/units/UoW-06-portfolio-publishing.md` |

---

## 1. Authentication Requirements

### 1.1 Public Read Path (No Authentication)

| ID | Requirement | Enforcement |
|---|---|---|
| SEC-PP-AUTH-01 | The `GET /p/{handle}/{slug}` public portfolio endpoint requires NO authentication. It serves only the pre-built `PublishedPortfolioView.snapshotData` which contains exclusively allowlisted fields. | NestJS route decorator: no `@UseGuards()` on public query controller |
| SEC-PP-AUTH-02 | The public path must NEVER expose draft content, generation state, asset S3 keys, owner-only fields, or private portfolio data. The snapshot is built at publish time via the field allowlist policy (`publicFieldPolicyVersion`). | Publish command logic (BR-PP-06); snapshot serialization excludes all non-allowlisted fields |
| SEC-PP-AUTH-03 | UNLISTED portfolios are served without authentication (the URL is the secret). PRIVATE portfolios are never served at the public path. | `PublishedPortfolioView` row only exists when `visibility IN ('PUBLIC','UNLISTED')` (INV-15) |

### 1.2 Authenticated Write Path

| ID | Requirement | Enforcement |
|---|---|---|
| SEC-PP-AUTH-04 | All mutation endpoints (create, update, publish, unpublish, delete, upload, generation dispatch/cancel/accept, draft apply/patch) require a cryptographically verified JWT bearer token issued by the identity service. | NestJS `AuthGuard` on all write controllers; token validation via `@nestjs/passport` + `passport-jwt` with RS256 verification against JWKS endpoint |
| SEC-PP-AUTH-05 | Token claims must include `sub` (user UUID), `iat`, `exp`. Token expiry is enforced; expired tokens return 401. | Passport strategy `validate()` rejects expired/malformed tokens |
| SEC-PP-AUTH-06 | The `userId` for all operations is extracted from the verified token `sub` claim, NEVER from request body, path params, or client-supplied headers. | `@CurrentUser()` decorator extracts from `request.user` set by passport |
| SEC-PP-AUTH-07 | Asset upload pre-signed URLs are scoped to the authenticated user's S3 key prefix (`portfolio-assets/{userId}/{portfolioId}/{assetId}/`). A stolen URL cannot write to another user's namespace. | S3 pre-signed PUT conditions include exact key match |

### 1.3 Service-to-Service Authentication

| ID | Requirement | Enforcement |
|---|---|---|
| SEC-PP-AUTH-08 | The SQS consumer (generation job worker) authenticates to the database using the same NestJS application credentials but verifies the `jobId` against a previously-dispatched record before applying results. | Job-control integration validates `portfolio.generationJobId == completedJobId` |
| SEC-PP-AUTH-09 | CloudFront invalidation and S3 operations use IAM role credentials (assumed via IRSA or ECS task role), never static access keys. | `@aws-sdk/credential-providers` with `fromEnv()` or `fromContainerMetadata()` |

---

## 2. Authorization Rules

### 2.1 Ownership Model

| ID | Rule | Error Response |
|---|---|---|
| SEC-PP-AUTHZ-01 | A portfolio mutation is permitted only if `portfolio.userId == authenticatedUser.sub`. | 403 Forbidden (`OWNERSHIP_VIOLATION`) |
| SEC-PP-AUTHZ-02 | An asset may be referenced in a portfolio only if `asset.userId == portfolio.userId AND asset.portfolioId == portfolio.portfolioId`. | 422 (`ASSET_OWNERSHIP_MISMATCH`) |
| SEC-PP-AUTHZ-03 | An AI draft may be applied only if `draft.resourceRef.portfolioId == requestedPortfolioId AND draft was generated for this userId`. | 403 Forbidden |
| SEC-PP-AUTHZ-04 | The user cannot create more than 20 portfolios (soft limit INV-19). | 422 (`PORTFOLIO_LIMIT_EXCEEDED`) |

### 2.2 Operation Permissions Matrix

| Operation | Anonymous | Authenticated Owner | Authenticated Non-Owner | Admin |
|---|---|---|---|---|
| Read published portfolio (public/unlisted) | YES | YES | YES | YES |
| Read draft portfolio | NO | YES | NO | YES (audit) |
| Create portfolio | NO | YES | NO | N/A |
| Update portfolio sections | NO | YES | NO | NO |
| Publish/Unpublish | NO | YES | NO | NO |
| Delete portfolio | NO | YES | NO | YES (audit) |
| Upload asset | NO | YES | NO | NO |
| Dispatch AI generation | NO | YES | NO | NO |
| Cancel generation | NO | YES | NO | NO |
| Apply draft/patch | NO | YES | NO | NO |

### 2.3 Cross-Tenant Isolation

| ID | Rule |
|---|---|
| SEC-PP-AUTHZ-05 | Database queries for portfolio data MUST always include `WHERE user_id = :authenticatedUserId` except for the public read path which uses `published_portfolio_views.query_key`. |
| SEC-PP-AUTHZ-06 | S3 key prefix structure (`portfolio-assets/{userId}/...`) provides namespace isolation. Bucket policy denies writes outside the caller's prefix. |
| SEC-PP-AUTHZ-07 | No portfolio list endpoint ever returns portfolios belonging to other users. |

---

## 3. Data Protection

### 3.1 Data at Rest

| ID | Requirement | Implementation |
|---|---|---|
| SEC-PP-DATA-01 | PostgreSQL data is encrypted at rest using AWS RDS default encryption (AES-256 via AWS KMS managed key `aws/rds`). | RDS instance `StorageEncrypted: true` in CDK |
| SEC-PP-DATA-02 | S3 bucket for portfolio assets uses server-side encryption with AWS managed key (`SSE-S3` / AES-256). | Bucket `encryption: s3.BucketEncryption.S3_MANAGED` |
| SEC-PP-DATA-03 | SQS queue for generation jobs uses SSE-SQS encryption. | Queue `encryption: sqs.QueueEncryption.SQS_MANAGED` |
| SEC-PP-DATA-04 | No portfolio data (including AI-generated drafts) is cached in unencrypted stores. Redis/ElastiCache, if used for session or cache, must use encryption at rest. | Architecture constraint |

### 3.2 Data in Transit

| ID | Requirement | Implementation |
|---|---|---|
| SEC-PP-DATA-05 | All client-to-server communication uses TLS 1.2+ (HTTPS). | ALB/CloudFront TLS policy `TLSv1.2_2021` minimum |
| SEC-PP-DATA-06 | CloudFront distribution enforces HTTPS-only viewer protocol. HTTP requests are redirected to HTTPS. | `ViewerProtocolPolicy.REDIRECT_TO_HTTPS` |
| SEC-PP-DATA-07 | S3 pre-signed upload URLs use HTTPS. The bucket policy denies non-SSL requests (`aws:SecureTransport: false`). | Bucket policy condition |
| SEC-PP-DATA-08 | Database connections from application use SSL/TLS with certificate verification. | `sslmode=verify-full` in connection string |
| SEC-PP-DATA-09 | SQS communication uses HTTPS endpoints (default SDK behavior). | AWS SDK default |

### 3.3 Data Classification

| Classification | Examples in This Unit | Handling |
|---|---|---|
| Public | Published portfolio snapshot (after allowlist filtering) | CDN-cached, no auth required |
| Internal | Draft portfolio content, generation state, asset metadata | Authenticated access only, encrypted at rest |
| Confidential | User email (when `showContactForm=true`), asset upload URLs | Short-lived pre-signed URLs (300s), email only in snapshot if consented |
| Forbidden | Real personal data, actual resumes, interview audio | NEVER present in this unit per NFR-SEC-007 |

### 3.4 Data Minimization

| ID | Requirement |
|---|---|
| SEC-PP-DATA-10 | The public snapshot includes email ONLY when `contact.showContactForm == true` (BR-PP-16). |
| SEC-PP-DATA-11 | S3 keys and direct S3 URLs are NEVER exposed in the public snapshot or API responses (BR-PP-10). Only CDN URLs are returned. |
| SEC-PP-DATA-12 | Generation job payloads sent to SQS contain only the portfolio content needed for generation, not user credentials or tokens. |
| SEC-PP-DATA-13 | Expired AI drafts are hard-deleted by the reaper job (TTL: 1 hour, INV-20). |

---

## 4. Network Security

### 4.1 Perimeter

| ID | Requirement | Implementation |
|---|---|---|
| SEC-PP-NET-01 | The portfolio-publishing NestJS module runs within the private VPC subnet. No direct public internet access to the application. | ALB or API Gateway in public subnet routes to private ECS/Fargate tasks |
| SEC-PP-NET-02 | CloudFront is the only public entry point for portfolio reads. Origin access is restricted via CloudFront Origin Access Control (OAC) for S3 and ALB origin with custom header validation. | OAC for S3; `X-Origin-Verify` custom header for ALB origin |
| SEC-PP-NET-03 | S3 bucket policy denies all access except from CloudFront OAC and the application IAM role (for pre-signed URL generation and HEAD checks). | Explicit deny with condition keys |
| SEC-PP-NET-04 | SQS queue is VPC-internal via VPC endpoint. No public access. | VPC endpoint for SQS; queue policy denies non-VPC access |

### 4.2 Security Groups

| Resource | Inbound | Outbound |
|---|---|---|
| Application (ECS task) | ALB only (port 3000) | RDS (5432), SQS VPC endpoint (443), S3 VPC endpoint (443), CloudFront API (443), Bedrock endpoint (443) |
| RDS | Application SG only (5432) | None (stateful response) |
| ALB | CloudFront IP ranges (443) | Application SG (3000) |

### 4.3 CSRF Protection

| ID | Requirement | Implementation |
|---|---|---|
| SEC-PP-NET-05 | All state-changing endpoints (POST, PUT, PATCH, DELETE) require CSRF token validation for browser-originated requests. | `csurf` middleware or NestJS `@nestjs/csrf` with double-submit cookie pattern |
| SEC-PP-NET-06 | API-to-API calls (e.g., from Next.js BFF server-side) use bearer token authentication and are exempt from CSRF (no cookie-based session). | CSRF middleware skips requests with `Authorization: Bearer` header |
| SEC-PP-NET-07 | S3 pre-signed PUT uploads bypass CSRF (direct browser-to-S3 with pre-signed URL). The upload initiation endpoint IS protected by CSRF. | CSRF on `POST /portfolios/:id/assets/initiate` |

### 4.4 Rate Limiting

| ID | Endpoint | Limit | Rationale |
|---|---|---|---|
| SEC-PP-NET-08 | Public portfolio read | 500 RPS per IP (CDN handles burst) | CDN absorbs; origin rate limit protects DB |
| SEC-PP-NET-09 | Asset upload initiation | 10/min per user | Prevent storage abuse |
| SEC-PP-NET-10 | AI generation dispatch | 5/hour per user | Bedrock cost control |
| SEC-PP-NET-11 | Portfolio create | 5/hour per user | Prevent portfolio spam (INV-19 caps at 20 total) |

---

## 5. Secret Management

### 5.1 Secret Inventory

| Secret | Storage | Rotation |
|---|---|---|
| Database connection string (host, port, user, password) | AWS Secrets Manager | Auto-rotation via RDS integration (30-day cycle) |
| JWT verification public key / JWKS URL | Environment variable (URL only; keys fetched at runtime from identity service) | Keys rotate with identity service; JWKS endpoint always returns current + previous |
| AWS credentials (S3, SQS, CloudFront, Bedrock) | IAM task role (no static keys) | Automatic (STS temporary credentials, 1-hour max) |
| CloudFront distribution ID | Environment variable (non-secret, infrastructure identifier) | N/A |
| SQS queue URL | Environment variable (non-secret) | N/A |
| S3 bucket name | Environment variable (non-secret) | N/A |

### 5.2 Secret Handling Rules

| ID | Rule |
|---|---|
| SEC-PP-SEC-01 | No secrets in source code, environment files committed to Git, container images, or build logs. |
| SEC-PP-SEC-02 | Secrets are injected at runtime via ECS task definition `secrets` (from Secrets Manager) or environment variables for non-sensitive config. |
| SEC-PP-SEC-03 | Application NEVER logs secrets, tokens, or credentials. Log sanitization strips `Authorization` headers and connection strings. |
| SEC-PP-SEC-04 | Pre-signed S3 URLs have max TTL of 300 seconds. They are single-use (upload) and scoped to exact key + content-type + content-length. |
| SEC-PP-SEC-05 | No AWS access key IDs or secret access keys exist anywhere in the codebase or CI/CD configuration (NFR-SEC-004). |

---

## 6. Compliance & Regulatory

### 6.1 OWASP Top 10 (2021) Mapping

| OWASP Category | Applicability | Mitigation |
|---|---|---|
| A01 Broken Access Control | HIGH — ownership isolation, public/private boundary | Ownership check on every mutation; query-level tenant isolation; no IDOR via UUID enumeration (UUIDs are v4 random) |
| A02 Cryptographic Failures | MEDIUM — data at rest, in transit | TLS 1.2+, SSE-S3, RDS encryption, no plaintext secrets |
| A03 Injection | MEDIUM — SQL via Drizzle ORM | Drizzle parameterized queries (no raw SQL); input validation with Zod schemas at API boundary |
| A04 Insecure Design | MEDIUM — AI generation flow | Source-revision CAS prevents blind overwrite; draft never auto-commits; allowlist-based publish |
| A05 Security Misconfiguration | MEDIUM — S3, CloudFront, IAM | IaC-enforced policies; no public S3 bucket; least-privilege IAM; CDK security checks |
| A06 Vulnerable Components | LOW — managed dependencies | Lockfile integrity; `npm audit` in CI; Dependabot/Renovate; SBOM generation |
| A07 Auth Failures | HIGH — JWT validation | RS256 verification; expiry enforcement; no client-supplied userId trust |
| A08 Data Integrity Failures | MEDIUM — publish pipeline | CAS versioning prevents concurrent corruption; CDN invalidation on publish ensures freshness |
| A09 Logging & Monitoring | MEDIUM — observability | Structured logs with correlation IDs; audit events for sensitive operations; no PII in logs |
| A10 SSRF | LOW — no outbound URL fetching in this unit | Portfolio-publishing does not fetch user-supplied URLs (job posting URL fetch is in a different unit) |

### 6.2 GDPR Considerations

| ID | Requirement | Implementation |
|---|---|---|
| SEC-PP-GDPR-01 | User consent for email display is explicit (`showContactForm` flag). Email is not published without affirmative action. | BR-PP-16 enforcement |
| SEC-PP-GDPR-02 | User can delete their portfolio and all associated data (cascading delete on `portfolio.portfolios` removes assets, drafts, published views). | `ON DELETE CASCADE` FK constraints |
| SEC-PP-GDPR-03 | S3 objects for a deleted portfolio are cleaned up by an async process triggered on portfolio deletion. | Post-deletion event handler queues S3 object cleanup |
| SEC-PP-GDPR-04 | AI-generated drafts expire and are hard-deleted after 1 hour (INV-20). No indefinite retention of AI outputs. | Reaper job on `idx_drafts_expires` index |
| SEC-PP-GDPR-05 | All data in this unit uses synthetic/user-created content only. No real personal data per NFR-SEC-007. | Data classification enforcement; no import of external personal data |

### 6.3 Content Security

| ID | Requirement |
|---|---|
| SEC-PP-CSP-01 | Portfolio JSONB content is validated against strict TypeScript schemas (Section 2 of domain-entities.md). No arbitrary HTML/script injection possible in structured fields. |
| SEC-PP-CSP-02 | String fields have explicit max-length constraints. URLs must be HTTPS. No `javascript:` or `data:` URI schemes accepted. |
| SEC-PP-CSP-03 | CDN responses include security headers: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Strict-Transport-Security`. |

---

## 7. STRIDE Threat Summary

| Threat | Attack Vector | Impact | Mitigation | Residual Risk |
|---|---|---|---|---|
| **S**poofing | Forged JWT token; stolen pre-signed URL | Unauthorized portfolio modification; asset upload to wrong namespace | RS256 JWT verification against JWKS; pre-signed URL scoped to exact S3 key with 300s expiry | LOW — requires JWKS compromise or URL interception within 5 min window |
| **T**ampering | Modify portfolio during AI generation; tamper with published snapshot | Stale or inconsistent public content | CAS versioning (version++ on every write); source-revision check on generation completion; snapshot immutable until re-publish | LOW — CAS prevents lost updates |
| **R**epudiation | User denies publishing content; admin denies deletion | Dispute over content ownership or deletion | Audit events for publish/unpublish/delete with actor, timestamp, correlation ID; `publication_revision` lineage | LOW — comprehensive audit trail |
| **I**nformation Disclosure | Public endpoint leaks draft data; S3 bucket misconfiguration exposes private assets | PII exposure; competitive information leak | Allowlist-based publish snapshot; S3 OAC restricts access; PRIVATE portfolios never served; no direct S3 URLs in API responses | LOW — defense in depth |
| **D**enial of Service | Flood AI generation requests (Bedrock cost); massive file uploads | Service degradation; cost explosion | Rate limiting (5 gen/hr, 10 uploads/min); file size limits (10MB image, 20MB PDF); SQS decoupling absorbs burst; CDN caches reads | MEDIUM — CDN mitigates read DoS; write DoS limited by rate limits |
| **E**levation of Privilege | Non-owner attempts to modify/publish another user's portfolio; escalate from read to write | Data integrity violation; unauthorized publication | `userId` from token only; ownership check on every mutation; no admin write endpoints (admin is read + audit only) | LOW — no privilege escalation path without token compromise |

---

## 8. Security Test Acceptance Criteria

### 8.1 Authentication Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-TEST-01 | Request to mutation endpoint without Authorization header | 401 Unauthorized |
| SEC-TEST-02 | Request with expired JWT | 401 Unauthorized |
| SEC-TEST-03 | Request with JWT signed by wrong key (different issuer) | 401 Unauthorized |
| SEC-TEST-04 | Request with JWT missing `sub` claim | 401 Unauthorized |
| SEC-TEST-05 | Public portfolio read without any token | 200 OK (returns snapshot) |
| SEC-TEST-06 | Public read for PRIVATE portfolio | 404 Not Found |

### 8.2 Authorization Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-TEST-07 | User A attempts to update User B's portfolio | 403 Forbidden |
| SEC-TEST-08 | User A attempts to reference User B's asset in their portfolio | 422 ASSET_OWNERSHIP_MISMATCH |
| SEC-TEST-09 | User A attempts to apply User B's AI draft | 403 Forbidden |
| SEC-TEST-10 | User attempts to create 21st portfolio (over limit) | 422 PORTFOLIO_LIMIT_EXCEEDED |
| SEC-TEST-11 | Verify all portfolio list queries return only caller's portfolios | Pass (zero cross-tenant leakage) |

### 8.3 Input Validation Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-TEST-12 | Slug with SQL injection payload (`'; DROP TABLE--`) | 422 (regex rejects non-alphanumeric) |
| SEC-TEST-13 | JSONB field with `<script>` tags | Stored as escaped text (no XSS in structured JSON); or rejected if schema validation fails |
| SEC-TEST-14 | URL field with `javascript:alert(1)` | 422 (HTTPS-only URL validation) |
| SEC-TEST-15 | File upload with `Content-Type: application/x-executable` | 422 (MIME type not in allowed set) |
| SEC-TEST-16 | File upload exceeding 10MB for image | 413 or 422 (size limit exceeded) |
| SEC-TEST-17 | Headline field with 101+ characters | 422 (max length validation) |

### 8.4 Data Protection Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-TEST-18 | Published snapshot for portfolio where `showContactForm=false` | Email field absent from snapshot |
| SEC-TEST-19 | Published snapshot contains no S3 keys, no generation state, no version field | Pass |
| SEC-TEST-20 | API response for asset never includes raw S3 URL, only CDN URL | Pass |
| SEC-TEST-21 | Expired AI draft (>1 hour) attempted to be applied | 404 DRAFT_NOT_FOUND |

### 8.5 Network Security Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-TEST-22 | Direct S3 bucket access attempt (without CloudFront) | 403 Access Denied |
| SEC-TEST-23 | HTTP (non-TLS) request to CloudFront distribution | 301/302 redirect to HTTPS |
| SEC-TEST-24 | CSRF token missing on POST/PUT/DELETE from browser | 403 CSRF validation failed |
| SEC-TEST-25 | Pre-signed URL used after 300s expiry | 403 (S3 rejects expired signature) |

### 8.6 Rate Limiting Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-TEST-26 | 6th AI generation dispatch within 1 hour | 429 Too Many Requests |
| SEC-TEST-27 | 11th asset upload initiation within 1 minute | 429 Too Many Requests |
| SEC-TEST-28 | 501st request/second to public read (per IP, at origin) | 429 (CDN serves cached; origin rate-limited) |

### 8.7 SAST/DAST Criteria

| ID | Criterion |
|---|---|
| SEC-TEST-29 | Zero Critical or High findings from `npm audit` on production dependencies. |
| SEC-TEST-30 | Zero Critical or High findings from ESLint security plugin (`eslint-plugin-security`). |
| SEC-TEST-31 | Zero hardcoded secrets detected by `gitleaks` or equivalent in CI. |
| SEC-TEST-32 | S3 bucket and IAM policy validated by `cdk-nag` with no suppressions for public access or wildcard actions. |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — Security requirements are comprehensive (auth, authz, data protection, network, secrets, compliance, STRIDE) with 32 testable acceptance criteria and full upstream traceability to NFR-SEC-001..007, domain entities, and business rules. Minor observation: SEC-PP-NET-08 (500 RPS) and BR-PP-25 (60/min) operate at different layers (origin burst cap vs anti-enumeration) and coexist without conflict at implementation. Tech stack decisions include 7 detailed alternatives-rejected analyses with factor-by-factor rationale.

