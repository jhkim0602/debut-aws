# Security Design — job-application-tracking

## Upstream Coverage

| Consumed Artifact | Sections Applied |
|---|---|
| `construction/job-application-tracking/nfr-requirements/security-requirements.md` | SEC-JAT-AUTH-01 through AUTH-06, SEC-JAT-AUTHZ-01 through AUTHZ-05, SEC-JAT-DATA-01 through DATA-10, SEC-JAT-NET-01 through NET-05, SEC-JAT-SEC-01 through SEC-05, STRIDE threat model |
| `construction/job-application-tracking/nfr-requirements/tech-stack-decisions.md` | passport-jwt, jwks-rsa, class-validator, Drizzle ORM, ECS Fargate task role, Secrets Manager |
| `construction/job-application-tracking/functional-design/business-logic-model.md` | Ownership validation in every domain operation, CAS pattern, error classification |
| `construction/job-application-tracking/functional-design/domain-entities.md` | user_id mandatory on all tables, CHECK constraints, JSONB contracts |

---

## 1. Authentication Architecture

### 1.1 JWT Validation Pipeline

```
ALB (TLS termination)
  |
  v
NestJS Global AuthGuard (APP_GUARD)
  |
  +-- ExtractJwt.fromAuthHeaderAsBearerScheme()
  |
  +-- jwks-rsa client (cached JWKS fetch)
  |     - jwksUri: process.env.JWKS_URI
  |     - cache: true
  |     - cacheMaxEntries: 10
  |     - cacheMaxAge: 300_000 (5 min)
  |     - rateLimit: true (10 req/min to JWKS endpoint)
  |
  +-- passport-jwt strategy validation:
  |     - algorithms: ['RS256']
  |     - issuer: process.env.JWT_ISSUER (Cognito User Pool URL)
  |     - audience: process.env.JWT_AUDIENCE ('platform-api')
  |     - clockTolerance: 30 (seconds)
  |
  +-- Extract validated claims -> RequestContext.principal
        - subject: token.sub (user_id UUID)
        - issuer: token.iss
        - expiresAt: token.exp
```

### 1.2 Implementation Components

| Component | File Location | Responsibility |
|---|---|---|
| `JwtStrategy` | `src/modules/job-tracking/infrastructure/auth/jwt.strategy.ts` | passport-jwt strategy configuration with JWKS |
| `JwtAuthGuard` | `src/modules/job-tracking/infrastructure/auth/jwt-auth.guard.ts` | NestJS guard wrapping passport authenticate |
| `AuthModule` | `src/modules/job-tracking/infrastructure/auth/auth.module.ts` | PassportModule + JwtStrategy provider registration |
| `CurrentUser` decorator | `src/modules/job-tracking/infrastructure/auth/current-user.decorator.ts` | Extracts validated principal from request |

### 1.3 Guard Application

```typescript
// Module-level global guard registration (no route can opt out)
@Module({
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
  ],
})
export class JobTrackingModule {}
```

Exception: Health check endpoints (`/health/live`, `/health/ready`) are excluded via route-level `@Public()` decorator that the guard checks before requiring authentication.

### 1.4 Token Refresh and Key Rotation

- Token lifetime: 15 minutes (controlled by identity provider, not this module)
- JWKS cache TTL: 5 minutes; on `kid` not found, immediate re-fetch from JWKS URI
- Key rotation: transparent to this module; jwks-rsa handles discovery of new keys
- Stale keys: if JWKS endpoint is unreachable, cached keys remain valid for their TTL; after TTL expiry, new tokens with unknown `kid` receive 401

---

## 2. Authorization Architecture

### 2.1 Ownership Enforcement Layer

```
Controller (receives validated principal)
  |
  v
Service method (first operation: load entity + verify ownership)
  |
  +-- postingRepo.findByIdAndUserId(id, principal.subject)
  |     Returns null if not found OR not owned -> 404
  |     (404 prevents resource enumeration; attacker cannot distinguish
  |      "does not exist" from "exists but not yours")
  |
  +-- Repository layer: ALL queries include WHERE user_id = $1
        Drizzle schema enforces this via a base query builder
```

### 2.2 Repository-Level User Scoping

```typescript
// Base query builder pattern — every query inherits user scope
class JobPostingRepository {
  private userScoped(userId: string) {
    return this.db
      .select()
      .from(jobPostings)
      .where(eq(jobPostings.userId, userId));
  }

  async findByIdAndUserId(postingId: string, userId: string) {
    return this.db
      .select()
      .from(jobPostings)
      .where(
        and(
          eq(jobPostings.postingId, postingId),
          eq(jobPostings.userId, userId),
        ),
      )
      .limit(1);
  }
}
```

No repository method exists without `userId` parameter. This is verified by:
1. TypeScript interface: repository methods require userId parameter
2. Integration test: attempt every query without user_id filter fails at compile time
3. Static analysis rule: grep for raw `db.select().from(jobPostings)` without `.where(...userId...)` in CI

### 2.3 Service Identity for Background Jobs

| Job | Identity | Permissions | Audit |
|---|---|---|---|
| Draft expiration | ECS task role (same task, scheduled invocation) | UPDATE job_postings SET import_status WHERE user_id scope via batch | CloudWatch log group with correlation ID |
| Rejected draft cleanup | ECS task role | DELETE job_postings WHERE import_status='REJECTED' AND age > 30d | CloudWatch + count metric |
| Folder count reconciliation | ECS task role | SELECT/UPDATE application_folders | CloudWatch |
| S3 orphan reconciliation | ECS task role | s3:ListBucket + s3:DeleteObject scoped to attachments/ prefix | CloudWatch + S3 access logs |

Background jobs use the same ECS task IAM role but do not accept user tokens. They operate on batch queries with their own correlation IDs for audit traceability.

---

## 3. Encryption Design

### 3.1 Encryption at Rest

| Data Store | Encryption Method | Key Management | Rotation |
|---|---|---|---|
| RDS PostgreSQL | AES-256 via AWS KMS (aws/rds managed key) | AWS-managed; no customer key management needed | Automatic (annual by AWS) |
| S3 Attachment Bucket | SSE-S3 (AES-256) | AWS-managed S3 keys | Automatic |
| RDS Automated Snapshots | Inherits instance encryption (same KMS key) | N/A | N/A |
| CloudWatch Logs | SSE with service key | AWS-managed | Automatic |

### 3.2 Encryption in Transit

| Path | Protocol | Configuration |
|---|---|---|
| Client to ALB | TLS 1.2+ | ALB HTTPS listener; ELBSecurityPolicy-TLS13-1-2-2021-06 |
| ALB to ECS Task | HTTP (within VPC private subnet) | ALB terminates TLS; internal traffic on port 3000 within security group |
| ECS Task to RDS | TLS (verify-full) | `sslmode=verify-full` with RDS CA bundle in pg connection string |
| ECS Task to S3 | HTTPS (enforced by SDK + bucket policy) | `aws:SecureTransport` condition on bucket policy |
| ECS Task to JWKS endpoint | HTTPS | External call via NAT Gateway |
| ECS Task to OTel Collector | HTTP localhost (sidecar) | Same task definition; loopback only |

### 3.3 S3 Bucket Policy (Encryption + Transport Enforcement)

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyUnencryptedUploads",
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:PutObject",
      "Resource": "arn:aws:s3:::${BUCKET_NAME}/attachments/*",
      "Condition": {
        "StringNotEquals": {
          "s3:x-amz-server-side-encryption": "AES256"
        }
      }
    },
    {
      "Sid": "DenyInsecureTransport",
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:*",
      "Resource": [
        "arn:aws:s3:::${BUCKET_NAME}",
        "arn:aws:s3:::${BUCKET_NAME}/*"
      ],
      "Condition": {
        "Bool": { "aws:SecureTransport": "false" }
      }
    }
  ]
}
```

---

## 4. Input Validation Strategy

### 4.1 Validation Library: class-validator + class-transformer

| Layer | Responsibility | Library |
|---|---|---|
| DTO declaration | Define validation rules as decorators | class-validator 0.14.x |
| Request deserialization | Transform raw body to typed DTO | class-transformer 0.5.x |
| NestJS pipe | Execute validation on every request | `ValidationPipe` (global) |
| Error formatting | Map violations to stable error codes | Custom `ValidationExceptionFilter` |

### 4.2 Global ValidationPipe Configuration

```typescript
app.useGlobalPipes(
  new ValidationPipe({
    transform: true,
    whitelist: true,                    // Strip unknown properties
    forbidNonWhitelisted: true,         // Reject requests with unknown fields
    forbidUnknownValues: true,
    stopAtFirstError: false,            // Return all field errors at once
    errorHttpStatusCode: 422,
    exceptionFactory: (errors) =>
      new UnprocessableEntityException(formatFieldErrors(errors)),
  }),
);
```

### 4.3 DTO Validation Rules (Mapping to Domain Entities)

| Field | Validators | Error Code |
|---|---|---|
| `companyName` | `@IsString()`, `@Length(1, 100)`, `@Matches(/^[^\x00-\x1f]*$/)` | `INVALID_COMPANY_NAME` |
| `jobTitle` | `@IsString()`, `@Length(1, 100)`, `@Matches(/^[^\x00-\x1f]*$/)` | `INVALID_JOB_TITLE` |
| `applicationUrl` | `@IsOptional()`, `@IsUrl({ protocols: ['https'], require_protocol: true })` | `INVALID_URL_SCHEME` |
| `tags` | `@IsOptional()`, `@IsArray()`, `@ArrayMaxSize(20)`, `@ArrayUnique()`, `@Matches(/^[a-zA-Z0-9 -]{1,30}$/, { each: true })` | `INVALID_TAGS` |
| `notes` | `@IsOptional()`, `@IsString()`, `@MaxLength(5000)` | `NOTES_TOO_LONG` |
| `folderId` | `@IsOptional()`, `@IsUUID('4')` | `INVALID_FOLDER_ID` |
| `salary.min` | `@IsOptional()`, `@IsInt()`, `@Min(1)` | `INVALID_SALARY` |
| `salary.currency` | `@IsOptional()`, `@Matches(/^[A-Z]{3}$/)` | `INVALID_CURRENCY` |
| Path params (`:id`) | `@IsUUID('4')` via `ParseUUIDPipe` | `INVALID_UUID` (400) |

### 4.4 SSRF Protection (URL Import)

```typescript
class UrlImportValidator {
  private readonly BLOCKED_PATTERNS = [
    /^https?:\/\/localhost/i,
    /^https?:\/\/127\./,
    /^https?:\/\/10\./,
    /^https?:\/\/172\.(1[6-9]|2\d|3[01])\./,
    /^https?:\/\/192\.168\./,
    /^https?:\/\/169\.254\./,  // IMDS
    /^https?:\/\/\[::1\]/,
    /^https?:\/\/0\./,
  ];

  validate(url: string): boolean {
    // Scheme enforcement
    if (!url.startsWith('https://')) return false;
    // Private IP/DNS rejection
    if (this.BLOCKED_PATTERNS.some(p => p.test(url))) return false;
    // Length cap
    if (url.length > 2048) return false;
    return true;
  }
}
```

---

## 5. Secrets Management

### 5.1 Secret Storage Architecture

| Secret | Storage | Access Method | Rotation |
|---|---|---|---|
| Database credentials (user + password) | AWS Secrets Manager | ECS secret reference in task definition (injected as env var at launch) | 30-day automatic rotation via Lambda |
| Database connection string | Derived from Secrets Manager secret at runtime | Application reads `DB_USER`/`DB_PASSWORD` env vars | Rotates with credentials |
| JWKS URI | SSM Parameter Store (not a secret, but configurable) | Environment variable `JWKS_URI` | Manual update on identity provider change |
| JWT Issuer URL | SSM Parameter Store | Environment variable `JWT_ISSUER` | Manual update |
| JWT Audience | SSM Parameter Store | Environment variable `JWT_AUDIENCE` | Static |
| S3 bucket name | SSM Parameter Store | Environment variable `ATTACHMENT_BUCKET` | Static |

### 5.2 ECS Task Definition Secret References

```json
{
  "containerDefinitions": [{
    "secrets": [
      {
        "name": "DB_USERNAME",
        "valueFrom": "arn:aws:secretsmanager:us-east-1:ACCOUNT:secret:platform-api/db-credentials:username::"
      },
      {
        "name": "DB_PASSWORD",
        "valueFrom": "arn:aws:secretsmanager:us-east-1:ACCOUNT:secret:platform-api/db-credentials:password::"
      }
    ],
    "environment": [
      { "name": "JWKS_URI", "value": "from-ssm-at-deploy-time" },
      { "name": "JWT_ISSUER", "value": "from-ssm-at-deploy-time" },
      { "name": "JWT_AUDIENCE", "value": "platform-api" }
    ]
  }]
}
```

### 5.3 IAM Policy for Secret Access

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowDBSecretRead",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": "arn:aws:secretsmanager:us-east-1:ACCOUNT:secret:platform-api/db-credentials-*"
    }
  ]
}
```

No wildcard resources. The task role cannot access secrets belonging to other services.

---

## 6. Audit Logging Design

### 6.1 Security-Relevant Events

| Event | Trigger | Log Level | Fields |
|---|---|---|---|
| `auth.token_validated` | Successful JWT validation | DEBUG (sampled 5%) | `userId`, `issuer`, `tokenExp`, `correlationId` |
| `auth.token_rejected` | JWT validation failure | WARN | `reason` (expired/invalid_sig/missing_claim), `correlationId`, source IP |
| `authz.ownership_violation` | User attempts cross-user access | WARN | `userId`, `targetResourceId`, `resourceType`, `correlationId` |
| `authz.rate_limit_exceeded` | User exceeds 100 req/min | WARN | `userId`, `requestCount`, `windowStart` |
| `data.posting_deleted` | Hard delete of posting | INFO | `userId`, `postingId`, `correlationId` |
| `data.draft_expired` | Background job expires draft | INFO | `postingId`, `userId`, `age` |
| `data.bulk_delete_rejected` | Rejected drafts purged | INFO | `count`, `oldestAge` |
| `security.ssrf_blocked` | URL import targets private IP | WARN | `userId`, `blockedUrl`, `correlationId` |
| `security.input_sanitized` | Import draft data stripped headers | INFO | `userId`, `postingId`, `strippedHeaders[]` |

### 6.2 Structured Log Format

```json
{
  "timestamp": "2026-07-27T10:30:00.000Z",
  "level": "WARN",
  "service": "platform-api",
  "module": "job-tracking",
  "event": "authz.ownership_violation",
  "correlationId": "550e8400-e29b-41d4-a716-446655440000",
  "traceId": "abc123def456",
  "userId": "user-uuid",
  "targetResourceId": "posting-uuid",
  "resourceType": "job_posting",
  "message": "Ownership validation failed: user does not own target resource"
}
```

### 6.3 Log Retention and Access

| Log Group | Retention | Access |
|---|---|---|
| `/ecs/platform-api/application` | 30 days | Dev team via CloudWatch Insights |
| `/ecs/platform-api/security` | 90 days (security events filtered by `event` prefix `auth.*`, `authz.*`, `security.*`) | Security review; CloudWatch metric filter for alerts |
| S3 access logs | 90 days | Compliance audit |

---

## 7. Compliance Controls Traceability

| Control | Requirement ID | Implementation | Verification |
|---|---|---|---|
| No cross-user data access | SEC-JAT-AUTHZ-01 | Repository-level WHERE user_id = $1 on all queries | STEST-JAT-05/06/07 |
| HTTPS-only URLs | SEC-JAT-DATA-05 | ALB TLS 1.2+ policy; class-validator URL scheme check | STEST-JAT-11 |
| No hardcoded secrets | SEC-JAT-SEC-03 | Secrets Manager injection; gitleaks in CI | STEST-JAT-16 |
| Parameterized queries | OWASP A03 | Drizzle ORM (all queries parameterized by construction) | STEST-JAT-08 |
| Rate limiting | SEC-JAT-AUTHZ (implied) | WAF 100 req/IP/min + application 100 req/user/min | STEST-JAT-13 |
| Encryption at rest | SEC-JAT-DATA-01/02 | RDS KMS + S3 SSE-S3 | STEST-JAT-20 |
| Least-privilege IAM | SEC-JAT-SEC-02/05 | Task role scoped to specific ARNs | IAM policy audit |
| Network segmentation | SEC-JAT-NET-01/02/03 | Private subnets, SG rules, VPC endpoints | STEST-JAT-19 |
| SSRF protection | OWASP A10 | URL validator blocks private ranges | STEST-JAT-15 |
| Audit trail | SEC-JAT (STRIDE R) | Append-only status_history + CloudWatch security logs | Integration test |

---

## 8. WAF Configuration

### 8.1 AWS WAF Rules (Applied at ALB)

| Rule | Priority | Action | Configuration |
|---|---|---|---|
| AWSManagedRulesCommonRuleSet | 1 | Block | Default AWS common protections |
| AWSManagedRulesSQLiRuleSet | 2 | Block | SQL injection detection |
| Rate-based rule | 3 | Block (429) | 100 requests per IP per 5-minute window |
| IP reputation list | 4 | Block | AWS managed IP reputation |
| Custom: geo-restrict (future) | 10 | Count (monitor only) | Not enforced initially |

### 8.2 CORS Configuration

```typescript
app.enableCors({
  origin: process.env.ALLOWED_ORIGINS?.split(',') || [],
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type', 'X-Correlation-Id'],
  exposedHeaders: ['X-Correlation-Id', 'X-RateLimit-Remaining'],
  credentials: true,
  maxAge: 86400,
});
```

No wildcard origins. The frontend URL is injected via environment variable.

---

## 9. Pre-Signed URL Security (S3 Attachments)

### 9.1 Upload Flow (via S3 Pre-Signed URL)

1. Client requests upload URL via `POST /postings/:id/attachments`
2. Service validates ownership of posting (user_id check)
3. Service generates pre-signed PUT URL with conditions:
   - Expires: 15 minutes
   - Content-Type: `application/pdf`
   - Content-Length: max 20 MB
   - Server-side encryption: AES256
4. Client uploads directly to S3 using pre-signed URL
5. Service confirms upload via S3 HeadObject, then creates DB record

### 9.2 Download Flow

1. Client requests download via `GET /postings/:id/attachments/:sid`
2. Service validates ownership (posting.user_id = principal.subject)
3. Service generates pre-signed GET URL:
   - Expires: 15 minutes
   - No additional conditions needed (GET is safe)
4. Returns URL to client; client fetches directly from S3

Pre-signed URLs are never cached. Each request generates a fresh URL after ownership verification.
