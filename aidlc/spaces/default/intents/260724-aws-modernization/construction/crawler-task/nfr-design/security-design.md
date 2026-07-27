# Security Design: crawler-task

## Upstream Coverage

| Artifact | Path | Consumed Sections |
|---|---|---|
| Security Requirements | `construction/crawler-task/nfr-requirements/security-requirements.md` | SEC-AUTH-001 to SEC-AUTH-007, SEC-AUTHZ-001 to SEC-AUTHZ-006, SEC-DAT-001 to SEC-DAT-008, SEC-NET-001 to SEC-NET-008, SEC-SEC-001 to SEC-SEC-005, STRIDE, OWASP |
| Tech Stack Decisions | `construction/crawler-task/nfr-requirements/tech-stack-decisions.md` | Python 3.12, boto3/aiobotocore, psycopg3, httpx, Pydantic v2, ECS Fargate |
| Functional Design | `construction/crawler-task/functional-design/business-logic-model.md` | Lease CAS, SSRF guard algorithm, FetchEngine, error classification |
| Domain Entities | `construction/crawler-task/functional-design/domain-entities.md` | DynamoDB CrawlerDeduplication, PostgreSQL crawler schema, JSONB contracts |

---

## 1. Authentication and Authorization Architecture

### 1.1 Service Identity Model

crawler-task uses exclusively IAM-based identity. No user-facing authentication exists (SEC-AUTH-003: zero inbound ports).

```
┌─────────────────────────────────────────────────────────────┐
│ ECS Task Credential Provider (automatic)                     │
│                                                             │
│  ┌──────────────┐     STS AssumeRole      ┌─────────────┐  │
│  │ ECS Agent    │ ──────────────────────── │ Task Role   │  │
│  │ (container)  │     short-lived creds    │ crawler-task│  │
│  └──────────────┘                          │ -role       │  │
│                                            └──────┬──────┘  │
│                                                   │         │
│  Grants access to:                                │         │
│  ┌────────┬────────┬──────────┬──────────┬───────┘         │
│  │ SQS    │DynamoDB│ Secrets  │ Bedrock  │ CloudWatch      │
│  │(queue) │(table) │ Manager  │(model)   │ (logs/metrics)  │
│  └────────┴────────┴──────────┴──────────┴─────────────────┘
└─────────────────────────────────────────────────────────────┘
```

**Implementation:**

```python
# No credential initialization needed - boto3 automatically uses
# ECS task credential provider (169.254.170.2/v2/credentials)
import aiobotocore.session

session = aiobotocore.session.get_session()
# All clients inherit task role credentials automatically
async with session.create_client('dynamodb', region_name=AWS_REGION) as client:
    ...
```

### 1.2 IAM Policy Structure

**Task Role: `crawler-task-role`**

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "SQSAccess",
      "Effect": "Allow",
      "Action": ["sqs:SendMessage", "sqs:SendMessageBatch"],
      "Resource": "arn:aws:sqs:${Region}:${Account}:content-ingestion-queue.fifo"
    },
    {
      "Sid": "DynamoDBAccess",
      "Effect": "Allow",
      "Action": ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:DeleteItem", "dynamodb:Query"],
      "Resource": [
        "arn:aws:dynamodb:${Region}:${Account}:table/CrawlerDeduplication",
        "arn:aws:dynamodb:${Region}:${Account}:table/CrawlerDeduplication/index/*"
      ]
    },
    {
      "Sid": "SecretsManagerRead",
      "Effect": "Allow",
      "Action": ["secretsmanager:GetSecretValue"],
      "Resource": "arn:aws:secretsmanager:${Region}:${Account}:secret:crawler/*"
    },
    {
      "Sid": "BedrockInvoke",
      "Effect": "Allow",
      "Action": ["bedrock:InvokeModel"],
      "Resource": "arn:aws:bedrock:${Region}::foundation-model/anthropic.claude-3-5-haiku-*"
    },
    {
      "Sid": "CloudWatchObservability",
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogStream", "logs:PutLogEvents",
        "cloudwatch:PutMetricData",
        "xray:PutTraceSegments", "xray:PutTelemetryRecords"
      ],
      "Resource": "*",
      "Condition": { "StringEquals": { "aws:RequestedRegion": "${Region}" } }
    },
    {
      "Sid": "ECRPull",
      "Effect": "Allow",
      "Action": ["ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage", "ecr:GetAuthorizationToken"],
      "Resource": "arn:aws:ecr:${Region}:${Account}:repository/crawler-task"
    },
    {
      "Sid": "DenyEscalation",
      "Effect": "Deny",
      "Action": ["iam:*", "sts:AssumeRole", "sts:AssumeRoleWithWebIdentity"],
      "Resource": "*"
    }
  ]
}
```

**Scheduler Execution Role: `crawler-scheduler-role`**

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["ecs:RunTask"],
      "Resource": "arn:aws:ecs:${Region}:${Account}:task-definition/crawler-task:*",
      "Condition": {
        "ArnEquals": {
          "ecs:cluster": "arn:aws:ecs:${Region}:${Account}:cluster/${ClusterName}"
        }
      }
    },
    {
      "Effect": "Allow",
      "Action": ["iam:PassRole"],
      "Resource": [
        "arn:aws:iam::${Account}:role/crawler-task-role",
        "arn:aws:iam::${Account}:role/crawler-task-execution-role"
      ]
    }
  ]
}
```

### 1.3 Database Authorization

**PostgreSQL Role: `crawler_writer`**

```sql
-- Role creation (via migration, not runtime)
CREATE ROLE crawler_writer WITH LOGIN;

-- Schema-level: only crawler schema
GRANT USAGE ON SCHEMA crawler TO crawler_writer;

-- Table-level: INSERT/UPDATE only on content tables
GRANT INSERT, UPDATE ON crawler.content_item TO crawler_writer;
GRANT INSERT ON crawler.enrichment_attempt TO crawler_writer;
GRANT INSERT, UPDATE ON crawler.crawl_run TO crawler_writer;
GRANT INSERT ON crawler.source_run_result TO crawler_writer;
GRANT SELECT, UPDATE ON crawler.crawl_source TO crawler_writer;

-- Explicit denials
REVOKE ALL ON SCHEMA public FROM crawler_writer;
REVOKE ALL ON SCHEMA auth FROM crawler_writer;
REVOKE ALL ON SCHEMA profile FROM crawler_writer;
REVOKE DELETE ON crawler.crawl_source FROM crawler_writer;

-- No DDL capabilities
REVOKE CREATE ON SCHEMA crawler FROM crawler_writer;
```

---

## 2. Encryption Architecture

### 2.1 Data at Rest

| Store | Encryption Method | Key Management | Requirement |
|---|---|---|---|
| DynamoDB CrawlerDeduplication | SSE with `aws/dynamodb` KMS key | AWS-managed; no customer key rotation needed | SEC-DAT-001 |
| PostgreSQL (RDS) | AES-256 via AWS KMS | AWS-managed CMK; `StorageEncrypted=true` | SEC-DAT-002 |
| SQS content-ingestion-queue | SSE-SQS (AES-256) | AWS-managed; `SqsManagedSseEnabled=true` | SEC-DAT-003 |
| ECS Fargate ephemeral storage | Fargate platform encryption (AES-256) | AWS-managed; platform version 1.4.0+ | SEC-DAT-004 |
| Secrets Manager secrets | AES-256 via `aws/secretsmanager` CMK | AWS-managed; auto-rotated | SEC-SEC-001 |

### 2.2 Data in Transit

| Connection | Protocol | Configuration | Validation |
|---|---|---|---|
| AWS SDK calls (SQS, DynamoDB, Bedrock, SM, CW) | TLS 1.2+ | boto3 default HTTPS endpoints; no override allowed | SEC-DAT-006 |
| PostgreSQL | TLS 1.2+ | `sslmode=verify-full`, RDS CA bundle (`rds-combined-ca-bundle.pem`) | SEC-DAT-007 |
| Outbound crawl fetches | HTTPS only | httpx configured with `verify=True`; HTTP scheme rejected by allowlist | SEC-DAT-008 |

**psycopg3 TLS Configuration:**

```python
from psycopg_pool import AsyncConnectionPool

pool = AsyncConnectionPool(
    conninfo=(
        f"host={DB_HOST} port=5432 dbname={DB_NAME} user=crawler_writer "
        f"sslmode=verify-full sslrootcert=/app/certs/rds-combined-ca-bundle.pem"
    ),
    min_size=2,
    max_size=10,
    open=False,
)
```

---

## 3. Input Validation Strategy

### 3.1 Validation Layers

```
┌──────────────────────────────────────────────────────────────┐
│ Layer 1: Domain Allowlist (before DNS resolution)         │
│   - content_ingestion.ssrf.validate_domain(url)          │
│   - Compiled set of approved domains                     │
├──────────────────────────────────────────────────────────────┤
│ Layer 2: IP Validation (after DNS, before connect)        │
│   - content_ingestion.ssrf.validate_resolved_ip(ip)      │
│   - RFC 1918, link-local, loopback, metadata denylist    │
├──────────────────────────────────────────────────────────────┤
│ Layer 3: Response Validation (after fetch)                │
│   - Size limit: 10MB max response body                   │
│   - Content-Type validation for expected MIME types      │
│   - Redirect chain re-validation (max 3 hops)           │
├──────────────────────────────────────────────────────────────┤
│ Layer 4: Content Parsing (Pydantic v2 models)            │
│   - RawItem model validates all parsed fields            │
│   - URL scheme check (https:// only for item URLs)       │
│   - String length limits (title: 1024, payload: 64KB)   │
├──────────────────────────────────────────────────────────────┤
│ Layer 5: SQS Message Serialization                        │
│   - Pydantic model validates outbound message structure  │
│   - MessageDeduplicationId is typed UUID                 │
│   - MessageGroupId is typed UUID (source_id)             │
└──────────────────────────────────────────────────────────────┘
```

### 3.2 Specific Library Usage

| Library | Validation Role | Configuration |
|---|---|---|
| **Pydantic v2** | Runtime type validation for all data models (SQS messages, DynamoDB items, configuration, fetch responses) | `model_config = ConfigDict(strict=True, frozen=True)` |
| **httpx** | HTTP client with built-in redirect control, timeout enforcement, certificate validation | `httpx.AsyncClient(verify=True, follow_redirects=False, timeout=httpx.Timeout(connect=10, read=30))` |
| **ipaddress (stdlib)** | IP address range validation for SSRF denylist | `ipaddress.ip_address(resolved).is_private` plus explicit CIDR checks |
| **robotexclusionrulesparser** | robots.txt compliance validation before crawl | `parser.is_allowed(user_agent, url)` |

### 3.3 SSRF Prevention Implementation

```python
# content_ingestion/ssrf.py
import ipaddress
from typing import Set

BLOCKED_NETWORKS: Set[ipaddress.IPv4Network | ipaddress.IPv6Network] = {
    ipaddress.IPv4Network("10.0.0.0/8"),
    ipaddress.IPv4Network("172.16.0.0/12"),
    ipaddress.IPv4Network("192.168.0.0/16"),
    ipaddress.IPv4Network("169.254.0.0/16"),
    ipaddress.IPv4Network("127.0.0.0/8"),
    ipaddress.IPv4Network("0.0.0.0/8"),
    ipaddress.IPv4Network("100.64.0.0/10"),
    ipaddress.IPv4Network("198.18.0.0/15"),
    ipaddress.IPv4Network("224.0.0.0/4"),
    ipaddress.IPv6Network("::1/128"),
    ipaddress.IPv6Network("fc00::/7"),
    ipaddress.IPv6Network("fe80::/10"),
}

def validate_resolved_ip(ip_str: str) -> None:
    """Raises SSRFBlockedError if IP is in any blocked range."""
    ip = ipaddress.ip_address(ip_str)
    for network in BLOCKED_NETWORKS:
        if ip in network:
            raise SSRFBlockedError(f"Resolved to blocked range: {ip} in {network}")
```

---

## 4. Secrets Management

### 4.1 Secret Lifecycle

```
┌────────────────────────────────┐
│ AWS Secrets Manager        │
│                            │
│  crawler/db-credentials    │──── 30-day auto-rotation (Lambda rotator)
│  crawler/github-token      │──── Manual rotation; read-only scope
│                            │
└────────────────┬───────────┘
                 │
                 │ GetSecretValue (once per task invocation)
                 │ via Task IAM Role
                 │
┌────────────────▼───────────┐
│ crawler-task process memory │
│                            │
│  Cached for task lifetime  │
│  (max 900s)               │
│  Zero disk persistence     │
│                            │
└────────────────────────────┘
```

### 4.2 Secret Retrieval Pattern

```python
# infrastructure/secrets.py
import json
from aiobotocore.session import get_session

class SecretProvider:
    """Retrieves secrets once at task startup; caches in memory for task lifetime."""

    def __init__(self, region: str):
        self._session = get_session()
        self._region = region
        self._cache: dict[str, dict] = {}

    async def get_db_credentials(self) -> dict[str, str]:
        if "db" not in self._cache:
            async with self._session.create_client(
                "secretsmanager", region_name=self._region
            ) as client:
                response = await client.get_secret_value(
                    SecretId="crawler/db-credentials"
                )
                self._cache["db"] = json.loads(response["SecretString"])
        return self._cache["db"]
```

**Enforcement rules:**
- No secrets in task definition `environment` or `secrets` fields
- No secrets in container image layers (multi-stage build; no COPY of .env)
- No secrets in CloudWatch logs (structlog processor strips sensitive patterns)
- gitleaks pre-commit hook + CI gate prevents secret commit

---

## 5. Audit Logging Design

### 5.1 Security-Relevant Events

| Event | Trigger | Fields | CloudWatch Action |
|---|---|---|---|
| `security.ssrf_blocked` | IP validation fails | `url`, `resolved_ip`, `blocked_range`, `source_id` | Metric filter + alarm |
| `security.domain_rejected` | Domain not in allowlist | `url`, `domain`, `source_id` | Metric filter |
| `security.redirect_blocked` | Redirect target fails validation | `original_url`, `redirect_url`, `hop_number` | Metric filter |
| `security.source_auto_disabled` | 5 consecutive failures | `source_id`, `consecutive_failures`, `last_error` | Alarm + SNS notification |
| `security.lease_conflict` | CAS failure on lease acquisition | `run_id`, `existing_run_id`, `existing_task_arn` | Info log |
| `security.secret_rotation_used` | New credential version detected | `secret_arn`, `version_stage` | Info log |
| `audit.task_started` | Task begins execution | `run_id`, `task_arn`, `scheduled_at`, `source_count` | CloudTrail correlation |
| `audit.task_completed` | Task finalization | `run_id`, `status`, `duration_ms`, `exit_reason` | CloudTrail correlation |

### 5.2 Log Sanitization

```python
# observability/logging.py
import structlog
import re

SENSITIVE_PATTERNS = re.compile(
    r"(password|secret|token|key|credential|authorization)"
    r"\s*[:=]\s*\S+",
    re.IGNORECASE,
)

def sanitize_processor(
    logger: structlog.types.WrappedLogger,
    method_name: str,
    event_dict: dict,
) -> dict:
    """Strip potential secrets from log output."""
    for key, value in list(event_dict.items()):
        if isinstance(value, str) and SENSITIVE_PATTERNS.search(value):
            event_dict[key] = "[REDACTED]"
    return event_dict
```

---

## 6. Compliance Controls Traceability

| OWASP | Control | Implementation | Test |
|---|---|---|---|
| A01 Broken Access Control | IAM least-privilege + DB role scoping | Task role policy + `crawler_writer` grants | IAM Access Analyzer; DB permission audit |
| A02 Cryptographic Failures | TLS 1.2+ everywhere; KMS at rest | psycopg3 verify-full; boto3 HTTPS; DynamoDB SSE | Network capture; encryption status check |
| A03 Injection | Parameterized queries; no dynamic SQL | psycopg3 prepared statements; Pydantic validation | Bandit SAST; SQL injection test suite |
| A04 Insecure Design | Domain allowlist; rate limiting; SSRF prevention | Multi-layer validation pipeline | SSRF penetration test; code review |
| A05 Security Misconfiguration | IaC-defined SGs; no defaults; no debug | CDK security group definitions; no port mappings | Checkov IaC scan; security group audit |
| A06 Vulnerable Components | Dependency scanning; pinned versions | pip-audit + Trivy in CI; uv.lock with hashes | CI gate blocks Critical/High CVEs |
| A08 Integrity Failures | Container image signing; SBOM; lock files | uv.lock hash verification; ECR image scanning | Image provenance verification |
| A09 Logging & Monitoring | Structured audit events; anomaly alerts | structlog JSON; CloudWatch metric filters + alarms | Log completeness test; alarm trigger test |
| A10 SSRF | Domain allowlist + IP denylist + redirect validation + DNS pinning | 4-layer SSRF prevention in content-ingestion | SSRF regression test suite (20+ test cases) |

---

## 7. Container Security

### 7.1 Image Hardening

```dockerfile
# Multi-stage build: builder -> runtime
FROM python:3.12-slim AS builder
# Install build dependencies, compile wheels
RUN pip install --no-cache-dir uv && uv pip compile ...

FROM python:3.12-slim AS runtime
# Non-root user
RUN useradd -r -s /bin/false crawler
USER crawler:crawler

# No COPY of source .env or credentials
COPY --from=builder /app/dist /app/dist
COPY --from=builder /app/certs/rds-combined-ca-bundle.pem /app/certs/

# Read-only filesystem where possible
WORKDIR /app
ENTRYPOINT ["python", "-m", "crawler_task.main"]
```

### 7.2 Runtime Constraints

| Control | Setting | Rationale |
|---|---|---|
| ECS Exec | Disabled (production) | Prevent interactive shell access |
| `readonlyRootFilesystem` | `false` (Playwright needs /tmp) | Playwright browser cache requires write; ephemeral storage only |
| `privileged` | `false` | No kernel capabilities needed |
| `user` | Non-root UID | Principle of least privilege |
| Public IP | `DISABLED` | Private subnet only (SEC-NET-001) |
| Port mappings | None | No inbound connectivity (SEC-AUTH-003) |
