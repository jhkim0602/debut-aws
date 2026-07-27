# Security Design -- portfolio-publishing

## Upstream Coverage

| Artifact | Path |
|---|---|
| Security Requirements | `construction/portfolio-publishing/nfr-requirements/security-requirements.md` |
| Tech Stack Decisions | `construction/portfolio-publishing/nfr-requirements/tech-stack-decisions.md` |
| Domain Entities | `construction/portfolio-publishing/functional-design/domain-entities.md` |
| Business Logic Model | `construction/portfolio-publishing/functional-design/business-logic-model.md` |

---

## 1. Authentication Architecture

### 1.1 JWT Verification Pipeline

```
Request -> ALB -> NestJS AuthGuard -> passport-jwt Strategy -> Route Handler
                                          |
                                          v
                                    JWKS Cache (in-process)
                                    TTL: 3600s
                                    Refresh: on 401 or expiry
                                          |
                                          v
                                    Identity Service JWKS Endpoint
                                    (internal VPC, RS256 keys)
```

**Implementation Details**:

| Component | Library | Configuration |
|---|---|---|
| Guard | `@nestjs/passport` `AuthGuard('jwt')` | Applied via decorator on all write controllers |
| Strategy | `passport-jwt` `JwtStrategy` | `jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken()`, `algorithms: ['RS256']`, `secretOrKeyProvider: jwksRsa(...)` |
| JWKS Client | `jwks-rsa` | `cache: true`, `cacheMaxAge: 3600000`, `rateLimit: true`, `jwksRequestsPerMinute: 5` |
| User Extraction | `@CurrentUser()` custom decorator | Reads `request.user.sub` (UUID) set by passport after validation |

**Token Validation Checks** (executed in order):
1. Signature verification (RS256 against JWKS public key)
2. `exp` claim: reject if expired (clock skew tolerance: 30s)
3. `iat` claim: reject if issued more than 24h ago
4. `sub` claim: must be valid UUID format
5. `iss` claim: must match identity service issuer URL

**Public Path Bypass**: Routes decorated with `@Public()` skip `AuthGuard`. Only `GET /p/:handle/:slug` and health endpoints use this decorator.

### 1.2 Service-to-Service Authentication

| Interaction | Mechanism | Credential Source |
|---|---|---|
| App -> RDS PostgreSQL | Password auth (connection string) | AWS Secrets Manager, auto-rotated 30-day cycle |
| App -> S3 | IAM SigV4 | ECS task role via `fromContainerMetadata()` |
| App -> SQS | IAM SigV4 | ECS task role via `fromContainerMetadata()` |
| App -> CloudFront API | IAM SigV4 | ECS task role via `fromContainerMetadata()` |
| App -> Bedrock | IAM SigV4 | ECS task role via `fromContainerMetadata()` |
| CloudFront -> ALB (origin) | Custom header `X-Origin-Verify` | Rotated value stored in Secrets Manager; CloudFront Origin Custom Header |

### 1.3 CSRF Protection

```typescript
// NestJS middleware configuration
@Module({
  imports: [
    CsrfModule.forRoot({
      cookie: {
        httpOnly: true,
        secure: true,
        sameSite: 'strict',
        path: '/',
      },
      // Skip CSRF for API-to-API calls (bearer token auth)
      ignoreMethods: [],
      ignoreRoutes: [],
      conditionalSkip: (req) => req.headers.authorization?.startsWith('Bearer '),
    }),
  ],
})
```

**Rules**:
- Browser requests (cookie-based session from Next.js BFF proxy): CSRF required on POST/PUT/PATCH/DELETE
- API requests with `Authorization: Bearer <token>`: CSRF skipped (stateless auth, no cookie)
- S3 pre-signed PUT uploads: bypasses CSRF (direct browser-to-S3); initiation endpoint IS protected

---

## 2. Authorization Architecture

### 2.1 Ownership Guard Implementation

```typescript
// PortfolioOwnershipGuard -- applied on all portfolio mutation routes
@Injectable()
export class PortfolioOwnershipGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const userId = request.user.sub; // from JWT, NEVER from request body
    const portfolioId = request.params.portfolioId;

    const portfolio = await this.portfolioRepo.findById(portfolioId);
    if (!portfolio) throw new NotFoundException('PORTFOLIO_NOT_FOUND');
    if (portfolio.userId !== userId) throw new ForbiddenException('OWNERSHIP_VIOLATION');

    request.portfolio = portfolio; // attach for handler reuse
    return true;
  }
}
```

### 2.2 Query-Level Tenant Isolation

Every authenticated query includes a mandatory `WHERE user_id = :authenticatedUserId` clause. This is enforced at the repository layer:

```typescript
// PortfolioRepository -- all queries scoped by userId
class PortfolioRepository {
  async findAllByUser(userId: string): Promise<Portfolio[]> {
    return db.select()
      .from(portfolios)
      .where(eq(portfolios.userId, userId)) // ALWAYS present
      .orderBy(desc(portfolios.updatedAt));
  }

  // Public read path is the ONLY exception: uses query_key, no userId filter
  async findPublishedByQueryKey(queryKey: string): Promise<PublishedView | null> {
    return db.select()
      .from(publishedPortfolioViews)
      .where(eq(publishedPortfolioViews.queryKey, queryKey))
      .limit(1);
  }
}
```

### 2.3 Asset Ownership Verification

Before any asset reference is accepted in a portfolio section update:

```typescript
async validateAssetOwnership(userId: string, portfolioId: string, assetIds: string[]): Promise<void> {
  const assets = await db.select()
    .from(portfolioAssets)
    .where(and(
      inArray(portfolioAssets.assetId, assetIds),
      eq(portfolioAssets.userId, userId),
      eq(portfolioAssets.portfolioId, portfolioId),
      eq(portfolioAssets.uploadStatus, 'CONFIRMED'),
    ));

  if (assets.length !== assetIds.length) {
    throw new UnprocessableEntityException('ASSET_OWNERSHIP_MISMATCH');
  }
}
```

### 2.4 S3 Key Prefix Isolation

Pre-signed URL generation enforces user namespace:

```typescript
const s3Key = `portfolio-assets/${userId}/${portfolioId}/${assetId}/${sanitizedFileName}`;
// Pre-signed URL conditions enforce exact key match -- prevents cross-user writes
const presignedUrl = await getSignedUrl(s3Client, new PutObjectCommand({
  Bucket: BUCKET_NAME,
  Key: s3Key,
  ContentType: mimeType,
  ContentLength: fileSizeBytes,
}), { expiresIn: 300 });
```

S3 bucket policy additionally denies writes outside the task role's allowed prefix patterns.

---

## 3. Encryption Design

### 3.1 Data at Rest

| Resource | Encryption Method | Key Management |
|---|---|---|
| RDS PostgreSQL | AES-256 via AWS KMS (`aws/rds` managed key) | AWS-managed; automatic rotation |
| S3 Portfolio Assets | SSE-S3 (AES-256) | S3-managed; no customer key management needed |
| SQS Generation Queue | SSE-SQS | SQS-managed encryption |
| SQS DLQ | SSE-SQS | SQS-managed encryption |
| SQS Cleanup Queue | SSE-SQS | SQS-managed encryption |

**CDK enforcement**:
```typescript
const portfolioBucket = new s3.Bucket(this, 'PortfolioAssets', {
  encryption: s3.BucketEncryption.S3_MANAGED,
  enforceSSL: true,
  blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
});

const generationQueue = new sqs.Queue(this, 'GenerationQueue', {
  encryption: sqs.QueueEncryption.SQS_MANAGED,
});
```

### 3.2 Data in Transit

| Path | Protocol | Policy |
|---|---|---|
| Client -> CloudFront | TLS 1.2+ | `ViewerProtocolPolicy.REDIRECT_TO_HTTPS`; `SecurityPolicyProtocol.TLS_V1_2_2021` |
| CloudFront -> ALB (origin) | TLS 1.2+ | HTTPS-only origin protocol; `X-Origin-Verify` custom header |
| CloudFront -> S3 (OAC) | TLS 1.2+ | Native OAC; HTTPS enforced |
| App -> RDS | TLS with cert verification | `sslmode=verify-full` in connection string |
| App -> SQS | HTTPS | AWS SDK default (TLS endpoints) |
| App -> S3 | HTTPS | AWS SDK default; bucket policy denies `aws:SecureTransport: false` |
| App -> Bedrock | HTTPS | AWS SDK default (TLS endpoints) |
| Browser -> S3 (pre-signed upload) | HTTPS | Pre-signed URL uses HTTPS scheme; bucket policy denies non-SSL |

---

## 4. Input Validation Strategy

### 4.1 Validation Library: Zod 3.x

All external input is validated at the API boundary using Zod schemas. The validated output is the only data passed to service layer methods.

### 4.2 Validation Pipeline

```
HTTP Request Body/Params
       |
       v
  NestJS Pipe (ZodValidationPipe)
       |
       v
  Zod Schema (.parse() or .safeParse())
       |
       +-- Success: typed DTO passed to handler
       +-- Failure: 422 with field-level errors
```

### 4.3 Schema Examples

```typescript
// Slug validation
const slugSchema = z.string()
  .min(1).max(80)
  .regex(/^[a-z0-9]([a-z0-9-]{0,78}[a-z0-9])?$/, 'Invalid slug format')
  .refine(s => !s.includes('--'), 'No consecutive hyphens');

// URL validation (HTTPS only, no javascript: or data: schemes)
const httpsUrlSchema = z.string()
  .url()
  .max(2048)
  .refine(u => u.startsWith('https://'), 'HTTPS required')
  .refine(u => !u.startsWith('javascript:') && !u.startsWith('data:'), 'Forbidden scheme');

// HeroSection validation
const heroSectionSchema = z.object({
  headline: z.string().min(1).max(100),
  subheadline: z.string().max(200).optional(),
  avatarAssetId: z.string().uuid().optional(),
  backgroundAssetId: z.string().uuid().optional(),
  ctaLabel: z.string().max(40).optional(),
  ctaUrl: httpsUrlSchema.optional(),
}).strict(); // reject unknown fields

// File upload validation
const uploadInitiateSchema = z.object({
  fileName: z.string().min(1).max(255).refine(
    name => !name.includes('..') && !name.includes('/'),
    'Invalid filename'
  ),
  mimeType: z.enum([
    'image/jpeg', 'image/png', 'image/webp', 'image/svg+xml', 'application/pdf'
  ]),
  fileSizeBytes: z.number().int().positive().max(20971520),
}).refine(data => {
  if (data.mimeType !== 'application/pdf') return data.fileSizeBytes <= 10485760;
  return true;
}, 'Image files must be <= 10MB');
```

### 4.4 SQL Injection Prevention

- Drizzle ORM: all queries are parameterized by default. No raw SQL usage.
- Zod schemas reject SQL metacharacters in slug and string fields via regex patterns.
- No string concatenation in query construction.

### 4.5 JSONB Content Sanitization

- All JSONB fields validated against strict TypeScript/Zod schemas before persistence.
- `.strict()` mode rejects unknown properties (prevents injection of extra fields).
- String fields have explicit max-length constraints preventing oversized payloads.
- No HTML interpretation of stored content; fields are treated as structured data.

---

## 5. Security Headers

CloudFront response headers policy (applied to all origins):

| Header | Value | Purpose |
|---|---|---|
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains; preload` | HSTS; force HTTPS for 2 years |
| `X-Content-Type-Options` | `nosniff` | Prevent MIME sniffing |
| `X-Frame-Options` | `DENY` | Prevent clickjacking on portfolio pages |
| `X-XSS-Protection` | `0` | Disabled (modern CSP replaces this; legacy header can cause issues) |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Limit referrer leakage |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` | Disable unnecessary browser features |

**CDK Implementation**:
```typescript
const responseHeadersPolicy = new cloudfront.ResponseHeadersPolicy(this, 'SecurityHeaders', {
  securityHeadersBehavior: {
    strictTransportSecurity: {
      override: true,
      accessControlMaxAge: Duration.seconds(63072000),
      includeSubdomains: true,
      preload: true,
    },
    contentTypeOptions: { override: true },
    frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
    xssProtection: { override: true, protection: false },
    referrerPolicy: {
      referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
      override: true,
    },
  },
});
```

---

## 6. Secrets Management

### 6.1 Architecture

```
AWS Secrets Manager                          ECS Task Definition
+---------------------------+                +----------------------------+
| portfolio-db-credentials  |  ---secrets--> | DB_HOST, DB_PORT, DB_USER, |
| (auto-rotated 30 days)    |                | DB_PASSWORD, DB_NAME       |
+---------------------------+                +----------------------------+

| origin-verify-header      |  ---secrets--> | X_ORIGIN_VERIFY_VALUE      |
| (rotated on demand)       |                |                            |
+---------------------------+                +----------------------------+

Environment Variables (non-secret)           ECS Task Definition
+---------------------------+                +----------------------------+
| JWKS_URL                  |  ---env----->  | (URL only; keys fetched    |
| CLOUDFRONT_DISTRIBUTION_ID|                |  at runtime)               |
| SQS_GENERATION_QUEUE_URL  |                |                            |
| S3_BUCKET_NAME            |                |                            |
| CDN_DOMAIN                |                |                            |
+---------------------------+                +----------------------------+
```

### 6.2 Secret Injection Flow

1. CDK defines ECS task definition with `secrets` property pointing to Secrets Manager ARN
2. At task startup, ECS agent fetches secret values and injects as environment variables
3. Application reads once during NestJS module initialization (ConfigModule)
4. No secret values written to disk, logs, or error responses

### 6.3 Secret Rotation Strategy

| Secret | Rotation | Mechanism |
|---|---|---|
| RDS credentials | Every 30 days | RDS-integrated Secrets Manager rotation Lambda |
| Origin verify header | On security event or quarterly | Manual rotation via CDK deploy |
| IAM task role credentials | Every 1 hour | Automatic STS temporary credentials |
| JWKS signing keys | Managed by identity service | JWKS endpoint always serves current + previous key |

### 6.4 Secret Handling Rules (Code)

```typescript
// Log sanitization middleware
function sanitizeLogPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const sensitiveKeys = ['authorization', 'password', 'secret', 'token', 'x-origin-verify'];
  return Object.fromEntries(
    Object.entries(payload).map(([key, value]) =>
      sensitiveKeys.some(s => key.toLowerCase().includes(s))
        ? [key, '[REDACTED]']
        : [key, value]
    )
  );
}
```

---

## 7. Audit Logging Design

### 7.1 Security-Relevant Events

| Event | Fields Logged | Retention |
|---|---|---|
| Authentication success | userId, IP, userAgent, timestamp | 90 days (CloudWatch) |
| Authentication failure | IP, userAgent, reason, timestamp | 90 days |
| Authorization failure (403) | userId, resourceId, action, reason | 90 days |
| Portfolio published | userId, portfolioId, publicUrl, revision | 1 year |
| Portfolio unpublished | userId, portfolioId, timestamp | 1 year |
| Portfolio deleted | userId, portfolioId, assetCount, timestamp | 1 year |
| AI generation dispatched | userId, portfolioId, jobId | 90 days |
| Rate limit triggered (429) | userId or IP, endpoint, currentCount | 30 days |
| Pre-signed URL generated | userId, assetId, s3Key (key only, not URL), expiry | 30 days |
| CSRF validation failure | IP, route, timestamp | 90 days |

### 7.2 Log Format

```json
{
  "timestamp": "2026-07-27T10:15:30.123Z",
  "level": "info",
  "event": "portfolio.published",
  "correlationId": "req-abc123-def456",
  "userId": "550e8400-e29b-41d4-a716-446655440000",
  "resourceId": "portfolio/7c9e6679-7425-40de-944b-e07fc1f90ae7",
  "action": "PUBLISH",
  "outcome": "SUCCESS",
  "metadata": {
    "publicationRevision": 3,
    "publicUrl": "/p/johndoe/my-portfolio"
  }
}
```

### 7.3 What Is Never Logged

- JWT token values
- Database credentials or connection strings
- S3 pre-signed URLs (full URL with signature)
- Request/response bodies containing user content
- Email addresses or PII
- AWS access key IDs or secrets

---

## 8. Compliance Controls Traceability

| Control ID | OWASP | Requirement | Implementation | Verification |
|---|---|---|---|---|
| SEC-CTRL-01 | A01 | Ownership isolation | `PortfolioOwnershipGuard` + query-level `WHERE user_id` | SEC-TEST-07..11 |
| SEC-CTRL-02 | A02 | TLS everywhere | CloudFront TLS 1.2+; RDS `sslmode=verify-full`; S3 SSL enforcement | SEC-TEST-22..23 |
| SEC-CTRL-03 | A03 | SQL injection prevention | Drizzle parameterized queries; Zod input validation | SEC-TEST-12 |
| SEC-CTRL-04 | A04 | Publish allowlist | `publicFieldPolicyVersion` snapshot projection | SEC-TEST-18..20 |
| SEC-CTRL-05 | A05 | Least-privilege IAM | Scoped task role per service; `cdk-nag` validation | SEC-TEST-32 |
| SEC-CTRL-06 | A06 | Dependency scanning | `npm audit` + `eslint-plugin-security` in CI | SEC-TEST-29..30 |
| SEC-CTRL-07 | A07 | JWT RS256 verification | `passport-jwt` + JWKS; expiry enforcement | SEC-TEST-01..06 |
| SEC-CTRL-08 | A08 | CAS versioning | `version` field + 409 on mismatch | Integrity tests |
| SEC-CTRL-09 | A09 | Structured audit logging | Correlation IDs; event-based; no PII | Log review |
| SEC-CTRL-10 | -- | Rate limiting | `nestjs-throttler` per endpoint per SEC-PP-NET-08..11 | SEC-TEST-26..28 |
| SEC-CTRL-11 | -- | Secret management | Secrets Manager + task role; no static keys | SEC-TEST-31 |
| SEC-CTRL-12 | -- | CSRF protection | Double-submit cookie; skip for bearer auth | SEC-TEST-24 |

---

## 9. Rate Limiting Implementation

```typescript
// Per-endpoint rate limiting via nestjs-throttler
@Controller('portfolios')
export class PortfolioController {
  @Post()
  @Throttle({ default: { ttl: 3600000, limit: 5 } }) // 5/hour per user
  async create(@CurrentUser() user, @Body() dto) { ... }

  @Post(':id/assets/initiate')
  @Throttle({ default: { ttl: 60000, limit: 10 } }) // 10/min per user
  async initiateUpload(@CurrentUser() user, @Body() dto) { ... }

  @Post(':id/generate')
  @Throttle({ default: { ttl: 3600000, limit: 5 } }) // 5/hour per user
  async dispatchGeneration(@CurrentUser() user, @Body() dto) { ... }
}
```

Rate limiter key: extracted from `request.user.sub` (authenticated endpoints) or IP address (public endpoints).

Storage: in-memory for single-task; Redis-backed (via ElastiCache) if cross-task consistency is required at scale. Initial deployment uses in-memory (each task enforces independently; effective limit is `limit * taskCount` but acceptable for cost-protection use case).
