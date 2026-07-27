# Security Design — ai-jobs (U5)

## Upstream Coverage

- Consumes: `construction/ai-jobs/nfr-requirements/security-requirements.md` (authentication, authorization, data protection, network, secrets, compliance, STRIDE)
- Consumes: `construction/ai-jobs/nfr-requirements/tech-stack-decisions.md` (TypeScript/Node.js 20, ECS Fargate, AWS SDK v3, Zod validation)
- Consumes: `construction/ai-jobs/functional-design/business-logic-model.md` (SQS consumer architecture, handler flow)
- Consumes: `construction/ai-jobs/functional-design/domain-entities.md` (JobCommand, JobLease, AppError, ServicePrincipal)

---

## 1. Authentication Architecture

### 1.1 Service Identity — IAM Task Role

ai-jobs authenticates exclusively via an ECS Fargate task role. There are zero long-lived credentials, zero API keys, and zero user-facing authentication surfaces.

```
┌─────────────────────────────────────────────────────────────────┐
│  ECS Fargate Task: ai-job-worker                                │
│                                                                 │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │ IAM Task Role: ai-job-worker-task-role                    │  │
│  │                                                           │  │
│  │  STS Session Credentials (auto-rotated ~12h)              │  │
│  │  ├─ Used by: AWS SDK v3 (SQS, Bedrock, DynamoDB, S3)     │  │
│  │  └─ Injected: ECS container credential provider (169.254) │  │
│  └───────────────────────────────────────────────────────────┘  │
│                                                                 │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │ ServicePrincipal (runtime identity object)                │  │
│  │  service_name: "ai-job-worker"                            │  │
│  │  worker_id: "{cluster}:{task_id}"                         │  │
│  │  scopes: ["execute:jobs"]                                 │  │
│  │  iam_role_arn: task role ARN                              │  │
│  └───────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
```

**Implementation Details**:

| Aspect | Design |
|---|---|
| Credential provider | `@aws-sdk/credential-provider-node` (default chain); resolves ECS container credentials endpoint automatically |
| Credential refresh | AWS SDK v3 handles token refresh transparently; no application code needed |
| Identity validation | U2 verifies caller role ARN via IAM SigV4 on every `JobExecutionPort` call |
| Worker ID construction | `${ECS_CLUSTER}:${ECS_TASK_ARN.split('/').pop()}` — set once at process boot, immutable |
| Scope assertion | `execute:jobs` hardcoded in ServicePrincipal; U2 validates scope before granting lease |

### 1.2 Downstream Authentication — IAM SigV4 to U2

Every HTTP call to U2's JobExecutionPort (claim, progress, complete, fail) uses IAM Signature V4 signing:

```typescript
// Implementation: HttpJobExecutionPortAdapter
import { SignatureV4 } from '@smithy/signature-v4';
import { Sha256 } from '@aws-crypto/sha256-js';

const signer = new SignatureV4({
  credentials: fromNodeProviderChain(),
  region: config.awsRegion,
  service: 'execute-api', // or custom service name if internal ALB
  sha256: Sha256,
});

// Every request signed before dispatch
const signedRequest = await signer.sign(httpRequest);
```

### 1.3 Zero Inbound Authentication Surface

ai-jobs exposes zero TCP listeners. Enforcement is multi-layered:

| Layer | Control |
|---|---|
| Code | ESLint rule banning `createServer`, `.listen()`, `Hono`, `express`, `fastify` imports |
| Dependency | No web framework in `package.json` dependencies |
| Network | Security group has zero inbound rules |
| Container | Health check via CMD script, not HTTP |
| CI | Static analysis gate: grep for listener patterns in built artifact |

---

## 2. Authorization Design

### 2.1 IAM Policy Document (CDK Construct)

```typescript
// infra/constructs/ai-job-worker-role.ts
const taskRole = new iam.Role(this, 'AiJobWorkerTaskRole', {
  assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
  roleName: 'ai-job-worker-task-role',
});

// ALLOW: Minimum required permissions
taskRole.addToPolicy(new iam.PolicyStatement({
  sid: 'SQSConsume',
  effect: iam.Effect.ALLOW,
  actions: ['sqs:ReceiveMessage', 'sqs:DeleteMessage', 'sqs:ChangeMessageVisibility'],
  resources: [`arn:aws:sqs:${region}:${account}:ai-jobs-queue`],
}));

taskRole.addToPolicy(new iam.PolicyStatement({
  sid: 'SQSDlqSend',
  effect: iam.Effect.ALLOW,
  actions: ['sqs:SendMessage'],
  resources: [`arn:aws:sqs:${region}:${account}:ai-jobs-dlq`],
}));

taskRole.addToPolicy(new iam.PolicyStatement({
  sid: 'BedrockInvoke',
  effect: iam.Effect.ALLOW,
  actions: ['bedrock:InvokeModel'],
  resources: [`arn:aws:bedrock:${region}::foundation-model/anthropic.claude-*`],
}));

taskRole.addToPolicy(new iam.PolicyStatement({
  sid: 'DynamoDBCheckpoints',
  effect: iam.Effect.ALLOW,
  actions: ['dynamodb:PutItem', 'dynamodb:GetItem', 'dynamodb:UpdateItem', 'dynamodb:Query'],
  resources: [
    `arn:aws:dynamodb:${region}:${account}:table/ai_jobs_langgraph_checkpoints`,
    `arn:aws:dynamodb:${region}:${account}:table/ai_jobs_langgraph_writes`,
    `arn:aws:dynamodb:${region}:${account}:table/ai_jobs_langgraph_checkpoints/index/*`,
  ],
}));

taskRole.addToPolicy(new iam.PolicyStatement({
  sid: 'S3SnapshotRead',
  effect: iam.Effect.ALLOW,
  actions: ['s3:GetObject'],
  resources: [`arn:aws:s3:::${snapshotBucket}/snapshots/*`],
}));

taskRole.addToPolicy(new iam.PolicyStatement({
  sid: 'S3ReportWrite',
  effect: iam.Effect.ALLOW,
  actions: ['s3:PutObject'],
  resources: [`arn:aws:s3:::${reportBucket}/reports/*`],
}));

taskRole.addToPolicy(new iam.PolicyStatement({
  sid: 'Observability',
  effect: iam.Effect.ALLOW,
  actions: ['logs:CreateLogStream', 'logs:PutLogEvents', 'xray:PutTraceSegments', 'xray:PutTelemetryRecords'],
  resources: ['*'],
  conditions: { StringEquals: { 'aws:RequestedRegion': region } },
}));

// DENY: Explicit privilege boundary
taskRole.addToPolicy(new iam.PolicyStatement({
  sid: 'DenyDangerous',
  effect: iam.Effect.DENY,
  actions: [
    'rds:*', 'rds-db:*',
    'iam:*',
    'sqs:CreateQueue', 'sqs:DeleteQueue',
    's3:DeleteObject',
    'bedrock:InvokeModelWithResponseStream',
    'ec2:*',
    'secretsmanager:CreateSecret', 'secretsmanager:DeleteSecret',
  ],
  resources: ['*'],
}));
```

### 2.2 Resource-Level Authorization Flow

```
JobCommand received from SQS
  │
  ├─ SQS Queue Policy ensures ONLY U2's role can SendMessage
  │   (prevents spoofed job injection)
  │
  ├─ Worker calls JobExecutionPort.claim()
  │   ├─ Request signed with IAM SigV4
  │   ├─ U2 verifies: caller role ARN == ai-job-worker-task-role
  │   ├─ U2 verifies: scope contains "execute:jobs"
  │   └─ U2 grants lease ONLY if job is in QUEUED state
  │
  └─ Worker calls JobExecutionPort.complete()/fail()
      ├─ Request includes lease_id (proves valid claim)
      └─ U2 verifies lease is not expired before accepting result
```

---

## 3. Encryption Design

### 3.1 Data at Rest

| Data Store | Encryption Method | Key Type | Rotation |
|---|---|---|---|
| DynamoDB checkpoints | AES-256 (server-side) | AWS-managed key (`aws/dynamodb`) | Annual (automatic) |
| S3 snapshot bucket | SSE-S3 (AES-256) | AWS-managed | Automatic |
| S3 report bucket | SSE-KMS | Customer-managed CMK (`ai-jobs-reports-key`) | Annual (automatic) |
| CloudWatch Logs | AES-256 (service default) | AWS-managed | Automatic |
| ECR container images | AES-256 | AWS-managed | Automatic |

**Report bucket uses CMK** because report outputs may contain derived user content (summaries, scores) that warrant stronger key governance than AWS-managed keys provide.

### 3.2 Data in Transit

All network paths enforce TLS 1.2+ minimum. Enforcement mechanisms:

| Path | Protocol | Enforcement Mechanism |
|---|---|---|
| Worker to SQS | HTTPS/TLS 1.2+ | AWS SDK v3 defaults; VPC endpoint policy with `aws:SecureTransport` condition |
| Worker to Bedrock | HTTPS/TLS 1.2+ | AWS SDK v3 defaults; Bedrock does not accept HTTP |
| Worker to DynamoDB | HTTPS/TLS 1.2+ | VPC gateway endpoint; SDK enforces HTTPS |
| Worker to S3 | HTTPS/TLS 1.2+ | Bucket policy: `"aws:SecureTransport": "true"` condition |
| Worker to U2 (ALB) | HTTPS/TLS 1.2+ | ALB listener on 443 only; TLS policy `ELBSecurityPolicy-TLS13-1-2-2021-06` |

**S3 Bucket Policy Enforcement**:
```json
{
  "Sid": "EnforceTLS",
  "Effect": "Deny",
  "Principal": "*",
  "Action": "s3:*",
  "Resource": ["arn:aws:s3:::${reportBucket}/*"],
  "Condition": {
    "Bool": { "aws:SecureTransport": "false" }
  }
}
```

---

## 4. Input Validation Strategy

### 4.1 Validation Layers

```
SQS Message (raw JSON bytes)
  │
  ├─ Layer 1: JSON.parse() — rejects malformed JSON
  │     Tool: Native JSON.parse with try/catch
  │
  ├─ Layer 2: Zod envelope schema — validates message structure
  │     Tool: zod 3.x
  │     Schema: JobCommandEnvelopeSchema (schema_version, type, required fields)
  │
  ├─ Layer 3: Zod payload schema — validates type-specific payload
  │     Tool: zod 3.x (discriminated union per JobType)
  │     Rejection: JOB_PAYLOAD_INVALID (non-retryable)
  │
  ├─ Layer 4: Business rule validation — deadline_at, receive_count
  │     Tool: Application logic
  │     Rejection: JOB_DEADLINE_EXCEEDED, schema mismatch
  │
  └─ Layer 5: Content validation (within handlers)
        Tool: SafeFetchPort policies, Bedrock output Zod schemas
        Rejection: INGESTION_*, DEPENDENCY_AI_OUTPUT_INVALID
```

### 4.2 Zod Schema Implementation Pattern

```typescript
// schemas/job-command.schema.ts
import { z } from 'zod';

const ResourceRefSchema = z.object({
  kind: z.enum(['resume', 'portfolio', 'job_posting', 'interview_session']),
  id: z.string().uuid(),
  revision: z.number().int().positive().nullable(),
  owner_subject: z.string().min(1).max(256),
});

const SnapshotRefSchema = z.object({
  bucket: z.string().min(3).max(63),
  key: z.string().min(1).max(1024),
  version_id: z.string().min(1).max(1024),
  content_hash: z.string().regex(/^[a-f0-9]{64}$/),
  size_bytes: z.number().int().positive().max(10_485_760),
  content_type: z.string().min(1).max(256),
});

const JobCommandEnvelopeSchema = z.object({
  schema_version: z.literal('1'),
  message_id: z.string().uuid(),
  type: z.nativeEnum(JobType),
  occurred_at: z.string().datetime(),
  correlation_id: z.string().uuid(),
  causation_id: z.string().uuid().nullable(),
  idempotency_key: z.string().min(1).max(512),
  actor_subject: z.string().min(1).max(256),
  resource_ref: ResourceRefSchema,
  input_snapshot_ref: SnapshotRefSchema,
  input_hash: z.string().regex(/^[a-f0-9]{64}$/),
  deadline_at: z.string().datetime(),
  capability: z.string().min(1),
  prompt_version: z.string().regex(/^\d+\.\d+\.\d+$/),
  payload: z.record(z.unknown()),
});
```

### 4.3 Bedrock Output Validation

```typescript
// schemas/bedrock-output.schema.ts
const NormalizedResumeOutputSchema = z.object({
  sections: z.object({
    personal_info: z.record(z.string()).optional(),
    summary: z.string().max(2000).nullable(),
    experience: z.array(ExperienceEntrySchema).max(50),
    education: z.array(EducationEntrySchema).max(20),
    skills: z.array(SkillCategorySchema).max(20),
    certifications: z.array(CertificationSchema).max(30),
    projects: z.array(ProjectSchema).max(20),
    additional: z.record(z.string()).optional(),
  }),
  skills: z.array(z.string().max(64)).max(100),
  experience_years: z.number().int().min(0).max(60).nullable(),
  language: z.string().length(2),
  confidence: z.number().min(0).max(1),
  warnings: z.array(z.string().max(500)).max(20),
});
```

---

## 5. Secrets Management

### 5.1 Zero-Secrets Architecture

ai-jobs achieves a zero-external-secrets posture:

| Category | Approach | Justification |
|---|---|---|
| AWS credentials | ECS task role (auto-injected, ephemeral) | No static keys; no Secrets Manager lookup needed |
| Endpoint URLs | Environment variables in ECS task definition | Non-sensitive; changed at deploy time via IaC |
| Model IDs | Environment variables | Non-sensitive configuration |
| Queue URLs | Environment variables | Non-sensitive; discoverable via CloudFormation outputs |
| Table names | Environment variables | Non-sensitive |

### 5.2 Secret Detection Pipeline

| Stage | Tool | Target |
|---|---|---|
| Pre-commit hook | `gitleaks` | Prevent secrets from entering git history |
| ESLint (IDE + CI) | `eslint-plugin-no-secrets` | Detect hardcoded patterns in source |
| Container build | Multi-stage Docker build (no .env files) | No secrets baked into image layers |
| Container scan | `trivy` filesystem scan | Detect secrets in final image |
| Runtime | No secrets to manage | Architecture eliminates the concern |

### 5.3 Future Secret Pattern (if third-party integrations needed)

```typescript
// Reserved pattern for future use; not active in current design
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';

class SecretProvider {
  private cache: Map<string, { value: string; expiresAt: number }> = new Map();
  private readonly TTL_MS = 300_000; // 5-minute cache

  async getSecret(secretId: string): Promise<string> {
    const cached = this.cache.get(secretId);
    if (cached && cached.expiresAt > Date.now()) return cached.value;

    const response = await this.client.send(new GetSecretValueCommand({ SecretId: secretId }));
    const value = response.SecretString!;
    this.cache.set(secretId, { value, expiresAt: Date.now() + this.TTL_MS });
    return value;
  }
}
```

---

## 6. Audit Logging Design

### 6.1 Structured Log Schema

Every log entry is a JSON object emitted via `pino` with field-level redaction:

```typescript
// logging/logger.ts
import pino from 'pino';

export const logger = pino({
  level: config.logLevel,
  redact: {
    paths: [
      'req.headers.authorization',
      '*.document_content',
      '*.resume_text',
      '*.transcript',
      '*.personal_info.email',
      '*.personal_info.phone',
    ],
    censor: '[REDACTED]',
  },
  serializers: {
    jobCommand: (cmd: JobCommand) => ({
      job_id: cmd.job_id,
      type: cmd.type,
      correlation_id: cmd.correlation_id,
      actor_subject: cmd.actor_subject,
      schema_version: cmd.schema_version,
      // NO payload, NO document URLs with credentials
    }),
  },
  formatters: {
    level: (label) => ({ level: label }),
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});
```

### 6.2 Audit Event Taxonomy

| Event | Fields Logged | Purpose |
|---|---|---|
| `job.received` | job_id, type, correlation_id, actor_subject, receive_count | Message receipt audit |
| `job.deadline_rejected` | job_id, deadline_at, received_at | Pre-claim rejection |
| `job.claimed` | job_id, lease_id, worker_id | Lease acquisition |
| `job.completed` | job_id, lease_id, duration_ms, bedrock_tokens | Success audit |
| `job.failed` | job_id, lease_id, error_code, retryable | Failure audit |
| `job.dead_lettered` | job_id, receive_count, last_error_code | Terminal failure |
| `security.ssrf_blocked` | job_id, url_domain, blocked_ip, policy_id | SSRF prevention audit |
| `security.circuit_open` | dependency, failure_count, window_ms | Dependency health |
| `bedrock.invoked` | job_id, model_id, input_tokens, output_tokens, latency_ms | AI usage audit |
| `bedrock.repair_attempted` | job_id, attempt, validation_errors | Output quality audit |

### 6.3 PII Containment Rules

| Data Type | Log Treatment | Trace Treatment |
|---|---|---|
| Resume text content | Never logged | Never in span attributes |
| Personal info (name, email, phone) | Never logged | Never in span attributes |
| Document URLs (pre-signed S3) | URL path only; query params stripped | URL path only |
| Interview transcript | Never logged | Never in span attributes |
| actor_subject (Cognito sub) | Logged as opaque identifier | Span attribute (opaque) |
| job_id, correlation_id | Always logged | Always in span attributes |
| Error codes and counts | Always logged | Always in span attributes |

---

## 7. SSRF Prevention Design

### 7.1 SafeFetchPort Architecture

All outbound HTTP to non-AWS endpoints is mediated by the `content-ingestion` library's SafeFetchPort. ai-jobs never calls `fetch`, `axios`, `got`, or any HTTP client directly for external URLs.

```
Handler needs external URL content
  │
  └─ SafeFetchPort.fetch(request)
       │
       ├─ Policy lookup (policy_id → domain allowlist, redirect limit, content limit)
       │
       ├─ Domain validation: URL host must match allowlist patterns
       │   └─ Reject: INGESTION_DOMAIN_NOT_ALLOWED
       │
       ├─ DNS resolution: resolve hostname to IP addresses
       │   └─ Validate ALL resolved IPs against blocklist:
       │       - 127.0.0.0/8 (loopback)
       │       - 10.0.0.0/8 (RFC 1918)
       │       - 172.16.0.0/12 (RFC 1918)
       │       - 192.168.0.0/16 (RFC 1918)
       │       - 169.254.0.0/16 (link-local, IMDS)
       │       - 100.64.0.0/10 (RFC 6598 carrier-grade NAT)
       │       - ::1, fe80::/10, fc00::/7 (IPv6 equivalents)
       │   └─ Reject: INGESTION_PRIVATE_IP_BLOCKED
       │
       ├─ Connect to VALIDATED IP (not hostname) — prevents DNS rebinding
       │
       ├─ Redirect handling:
       │   └─ Each redirect hop re-validates domain and IP
       │   └─ Max hops enforced per policy (0 for S3 signed URLs, 3 for job boards)
       │
       ├─ Content limits:
       │   └─ max_decompressed_bytes: 10 MB
       │   └─ total_timeout_ms: 30,000
       │   └─ allowed_content_types: per policy
       │
       └─ Protocol restriction: HTTPS only; HTTP rejected at policy layer
```

### 7.2 ESLint Enforcement Rule

```typescript
// eslint-rules/no-direct-http-client.ts
// Bans: fetch, axios, got, node-fetch, undici.request outside content-ingestion
module.exports = {
  meta: { type: 'problem', docs: { description: 'Disallow direct HTTP clients; use SafeFetchPort' } },
  create(context) {
    return {
      ImportDeclaration(node) {
        const banned = ['axios', 'got', 'node-fetch', 'undici'];
        if (banned.includes(node.source.value)) {
          context.report({ node, message: `Use SafeFetchPort from content-ingestion instead of ${node.source.value}` });
        }
      },
      CallExpression(node) {
        if (node.callee.name === 'fetch' && !isInContentIngestionPackage(context)) {
          context.report({ node, message: 'Use SafeFetchPort from content-ingestion instead of global fetch' });
        }
      },
    };
  },
};
```

---

## 8. Prompt Injection Prevention

### 8.1 Template Isolation Architecture

```typescript
// prompts/template-loader.ts
interface PromptTemplate {
  system: string;        // Immutable system instructions (from versioned code)
  userPrefix: string;    // Before user content
  userSuffix: string;    // After user content
  maxTokens: number;
  temperature: 0;        // Always deterministic
}

function buildMessages(template: PromptTemplate, userContent: string): BedrockMessage[] {
  return [
    {
      role: 'user',
      content: [
        { text: template.system },  // System-level instructions
        { text: template.userPrefix },
        { text: `<document>\n${userContent}\n</document>` },  // Clear boundary
        { text: template.userSuffix },
      ],
    },
  ];
}
```

### 8.2 Controls Matrix

| Control | Implementation | Bypass Difficulty |
|---|---|---|
| Template isolation | System instructions loaded from versioned code; user content in `<document>` block | Cannot inject into system message |
| Role separation | User content always in user message role; system directives in system message | Model architecture separates roles |
| Output schema enforcement | Zod validation on Bedrock output; free-text fields bounded by max length | Invalid structure rejected |
| Repair budget | Max 2 repair attempts; prevents infinite manipulation | Bounded by BR-AJ-12 |
| Temperature 0.0 | Deterministic output; reduces creative interpretation | No randomness to exploit |
| No tool-use | Bedrock Converse API called without tool definitions | No function-calling vector |

---

## 9. Compliance Controls Traceability

| Requirement | NFR Reference | Design Control | Verification |
|---|---|---|---|
| No hardcoded credentials | NFR-SEC-001 | IAM task role; zero static keys | ESLint + gitleaks + Trivy |
| Least-privilege IAM | NFR-SEC-002 | Explicit allow + explicit deny | CDK snapshot test; cfn-lint |
| TLS 1.2+ in transit | NFR-SEC-003 | SDK defaults + bucket policies + ALB TLS policy | Integration test: TLS version assertion |
| Encryption at rest | NFR-SEC-004 | KMS/SSE-S3 per data store | IaC assertion (CDK aspect) |
| No PII in logs | NFR-SEC-007 | Pino redaction; structured serializers | Unit test: content not in log output |
| SSRF prevention | NFR-SEC-005 | SafeFetchPort; DNS validation; ESLint ban | Unit test: private IP blocked |
| Prompt injection | NFR-SEC-006 | Template isolation; output validation; bounded repair | Unit test: boundary markers present |
| Dependency scanning | NFR-SEC-008 | npm audit; Trivy; Snyk | CI gate: zero high/critical |
| Audit trail | NFR-SEC-009 | Structured logging; CloudWatch 90-day retention | Smoke test: events queryable |
| Synthetic data only | NFR-SEC-007 | No real PII in dev/test environments | Process control; test fixture review |
