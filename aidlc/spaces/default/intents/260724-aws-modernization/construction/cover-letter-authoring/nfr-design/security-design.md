# Security Design — cover-letter-authoring

## Upstream Coverage

- Consumes: `construction/cover-letter-authoring/nfr-requirements/security-requirements.md` (SEC-CLA-AUTH-01..06, SEC-CLA-AUTHZ-01..10, SEC-CLA-DATA-01..11, SEC-CLA-NET-01..07, SEC-CLA-SEC-01..06, STRIDE model, OWASP mapping, 26 test cases)
- Consumes: `construction/cover-letter-authoring/nfr-requirements/tech-stack-decisions.md` (NestJS 11, class-validator, Drizzle ORM, Bedrock IAM, Secrets Manager)
- Consumes: `construction/cover-letter-authoring/functional-design/business-logic-model.md` (ownership patterns, transaction boundaries, error classification)
- Consumes: `construction/cover-letter-authoring/functional-design/domain-entities.md` (table definitions, FK constraints, CHECK constraints)

---

## 1. Authentication Architecture

### 1.1 JWT Verification Pipeline

```
Request → ALB (TLS termination) → NestJS Global Guard Pipeline
                                          │
                                          ▼
                                   ┌─────────────┐
                                   │ JwtAuthGuard │
                                   │  (global)    │
                                   └──────┬──────┘
                                          │
                              ┌────────────┼────────────┐
                              │            │            │
                              ▼            ▼            ▼
                        Extract      Verify Sig    Build Context
                        Bearer       via JWKS      RequestContext
                        Token        (cached)      .principal
```

**Implementation Design**:

| Component | Responsibility | Implementation |
|-----------|---------------|----------------|
| `JwtAuthGuard` | Extract bearer token from `Authorization` header; reject if missing/malformed | NestJS `@Injectable() implements CanActivate`; applied globally via `APP_GUARD` provider |
| `JwtVerificationService` | Verify RS256/ES256 signature, validate `exp`, `iss`, `aud` claims | Uses `jose` library (lightweight, ESM-native); fetches JWKS from `AUTH_JWKS_URI` |
| `JwksCache` | Cache public keys with 5-minute TTL; re-fetch on verification failure | In-memory `Map<kid, KeyObject>` with TTL tracking; refresh on `ERR_JWS_SIGNATURE_VERIFICATION_FAILED` |
| `RequestContextFactory` | Build `RequestContext` from verified token claims | Extracts `sub` as `principal.subject`; `iat`, `exp` for session metadata; ignores any client-supplied user IDs |

**JWKS Refresh Strategy**:
- Normal: refresh every 5 minutes (TTL-based)
- On verification failure with unknown `kid`: immediate refresh (max 1 per 10 seconds)
- On JWKS endpoint failure: serve from stale cache for up to 15 minutes; emit `cover_letter.auth.jwks_stale` metric
- Backoff: exponential 1s/2s/4s on JWKS fetch failures

### 1.2 SSE Stream Authentication

The SSE coaching endpoint (`GET /api/v1/cover-letters/:id/questions/:qid/coach`) verifies the bearer token **before** establishing the SSE connection:

```typescript
// CoverLetterSseController pseudo-structure
@Controller('api/v1/cover-letters')
export class CoverLetterSseController {
  @Get(':id/questions/:qid/coach')
  @UseGuards(JwtAuthGuard, OwnershipGuard, StreamRateLimitGuard)
  @Sse()
  streamCoach(@Req() req: AuthenticatedRequest): Observable<MessageEvent> {
    // Token already verified by guard pipeline
    // Stream established only after all guards pass
  }
}
```

**Stream-specific token handling**:
- Token verified at connection time only (SEC-CLA-AUTH-02)
- Token expiry during active stream does NOT terminate the stream
- Heartbeat every 30 seconds checks session revocation status
- Revoked session closes connection on next heartbeat cycle

### 1.3 Token Rejection Response

All authentication failures produce:
```json
{
  "code": "AUTH_TOKEN_INVALID",
  "message": "Authentication required",
  "correlationId": "<uuid>",
  "retryable": false
}
```
HTTP 401, no cover-letter data in response body, no indication of which validation failed (timing-safe comparison).

---

## 2. Authorization Architecture

### 2.1 Ownership Enforcement Pattern

Every data access query includes an `owner_id` filter derived solely from `RequestContext.principal.subject`:

```typescript
// Repository pattern — ownership baked into every query
class CoverLetterRepository {
  async findById(id: UUID, ownerId: UUID): Promise<CoverLetter | null> {
    return db.select()
      .from(userCoverLetters)
      .where(and(
        eq(userCoverLetters.id, id),
        eq(userCoverLetters.ownerId, ownerId) // ALWAYS present
      ))
      .limit(1);
  }
}
```

**Design decisions**:
- No `findById(id)` without owner parameter exists in the repository interface
- Not-found and ownership-mismatch return identical HTTP 404 with `VALIDATION_NOT_FOUND` code (prevents enumeration)
- Cross-resource ownership (resume, job posting) verified at application layer before FK write
- `owner_id` on child tables (`cover_letter_questions`) is denormalized for direct ownership queries without joins

### 2.2 Guard Stack (per-request)

```
Request → JwtAuthGuard → ThrottlerGuard → OwnershipGuard* → Controller
                              │                    │
                              │                    └── Only on :id routes
                              └── Per-user rate limiting
```

| Guard | Scope | Failure Response |
|-------|-------|-----------------|
| `JwtAuthGuard` | All endpoints | 401 `AUTH_TOKEN_INVALID` |
| `ThrottlerGuard` | All endpoints, 100/min per user | 429 with `Retry-After: 60` |
| `StreamRateLimitGuard` | SSE endpoint only, 10/min per user | 429 with `Retry-After: 60` |
| `OwnershipGuard` | Parameterized routes (`:id`) | 404 `VALIDATION_NOT_FOUND` |

### 2.3 Rate Limiting Implementation

```typescript
// NestJS ThrottlerModule configuration
ThrottlerModule.forRoot({
  throttlers: [
    {
      name: 'crud',
      ttl: 60_000,    // 1 minute window
      limit: 100,     // 100 requests per user per minute
      keyGenerator: (req) => req.user.subject, // per-user, not per-IP
    },
  ],
});

// Custom SSE rate limiter (separate from ThrottlerModule)
@Injectable()
class StreamRateLimitGuard implements CanActivate {
  private windows = new Map<string, { count: number; resetAt: number }>();
  
  canActivate(context: ExecutionContext): boolean {
    const userId = context.switchToHttp().getRequest().user.subject;
    const window = this.getOrCreateWindow(userId);
    if (window.count >= 10) throw new TooManyRequestsException();
    window.count++;
    return true;
  }
}
```

**Rate limiter characteristics**:
- Process-local sliding window (slightly permissive across multiple instances — acceptable at 2-instance baseline)
- Counters reset on process restart (max 60s over-permission window)
- Future upgrade path: API Gateway rate limiting or ElastiCache shared counters

---

## 3. Encryption Design

### 3.1 Encryption at Rest

| Layer | Mechanism | Key Management | Scope |
|-------|-----------|---------------|-------|
| RDS storage encryption | AES-256 via AWS KMS | AWS-managed key (`aws/rds`) | All table data, indexes, snapshots, replicas, automated backups |
| Secrets Manager values | Envelope encryption via KMS | AWS-managed key (`aws/secretsmanager`) | Database credentials |
| ECS task ephemeral storage | ECS-managed encryption | AWS-managed | Temporary container filesystem |

**No application-level field encryption** — cover letter content is classified as user-generated personal expression (not financial, not government ID). RDS-level encryption provides adequate protection for this classification.

### 3.2 Encryption in Transit

| Path | Protocol | Minimum Version | Configuration |
|------|----------|----------------|---------------|
| Client → ALB | TLS | 1.2 (prefer 1.3) | ALB security policy `ELBSecurityPolicy-TLS13-1-2-2021-06` |
| ALB → ECS (target group) | TLS or HTTP | HTTP (private subnet, no data exposure) | Target group protocol HTTP; traffic never leaves VPC |
| ECS → RDS | TLS | 1.2 | `sslmode=verify-full` with RDS CA bundle; Drizzle config `ssl: { rejectUnauthorized: true, ca: RDS_CA_CERT }` |
| ECS → Bedrock | TLS | 1.2 | AWS SDK default HTTPS transport; VPC endpoint preferred |
| ECS → Secrets Manager | TLS | 1.2 | AWS SDK default HTTPS; VPC endpoint preferred |

### 3.3 TLS Certificate Validation

```typescript
// Drizzle/pg connection with TLS
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: true,
    ca: fs.readFileSync('/app/certs/rds-ca-bundle.pem'),
  },
  min: 5,
  max: 20,
});
```

RDS CA bundle is baked into the Docker image at build time (from AWS-published bundle). Rotation follows AWS RDS CA rotation schedule (automatic with certificate pinning via bundle update).

---

## 4. Input Validation Strategy

### 4.1 Validation Library and Pattern

**Library**: `class-validator@0.14.x` + `class-transformer@0.5.x` integrated via NestJS `ValidationPipe` (global).

**Pattern**: DTOs define validation decorators; `ValidationPipe` transforms and validates before controller method executes.

```typescript
// Example: CreateCoverLetterDto
export class CreateCoverLetterDto {
  @IsString()
  @Length(1, 200)
  @Transform(({ value }) => value?.trim())
  title: string;

  @IsOptional()
  @IsUUID('4')
  sourceResumeId?: string;

  @IsOptional()
  @IsUUID('4')
  targetJobPostingId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ArrayUnique()
  @Matches(/^[a-z0-9\-_ ]+$/, { each: true })
  @Length(1, 50, { each: true })
  @Transform(({ value }) => value?.map((t: string) => t.trim().toLowerCase()))
  tags?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CreateQuestionItemDto)
  questions?: CreateQuestionItemDto[];
}
```

### 4.2 Validation Layers

| Layer | What It Validates | Failure Response |
|-------|-------------------|-----------------|
| ALB request size | Body <= 1 MB | HTTP 413 |
| NestJS `json()` middleware | Valid JSON syntax | HTTP 400 |
| `ValidationPipe` (class-validator) | DTO shape, types, lengths, patterns, nested objects | HTTP 400 `VALIDATION_BODY_INVALID` with field-level errors |
| Path parameter validation | UUID format for `:id`, `:qid` | HTTP 400 `VALIDATION_BODY_INVALID` |
| Application-layer business rules | State transitions, ownership cross-references, completion guards | HTTP 409 `CONFLICT_*` codes |
| Database CHECK constraints | Final safety net (lengths, enums, invariants) | HTTP 500 (should never trigger if app validation is correct) |

### 4.3 Prompt Injection Prevention (AI-Specific)

```typescript
// CareerAiAdapter prompt construction
class CareerAiAdapter {
  buildPrompt(input: CoachingInput): BedrockMessage[] {
    return [
      {
        role: 'system',  // System prompt ISOLATED from user content
        content: this.loadSystemPrompt(input.coachingMode, input.promptVersion),
      },
      {
        role: 'user',    // User content in designated slot ONLY
        content: this.formatUserContent(input),
      },
    ];
  }

  private formatUserContent(input: CoachingInput): string {
    // User content is placed verbatim — no template interpolation
    // No {{}} or ${} expansion on user-provided strings
    return [
      `Question: ${input.questionPrompt}`,
      input.directionNotes ? `Direction: ${input.directionNotes}` : '',
      input.existingContent ? `Current draft: ${input.existingContent}` : '',
      input.resumeContext ? `Resume context: ${input.resumeContext}` : '',
      input.postingContext ? `Job posting: ${input.postingContext}` : '',
    ].filter(Boolean).join('\n\n');
  }
}
```

**Output filtering**: AI response is scanned for patterns indicating prompt leakage (system prompt fragments, code execution commands, URLs to non-allowlisted domains). Detected patterns are stripped and logged with `cover_letter.ai.output_filter_triggered` metric.

---

## 5. Secrets Management

### 5.1 Secrets Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                  AWS Secrets Manager                              │
│                                                                  │
│  ┌─────────────────────────┐  ┌──────────────────┐              │
│  │ /platform-api/rds/master │  │ (rotation lambda)│              │
│  │ {username, password,     │  │  30-day cycle    │              │
│  │  host, port, dbname}     │  └──────────────────┘              │
│  └───────────┬─────────────┘                                     │
└──────────────┼───────────────────────────────────────────────────┘
               │ GetSecretValue (at startup)
               ▼
┌──────────────────────────────────┐
│      ECS Task (platform-api)     │
│                                  │
│  Secret cached in memory         │
│  TTL: 25 min (within 30-day     │
│  rotation window)                │
│                                  │
│  On auth failure:                │
│  Force re-fetch once             │
└──────────────────────────────────┘
```

### 5.2 Secret References (No Static Values)

| Secret | Storage | Access Method | Rotation |
|--------|---------|--------------|----------|
| RDS credentials | Secrets Manager | SDK `GetSecretValue` at startup; cached 25 min | 30-day automatic rotation |
| JWT public keys | Auth service JWKS endpoint | HTTP fetch; cached 5 min | Key rotation by auth service |
| Bedrock access | IAM task role | Default credential chain (instance metadata) | Automatic (temporary credentials) |

### 5.3 Environment Variables (Non-Secret Config)

| Variable | Purpose | Example Value |
|----------|---------|---------------|
| `AUTH_JWKS_URI` | JWKS endpoint for JWT verification | `https://auth.example.com/.well-known/jwks.json` |
| `DATABASE_SECRET_ARN` | Secrets Manager ARN for DB credentials | `arn:aws:secretsmanager:us-east-1:123456:secret:platform-api/rds` |
| `BEDROCK_REGION` | AWS region for Bedrock calls | `us-east-1` |
| `CORS_ALLOWED_ORIGINS` | Allowlisted frontend origins | `https://app.example.com` |
| `NODE_ENV` | Runtime environment | `production` |

No secret values in environment variables. Only ARNs, URIs, and non-sensitive configuration.

---

## 6. Security Headers

Since this unit is a backend API (not serving HTML), security headers are applied at the ALB/CloudFront layer for API responses:

| Header | Value | Purpose |
|--------|-------|---------|
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` | Enforce HTTPS for 1 year |
| `X-Content-Type-Options` | `nosniff` | Prevent MIME type sniffing |
| `X-Frame-Options` | `DENY` | Prevent framing of API responses |
| `Cache-Control` | `no-store` (SSE), `private, no-cache` (REST) | Prevent caching of authenticated responses |
| `X-Correlation-Id` | `<uuid>` | Distributed tracing correlation |

CORS configuration:
```typescript
app.enableCors({
  origin: process.env.CORS_ALLOWED_ORIGINS?.split(',') ?? [],
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type', 'X-Idempotency-Key', 'X-Correlation-Id'],
  exposedHeaders: ['X-Correlation-Id'],
  credentials: true,
  maxAge: 3600,
});
```

---

## 7. Audit Logging Design

### 7.1 Security Event Logging

| Event | Log Level | Fields | Trigger |
|-------|-----------|--------|---------|
| Authentication failure | WARN | `correlationId`, `reason` (expired/malformed/invalid-sig), `ip` (from ALB header) | JwtAuthGuard rejection |
| Authorization failure (ownership) | WARN | `correlationId`, `userId`, `resourceId`, `action` | OwnershipGuard rejection |
| Rate limit triggered | WARN | `correlationId`, `userId`, `endpoint`, `windowCount` | ThrottlerGuard/StreamRateLimitGuard |
| AI output filter triggered | WARN | `correlationId`, `userId`, `filterType`, `draftId` | Output filter detection |
| Secrets Manager fetch | INFO | `secretArn`, `latencyMs`, `success` | Credential retrieval |
| Secrets Manager rotation detected | INFO | `secretArn`, `previousVersion`, `newVersion` | Auth failure triggers re-fetch |

### 7.2 What Is NOT Logged

- `user_content` (cover letter text)
- `draft_content` (AI-generated text)
- `direction_notes` (user coaching guidance)
- JWT token values (only `sub` claim extracted for userId)
- Database query results containing user content
- AI prompt payloads sent to Bedrock

### 7.3 Log Structure

```json
{
  "timestamp": "2026-07-27T12:00:00.000Z",
  "level": "WARN",
  "service": "platform-api",
  "module": "cover-letter-authoring",
  "event": "auth.failure",
  "correlationId": "550e8400-e29b-41d4-a716-446655440000",
  "userId": null,
  "details": {
    "reason": "token_expired",
    "endpoint": "GET /api/v1/cover-letters/abc123"
  }
}
```

---

## 8. Compliance Controls Traceability

| Control | Requirement ID | Implementation | Verification |
|---------|---------------|----------------|--------------|
| Token verification on all endpoints | SEC-CLA-AUTH-01 | Global `JwtAuthGuard` | SEC-TEST-01..05 |
| Ownership-based access control | SEC-CLA-AUTHZ-01..05 | Repository WHERE clause + OwnershipGuard | SEC-TEST-06..11 |
| Data encryption at rest | SEC-CLA-DATA-01 | RDS `StorageEncrypted: true` | IaC verification + AWS config check |
| TLS in transit | SEC-CLA-DATA-05..08 | ALB policy + pg `sslmode=verify-full` | SEC-TEST-26 + connectivity test |
| No hardcoded secrets | SEC-CLA-SEC-01..04 | IAM roles + Secrets Manager | Static analysis + secret scanning in CI |
| Input validation | OWASP A03 | class-validator + Drizzle parameterized queries | SEC-TEST-12..17 |
| Rate limiting | SEC-CLA-AUTHZ-06..08 | ThrottlerGuard + StreamRateLimitGuard | SEC-TEST-21..23 |
| GDPR right to erasure | SEC-CLA-GDPR-01 | FK ON DELETE CASCADE | Integration test: delete user, verify zero orphans |
| AI content labeling | SEC-CLA-AI-01 | `coaching_mode`, `prompt_version` in draft metadata | Schema validation test |
| No automated decisions | SEC-CLA-AI-02 | `applyGeneratedDraft` requires explicit user action | Architectural constraint; no auto-apply code path exists |

---

## 9. Security Testing Integration

Security tests run as part of the standard Vitest suite (not a separate security-only pipeline):

```
vitest/
  unit/
    guards/
      jwt-auth.guard.spec.ts      → SEC-TEST-01..05
      throttler.guard.spec.ts     → SEC-TEST-21..23
    services/
      career-ai-adapter.spec.ts   → SEC-TEST-18..20 (prompt injection)
  integration/
    authorization.spec.ts         → SEC-TEST-06..11
    input-validation.spec.ts      → SEC-TEST-12..17
    data-protection.spec.ts       → SEC-TEST-24..26
```

CI pipeline additionally runs:
- `eslint-plugin-security` (SAST): detects `eval`, regex DoS, prototype pollution patterns
- `npm audit` / Snyk: dependency vulnerability scanning
- TypeScript `strict: true` compilation: catches null safety issues
