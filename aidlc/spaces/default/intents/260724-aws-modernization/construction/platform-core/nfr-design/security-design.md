# Security Design — platform-core

## Upstream Coverage

- Consumes: `construction/platform-core/nfr-requirements/security-requirements.md` (authentication, authorization, data protection, network security, secrets, STRIDE)
- Consumes: `construction/platform-core/nfr-requirements/tech-stack-decisions.md` §2.2 (Passport, jwks-rsa), §2.3 (class-validator), §4.2 (Cognito), §4.4 (Secrets Manager + SSM)
- Consumes: `construction/platform-core/functional-design/business-logic-model.md` §2 (request pipeline), §3 (auth workflows)
- Consumes: `construction/platform-core/functional-design/domain-entities.md` §2.1 (JWKS cache spec), §2.2 (users table lifecycle)

---

## 1. Authentication Architecture

### 1.1 JWT Verification Pipeline (NestJS Guard)

```
┌─────────────────────────────────────────────────────────────────────────┐
│                         AuthGuard (Global)                                │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                          │
│  1. TokenExtractor                                                       │
│     └─ Extract Bearer token from Authorization header                    │
│     └─ Missing → AUTH_TOKEN_MISSING (401)                                │
│                                                                          │
│  2. D2BootstrapJwtVerifier                                               │
│     ├─ Decode header (no verify) → validate alg == RS256                 │
│     ├─ JwksCacheService.getKey(kid)                                      │
│     │    ├─ In-memory Map<kid, RsaPublicKey>                             │
│     │    ├─ TTL: 3600s / Grace: 600s / Single-flight refresh             │
│     │    └─ Circuit breaker: 3 failures/30s → OPEN 60s → HALF-OPEN      │
│     ├─ RS256 signature verification (jsonwebtoken library)               │
│     └─ Claims validation (iss, aud, exp, token_use, sub)                 │
│                                                                          │
│  3. IdentityMappingService                                               │
│     ├─ Redis cache check: GET identity:{cognito_sub}                     │
│     │    └─ Hit: deserialize {userId, status, roles}                     │
│     │    └─ Miss: PostgreSQL upsert + Redis SET with 300s TTL            │
│     └─ Status gate: SUSPENDED/DELETED → ACCESS_RESOURCE_FORBIDDEN (403)  │
│                                                                          │
│  4. RequestContext attachment                                             │
│     └─ Principal + correlationId + UserIdentity on request object        │
│                                                                          │
└─────────────────────────────────────────────────────────────────────────┘
```

### 1.2 JWKS Cache Implementation

| Component | Implementation Detail |
|---|---|
| Storage | `Map<string, { key: RsaPublicKey; fetchedAt: number }>` in `JwksCacheService` singleton |
| TTL check | `Date.now() - entry.fetchedAt < TTL_MS (3_600_000)` |
| Grace check | `Date.now() - lastSuccessfulFetch < (TTL_MS + GRACE_MS (600_000))` |
| Single-flight | Promise coalescing via stored `refreshPromise: Promise<void> | null` field |
| Max keys | Reject JWKS response if `keys.length > 10` (log + keep stale cache) |
| KID validation | `/^[a-zA-Z0-9-]{1,64}$/` regex before cache insertion |
| Circuit breaker integration | After 3 fetch failures in 30s: stop fetching, serve stale cache, emit `jwks.circuit_breaker.state_change` metric |

### 1.3 Passport Strategy Configuration

```typescript
// JwtStrategy configuration in AuthModule
{
  jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
  secretOrKeyProvider: (request, rawJwtToken, done) => {
    const decoded = jwt.decode(rawJwtToken, { complete: true });
    if (decoded?.header?.alg !== 'RS256') return done(new UnauthorizedException('AUTH_TOKEN_INVALID'));
    jwksCacheService.getKey(decoded.header.kid)
      .then(key => done(null, key))
      .catch(err => done(err));
  },
  algorithms: ['RS256'],  // ONLY RS256 accepted
  issuer: `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`,
  audience: cognitoClientIds,  // Array of valid app client IDs
  clockTolerance: 0,  // Zero clock skew per security-requirements.md
  ignoreExpiration: false,
}
```

---

## 2. Authorization Architecture

### 2.1 RBAC Enforcement Layers

```
┌─────────────────────────────────────────────────────────────┐
│ Layer 1: Global AuthGuard (mandatory for all /api/* routes) │
│   - JWT verified, Principal resolved, status checked         │
├─────────────────────────────────────────────────────────────┤
│ Layer 2: RoleGuard (decorator-driven, per-controller)        │
│   - @Roles('ADMIN') → checks principal.roles includes role   │
│   - Deny-by-default: route without @Public() requires auth   │
├─────────────────────────────────────────────────────────────┤
│ Layer 3: ResourceAuthorizationService (per-service-method)   │
│   - authorizeOwnedResource(ctx, action, resourceRef)         │
│   - ADMIN/OPERATOR bypass ownership check                    │
│   - Non-owner → ACCESS_RESOURCE_FORBIDDEN (403)              │
├─────────────────────────────────────────────────────────────┤
│ Layer 4: Data-Level Filtering (repository WHERE clauses)     │
│   - notifications: WHERE recipient_id = principal.subject    │
│   - profiles: WHERE visibility = 'PUBLIC' OR user_id = self  │
│   - No data content leaked in 403 responses                  │
└─────────────────────────────────────────────────────────────┘
```

### 2.2 Role Derivation

Roles are NEVER client-settable. Derivation chain:

1. Cognito User Pool assigns user to groups (`admin`, `operator`) via admin API or sign-up trigger
2. JWT `cognito:groups` claim carries group names
3. `D2BootstrapJwtVerifier` maps groups to application roles: `admin` → `ADMIN`, `operator` → `OPERATOR`, absence → `USER`
4. Roles stored in `RequestContext.principal.roles` for downstream guards

### 2.3 Authorization Audit Events

Every authorization decision emits a structured event via `AuditService`:

```typescript
interface AuthorizationAuditEvent {
  timestamp: string;          // ISO 8601
  correlationId: string;      // From AsyncLocalStorage
  traceId: string;            // OpenTelemetry trace
  principal: {
    subject: string;          // Internal user UUID
    roles: string[];
  };
  action: string;             // e.g., 'profile:update', 'post:delete'
  resourceType: string;       // e.g., 'community_post', 'user_profile'
  resourceId: string;         // UUID of target resource
  decision: 'GRANTED' | 'DENIED';
  reason: string;             // e.g., 'OWNER', 'ADMIN_OVERRIDE', 'NOT_OWNER'
}
```

Events are written to structured JSON logs (CloudWatch Logs) via the TelemetryModule. No separate audit database in this unit.

---

## 3. Encryption Design

### 3.1 Encryption in Transit

| Boundary | Protocol | Implementation |
|---|---|---|
| Client → CloudFront | TLS 1.2+ (prefer 1.3) | CloudFront TLS policy `TLSv1.2_2021`; ACM certificate with auto-renewal |
| CloudFront → ALB | TLS 1.2+ | ALB HTTPS listener; ACM certificate; CloudFront custom origin SSL |
| ALB → ECS Task | HTTP (plaintext) | VPC-internal; ALB SG → ECS SG on port 3001 only; no cross-VPC transit |
| ECS → RDS | TLS 1.2+ | `pg` driver: `ssl: { rejectUnauthorized: true, ca: rdsCABundle }` (`sslmode=verify-full`) |
| ECS → ElastiCache | TLS 1.2+ | `ioredis`: `tls: { rejectUnauthorized: true }` + AUTH token |
| ECS → Cognito JWKS | HTTPS | Native `fetch` with certificate validation (Node.js default) |
| ECS → SQS | HTTPS | AWS SDK v3 default HTTPS transport via VPC endpoint |

### 3.2 Encryption at Rest

| Resource | Mechanism | Key | Rotation |
|---|---|---|---|
| RDS PostgreSQL | AES-256 via KMS | AWS-managed CMK `aws/rds` | Annual automatic rotation |
| ElastiCache Redis | At-rest encryption | AWS-managed CMK `aws/elasticache` | Managed by AWS |
| S3 (avatar/assets) | SSE-S3 (AES-256) | AWS-managed | Automatic |
| ECS task filesystem | Ephemeral (no persistent state) | N/A | N/A |
| CloudWatch Logs | SSE with service key | AWS-managed | Automatic |

### 3.3 Sensitive Field Handling

Fields NEVER appearing in logs, traces, or error responses:

- `authorization` header value
- JWT token body (decoded claims in raw form)
- `email` field value
- `display_name` field value
- Database credentials
- Redis AUTH token
- Any field matching `/password|secret|token|key/i` in request/response bodies

Implementation: OpenTelemetry `SpanProcessor` custom attribute scrubber + Winston/Pino log transport redaction.

---

## 4. Input Validation Strategy

### 4.1 Validation Pipeline (class-validator + class-transformer)

```typescript
// Global ValidationPipe configuration (main.ts)
app.useGlobalPipes(new ValidationPipe({
  whitelist: true,                    // Strip unknown properties
  forbidNonWhitelisted: false,        // Don't error on extra fields; just strip
  transform: true,                    // Transform plain objects to DTO instances
  transformOptions: {
    enableImplicitConversion: false,  // Require explicit @Type() decorators
  },
  exceptionFactory: (errors) => new AppValidationException(errors),
}));
```

### 4.2 DTO Validation Examples

```typescript
// Profile update DTO with business constraint validation
class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  bio?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  headline?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  skills?: string[];

  @IsOptional()
  @ValidateNested()
  @Type(() => SocialLinksDto)
  socialLinks?: SocialLinksDto;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(80)
  careerYears?: number;
}
```

### 4.3 Request Size Limits

| Limit | Value | Enforcement Point |
|---|---|---|
| Request body | 1 MB | `express.json({ limit: '1mb' })` in NestJS bootstrap |
| URL length | 2048 chars | Express default + ALB limit |
| Query string params | 50 per request | Custom NestJS interceptor |
| Array fields (skills, tags) | Per-field max (50, 10) | class-validator `@ArrayMaxSize()` |
| String fields | Per-field max (5000, 2000, 1000) | class-validator `@MaxLength()` |
| Pagination limit | Max 50 items | `@Max(50)` on limit DTO field |

### 4.4 SQL Injection Prevention

- All database queries via Drizzle ORM parameterized query builder — no string interpolation
- Raw SQL (for `ON CONFLICT`, CAS patterns) uses positional `$1, $2` parameters
- `class-validator` whitelist ensures only declared DTO fields reach service layer
- JSONB fields stored via Drizzle `jsonb()` column type with TypeScript type assertions

---

## 5. Security Headers (Helmet)

Applied globally via `helmet` middleware in NestJS bootstrap:

```typescript
app.use(helmet({
  strictTransportSecurity: {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true,
  },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'none'"],
      frameAncestors: ["'none'"],
    },
  },
  xContentTypeOptions: true,       // nosniff
  xFrameOptions: { action: 'deny' },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  permissionsPolicy: {
    features: { camera: [], microphone: [], geolocation: [] },
  },
}));
```

Additional custom headers:

| Header | Value | Note |
|---|---|---|
| `X-XSS-Protection` | `0` | Disabled; CSP is the defense |
| `X-Request-Id` | `{correlationId}` | For client-side debugging correlation |
| `Cache-Control` | Per-endpoint (see performance-design) | Prevent caching of authenticated responses |

---

## 6. Secrets Management

### 6.1 Runtime Secret Injection Flow

```
┌─────────────────────────┐      ┌─────────────────────────────┐
│   ECS Task Definition    │      │     AWS Secrets Manager      │
│                          │      │                              │
│  secrets:                │─────→│  platform-core/db-credentials│
│    DB_USER               │      │  platform-core/redis-auth    │
│    DB_PASSWORD           │      └─────────────────────────────┘
│    REDIS_AUTH_TOKEN      │
│                          │      ┌─────────────────────────────┐
│  environment:            │      │   SSM Parameter Store         │
│    COGNITO_USER_POOL_ID  │─────→│  /platform-core/cognito-pool │
│    COGNITO_CLIENT_IDS    │      │  /platform-core/cognito-ids  │
│    SQS_QUEUE_URL         │      │  /platform-core/sqs-url      │
│    OTEL_ENDPOINT         │      │  /platform-core/otel-endpoint│
└─────────────────────────┘      └─────────────────────────────┘
```

### 6.2 Credential Refresh on Rotation

When Secrets Manager rotates PostgreSQL or Redis credentials (90-day cycle):

1. Rotation Lambda creates new credentials in the target service
2. Secrets Manager updates the secret value
3. Platform-core's `pg` pool encounters auth failure on next connection attempt
4. Connection error handler triggers `ConfigService.refreshSecret('db-credentials')`
5. New connection pool created with refreshed credentials; old pool drained
6. Zero-downtime: in-flight requests on existing connections complete; new requests use new pool

Implementation: `@nestjs/config` with custom `SecretsManagerConfigSource` that caches locally and refreshes on connection auth failures.

### 6.3 IAM Least-Privilege (ECS Task Role)

```json
{
  "Effect": "Allow",
  "Action": ["secretsmanager:GetSecretValue"],
  "Resource": [
    "arn:aws:secretsmanager:{region}:{account}:secret:platform-core/db-credentials-*",
    "arn:aws:secretsmanager:{region}:{account}:secret:platform-core/redis-auth-*"
  ]
}
```

```json
{
  "Effect": "Allow",
  "Action": ["ssm:GetParameter", "ssm:GetParameters"],
  "Resource": [
    "arn:aws:ssm:{region}:{account}:parameter/platform-core/*"
  ]
}
```

No `secretsmanager:CreateSecret`, `PutSecretValue`, or `DeleteSecret` permissions on the task role.

---

## 7. Audit Logging Design

### 7.1 Audit Event Categories

| Category | Events | Retention | Destination |
|---|---|---|---|
| Authentication | Token verified, token rejected (by error code), identity mapped | 90 days | CloudWatch Logs (structured JSON) |
| Authorization | Resource access granted/denied (by rule ID) | 90 days | CloudWatch Logs |
| Data mutation | Profile create/update, post create/update/delete, like/unlike, squad operations | 90 days | CloudWatch Logs |
| Admin actions | User suspend/reactivate/delete, post moderation, system notification | 1 year | CloudWatch Logs + CloudWatch Metric (counter) |
| Security events | Rate limit triggered, circuit breaker state change, JWKS refresh | 90 days | CloudWatch Logs + CloudWatch Alarm |

### 7.2 Structured Log Format

```json
{
  "timestamp": "2026-07-27T12:00:00.000Z",
  "level": "info",
  "category": "authorization",
  "correlationId": "550e8400-e29b-41d4-a716-446655440000",
  "traceId": "abc123def456",
  "userId": "user-uuid-here",
  "action": "post:delete",
  "resourceType": "community_post",
  "resourceId": "post-uuid-here",
  "decision": "GRANTED",
  "reason": "ADMIN_OVERRIDE",
  "durationMs": 3,
  "service": "platform-core",
  "version": "1.0.0"
}
```

### 7.3 Security Event Alarms

| Alarm | Metric | Threshold | Action |
|---|---|---|---|
| Auth failure spike | `auth.errors.total` | > 50 in 5 minutes | CloudWatch SNS notification |
| Authorization denial spike | `authz.denied.total` | > 20 in 5 minutes | CloudWatch SNS notification |
| Admin action outside business hours | `admin.action.total` | Any event 00:00-06:00 KST | CloudWatch SNS notification |
| Rate limit activation | `ratelimit.triggered.total` | > 100 in 5 minutes | CloudWatch metric (investigation) |

---

## 8. Rate Limiting Implementation

### 8.1 Architecture

Rate limiting uses Redis-backed sliding window counters via a custom NestJS guard:

```typescript
@Injectable()
class RateLimitGuard implements CanActivate {
  constructor(
    private readonly redis: RedisService,
    private readonly configService: ConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const key = this.buildKey(request);  // IP-based or user-based
    const limit = this.getLimit(request);
    const window = this.getWindow(request);

    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.expire(key, window);

    if (count > limit) {
      throw new TooManyRequestsException(window);
    }
    return true;
  }
}
```

### 8.2 Fallback When Redis Unavailable

When Redis circuit breaker is OPEN, rate limiting becomes permissive (allows all requests). This is an acceptable degradation because:
- ALB connection limiting provides a coarse global cap (200 RPS)
- Cognito itself rate-limits authentication attempts
- The permissive window is short (Redis recovery typically < 30s)

---

## 9. CORS Configuration

```typescript
app.enableCors({
  origin: (origin, callback) => {
    const allowed = configService.get<string[]>('CORS_ALLOWED_ORIGINS');
    if (!origin || allowed.includes(origin)) {
      callback(null, true);
    } else {
      callback(new ForbiddenException('CORS_ORIGIN_REJECTED'));
    }
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type', 'X-Correlation-Id', 'X-Request-Id'],
  credentials: true,
  maxAge: 86400,
});
```

Wildcard `*` is NEVER set. Origins are loaded from SSM Parameter Store at startup.

---

## 10. Compliance Controls Traceability

| OWASP | Control | Implementation Reference |
|---|---|---|
| A01 | Server-side RBAC | §2.1 RoleGuard + ResourceAuthorizationService |
| A02 | TLS + KMS | §3.1 transit encryption + §3.2 at-rest |
| A03 | Parameterized queries | §4.4 Drizzle ORM + class-validator whitelist |
| A04 | Threat model | security-requirements.md §7 STRIDE |
| A05 | Helmet + IaC | §5 Helmet config + minimal CORS |
| A06 | Dependency scanning | CI pipeline: `npm audit` + Trivy container scan |
| A07 | Cognito + JWKS | §1 JWT verification pipeline |
| A08 | Immutable artifacts | ECS task definition with image digest |
| A09 | Structured audit | §7 Audit logging + CloudWatch alarms |
| A10 | No user-controlled fetch | No outbound HTTP initiated by user input |
