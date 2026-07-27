# Security Requirements — data-contracts

## Upstream Coverage
Consumes: requirements.md §NFR-SEC-001, §NFR-SEC-002, §NFR-SEC-003, §NFR-SEC-004, §NFR-SEC-005, §NFR-SEC-006, §NFR-SEC-007, §NFR-PERF, §NFR-REL, §NFR-MNT; functional-design artifacts for data-contracts (domain-entities.md, business-rules.md, business-logic-model.md)

---

## 1. Authentication Requirements

The `data-contracts` package itself has **no runtime authentication surface** — it is a pure TypeScript schema library consumed at build time. Authentication requirements apply exclusively to tooling and pipeline access.

| ID | Requirement | Rationale |
|----|-------------|-----------|
| SEC-DC-AUTH-01 | `drizzle-kit migrate` execution MUST be restricted to the CI/CD pipeline identity (GitHub Actions OIDC → AWS IAM role) or an authorized operator with explicit audit trail. | BR-DC-03 forbids runtime DDL; only pipeline may mutate schema. |
| SEC-DC-AUTH-02 | No human developer credential may connect directly to the shared-environment PostgreSQL instance to execute DDL. Local development uses ephemeral containers with synthetic data only. | NFR-SEC-003 least-privilege; NFR-SEC-007 no real personal data. |
| SEC-DC-AUTH-03 | The migration runner identity MUST authenticate via short-lived OIDC tokens (< 1 hour TTL) federated from GitHub Actions to AWS STS. No static AWS access keys. | NFR-SEC-004 OIDC mandate; project Forbidden: no static AWS keys. |

## 2. Authorization Rules

| ID | Requirement | Rationale |
|----|-------------|-----------|
| SEC-DC-AUTHZ-01 | The IAM role executing migrations MUST have permissions limited to: `rds-data:ExecuteStatement`, `rds-data:BatchExecuteStatement` on the target DB cluster ARN, and `secretsmanager:GetSecretValue` for the DB credentials secret ARN only. No `rds:*`, `ec2:*`, or wildcard actions. | NFR-SEC-003 least-privilege per resource. |
| SEC-DC-AUTHZ-02 | Schema file modifications (PRs touching `packages/data-contracts/src/schema/` or `src/migrations/`) MUST require human review from a second team member before merge. | Team rule: security/infrastructure/database changes require human cross-review. |
| SEC-DC-AUTHZ-03 | The `drizzle-kit generate` command (schema diff → SQL) may run locally or in CI without elevated DB permissions (it operates on TypeScript source only). `drizzle-kit migrate` requires DB write permissions and is pipeline-only. | Separation of generate (safe) from migrate (destructive). |
| SEC-DC-AUTHZ-04 | Branch protection rules MUST prevent direct pushes to the integration branch for migration files. All migration changes go through the approved merge flow. | NFR-SEC-006 audit trail; project Forbidden: no bypass of approved merge policy. |

## 3. Data Protection

### 3.1 Data at Rest

| ID | Requirement | Rationale |
|----|-------------|-----------|
| SEC-DC-DAR-01 | The PostgreSQL 16 instance (RDS) MUST use AWS-managed encryption at rest with `aws/rds` KMS key (AES-256). | NFR-SEC-002 storage encryption. |
| SEC-DC-DAR-02 | Automated backups MUST be encrypted with the same KMS key. Backup retention: 7 days minimum per NFR-OPS-005. | NFR-REL-003 RPO 24h; NFR-OPS-005 backup retention. |
| SEC-DC-DAR-03 | No migration file may contain actual personal data, credentials, or secrets. All seed/test data in migrations MUST be synthetic. | NFR-SEC-007 zero real personal data. |
| SEC-DC-DAR-04 | JSONB columns (`skills`, `social_links`, `config`, `content`, `metadata`, `data`) MUST NOT store credentials, tokens, or encryption keys. Schema documentation must mark which columns may contain user-generated content for downstream sanitization. | Defense-in-depth; OWASP A03:2021 sensitive data exposure. |

### 3.2 Data in Transit

| ID | Requirement | Rationale |
|----|-------------|-----------|
| SEC-DC-DIT-01 | All connections from application services to PostgreSQL MUST use TLS 1.2+ with certificate verification (`sslmode=verify-full` or `require` with RDS CA bundle). | NFR-SEC-002 transit encryption. |
| SEC-DC-DIT-02 | The `DATABASE_URL` connection string used by `drizzle-kit migrate` in CI MUST be retrieved from AWS Secrets Manager at pipeline runtime, never stored in repository files, environment variable files, or CI logs. | NFR-SEC-004 no stored secrets. |

## 4. Network Security

| ID | Requirement | Rationale |
|----|-------------|-----------|
| SEC-DC-NET-01 | The RDS instance MUST reside in a private subnet with no public IP. Only VPC-internal security group ingress from approved application and pipeline compute (ECS tasks, Lambda, GitHub Actions runner VPC endpoint) on port 5432. | NFR-SEC-003 network least-privilege. |
| SEC-DC-NET-02 | The migration pipeline runner (GitHub Actions) accesses RDS through either: (a) VPC-connected self-hosted runner, or (b) RDS Proxy with IAM authentication in a public-facing proxy subnet. Direct internet exposure of the DB is forbidden. | Defense-in-depth; OWASP network controls. |
| SEC-DC-NET-03 | Security group rules MUST NOT use `0.0.0.0/0` or `::/0` for inbound rules to the database. Outbound from DB should be restricted to necessary AWS service endpoints only. | NFR-SEC-003 no wildcard without justification. |

## 5. Secret Management

| ID | Requirement | Rationale |
|----|-------------|-----------|
| SEC-DC-SEC-01 | Database credentials (username/password for `drizzle-kit migrate`) MUST be stored in AWS Secrets Manager with automatic rotation enabled (rotation interval: 30 days maximum). | NFR-SEC-002 central secret store + rotation. |
| SEC-DC-SEC-02 | The `DATABASE_URL` environment variable MUST be assembled at pipeline runtime from Secrets Manager values. It MUST NOT appear in: `.env` files committed to git, CI workflow YAML as plaintext, Docker images, or build logs. | NFR-SEC-004 no long-lived secrets in repo/pipeline. |
| SEC-DC-SEC-03 | `drizzle.config.ts` references `process.env.DATABASE_URL` — this file MUST remain in the repository (it is code), but the actual URL value MUST only be provided at execution time via CI secrets or Secrets Manager resolution. | Separation of config shape from secret values. |
| SEC-DC-SEC-04 | If RDS IAM authentication is adopted (recommended path), no password is needed — the pipeline role generates a short-lived auth token. Decision recorded in tech-stack-decisions.md. | NFR-SEC-004 OIDC + ephemeral credentials preferred. |

## 6. Compliance & Regulatory

### 6.1 OWASP Top 10 Relevance to data-contracts

| OWASP Category | Applicability | Mitigation |
|----------------|---------------|------------|
| A01:2021 Broken Access Control | Migration execution access control | SEC-DC-AUTHZ-01 through -04; pipeline-only migration |
| A02:2021 Cryptographic Failures | Data at rest/transit encryption | SEC-DC-DAR-01, SEC-DC-DIT-01 |
| A03:2021 Injection | SQL injection via migration files | Migrations are authored SQL reviewed by humans; no dynamic SQL generation from user input at schema level |
| A04:2021 Insecure Design | Schema missing constraints | Foreign keys, UNIQUE constraints, NOT NULL enforced at DB level (domain-entities.md) |
| A05:2021 Security Misconfiguration | DB network exposure, default credentials | SEC-DC-NET-01 through -03, SEC-DC-SEC-01 |
| A06:2021 Vulnerable Components | Drizzle ORM / drizzle-kit CVEs | Dependency scanning in CI (SEC-DC-TEST-05) |
| A07:2021 Auth Failures | N/A (no runtime auth surface) | Enforced at consuming services, not this package |
| A08:2021 Software & Data Integrity | Migration file tampering post-merge | BR-DC-02 immutability; branch protection; signed commits if adopted |
| A09:2021 Logging & Monitoring | Migration execution audit | SEC-DC-AUDIT-01 below |
| A10:2021 SSRF | N/A (no network calls) | Package makes zero outbound requests |

### 6.2 GDPR Considerations

| ID | Requirement | Rationale |
|----|-------------|-----------|
| SEC-DC-GDPR-01 | Schema MUST support cascading delete or nullification of user data when user exercises right to erasure (Article 17). FK relationships use `users.id` as anchor; deletion strategy (CASCADE vs SET NULL vs application-managed) documented per table. | FR-DAT-005 user deletion with referential integrity. |
| SEC-DC-GDPR-02 | No column in the schema may store data that cannot be attributed to a specific user or purpose. All JSONB columns storing user-generated content must be documented with data classification (PII, UGC, system metadata). | Data minimization principle (Article 5). |
| SEC-DC-GDPR-03 | Personal data columns must be identifiable in schema documentation for downstream data-subject-access-request (DSAR) tooling. Columns: `email`, `display_name`, `avatar_url`, `bio`, `headline`, `location`, `skills`, `social_links`. | Article 15 right of access. |

## 7. STRIDE Threat Summary

| Threat | Attack Vector | Impact | Mitigation | Residual Risk |
|--------|--------------|--------|------------|---------------|
| **Spoofing** | Attacker impersonates CI pipeline to execute unauthorized migrations | Full schema corruption, data loss | SEC-DC-AUTH-01/03: OIDC-only auth, no static keys; SEC-DC-AUTHZ-04: branch protection | Low — requires compromised GitHub OIDC provider |
| **Tampering** | Malicious modification of committed migration files | Data loss, privilege escalation via schema change | BR-DC-02: immutability rule; SEC-DC-AUTHZ-02: mandatory human review; Git signed commits | Low — requires merge approval bypass |
| **Repudiation** | Migration executed without audit trail | Cannot determine who/when schema changed | SEC-DC-AUDIT-01: CloudTrail + pipeline logs with correlation ID | Very Low — AWS CloudTrail is append-only |
| **Information Disclosure** | DATABASE_URL leaked in logs/commits | Unauthorized DB access | SEC-DC-SEC-02/03: runtime-only secret assembly; log scrubbing | Low — defense-in-depth with rotation |
| **Denial of Service** | Malformed migration causes DB lock/crash | Application downtime | Migration testing in isolated environment before shared deploy; transaction-per-migration rollback | Low — validated in pre-deploy window |
| **Elevation of Privilege** | Developer runs `drizzle-kit migrate` with overprivileged local credentials against shared DB | Unauthorized schema mutation | SEC-DC-NET-01: private subnet; SEC-DC-AUTH-02: no direct human access to shared DB | Low — network boundary prevents access |

### Audit Requirements

| ID | Requirement | Rationale |
|----|-------------|-----------|
| SEC-DC-AUDIT-01 | Every `drizzle-kit migrate` execution MUST produce an immutable audit record containing: actor (pipeline run ID or operator), timestamp (UTC), migration files applied, target DB identifier, success/failure status, and correlation ID. | NFR-SEC-006 immutable audit evidence. |
| SEC-DC-AUDIT-02 | Failed migration attempts MUST be logged with the error detail and automatically trigger an alert to the on-call channel. | NFR-REL-002 RTO support; incident awareness. |

## 8. Security Test Acceptance Criteria

| ID | Test | Pass Criteria | Frequency |
|----|------|---------------|-----------|
| SEC-DC-TEST-01 | Secret scan on repository (e.g., `gitleaks`, `trufflehog`) | Zero findings of DB credentials, AWS keys, or connection strings in committed files | Every PR (CI required check) |
| SEC-DC-TEST-02 | IAM policy analysis for migration role | No `*` actions, no `*` resources; only approved actions on specific ARNs | On IaC change + quarterly review |
| SEC-DC-TEST-03 | Migration file immutability check | `git diff` of already-released migration files against `main` returns empty for all numbered files below current HEAD | Every PR touching `src/migrations/` |
| SEC-DC-TEST-04 | No raw DDL in consuming packages | `grep -rE "CREATE TABLE|ALTER TABLE|DROP TABLE|CREATE INDEX" packages/{platform-api,interview-runtime,ai-job-worker}/src/` returns zero matches | Every PR (CI lint step) |
| SEC-DC-TEST-05 | Dependency vulnerability scan (drizzle-orm, drizzle-kit, pg, typescript) | Zero Critical/High CVEs without approved exception (owner + expiry) | Every PR + daily scheduled scan |
| SEC-DC-TEST-06 | TLS verification test for DB connection | Connection attempt without TLS or with invalid certificate MUST be rejected | Integration test in isolated validation |
| SEC-DC-TEST-07 | Migration rollback test | Each new migration has a corresponding down script; `migrate down` restores previous state with zero data loss on synthetic test data | Pre-deploy validation window |
| SEC-DC-TEST-08 | Synthetic data verification | All data in migration files and test fixtures passes PII detection scan (zero real names, emails, phones) | Every PR (CI check) |

---

## Review
**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — Security requirements are complete (authentication, authorization, data protection, network, secrets, compliance, STRIDE) with 8 testable acceptance criteria. Tech stack decisions document 12 alternatives-rejected with rationale and full decision traceability. No contradictions with functional design (domain-entities.md, business-rules.md). Unit kind (spec/library) correctly reflected: no runtime auth surface, focus on pipeline security and data-at-rest/transit. All upstream requirements (NFR-SEC-001 through -007, NFR-PERF, NFR-REL, NFR-MNT) are traceable.
