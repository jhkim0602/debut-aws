# Security Design — interview-runtime

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Security Requirements | `construction/interview-runtime/nfr-requirements/security-requirements.md` |
| Tech Stack Decisions | `construction/interview-runtime/nfr-requirements/tech-stack-decisions.md` |
| Domain Entities | `construction/interview-runtime/functional-design/domain-entities.md` |
| Business Logic Model | `construction/interview-runtime/functional-design/business-logic-model.md` |

---

## 1. Authentication Architecture

### 1.1 JWT Verification Pipeline

```
Client Request
    |
    v
[ALB TLS Termination] -- TLS 1.2+ (ELBSecurityPolicy-TLS13-1-2-2021-06)
    |
    v
[FastAPI Dependency: verify_jwt()]
    |
    +-- Extract Bearer token from Authorization header
    +-- Decode header (unverified) to get `kid`
    +-- Lookup `kid` in JWKS cache (LRU, 1h TTL, max 10 entries)
    |       |
    |       +-- Cache MISS: fetch from Cognito JWKS endpoint
    |       +-- Cache HIT with signature failure: force refresh (max 1/60s)
    |
    +-- Verify signature (RS256) using cached public key
    +-- Validate claims:
    |       +-- `exp` > now() (clock skew tolerance: 30s)
    |       +-- `iss` == f"https://cognito-idp.{region}.amazonaws.com/{user_pool_id}"
    |       +-- `aud` or `client_id` == registered_app_client_id
    |       +-- `token_use` == "access"
    |
    +-- Return verified UserIdentity(sub=jwt.sub, email=jwt.email)
```

**Implementation**:
- Library: `PyJWT>=2.9.0` with `jwcrypto` backend for RS256 verification
- JWKS cache: `cachetools.TTLCache(maxsize=10, ttl=3600)` with thread-safe access
- Force-refresh throttle: `asyncio.Lock` + timestamp check (minimum 60s between forced fetches)
- Identity headers `x-user-id`, `x-forwarded-user` are stripped by a Starlette middleware before routing

### 1.2 WebSocket Ticket Authentication (Auth-Before-Accept)

```
WS Upgrade Request (HTTPS via ALB)
    |
    v
[FastAPI WebSocket Route: /api/v1/interviews/ws]
    |
    v
[Extract ticket_id from query param or first message]
    |
    v
[TicketAuthDependency.validate()]
    |
    +-- SELECT ticket WHERE ticket_id = $1 AND redeemed = FALSE FOR UPDATE
    |       |
    |       +-- NOT FOUND -> reject with HTTP 401 (before 101)
    |       +-- FOUND -> continue
    |
    +-- Check expires_at > now()  -> else HTTP 401 AUTH_TICKET_EXPIRED
    +-- Check audience == request.headers["Host"]  -> else HTTP 403
    +-- Verify HMAC-SHA256(signing_key, canonical_payload) == ticket.signature
    +-- INSERT nonce INTO interview_nonce_log (fail = replay) -> else HTTP 401
    +-- CAS UPDATE ticket SET redeemed=TRUE, redeemed_at=now()
    |       +-- rows_affected == 0 -> concurrent redemption -> HTTP 401
    |
    +-- Accept upgrade (send 101 Switching Protocols)
    +-- Start 5s asyncio.wait_for for session.init message
```

**Canonical payload for HMAC**: `session_id || user_id || audience || nonce || expires_at_epoch || protocol_major` (all fields concatenated as big-endian bytes)

### 1.3 Session Lease Acquisition

```
After ticket validation + WS upgrade:
    |
    v
[Session Lease CAS]
    |
    +-- UPDATE interview_sessions
    |   SET lease_token = gen_random_uuid(),
    |       lease_expires_at = now() + interval '30 seconds',
    |       connection_id = $ws_connection_id,
    |       version = version + 1
    |   WHERE session_id = $session_id
    |     AND (lease_token IS NULL OR lease_expires_at < now())
    |     AND version = $expected_version
    |
    +-- rows_affected == 0 -> WS close code 4004 (SESSION_IN_USE)
    +-- rows_affected == 1 -> lease acquired; start heartbeat loop
```

---

## 2. Authorization Architecture

### 2.1 Session Ownership Enforcement

Every database query that accesses session or turn data includes `user_id = $verified_jwt_sub` as a mandatory predicate. This is enforced architecturally through the repository layer:

```python
class InterviewSessionRepository:
    async def get_session(self, session_id: UUID, user_id: UUID) -> InterviewSession | None:
        """user_id is ALWAYS required; no method exists without it."""
        stmt = select(InterviewSessionModel).where(
            InterviewSessionModel.session_id == session_id,
            InterviewSessionModel.user_id == user_id,  # MANDATORY
        )
        ...

    # NO get_session_by_id_only() method exists
```

### 2.2 Service-to-Service Authorization

| Target | Credential Method | Scope | Token TTL |
|---|---|---|---|
| D2 platform-api (report submission) | IAM Role assumption via STS AssumeRole | `submit:interview-report` | 1 hour (cached for 48 min = 80%) |
| D2 platform-api (resume lookup) | Same IAM Role | `read:resume-summary` | Same token |
| AWS Bedrock | ECS Task Role (attached at task definition) | `bedrock:InvokeModel` on specific model ARNs | Automatic via container credentials |
| AWS S3 | ECS Task Role | `s3:PutObject/GetObject/DeleteObject` on bucket/prefix | Automatic |
| AWS Transcribe | ECS Task Role | `transcribe:StartStreamTranscription` | Automatic |
| AWS Polly | ECS Task Role | `polly:SynthesizeSpeech` | Automatic |
| AWS Secrets Manager | ECS Task Role | `secretsmanager:GetSecretValue` on specific ARNs | Automatic |

### 2.3 IAM Policy (ECS Task Role)

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "BedrockInvoke",
      "Effect": "Allow",
      "Action": "bedrock:InvokeModel",
      "Resource": [
        "arn:aws:bedrock:*::foundation-model/anthropic.claude-3-5-sonnet*",
        "arn:aws:bedrock:*::foundation-model/anthropic.claude-3-5-haiku*"
      ]
    },
    {
      "Sid": "S3AudioBucket",
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::debut-interview-audio-*/interviews/*"
    },
    {
      "Sid": "TranscribeStreaming",
      "Effect": "Allow",
      "Action": "transcribe:StartStreamTranscription",
      "Resource": "*"
    },
    {
      "Sid": "PollySynthesize",
      "Effect": "Allow",
      "Action": "polly:SynthesizeSpeech",
      "Resource": "*"
    },
    {
      "Sid": "SecretsRead",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": [
        "arn:aws:secretsmanager:*:*:secret:/interview-runtime/ticket-signing-key-*",
        "arn:aws:secretsmanager:*:*:secret:/interview-runtime/db-credentials-*"
      ]
    },
    {
      "Sid": "STSAssumeD2Role",
      "Effect": "Allow",
      "Action": "sts:AssumeRole",
      "Resource": "arn:aws:iam::*:role/interview-runtime-to-platform-api"
    },
    {
      "Sid": "CloudWatchMetrics",
      "Effect": "Allow",
      "Action": ["cloudwatch:PutMetricData"],
      "Resource": "*",
      "Condition": {"StringEquals": {"cloudwatch:namespace": "interview-runtime"}}
    },
    {
      "Sid": "CloudWatchLogs",
      "Effect": "Allow",
      "Action": ["logs:CreateLogStream", "logs:PutLogEvents"],
      "Resource": "arn:aws:logs:*:*:log-group:/ecs/interview-runtime:*"
    }
  ]
}
```

---

## 3. Encryption Design

### 3.1 In Transit

| Path | Protocol | Certificate | Enforcement |
|---|---|---|---|
| Client to ALB | TLS 1.2+ (WSS/HTTPS) | ACM-managed, auto-renewed | ALB listener policy `ELBSecurityPolicy-TLS13-1-2-2021-06`; port 80 redirects to 443 |
| ALB to ECS task | HTTP (port 8000) | N/A (private subnet, SG-restricted) | Acceptable: traffic never leaves VPC; ALB SG -> ECS SG only |
| ECS task to RDS | TLS (sslmode=require) | RDS CA bundle (rds-combined-ca-bundle.pem) | asyncpg connect string includes `ssl=require` |
| ECS task to S3 | HTTPS (via VPC Gateway Endpoint) | AWS-managed | boto3 default; endpoint policy restricts to bucket ARN |
| ECS task to Secrets Manager | HTTPS | AWS-managed | boto3 default over VPC interface endpoint (if deployed) or NAT |
| ECS task to Bedrock | HTTPS | AWS-managed | boto3 default |
| ECS task to Transcribe | WSS (Streaming) | AWS-managed | SDK default |
| ECS task to D2 API | HTTPS | ALB certificate of D2 | httpx with `verify=True` (default) |

### 3.2 At Rest

| Data | Encryption | Key Management |
|---|---|---|
| RDS PostgreSQL (all tables) | AES-256 via KMS | AWS-managed key `aws/rds`; `StorageEncrypted: true` in CDK |
| S3 audio objects | SSE-S3 (AES-256) | AWS-managed; bucket policy denies `PutObject` without `x-amz-server-side-encryption: AES256` header |
| CloudWatch Logs | SSE via CloudWatch service | AWS-managed |
| Secrets Manager values | AES-256 via KMS | AWS-managed key `aws/secretsmanager` |

---

## 4. Input Validation Strategy

### 4.1 HTTP API Validation (Pydantic v2 Strict Mode)

```python
from pydantic import BaseModel, Field, constr
from uuid import UUID

class TicketIssueRequest(BaseModel):
    model_config = ConfigDict(strict=True)

    resume_id: UUID
    interview_type: Literal["BEHAVIORAL", "TECHNICAL", "CASE", "MIXED"]

class SessionQueryParams(BaseModel):
    model_config = ConfigDict(strict=True)

    session_id: UUID
```

- All HTTP request bodies validated by Pydantic v2 with `strict=True` (no type coercion)
- Path parameters use FastAPI's native UUID type annotation (rejects non-UUID strings)
- Query parameters validated with `Query(...)` annotations with explicit constraints

### 4.2 WebSocket Message Validation

```python
from pydantic import BaseModel, Field, Discriminator
from typing import Annotated, Literal, Union

class AudioChunkMessage(BaseModel):
    type: Literal["audio_chunk"]
    turn_index: int = Field(ge=0, lt=30)
    sequence_number: int = Field(ge=0, lt=1000)
    checksum_sha256: constr(pattern=r"^[a-f0-9]{64}$")
    # Binary payload validated separately: max 1 MiB

class HeartbeatMessage(BaseModel):
    type: Literal["heartbeat"]

# Discriminated union for routing
InboundWsMessage = Annotated[
    Union[AudioChunkMessage, HeartbeatMessage, StartTurnMessage, ...],
    Discriminator("type")
]
```

- Binary frames: validated for max size (1 MiB) before buffering
- Text frames: parsed as JSON, validated via discriminated union, rejected with error code if invalid
- Unknown message types: logged + ignored (no crash)

### 4.3 External Input Boundaries

| Boundary | Validation | Library |
|---|---|---|
| HTTP request body | Pydantic v2 strict | `pydantic>=2.9.0` |
| WebSocket text frames | Pydantic discriminated union | `pydantic>=2.9.0` |
| WebSocket binary frames | Size check (1 MiB max), SHA-256 checksum | stdlib `hashlib` |
| Bedrock response | Pydantic model for LlmEvaluation | `pydantic>=2.9.0` |
| Transcribe response | SDK type checking + confidence bounds check | `amazon-transcribe-streaming-sdk` |
| D2 API response | Pydantic model for ResumeSummary | `pydantic>=2.9.0` |
| Database reads | SQLAlchemy model mapping (type-safe) | `sqlalchemy>=2.0.35` |

---

## 5. Secrets Management

### 5.1 Secrets Inventory

| Secret | Path in Secrets Manager | Rotation | Access Pattern |
|---|---|---|---|
| Ticket HMAC signing key | `/interview-runtime/ticket-signing-key` | 90-day auto-rotation (Lambda) | Cached in-process; 2 slots (current + previous for 120s grace) |
| Database credentials | `/interview-runtime/db-credentials` | 30-day auto-rotation (RDS-integrated) | Read at startup; connection pool recreated on rotation event |
| D2 service role ARN | `/interview-runtime/service-config` | None (static config) | Read at startup; cached |

### 5.2 Key Rotation Handling

```
Ticket Signing Key Rotation:
    |
    [Secrets Manager rotation Lambda fires]
    |
    v
    [New key version created as AWSCURRENT; old becomes AWSPREVIOUS]
    |
    v
    [Application: SecretsManagerClient polls or receives CloudWatch event]
    |
    v
    [Update signing key cache: slot[0] = new key, slot[1] = old key]
    |
    v
    [For 120s (max ticket lifetime): verify signatures with BOTH keys]
    |
    v
    [After 120s: remove old key from slot[1]]
```

### 5.3 Secret Access at Runtime

- Startup: `boto3.client('secretsmanager').get_secret_value()` for each secret
- Runtime: cached in-process; no per-request Secrets Manager calls
- Rotation detection: CloudWatch Events rule on `SecretsManager:RotationSucceeded` -> SQS -> application handler (or periodic poll every 5 minutes)
- Never in environment variables, Dockerfiles, or CDK plaintext

---

## 6. Audit Logging Design

### 6.1 Security Event Log (interview_connection_events table)

| Event Type | Logged Fields | Retention |
|---|---|---|
| UPGRADE_ATTEMPT | session_id, ticket_id (first 8 chars), source_ip, user_agent | 90 days |
| UPGRADE_REJECTED | reason_code, ticket_id (first 8 chars), source_ip | 90 days |
| AUTH_SUCCESS | session_id, user_id, connection_id, lease_token | 90 days |
| AUTH_FAILED | reason_code, source_ip (no user identity) | 90 days |
| LEASE_ACQUIRED | session_id, connection_id, lease_token | 90 days |
| LEASE_REJECTED | session_id, reason (IN_USE or EXPIRED), requester_connection_id | 90 days |
| HEARTBEAT_TIMEOUT | session_id, last_heartbeat_at, lease_expires_at | 90 days |
| BACKPRESSURE_TRIGGERED | session_id, frame_rate, duration_s | 90 days |

### 6.2 Structured Application Logs (CloudWatch)

```python
# structlog processor pipeline
processors = [
    structlog.stdlib.add_log_level,
    structlog.processors.TimeStamper(fmt="iso"),
    add_correlation_id,          # from context variable
    add_service_metadata,        # service_name, version, task_id
    redact_sensitive_fields,     # custom processor (see below)
    structlog.processors.StackInfoRenderer(),
    structlog.processors.JSONRenderer(),
]
```

### 6.3 Redaction Processor

```python
REDACT_PATTERNS = {
    "ticket_id": lambda v: v[:8] + "..." if v else None,
    "nonce": lambda _: "[REDACTED]",
    "signature": lambda _: "[REDACTED]",
    "authorization": lambda _: "[REDACTED]",
    "jwt": lambda _: "[REDACTED]",
    "audio_data": lambda _: "[BINARY_REDACTED]",
    "transcript": lambda _: "[REDACTED_PII]",
}

def redact_sensitive_fields(logger, method_name, event_dict):
    for key, redactor in REDACT_PATTERNS.items():
        if key in event_dict:
            event_dict[key] = redactor(event_dict[key])
    return event_dict
```

---

## 7. Rate Limiting Design

| Endpoint | Limit | Key | Algorithm | Storage |
|---|---|---|---|---|
| `POST /api/v1/interviews/ticket` | 5 req/min per user | JWT `sub` claim | Sliding window counter | In-memory dict (per task) |
| `GET /health`, `GET /ready` | 60 req/min per IP | Source IP | Fixed window | In-memory dict |
| WebSocket audio frames | 10 fps per connection | Connection ID | Token bucket (10 tokens, refill 10/s) | Per-connection state |
| WebSocket connections per user | 2 concurrent | JWT `sub` | Counter (DB-backed via lease) | PostgreSQL lease_token |

**WAF Rules (attached to ALB)**:
- IP rate limit: 1000 requests per 5 minutes per IP
- Known bad input patterns: AWS Managed Rules (SQLi, XSS rule groups)
- Geographic restriction: configurable (not enabled by default)

---

## 8. Compliance Controls Traceability

| Control | Requirement ID | Implementation | Verification |
|---|---|---|---|
| Authentication at every boundary | SEC-IR-AUTH-01 through 04 | JWT dependency on HTTP; ticket on WS | ST-AUTH-01 through 10 |
| Single-use tickets with replay prevention | SEC-IR-AUTH-05 through 11 | CAS redemption + nonce_log | ST-AUTH-04 through 10 |
| Session ownership isolation | SEC-IR-AUTHZ-01 through 03 | user_id predicate in all repository queries | ST-AUTHZ-01 through 03 |
| Encryption at rest | SEC-IR-DATA-01, 02 | RDS KMS + S3 SSE-S3 | ST-DATA-01 |
| Data minimization in LLM prompts | SEC-IR-DATA-09 | 5-field allowlist in prompt template | ST-DATA-04 |
| Log redaction | SEC-IR-DATA-10 | structlog redaction processor | ST-DATA-03 |
| Network isolation | SEC-IR-NET-01 through 05 | Private subnets + SG chain + VPC endpoints | ST-NET-01, 02 |
| Secret rotation | SEC-IR-SEC-01, 02 | Secrets Manager auto-rotation | Rotation drill quarterly |
| No hardcoded secrets | SEC-IR-SEC-06 | detect-secrets pre-commit + CI SAST | ST-DEP-04 |
| GDPR audio retention | SEC-IR-COMP-01 | S3 lifecycle 30-day | Lifecycle policy verification |

---

## 9. Network Security Topology

```
Internet
    |
    v
[AWS WAF (WebACL)] -- rate limit + SQLi/XSS rules
    |
    v
[ALB (public subnet)] -- TLS termination, port 443 only
    |  Security Group: ingress 443 from 0.0.0.0/0
    v
[ECS Fargate Tasks (private subnet)] -- port 8000
    |  Security Group: ingress 8000 from ALB SG only
    |
    +---> [RDS PostgreSQL (private subnet)] -- port 5432
    |       Security Group: ingress 5432 from ECS SG only
    |
    +---> [S3 VPC Gateway Endpoint] -- no internet traversal
    |
    +---> [NAT Gateway (public subnet)] -- for Secrets Manager, Bedrock, Transcribe, Polly
            Only outbound; no inbound from internet
```

---

## 10. Security Testing Integration

| Test Category | Tool | CI Gate | Blocking |
|---|---|---|---|
| SAST (Python) | Bandit 1.7.9+ | Pre-integration | Zero Critical/High |
| Dependency vulnerabilities | pip-audit 2.7+ | Pre-integration | Zero Critical/High |
| Secret detection | detect-secrets 1.5+ | Pre-commit hook | Zero unignored |
| Container image scan | Trivy / ECR Inspector | Pre-deployment | Zero Critical/High OS CVEs |
| License check | safety 3.2+ | Pre-integration | Informational |
| Authentication test suite | pytest (custom) | Pre-integration | All ST-AUTH pass |
| Authorization test suite | pytest (custom) | Pre-integration | All ST-AUTHZ pass |
