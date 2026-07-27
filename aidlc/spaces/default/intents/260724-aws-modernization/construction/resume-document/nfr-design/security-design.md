# Security Design — resume-document

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Security Requirements | `construction/resume-document/nfr-requirements/security-requirements.md` |
| Tech Stack Decisions | `construction/resume-document/nfr-requirements/tech-stack-decisions.md` |
| Domain Entities | `construction/resume-document/functional-design/domain-entities.md` |
| Business Logic Model | `construction/resume-document/functional-design/business-logic-model.md` |

---

## 1. Authentication Architecture

### 1.1 JWT Validation Pipeline (NestJS Guard Chain)

```
Request → ALB (TLS termination) → NestJS Guard Pipeline
                                        │
                                        ├─ 1. JwtAuthGuard (passport-jwt)
                                        │     ├─ Extract Bearer token from Authorization header
                                        │     ├─ Decode header to get kid (key ID)
                                        │     ├─ Lookup signing key from JWKS cache (jwks-rsa)
                                        │     ├─ Verify RS256 signature
                                        │     ├─ Validate claims: exp (no leeway), aud, iss
                                        │     └─ Attach principal to request context
                                        │
                                        ├─ 2. OwnershipGuard (custom)
                                        │     ├─ Extract resource ID from route params
                                        │     ├─ Load entity from repository
                                        │     └─ Assert entity.userId === ctx.principal.subject
                                        │
                                        └─ 3. Request proceeds to controller
```

### 1.2 Implementation Components

| Component | Library | Configuration |
|---|---|---|
| `JwtStrategy` | `passport-jwt` 4.x + `jwks-rsa` 3.1.x | `secretOrKeyProvider` using JWKS; `algorithms: ['RS256']`; `issuer: https://cognito-idp.{region}.amazonaws.com/{poolId}`; `audience: {clientId}` |
| JWKS Cache | `jwks-rsa` built-in | `cache: true`, `cacheMaxAge: 600000` (10 min), `rateLimit: true`, `jwksRequestsPerMinute: 10` |
| Principal DTO | Custom class | `{ subject: string (sub claim), email: string, username: string }` |
| Guard registration | `APP_GUARD` provider | Global registration; `@Public()` decorator exempts health endpoints |

### 1.3 Service-to-Service Authentication

| Caller | Token Type | Scope | Validation |
|---|---|---|---|
| job-control (callback) | HMAC-SHA256 signed payload | `resume:unlock` | Verify signature with `INTERNAL_SERVICE_SECRET`; validate `exp`, `jti` (replay protection via 5-min window) |
| Domain events (in-process) | N/A (same process boundary) | Module-level trust | Event source verified by NestJS EventEmitter2 registration; no external event ingestion |

### 1.4 Token Rejection Matrix

| Condition | HTTP Response | Error Code |
|---|---|---|
| Missing Authorization header | 401 | `AUTH_TOKEN_MISSING` |
| Malformed Bearer format | 401 | `AUTH_TOKEN_MALFORMED` |
| Expired token (exp < now) | 401 | `AUTH_TOKEN_EXPIRED` |
| Invalid signature (wrong key) | 401 | `AUTH_TOKEN_INVALID` |
| Wrong audience (client_id mismatch) | 401 | `AUTH_TOKEN_INVALID` |
| Wrong issuer | 401 | `AUTH_TOKEN_INVALID` |
| Revoked (if Cognito advanced features) | 401 | `AUTH_TOKEN_REVOKED` |

---

## 2. Authorization Architecture

### 2.1 Ownership Enforcement Layer

```typescript
// OwnershipGuard — executed after JwtAuthGuard, before controller method
@Injectable()
export class OwnershipGuard implements CanActivate {
  // Checks entity.userId === ctx.principal.subject
  // Applied via @UseGuards(OwnershipGuard) or metadata decorator
  // Returns 403 ACCESS_RESOURCE_FORBIDDEN on mismatch
}
```

**SQL-Level Enforcement** (defense-in-depth):

```sql
-- Every list/query includes user_id filter at repository layer
SELECT * FROM resume WHERE user_id = $1 AND ...
-- No API parameter can override or widen this filter
```

### 2.2 Authorization Decision Matrix

| Operation | Ownership Check | Status Guard | Lock Guard | Additional |
|---|---|---|---|---|
| list | SQL WHERE user_id = :sub | None | None | — |
| get | Entity load + owner check | None | None | — |
| create | Implicit (new entity) | None | None | Count limit (50) |
| update | Entity load + owner check | Not ARCHIVED | Not locked | CAS revision |
| remove | Entity load + owner check | DRAFT only | Not locked | — |
| setActive | Entity load + owner check | Not ARCHIVED | Not locked | Serializable txn |
| export | Entity load + owner check | Not ARCHIVED | Not locked | Rate limit (10/hr) |
| linkTarget | Entity load + owner check | Not ARCHIVED | Not locked | Cross-module posting owner check |
| startImport | Implicit (creates new) | None | None | Count limit, rate limit (20/hr) |
| startTargetGeneration | Entity load + owner check | Not ARCHIVED | Not locked | Posting owner check |
| applyDraft | Entity load + owner check | Not ARCHIVED | Conditional | Draft integrity + expiry |
| coachStream | Entity load + owner check | Not ARCHIVED | Coach conflict check | — |

### 2.3 S3 Authorization (PDF Exports)

| Control | Implementation |
|---|---|
| Key structure | `exports/{userId}/{exportId}/{filename}.pdf` — userId in path prevents cross-user access |
| Presigned URL generation | Scoped to exact key; 1-hour TTL; generated only for verified owner |
| Bucket policy | Denies access from outside VPC endpoint; denies non-TLS; no public access |
| IAM task role | `s3:GetObject` and `s3:PutObject` scoped to bucket ARN with `exports/*` prefix |

---

## 3. Encryption Design

### 3.1 In Transit

| Boundary | Protocol | Configuration |
|---|---|---|
| Client to ALB | TLS 1.2+ | ALB security policy `ELBSecurityPolicy-TLS13-1-2-2021-06`; HSTS via response header |
| ALB to ECS task | HTTP (internal VPC) | ALB target group over port 3000; traffic within private subnet |
| ECS to RDS | TLS (verify-full) | `sslmode=verify-full` in connection string; RDS CA bundle `rds-ca-rsa2048-g1` |
| ECS to S3 | HTTPS | AWS SDK default; bucket policy enforces `aws:SecureTransport` |
| ECS to Cognito JWKS | HTTPS | Standard HTTPS fetch via jwks-rsa |

### 3.2 At Rest

| Storage | Encryption | Key Management |
|---|---|---|
| RDS PostgreSQL (data + WAL + backups) | AES-256 | AWS-managed KMS key (`aws/rds`); `StorageEncrypted: true` |
| S3 PDF exports | AES-256 | SSE-S3 (`x-amz-server-side-encryption: AES256`); bucket default encryption |
| ECS ephemeral storage | Not applicable | No sensitive data written to ephemeral disk |
| CloudWatch Logs | AES-256 | AWS-managed KMS for log group |

### 3.3 Field-Level Encryption Decision

| Decision | Rationale |
|---|---|
| NOT implemented at application layer | Current threat model: single-tenant ownership per row, volume encryption covers storage-layer attacks, no multi-tenant key isolation needed. Revisit if: regulatory change requires envelope encryption per user, or if field-level access control is needed beyond row-level ownership. |

---

## 4. Input Validation Strategy

### 4.1 Validation Pipeline (NestJS)

```
Request Body → ValidationPipe → DTO Class (class-validator decorators) → Controller
                   │
                   ├─ whitelist: true (strip unknown fields)
                   ├─ forbidNonWhitelisted: true (reject unknown fields)
                   ├─ transform: true (coerce types)
                   └─ exceptionFactory: custom (returns stable error codes)
```

### 4.2 Validation Rules by Layer

| Layer | Library | Rules |
|---|---|---|
| DTO structural validation | `class-validator` 0.14.x | `@IsString()`, `@IsUUID()`, `@IsInt()`, `@Min()`, `@Max()`, `@MaxLength()`, `@IsEnum()`, `@IsArray()`, `@ArrayMaxSize()`, `@ValidateNested()` |
| DTO transformation | `class-transformer` 0.5.x | `@Type()` for nested objects, `@Transform()` for sanitization |
| Business rule validation | Custom validators | Date range checks, URL scheme (HTTPS only), E.164 phone format, RFC 5322 email |
| JSONB size guard | Custom pipe | Total serialized JSONB < 512 KB checked before persistence |
| Request size | NestJS body-parser | `limit: '1mb'` for JSON; `limit: '10mb'` for multipart (PDF upload) |

### 4.3 Sanitization Rules

| Input | Sanitization |
|---|---|
| String fields | Trim whitespace; reject null bytes (`\x00`); reject Unicode control characters (C0/C1 except newline/tab) |
| URL fields | Must match `https://` scheme; reject `javascript:`, `data:`, `file:` schemes |
| Array items | Each item validated independently; array size enforced before iteration |
| Sort/filter params | Allowlist of column names; parameterized in Drizzle query builder (no interpolation) |

### 4.4 Validation Error Response Format

```json
{
  "error": {
    "code": "VALIDATION_BODY_INVALID",
    "message": "Request validation failed",
    "correlationId": "abc-123",
    "fields": [
      { "path": "personalInfo.email", "code": "isEmail", "message": "must be a valid email" },
      { "path": "workExperiences[0].startDate", "code": "isDateFormat", "message": "must be YYYY-MM" }
    ]
  }
}
```

**Critical rule**: Validation errors NEVER echo back the submitted value (prevents PII leakage in error responses).

---

## 5. Security Headers

| Header | Value | Applied At |
|---|---|---|
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` | ALB response header rule |
| `X-Content-Type-Options` | `nosniff` | NestJS helmet middleware |
| `X-Frame-Options` | `DENY` | NestJS helmet middleware |
| `X-XSS-Protection` | `0` (disabled; CSP is the control) | NestJS helmet middleware |
| `Cache-Control` | `private, no-store` | All resume API responses (personal data) |
| `Content-Security-Policy` | `default-src 'none'` | API responses (no browser rendering) |
| `Referrer-Policy` | `no-referrer` | NestJS helmet middleware |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` | NestJS helmet middleware |

---

## 6. Secrets Management

### 6.1 Runtime Secret Architecture

```
ECS Task Definition
  ├─ secrets: (injected as env vars at container start)
  │     ├─ DATABASE_URL ← Secrets Manager ARN (auto-rotated 90 days)
  │     └─ INTERNAL_SERVICE_SECRET ← Secrets Manager ARN (auto-rotated 30 days)
  │
  └─ environment: (non-sensitive config from SSM Parameter Store)
        ├─ COGNITO_USER_POOL_ID ← SSM SecureString
        ├─ COGNITO_REGION ← SSM String
        ├─ COGNITO_CLIENT_ID ← SSM SecureString
        └─ RESUME_EXPORT_BUCKET ← SSM String
```

### 6.2 Rotation Handling

| Secret | Rotation Period | Application Behavior |
|---|---|---|
| DATABASE_URL | 90 days (Lambda rotation) | Connection pool detects auth failure → destroys pool → re-reads secret → creates new pool. Max 3s interruption absorbed by retry policy (connection lost retry). |
| INTERNAL_SERVICE_SECRET | 30 days | Both current and previous version valid during rotation window (dual-read pattern). Verifier accepts either. |
| COGNITO keys | On pool recreation | JWKS auto-refreshes from endpoint; no application secret to rotate. |

### 6.3 IAM Task Role Policy (Least Privilege)

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": [
        "arn:aws:secretsmanager:{region}:{account}:secret:platform-api/database-*",
        "arn:aws:secretsmanager:{region}:{account}:secret:platform-api/internal-service-*"
      ]
    },
    {
      "Effect": "Allow",
      "Action": "ssm:GetParameter",
      "Resource": "arn:aws:ssm:{region}:{account}:parameter/platform-api/*"
    },
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::{account}-resume-exports-{region}/exports/*"
    },
    {
      "Effect": "Allow",
      "Action": ["xray:PutTraceSegments", "xray:PutTelemetryRecords"],
      "Resource": "*"
    },
    {
      "Effect": "Allow",
      "Action": ["logs:CreateLogStream", "logs:PutLogEvents"],
      "Resource": "arn:aws:logs:{region}:{account}:log-group:/ecs/platform-api:*"
    }
  ]
}
```

---

## 7. Audit Logging Design

### 7.1 Security-Relevant Events

| Event | Trigger | Logged Fields | Severity |
|---|---|---|---|
| `auth.token_rejected` | JWT validation failure | correlationId, reason (expired/invalid/wrong-aud), source IP, user-agent | WARN |
| `authz.access_denied` | Ownership check failure | correlationId, principalSubject, resourceId, resourceType, attemptedAction | WARN |
| `authz.cross_user_attempt` | Cross-user resource access | correlationId, principalSubject, targetUserId, resourceId | ERROR |
| `resume.state_change` | Status transition | correlationId, resumeId, userId, fromStatus, toStatus | INFO |
| `resume.locked` | Lock acquired | correlationId, resumeId, userId, jobId, lockKind | INFO |
| `resume.unlocked` | Lock released | correlationId, resumeId, userId, jobId, reason | INFO |
| `resume.deleted` | Resume permanently removed | correlationId, resumeId, userId | INFO |
| `resume.exported` | PDF export dispatched | correlationId, resumeId, userId, templateId | INFO |
| `rate_limit.exceeded` | Rate limit triggered | correlationId, userId, limitName, currentCount, limit | WARN |
| `secret.rotation_detected` | DB pool recreated after auth failure | correlationId, secretArn | INFO |

### 7.2 Audit Log Format (Structured JSON to CloudWatch)

```json
{
  "timestamp": "2026-07-27T12:00:00.000Z",
  "level": "WARN",
  "event": "authz.access_denied",
  "correlationId": "req-abc-123",
  "traceId": "1-abc-def",
  "service": "platform-api",
  "module": "resume-document",
  "principal": { "subject": "user-uuid-1" },
  "resource": { "type": "resume", "id": "resume-uuid-2" },
  "action": "GET",
  "outcome": "DENIED",
  "reason": "OWNERSHIP_MISMATCH"
}
```

### 7.3 Log Sanitization Rules

| Rule | Implementation |
|---|---|
| No PII in logs | Logger interceptor strips `personalInfo`, `workExperiences[].highlights`, `summary` before logging |
| No secrets in logs | Environment variable values never logged; only key names |
| No request bodies in error logs | Only field paths and validation codes; not submitted values |
| Correlation ID always present | Generated at ALB (X-Amzn-Trace-Id) or NestJS middleware; propagated to all log entries |

---

## 8. Compliance Controls Traceability

| Control | OWASP | GDPR | Implementation Reference |
|---|---|---|---|
| Broken Access Control prevention | A01 | Integrity & Confidentiality | §2 Authorization Architecture (ownership model, SQL filtering) |
| Cryptographic controls | A02 | Integrity & Confidentiality | §3 Encryption Design (TLS 1.2+, AES-256) |
| Injection prevention | A03 | — | §4 Input Validation (Drizzle parameterized, class-validator) |
| Insecure design mitigation | A04 | — | CAS concurrency, lock protocol, rate limits |
| Security misconfiguration | A05 | — | §6 Secrets Management (no defaults, IAM least-privilege) |
| Vulnerable components | A06 | — | Snyk/npm audit in CI, Critical/High blocks merge |
| Auth failures | A07 | — | §1 Authentication (Cognito JWKS, no client trust) |
| Data integrity | A08 | — | Immutable artifacts with digest, SBOM |
| Logging failures | A09 | — | §7 Audit Logging (correlation IDs, CloudWatch alerts) |
| SSRF | A10 | — | No user-controlled URL fetch in module |
| Right to erasure | — | Art. 17 | DELETE cascades to snapshots + S3 objects |
| Right to access | — | Art. 15 | GET returns full structured data; PDF export for portability |
| Storage limitation | — | Art. 5(1)(e) | 90-day snapshot retention, 30-day export lifecycle |
| Synthetic data mandate | — | Art. 5(1)(b) | SEC-RD-COMP-01: all dev/test uses synthetic data |

---

## 9. Security Testing Integration Points

| Test Layer | Tool | Gate |
|---|---|---|
| Unit tests (auth/authz) | Jest + supertest | PR merge: must pass |
| SAST | ESLint security plugin + `@typescript-eslint/no-unsafe-*` | PR merge: 0 findings |
| Dependency scan | Snyk (or npm audit) | PR merge: 0 Critical/High |
| Secret scan | git-secrets pre-commit + GitHub secret scanning | PR merge: 0 findings |
| DAST | Automated probe against isolated env | Pre-deployment validation: 0 Critical/High |
| Penetration testing | Manual (quarterly) | Release gate |
