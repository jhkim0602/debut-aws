# Security Requirements: crawler-task

## Document Status

- **Unit**: UoW-15 `crawler-task`
- **Phase**: Construction / NFR Requirements
- **Depth**: Comprehensive
- **Parent**: U5/U6 (D5 ECS one-shot Fargate Task)
- **Date**: 2026-07-27

---

## 1. Authentication Requirements

### 1.1 Service Identity

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-AUTH-001 | crawler-task runs as an ECS task with a dedicated IAM Task Role (`crawler-task-role`). No long-lived AWS credentials (access keys) are stored or injected. | CloudTrail shows only AssumeRole via ECS task credential provider; zero static keys in container env, Secrets Manager, or task definition. |
| SEC-AUTH-002 | The EventBridge Scheduler invocation uses a dedicated Scheduler Execution Role with permission limited to `ecs:RunTask` on the crawler-task task definition ARN only. | IAM policy review confirms Resource constraint; no wildcard. |
| SEC-AUTH-003 | crawler-task does not expose any HTTP listener. It is not reachable from the internet, ALB, or other services via network. Authentication of inbound requests is N/A by design. | Security group has zero inbound rules; task definition has no port mappings. |

### 1.2 Downstream Service Authentication

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-AUTH-004 | Access to SQS queues (task distribution, DLQ) uses the task IAM role with `sqs:ReceiveMessage`, `sqs:DeleteMessage`, `sqs:SendMessage` scoped to queue ARN. | IAM policy analysis confirms exact queue ARN, no `*`. |
| SEC-AUTH-005 | Access to DynamoDB tables (crawl state, cursor) uses the task IAM role with `dynamodb:GetItem`, `dynamodb:PutItem`, `dynamodb:UpdateItem`, `dynamodb:Query` scoped to table ARN and index ARN. | IAM policy analysis confirms exact table/index ARN. |
| SEC-AUTH-006 | PostgreSQL access (via content-ingestion library) uses short-lived credentials rotated by Secrets Manager with automatic rotation enabled (30-day max). Connection uses IAM database authentication or Secrets Manager-managed password. | Rotation configuration present; no hardcoded DB password in code or env. |
| SEC-AUTH-007 | Optional Bedrock enrichment calls use the task IAM role with `bedrock:InvokeModel` scoped to the specific model ARN(s) in the approved region. | IAM policy confirms model-level ARN constraint. |

---

## 2. Authorization Rules

### 2.1 Least-Privilege IAM Policy

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-AUTHZ-001 | The crawler-task IAM role follows least-privilege: only SQS, DynamoDB, Secrets Manager (read), Bedrock (invoke), CloudWatch (logs/metrics/traces), ECR (pull), and PostgreSQL connectivity are permitted. No `s3:*`, `ec2:*`, `iam:*`, or administrative actions. | IAM Access Analyzer shows zero unused permissions after 30 days of operation. |
| SEC-AUTHZ-002 | The task cannot modify its own IAM role, create new roles, or assume cross-account roles. `iam:*` and `sts:AssumeRole` (except ECS task credential) are explicitly denied. | Explicit deny statement in policy; penetration test confirms. |
| SEC-AUTHZ-003 | DynamoDB access is restricted to the crawler-specific table(s) with partition key prefix matching the service identifier. No cross-table or cross-service data access. | Table-level ARN constraint plus condition key on `dynamodb:LeadingKeys` where applicable. |
| SEC-AUTHZ-004 | PostgreSQL connection uses a dedicated database user (`crawler_writer`) with INSERT/UPDATE on content tables only. No DDL, no DELETE on user tables, no access to auth/profile/interview schemas. | Database role grants reviewed; `REVOKE ALL` on non-owned schemas confirmed. |

### 2.2 Operational Authorization

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-AUTHZ-005 | Manual re-trigger of crawl tasks by operators requires the operator IAM principal and is audited via CloudTrail. Operator actions are distinguishable from scheduled executions. | CloudTrail event shows distinct principal; audit log includes actor/target/timestamp. |
| SEC-AUTHZ-006 | Source allowlist modifications require code review and deployment; they cannot be changed at runtime via environment variables or DynamoDB self-modification. | Allowlist is compiled into the container image or loaded from a versioned config file validated at build time. |

---

## 3. Data Protection

### 3.1 Data at Rest

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-DAT-001 | DynamoDB tables use AWS-managed encryption (SSE with `aws/dynamodb` KMS key) at rest. | Table description shows `SSEDescription.Status = ENABLED`. |
| SEC-DAT-002 | PostgreSQL storage is encrypted at rest with AWS KMS (AES-256). | RDS/Aurora instance shows `StorageEncrypted = true`. |
| SEC-DAT-003 | SQS queues use SSE-SQS or SSE-KMS encryption at rest. | Queue attribute `SqsManagedSseEnabled = true` or `KmsMasterKeyId` present. |
| SEC-DAT-004 | ECS task ephemeral storage does not persist crawled HTML beyond the task lifetime. No EBS volumes or EFS mounts are attached. | Task definition has no volume mounts; ephemeral storage is cleaned on task stop. |
| SEC-DAT-005 | Crawled content stored in PostgreSQL is public technical content only. No personal data (PII) is collected, stored, or processed. Content hash and provenance metadata are stored alongside content. | Data classification audit confirms zero PII fields; content-ingestion library rejects PII-bearing sources. |

### 3.2 Data in Transit

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-DAT-006 | All AWS service calls (SQS, DynamoDB, Bedrock, Secrets Manager, CloudWatch) use TLS 1.2+ via AWS SDK HTTPS endpoints. | Network capture shows zero plaintext AWS API calls; SDK config enforces HTTPS. |
| SEC-DAT-007 | PostgreSQL connections use TLS 1.2+ with certificate validation (`sslmode=verify-full` or `verify-ca`). | psycopg3 connection string includes `sslmode=verify-full`; certificate bundle is the RDS CA bundle. |
| SEC-DAT-008 | Outbound HTTP fetches to crawl sources use HTTPS only. HTTP-only sources are rejected unless explicitly allowlisted with documented justification and risk acceptance. | Fetch client enforces `https://` scheme by default; HTTP allowlist is empty at launch. |

---

## 4. Network Security

### 4.1 Network Isolation

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-NET-001 | crawler-task runs in private subnets with no public IP assignment. Outbound internet access is via NAT Gateway only. | Task networking config: `assignPublicIp = DISABLED`; subnet route table shows NAT GW for 0.0.0.0/0. |
| SEC-NET-002 | Security group allows outbound HTTPS (443) to internet (for crawling) and to VPC endpoints / managed services. No inbound rules. | Security group review: ingress rules = 0; egress limited to 443 + VPC CIDR for DB. |
| SEC-NET-003 | AWS service access (SQS, DynamoDB, Secrets Manager, CloudWatch, Bedrock) uses VPC Interface Endpoints where available to avoid NAT traversal for AWS traffic. | VPC endpoint configuration present for DynamoDB (gateway), SQS, Secrets Manager, CloudWatch Logs. |
| SEC-NET-004 | PostgreSQL access is restricted to the database security group allowing ingress from the crawler-task security group on port 5432 only. | DB security group ingress: source = crawler-task SG, port = 5432, protocol = TCP. |

### 4.2 SSRF Prevention

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-NET-005 | The content-ingestion library validates all fetch targets against a compiled domain allowlist before DNS resolution. Requests to non-allowlisted domains are rejected with an error. | Unit test: non-allowlisted domain returns `FetchDeniedError`; no network request is made. |
| SEC-NET-006 | After DNS resolution, resolved IP addresses are validated against a denylist: RFC 1918 (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16), link-local (169.254.0.0/16), loopback (127.0.0.0/8), and AWS metadata (169.254.169.254). | Unit test: resolution to any private/metadata IP raises `SSRFBlockedError`. |
| SEC-NET-007 | HTTP redirects are followed up to 3 hops maximum. Each redirect target is re-validated against allowlist and IP denylist. | Integration test: redirect to internal IP is blocked at redirect validation step. |
| SEC-NET-008 | DNS rebinding is mitigated by pinning the resolved IP for the duration of the request (no re-resolution after initial connect). | Implementation review confirms IP pinning in fetch adapter. |

---

## 5. Secret Management

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-SEC-001 | Database credentials are stored in AWS Secrets Manager with automatic rotation (30-day maximum interval). | Secret rotation configuration shows `RotationEnabled = true`, `RotationInterval <= 30 days`. |
| SEC-SEC-002 | No secrets (DB passwords, API keys, tokens) appear in: task definition environment variables, container image layers, source code, build logs, or CloudWatch logs. | Secret scan (Trivy, gitleaks) on image + repo = zero findings; log sampling confirms no credential patterns. |
| SEC-SEC-003 | Secrets Manager access is via the task IAM role with `secretsmanager:GetSecretValue` scoped to the specific secret ARN(s) for this service. | IAM policy Resource field lists exact secret ARNs. |
| SEC-SEC-004 | If external source APIs require authentication (e.g., GitHub API token for rate limit elevation), tokens are stored in Secrets Manager, rotated, and scoped to read-only repository/content access. | Token permission audit; rotation evidence. |
| SEC-SEC-005 | Runtime environment receives secrets via Secrets Manager SDK call at startup, not via ECS task definition secrets injection (to support rotation without task restart for long-running scenarios -- though crawler-task is one-shot, this establishes the pattern). | Code review confirms SDK-based secret retrieval. |

---

## 6. Compliance & Regulatory

### 6.1 OWASP Top 10 Mapping

| OWASP Category | Applicability | Mitigation |
|---|---|---|
| A01:2021 Broken Access Control | Medium - service-to-service only | IAM least-privilege, no user-facing endpoints, DynamoDB/RDS per-table scoping |
| A02:2021 Cryptographic Failures | Medium | TLS 1.2+ in transit, KMS at rest, no custom crypto |
| A03:2021 Injection | High - HTML/content parsing | content-ingestion library sanitizes parsed content; parameterized queries via psycopg3; no dynamic SQL |
| A04:2021 Insecure Design | Medium | Domain allowlist, rate limiting, SSRF prevention by design |
| A05:2021 Security Misconfiguration | Medium | IaC-defined security groups, no default credentials, no debug endpoints |
| A06:2021 Vulnerable Components | High - external libraries | Automated dependency scanning (Trivy, pip-audit) in CI; Critical/High blocks merge |
| A07:2021 Identification & Authentication Failures | Low - no user auth | IAM-only; no session management needed |
| A08:2021 Software & Data Integrity Failures | Medium | Container image signing, SBOM, dependency lock (pip-compile/uv.lock) |
| A09:2021 Security Logging & Monitoring | Medium | Structured audit events, CloudWatch alarms on anomalies |
| A10:2021 Server-Side Request Forgery | High | Domain allowlist + IP denylist + redirect validation (SEC-NET-005 through SEC-NET-008) |

### 6.2 GDPR / Data Protection

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-GDPR-001 | crawler-task processes only publicly available technical content (blog posts, documentation, job postings from approved sources). No personal data is intentionally collected. | Data flow diagram confirms zero PII fields; source allowlist excludes user-profile pages. |
| SEC-GDPR-002 | If inadvertent PII is detected in crawled content (email addresses, phone numbers in article bodies), the content-ingestion library strips or redacts before storage. | PII detection regex/heuristic test suite; redacted content audit. |
| SEC-GDPR-003 | Crawl source compliance: robots.txt is respected. Sources with restrictive ToS are excluded from the allowlist. | robots.txt parser integration test; ToS review checklist per source. |

---

## 7. STRIDE Threat Summary

| Threat | Attack Vector | Impact | Likelihood | Risk | Mitigation |
|---|---|---|---|---|---|
| **Spoofing** | Attacker triggers unauthorized task execution | Unauthorized crawling, resource consumption | Low (requires IAM principal or EventBridge access) | Low | SEC-AUTH-002: Scheduler role scoped to task ARN; CloudTrail audit |
| **Tampering** | Malicious content injected via compromised source | XSS if content served raw; data pollution | Medium (source site compromise) | Medium | Content sanitization in ingestion library; content hash verification; provenance tracking |
| **Repudiation** | Operator re-triggers crawl without audit trail | Inability to attribute actions | Low | Low | SEC-AUTHZ-005: CloudTrail + application audit log with actor/action/target/timestamp |
| **Information Disclosure** | SSRF exploiting crawler to access internal services | Exposure of internal metadata, credentials | High (crawler fetches arbitrary URLs if allowlist bypassed) | Medium | SEC-NET-005 to SEC-NET-008: Multi-layer SSRF prevention (allowlist + IP denylist + redirect check + DNS pinning) |
| **Denial of Service** | Malicious source returns infinite response / slow loris | Task timeout, resource exhaustion, SQS backlog | Medium | Medium | Response size limit (10MB), connection timeout (30s), read timeout (60s), task-level timeout (15min), SQS visibility timeout |
| **Elevation of Privilege** | Container escape or IAM role abuse | Access to other services' data or AWS resources | Low (Fargate isolation + least-privilege IAM) | Low | SEC-AUTHZ-001: Minimal IAM; SEC-AUTHZ-002: Explicit deny on IAM/STS; Fargate kernel isolation |

---

## 8. Security Test Acceptance Criteria

### 8.1 Automated Security Gates (CI)

| Test Category | Tool | Pass Criteria | Blocks |
|---|---|---|---|
| Static Application Security Testing | Bandit 1.8+, Semgrep | Zero High/Critical findings in crawler-task code | Merge |
| Dependency Vulnerability Scan | pip-audit, Trivy | Zero Critical/High CVEs with available fix | Merge |
| Container Image Scan | Trivy | Zero Critical/High OS/library CVEs | Deployment |
| Secret Detection | gitleaks, Trivy secret scan | Zero findings | Merge |
| IaC Security Scan | Checkov / tfsec (on CDK-synthesized CFn) | Zero High findings on crawler-task resources | Merge |
| SSRF Regression Tests | pytest (unit + integration) | All SSRF prevention tests pass | Merge |

### 8.2 Pre-Deployment Validation

| Test Category | Method | Pass Criteria |
|---|---|---|
| IAM Policy Review | AWS IAM Access Analyzer | Zero external access findings; zero unused permissions after baseline period |
| Network Connectivity Test | Integration test in ephemeral env | Task reaches only: approved crawl sources, DynamoDB, SQS, PostgreSQL, CloudWatch, Secrets Manager, Bedrock. Cannot reach: metadata service (169.254.169.254), other ECS services, internal ALB |
| SSRF Penetration Test | Manual test with crafted URLs | All private IP ranges, metadata endpoint, and non-allowlisted domains are blocked |
| Credential Rotation Test | Rotate DB secret; run task | Task retrieves new credential and completes successfully |
| DLQ Security Test | Inject malformed message | Task logs error, does not crash, does not expose internal state in error message |

### 8.3 Runtime Security Monitoring

| Signal | Detection | Response |
|---|---|---|
| Anomalous outbound connections | VPC Flow Logs + CloudWatch Anomaly Detection | Alert + investigate |
| Unusual DynamoDB access patterns | CloudTrail + metric alarm on throttled/denied requests | Alert |
| Task execution outside schedule | CloudTrail `RunTask` event without matching Scheduler trigger | Alert + audit |
| Container runtime anomaly | ECS Exec disabled; GuardDuty ECS Runtime Monitoring (if enabled) | Alert |

---

## Upstream Coverage

Consumes: requirements.md SS NFR-PERF, SS NFR-SEC, SS NFR-REL, SS NFR-MNT; functional-design artifacts for crawler-task; application-design components.md and services.md D5 definition; unit-of-work.md UoW-15 constraints.

Specific requirement traceability:
- NFR-SEC-001 (input validation) -> SEC-NET-005 to SEC-NET-008, content-ingestion sanitization
- NFR-SEC-002 (TLS + encryption) -> SEC-DAT-006, SEC-DAT-007, SEC-DAT-001, SEC-DAT-002
- NFR-SEC-003 (least-privilege IAM) -> SEC-AUTHZ-001 to SEC-AUTHZ-004
- NFR-SEC-004 (OIDC, no static keys) -> SEC-AUTH-001, SEC-AUTH-002
- NFR-SEC-005 (Critical/High blocks) -> Section 8.1 automated gates
- NFR-SEC-006 (audit trail) -> SEC-AUTHZ-005, Section 8.3
- NFR-SEC-007 (zero real PII) -> SEC-GDPR-001, SEC-DAT-005
- FR-CRW-001 to FR-CRW-006 -> Domain allowlist, robots.txt, rate limiting, operational controls

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — Security requirements are complete (34 testable requirements across 8 sections), OWASP and STRIDE coverage is present, test acceptance criteria span CI gates and pre-deployment validation. Tech stack decisions include 6 alternatives-rejected with criteria tables. Upstream traceability is explicit. One documentation discrepancy noted: tech-stack-decisions.md describes DynamoDB as "crawl state & cursor" (table `crawler-state`) while domain-entities.md authoritatively places cursor in PostgreSQL and uses DynamoDB only for deduplication/lease (`CrawlerDeduplication`). This does not affect the security boundary since IAM scoping correctly covers both DynamoDB and PostgreSQL access regardless of which holds cursor state.
