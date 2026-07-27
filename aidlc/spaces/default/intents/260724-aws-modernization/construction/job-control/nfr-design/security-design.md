# Security Design -- job-control

## Upstream Coverage

| Artifact | Path |
|---|---|
| Security Requirements | `construction/job-control/nfr-requirements/security-requirements.md` |
| Tech Stack Decisions | `construction/job-control/nfr-requirements/tech-stack-decisions.md` |
| Business Logic Model | `construction/job-control/functional-design/business-logic-model.md` |
| Domain Entities | `construction/job-control/functional-design/domain-entities.md` |

---

## 1. Authentication Architecture

### 1.1 User JWT Authentication (JobApplication Surface)

```
Client Request
  |
  v
ALB (TLS termination, HTTPS only)
  |
  v
NestJS Global Guard Pipeline
  |
  +---> JwtAuthGuard (@UseGuards decorator on JobApplicationController)
  |       |
  |       +---> passport-jwt Strategy
  |       |       - secretOrKeyProvider: jwks-rsa client
  |       |       - JWKS URI: https://cognito-idp.<region>.amazonaws.com/<pool-id>/.well-known/jwks.json
  |       |       - Key cache: 10-minute TTL (jwks-rsa default)
  |       |       - Algorithms: RS256
  |       |       - ignoreExpiration: false
  |       |       - audience: <app-client-id>
  |       |       - issuer: https://cognito-idp.<region>.amazonaws.com/<pool-id>
  |       |
  |       +---> Claims extraction:
  |               req.user = {
  |                 sub: jwt.sub,           // canonical actor identity
  |                 tenantId: jwt['custom:tenant_id'],
  |                 email: jwt.email,
  |                 scopes: jwt.scope?.split(' ') || []
  |               }
  |
  v
Controller method (tenant-scoped operation)
```

**Implementation Details:**

```typescript
// src/auth/strategies/jwt.strategy.ts
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(private configService: ConfigService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKeyProvider: passportJwtSecret({
        cache: true,
        rateLimit: true,
        jwksRequestsPerMinute: 5,
        jwksUri: configService.get('COGNITO_JWKS_URI'),
      }),
      issuer: configService.get('COGNITO_ISSUER'),
      audience: configService.get('COGNITO_AUDIENCE'),
      algorithms: ['RS256'],
    });
  }

  validate(payload: JwtPayload): AuthenticatedUser {
    return {
      sub: payload.sub,
      tenantId: payload['custom:tenant_id'],
      email: payload.email,
      scopes: payload.scope?.split(' ') ?? [],
    };
  }
}
```

### 1.2 Service Token Authentication (JobExecutionPort Surface)

```
Worker/Service Request
  |
  v
NestJS Guard Pipeline
  |
  +---> ServiceAuthGuard (separate strategy from user JWT)
  |       |
  |       +---> Validates: token_use === 'access'
  |       +---> Validates: scope includes required permission
  |       +---> Validates: exp <= 3600s from iat (max 1-hour token)
  |       +---> Rejects: user JWTs (token_use !== 'access' or missing service scope)
  |
  v
Execution port method (service-scoped operation)
```

**Scope Matrix:**

| Endpoint | Required Scope | Token Type |
|---|---|---|
| POST /execution/claim | `execute:jobs` | Service |
| POST /execution/progress | `execute:jobs` | Service |
| POST /execution/complete | `execute:jobs` | Service |
| POST /execution/fail | `execute:jobs` | Service |
| POST /execution/acknowledge-cancel | `execute:jobs` | Service |
| POST /jobs/interview-report | `submit:interview-report` | Service |

### 1.3 Background Process Authentication

| Process | Authentication Method | Credential Source |
|---|---|---|
| Outbox Relay | ECS Task IAM Role (SQS operations) | Default credential chain |
| Lease Expiry Reconciler | Process-local (DB operations via pool) | DB credentials from Secrets Manager |
| DLQ Reconciler | ECS Task IAM Role (SQS ReceiveMessage) + DB pool | Both |

No JWT required for internal scheduled processes. All DB access uses the shared connection pool authenticated at task startup via Secrets Manager credentials.

---

## 2. Encryption Design

### 2.1 Encryption at Rest

| Resource | Method | Key | Rotation |
|---|---|---|---|
| RDS PostgreSQL | AES-256 via RDS encryption | AWS-managed `aws/rds` KMS key | Automatic (AWS-managed) |
| SQS FIFO queues (3 main + 3 DLQ) | SSE-SQS | AWS-managed `aws/sqs` KMS key | Automatic |
| S3 large payload bucket | SSE-S3 (AES-256) | S3-managed | Automatic |
| CloudWatch Logs | Default encryption | AWS-managed | Automatic |

**CDK Configuration:**

```typescript
// RDS encryption
const dbInstance = new rds.DatabaseInstance(this, 'JobControlDb', {
  storageEncrypted: true,
  // aws/rds KMS key used by default when storageEncrypted=true
});

// SQS encryption
const jobQueue = new sqs.Queue(this, 'UrlImportQueue', {
  fifo: true,
  encryption: sqs.QueueEncryption.SQS_MANAGED,
});

// S3 encryption
const payloadBucket = new s3.Bucket(this, 'JobPayloads', {
  encryption: s3.BucketEncryption.S3_MANAGED,
  lifecycleRules: [{ expiration: Duration.days(7) }],
});
```

### 2.2 Encryption in Transit

| Path | Protocol | Configuration |
|---|---|---|
| Client to ALB | TLS 1.2+ | ALB HTTPS listener, `ELBSecurityPolicy-TLS13-1-2-2021-06` |
| ALB to ECS task | HTTP (internal VPC, private subnet) | ALB target group health check on port 3000 |
| ECS to RDS | TLS 1.2+ | `sslmode=verify-full`, RDS CA bundle |
| ECS to SQS | HTTPS (AWS SDK default) | VPC endpoint, port 443 |
| ECS to S3 | HTTPS (AWS SDK default) | Gateway endpoint |
| ECS to Secrets Manager | HTTPS | VPC endpoint, port 443 |

**Drizzle/pg Connection Config:**

```typescript
const pool = new Pool({
  host: secrets.dbHost,
  port: secrets.dbPort,
  database: secrets.dbName,
  user: secrets.dbUser,
  password: secrets.dbPassword,
  ssl: {
    rejectUnauthorized: true,
    ca: fs.readFileSync('/app/certs/rds-ca-bundle.pem'),
  },
  min: 5,
  max: 20,
  idleTimeoutMillis: 30000,
});
```

---

## 3. Input Validation Strategy

### 3.1 Validation Pipeline

```
HTTP Request
  |
  v
NestJS ValidationPipe (global)
  |  - transform: true
  |  - whitelist: true (strip unknown properties)
  |  - forbidNonWhitelisted: true (reject unknown properties)
  |  - exceptionFactory: custom (maps to error envelope)
  |
  v
class-validator decorators on DTO classes
  |  - @IsUUID(), @IsString(), @MaxLength(), @IsIn()
  |  - @ValidateNested() for payload sub-objects
  |  - @IsNotEmpty(), @IsOptional()
  |
  v
Custom validators (domain-specific)
  |  - PayloadSizeValidator: rejects body > 256 KB
  |  - JsonDepthValidator: rejects nesting > 20 levels
  |  - NullByteValidator: rejects \x00 in strings
  |  - IdempotencyKeyFormatValidator: alphanumeric + dash/underscore, max 255 chars
  |
  v
Controller method (validated DTO)
```

### 3.2 DTO Examples

```typescript
// src/jobs/dto/submit-job.dto.ts
export class SubmitJobDto {
  @IsUUID('4')
  jobId: string;

  @IsIn(['IMPORT_JOB_POSTING_URL', 'NORMALIZE_RESUME', 'GENERATE_TARGET_RESUME',
         'GENERATE_PORTFOLIO', 'GENERATE_SHOWCASE', 'INTERVIEW_REPORT'])
  jobType: JobType;

  @IsString()
  @MaxLength(255)
  @Matches(/^[a-zA-Z0-9_-]+$/)
  idempotencyKey: string;

  @IsObject()
  @ValidateNested()
  @Type(() => JobPayloadDto, { discriminator: { property: 'jobType', subTypes: [...] } })
  payload: JobPayload;

  @IsOptional()
  @IsIn(['LOW', 'NORMAL', 'HIGH', 'CRITICAL'])
  priority?: Priority;
}
```

### 3.3 Payload Size Enforcement

| Check | Limit | Enforcement Point |
|---|---|---|
| HTTP body size | 512 KB (Express `json` middleware) | Before parsing |
| Validated payload JSONB | 256 KB serialized | Custom validator after parse |
| JSON nesting depth | 20 levels max | Custom validator |
| String field lengths | Per-field @MaxLength decorators | class-validator |
| Array field lengths | Per-field @ArrayMaxSize decorators | class-validator |

---

## 4. Secrets Management

### 4.1 Architecture

```
Secrets Manager                      SSM Parameter Store
  |                                    |
  +-- /job-control/db-credentials      +-- /job-control/config/queue-url-import
  |     (username, password, host,     +-- /job-control/config/queue-resume-normalize
  |      port, database)               +-- /job-control/config/queue-ai-generation
  |     Rotation: 30-day Lambda        +-- /job-control/config/cognito-jwks-uri
  |                                    +-- /job-control/config/cognito-issuer
  v                                    +-- /job-control/config/cognito-audience
ECS Task Definition
  |
  +-- secrets: (injected as env vars at container start from Secrets Manager)
  +-- environment: (non-secret config from SSM resolved by CDK)
```

### 4.2 Credential Lifecycle

| Secret | Storage | Rotation | Access Method |
|---|---|---|---|
| DB credentials | Secrets Manager | 30-day automatic rotation via Lambda | ECS task startup injection |
| Cognito JWKS | Public endpoint (no secret) | Key rotation via JWKS re-fetch (10 min cache) | jwks-rsa library |
| SQS queue URLs | SSM Parameter Store | Manual (infrastructure change) | Read at startup, cached |
| ECS Task IAM credentials | Instance metadata (task role) | Auto-rotated by STS (short-lived) | Default credential chain |

### 4.3 Rotation Handling

```typescript
// src/config/secrets.provider.ts
@Injectable()
export class SecretsProvider implements OnModuleInit {
  private dbCredentials: DbCredentials;

  async onModuleInit() {
    this.dbCredentials = await this.fetchDbCredentials();
  }

  private async fetchDbCredentials(): Promise<DbCredentials> {
    const client = new SecretsManagerClient({});
    const response = await client.send(
      new GetSecretValueCommand({
        SecretId: '/job-control/db-credentials',
      })
    );
    return JSON.parse(response.SecretString!);
  }

  // Pool reconnection on auth failure triggers credential re-fetch
  async handleConnectionError(error: Error): Promise<DbCredentials> {
    if (error.message.includes('authentication failed')) {
      this.dbCredentials = await this.fetchDbCredentials();
      return this.dbCredentials;
    }
    throw error;
  }
}
```

---

## 5. Audit Logging Design

### 5.1 Append-Only Event Log (Database)

All state transitions recorded in `job_event_log` table (INV-10: no UPDATE or DELETE permitted).

| Field | Content |
|---|---|
| event_id | UUID v4 |
| job_id | FK to async_job |
| event_type | Enum: job.created, job.queued, job.running, job.completed, job.failed, job.cancelled, job.cancel_requested, job.lease_expired_requeued, dlq.record.created, outbox.relay_failure |
| from_status | Previous state (null for creation) |
| to_status | New state |
| actor | JWT sub (user), service principal name (service), or 'SYSTEM' (reconciler) |
| actor_type | USER, SERVICE, SYSTEM, OPERATOR |
| correlation_id | Request correlation ID for distributed tracing |
| detail | JSONB metadata (reason codes, timing, NOT payload content) |
| occurred_at | Timestamp of transition |

### 5.2 Structured Application Logs (CloudWatch)

```typescript
// Log format (JSON structured)
{
  "level": "INFO",
  "timestamp": "2026-07-27T10:30:00.000Z",
  "correlationId": "req-abc-123",
  "traceId": "1-abc-def",
  "spanId": "span-456",
  "service": "job-control",
  "operation": "submitJob",
  "jobId": "uuid-...",
  "jobType": "NORMALIZE_RESUME",
  "tenantId": "tenant-uuid",
  "statusCode": 202,
  "durationMs": 18,
  "message": "Job submitted successfully"
  // NEVER includes: payload body, result body, credentials, PII
}
```

### 5.3 Security Event Logging

| Event | Log Level | Content |
|---|---|---|
| Authentication failure (invalid/expired token) | WARN | correlationId, reason (INVALID_SIGNATURE, TOKEN_EXPIRED, INVALID_AUDIENCE), source IP |
| Authorization failure (wrong tenant, missing scope) | WARN | correlationId, actor sub, attempted resource, required scope |
| Rate limit triggered | WARN | tenantId, endpoint, current rate, limit |
| Circuit breaker state change | WARN | component, from_state, to_state, failure_count |
| DLQ record created | ERROR | jobId, jobType, failure_reason, attempt_count |

---

## 6. Authorization Enforcement Layers

### 6.1 Defense in Depth

```
Layer 1: API Gateway / ALB
  - Rate limiting per tenant (100 RPS)
  - TLS enforcement
  - HTTP method filtering

Layer 2: NestJS Guards (application)
  - JwtAuthGuard: token validity (signature, expiry, audience, issuer)
  - ServiceAuthGuard: service token scope validation
  - RolesGuard: scope-based access control (@Roles decorator)

Layer 3: Application Logic (service layer)
  - Tenant scoping: every query includes WHERE tenant_id = :authenticated_tenant_id
  - Ownership check: cancel requires actor_subject match or admin:jobs scope
  - Lease validation: execution port requires matching lease_token

Layer 4: Database (PostgreSQL role)
  - job_control_app_role: INSERT/UPDATE/SELECT on job tables; INSERT/SELECT on event_log
  - No DELETE on job_event_log (INV-10)
  - No DDL permissions
  - No access to tables owned by other modules
```

### 6.2 Tenant Isolation Implementation

```typescript
// src/jobs/repositories/job.repository.ts
@Injectable()
export class JobRepository {
  async findByIdForTenant(jobId: string, tenantId: string): Promise<AsyncJob | null> {
    const result = await this.db
      .select()
      .from(asyncJob)
      .where(and(
        eq(asyncJob.jobId, jobId),
        eq(asyncJob.tenantId, tenantId)  // ALWAYS scoped
      ))
      .limit(1);

    return result[0] ?? null;
    // Returns null (404) for cross-tenant access -- not 403 (prevents enumeration)
  }

  async listForTenant(tenantId: string, filters: ListFilters): Promise<AsyncJob[]> {
    return this.db
      .select()
      .from(asyncJob)
      .where(and(
        eq(asyncJob.tenantId, tenantId),  // ALWAYS scoped
        ...this.buildFilterConditions(filters)
      ))
      .orderBy(desc(asyncJob.createdAt))
      .limit(filters.pageSize)
      .offset(filters.offset);
  }
}
```

---

## 7. Network Security Architecture

```
Internet
  |
  v
ALB (public subnet, HTTPS:443 only)
  |  - Security Group: inbound 443 from 0.0.0.0/0
  |  - HTTP:80 -> 301 redirect to HTTPS
  |
  v
ECS Tasks (private subnet, no public IP)
  |  - Security Group: inbound 3000 from ALB SG only
  |  - Egress: restricted to specific destinations
  |
  +---> RDS (isolated subnet)
  |       - SG: inbound 5432 from ECS task SG only
  |       - No internet route
  |
  +---> SQS VPC Endpoint (interface type)
  |       - Private DNS enabled
  |       - SG: inbound 443 from ECS task SG
  |
  +---> S3 Gateway Endpoint
  |       - Route table entry, no SG needed
  |
  +---> Secrets Manager VPC Endpoint
  |       - SG: inbound 443 from ECS task SG
  |
  +---> CloudWatch/X-Ray VPC Endpoints
          - SG: inbound 443 from ECS task SG
```

**ECS Task Egress Rules (explicit allowlist):**

| Destination | Port | Protocol | Purpose |
|---|---|---|---|
| RDS SG | 5432 | TCP | Database queries |
| SQS VPC Endpoint SG | 443 | TCP | Queue operations |
| S3 Gateway Endpoint | 443 | TCP | Large payload storage |
| Secrets Manager VPC Endpoint SG | 443 | TCP | Credential fetch at startup |
| CloudWatch VPC Endpoint SG | 443 | TCP | Logs and metrics |
| X-Ray VPC Endpoint SG | 443 | TCP | Trace export |

No unrestricted egress (0.0.0.0/0) rule.

---

## 8. Error Response Sanitization

### 8.1 Global Exception Filter

```typescript
// src/common/filters/http-exception.filter.ts
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse();
    const correlationId = ctx.getRequest().correlationId;

    const { status, code, message } = this.mapException(exception);

    // NEVER expose: stack traces, SQL errors, internal paths, dependency names
    response.status(status).json({
      error: {
        code,           // Stable machine-readable code (e.g., VALIDATION_ERROR, NOT_FOUND)
        message,        // Safe human-readable message
        correlationId,  // For support lookup
      },
      timestamp: new Date().toISOString(),
    });
  }

  private mapException(exception: unknown): { status: number; code: string; message: string } {
    if (exception instanceof HttpException) {
      return this.mapHttpException(exception);
    }
    if (exception instanceof QueryFailedError) {
      // Map ALL DB errors to generic error -- never expose SQL
      return { status: 500, code: 'INTERNAL_ERROR', message: 'An internal error occurred' };
    }
    // Default: generic 500
    return { status: 500, code: 'INTERNAL_ERROR', message: 'An internal error occurred' };
  }
}
```

### 8.2 Error Code Catalog

| HTTP Status | Error Code | Condition |
|---|---|---|
| 401 | MISSING_TOKEN | No Authorization header |
| 401 | TOKEN_EXPIRED | JWT exp claim in past |
| 401 | INVALID_SIGNATURE | JWT signature verification failed |
| 401 | INVALID_AUDIENCE | JWT aud does not match |
| 403 | INSUFFICIENT_SCOPE | Missing required scope |
| 403 | LEASE_TOKEN_MISMATCH | Execution port: wrong lease token |
| 404 | NOT_FOUND | Job not found (or cross-tenant) |
| 409 | VERSION_MISMATCH | CAS conflict |
| 409 | WRONG_STATE | Invalid state transition |
| 409 | TERMINAL_STATE | Job already in terminal state |
| 413 | PAYLOAD_TOO_LARGE | Payload exceeds 256 KB |
| 422 | VALIDATION_ERROR | Input validation failed |
| 429 | RATE_LIMITED | Tenant rate limit exceeded |
| 500 | INTERNAL_ERROR | All unclassified errors |
| 503 | DB_UNAVAILABLE | Circuit breaker open |

---

## 9. Compliance Controls Traceability

| Control | Requirement ID | Implementation | Verification Method |
|---|---|---|---|
| Tenant isolation | SEC-JC-AUTHZ-01 | WHERE tenant_id on all queries | Integration test: cross-tenant access returns 404 |
| JWT validation | SEC-JC-AUTH-01~04 | passport-jwt + jwks-rsa | Unit test: expired/invalid/wrong-aud tokens rejected |
| Service auth separation | SEC-JC-AUTH-05~07 | Separate ServiceAuthGuard | Integration test: user JWT on execution port returns 403 |
| Encryption at rest | SEC-JC-DATA-01~03 | RDS/SQS/S3 encryption config | Infrastructure test: describe-db-instances, GetQueueAttributes |
| Encryption in transit | SEC-JC-DATA-05~07 | TLS 1.2+ on all paths | openssl s_client verification; pg_stat_ssl |
| No secrets in code | SEC-JC-SEC-02 | Secrets Manager + pre-commit hooks | gitleaks scan; `grep -r password` returns 0 |
| Least privilege IAM | SEC-JC-AUTHZ-05 | CDK IAM policy with explicit ARNs | IAM policy simulator |
| DB role separation | SEC-JC-AUTHZ-06 | PostgreSQL GRANT statements | SQL permission test: DELETE on event_log denied |
| Audit trail | INV-10, SEC-JC-DATA-09 | Append-only job_event_log | DB role test: UPDATE/DELETE denied; detail field < 4 KB |
| No PII in logs | SEC-JC-DATA-08 | Log level gating; structured logs | Production log grep for payload content = 0 |
| Error sanitization | SEC-JC-DATA-10 | GlobalExceptionFilter | Trigger SQL error; verify no SQL in response |
| OWASP A03 (Injection) | N/A | Drizzle parameterized queries | SAST scan; code review: no raw SQL concatenation |
| Synthetic data only | SEC-JC-COMPL-01 | Test data factories | CI PII pattern scan on fixtures |
