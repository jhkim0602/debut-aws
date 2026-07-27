# Security Design — data-contracts

## Upstream Coverage

Consumes:
- `construction/data-contracts/nfr-requirements/security-requirements.md` (SEC-DC-AUTH-01 through -03, SEC-DC-AUTHZ-01 through -04, SEC-DC-DAR-01 through -04, SEC-DC-DIT-01 through -02, SEC-DC-NET-01 through -03, SEC-DC-SEC-01 through -04, SEC-DC-AUDIT-01 through -02, SEC-DC-TEST-01 through -08)
- `construction/data-contracts/nfr-requirements/tech-stack-decisions.md` (AWS RDS PostgreSQL 16, Drizzle ORM 0.44.x, drizzle-kit 0.30.x, AWS Secrets Manager, IAM OIDC federation, KMS, VPC private subnets)
- `construction/data-contracts/functional-design/domain-entities.md` (users, user_profiles tables; JSONB type contracts; migration contract)
- `construction/data-contracts/functional-design/business-logic-model.md` (schema generation, migration application, type generation workflows)

---

## 1. Security Architecture Overview

The `data-contracts` package is a **spec-kind unit with no runtime HTTP surface**. It exports TypeScript schema definitions, inferred types, and SQL migration files. Its security architecture focuses on three boundaries:

1. **Pipeline boundary** — Who can execute schema mutations (migrations) against the shared PostgreSQL instance
2. **Data boundary** — How data is protected at rest and in transit within RDS
3. **Supply chain boundary** — How the schema source and migration files are protected from tampering

```
┌─────────────────────────────────────────────────────────────────┐
│  Developer Workstation                                          │
│  ┌──────────────────────┐                                      │
│  │ drizzle-kit generate │ ← operates on TypeScript source only │
│  │ (no DB credentials)  │                                      │
│  └──────────┬───────────┘                                      │
│             │ PR with new migration SQL                         │
└─────────────┼───────────────────────────────────────────────────┘
              │
              ▼
┌─────────────────────────────────────────────────────────────────┐
│  GitHub (VCS + Branch Protection)                               │
│  ┌──────────────────────────────────────┐                      │
│  │ Required human review for schema PRs │ SEC-DC-AUTHZ-02      │
│  │ Migration immutability check         │ SEC-DC-TEST-03       │
│  │ Secret scan (gitleaks)               │ SEC-DC-TEST-01       │
│  │ DDL authority lint                   │ SEC-DC-TEST-04       │
│  └──────────────────┬───────────────────┘                      │
│                     │ merge approved                            │
└─────────────────────┼───────────────────────────────────────────┘
                      │
                      ▼
┌─────────────────────────────────────────────────────────────────┐
│  GitHub Actions (CI/CD Pipeline)                                │
│  ┌────────────────────────────────────────────────────────────┐ │
│  │ 1. OIDC token request → AWS STS AssumeRoleWithWebIdentity │ │
│  │ 2. Fetch DATABASE_URL from Secrets Manager                 │ │
│  │ 3. drizzle-kit migrate --config drizzle.config.ts          │ │
│  │ 4. Emit audit record to CloudWatch Logs                    │ │
│  └────────────────────────────┬───────────────────────────────┘ │
│                               │                                  │
└───────────────────────────────┼──────────────────────────────────┘
                                │ TLS 1.2+ (sslmode=verify-full)
                                ▼
┌─────────────────────────────────────────────────────────────────┐
│  AWS VPC — Private Subnets                                      │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │ Amazon RDS for PostgreSQL 16                             │   │
│  │ • KMS encryption at rest (aws/rds, AES-256)             │   │
│  │ • Security Group: port 5432 from pipeline SG only       │   │
│  │ • No public IP; no 0.0.0.0/0 ingress                   │   │
│  │ • Automated backups (7-day retention, encrypted)        │   │
│  └─────────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────┘
```

---

## 2. Authentication Architecture

### 2.1 Pipeline Authentication (Primary Path)

This package has **no runtime authentication surface**. Authentication applies exclusively to the migration pipeline identity.

| Component | Mechanism | Implementation |
|-----------|-----------|----------------|
| GitHub Actions → AWS | OIDC federation | `aws-actions/configure-aws-credentials@v4` with `role-to-assume` pointing to `arn:aws:iam::<account>:role/data-contracts-migration-role`; audience `sts.amazonaws.com`; token TTL < 1 hour |
| AWS STS → IAM role | `AssumeRoleWithWebIdentity` | Trust policy: `"Condition": { "StringEquals": { "token.actions.githubusercontent.com:sub": "repo:<org>/<repo>:ref:refs/heads/<integration-branch>" } }` |
| IAM role → Secrets Manager | `secretsmanager:GetSecretValue` | Scoped to ARN `arn:aws:secretsmanager:<region>:<account>:secret:data-contracts/database-url-*` |
| IAM role → RDS | `rds-data:ExecuteStatement`, `rds-data:BatchExecuteStatement` | Scoped to cluster ARN; alternative: standard pg connection with retrieved credentials |

### 2.2 Developer Authentication (Local Only)

| Scenario | Mechanism |
|----------|-----------|
| Local `drizzle-kit generate` | No DB connection required — operates on TypeScript source files only |
| Local integration test | Ephemeral Docker PostgreSQL container (`postgres:16-alpine`); credentials are hardcoded synthetic (`postgres/postgres`) in docker-compose.test.yml — never touch shared environment |
| Direct shared-environment access | **Forbidden** — SEC-DC-AUTH-02. No human credential exists for the shared RDS instance. Network boundary (private subnet + SG) enforces this even if a credential were somehow obtained |

### 2.3 Future: RDS IAM Authentication

Per tech-stack-decisions.md, the long-term path replaces password-based auth with RDS IAM authentication:

```typescript
// Future migration runner (when drizzle-kit supports token-based auth)
import { RDS } from '@aws-sdk/client-rds';
const rds = new RDS({ region: process.env.AWS_REGION });
const token = await rds.generateAuthToken({
  hostname: process.env.RDS_HOSTNAME,
  port: 5432,
  username: 'migration_runner',
});
// Token is valid for 15 minutes — no password stored anywhere
```

Until drizzle-kit natively supports token injection, the initial implementation uses rotated passwords via Secrets Manager (30-day rotation cycle per SEC-DC-SEC-01).

---

## 3. Authorization Design

### 3.1 IAM Policy — Migration Runner Role

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowMigrationExecution",
      "Effect": "Allow",
      "Action": [
        "rds-data:ExecuteStatement",
        "rds-data:BatchExecuteStatement"
      ],
      "Resource": "arn:aws:rds:<region>:<account>:cluster:<cluster-id>"
    },
    {
      "Sid": "AllowSecretRead",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": "arn:aws:secretsmanager:<region>:<account>:secret:data-contracts/database-url-*"
    },
    {
      "Sid": "AllowAuditLogging",
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogStream",
        "logs:PutLogEvents"
      ],
      "Resource": "arn:aws:logs:<region>:<account>:log-group:/aws/migration/data-contracts:*"
    }
  ]
}
```

**Explicit denials**: No `rds:*`, `ec2:*`, `iam:*`, `s3:*`, or wildcard (`*`) actions. The role cannot modify its own permissions, create new roles, or access resources outside the migration scope.

### 3.2 Trust Policy — OIDC Scope Restriction

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::<account>:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
        },
        "StringLike": {
          "token.actions.githubusercontent.com:sub": "repo:<org>/<repo>:ref:refs/heads/<integration-branch>"
        }
      }
    }
  ]
}
```

Only the specific repository and integration branch can assume this role. Feature branches, forks, and pull request events are excluded.

### 3.3 Code Review Authorization (VCS Layer)

| Rule | Enforcement |
|------|-------------|
| PRs modifying `packages/data-contracts/src/schema/` require 1 human reviewer | GitHub CODEOWNERS + branch ruleset `required_reviewers: 1` |
| PRs modifying `packages/data-contracts/src/migrations/` require 1 human reviewer | Same CODEOWNERS rule |
| No direct push to integration branch for migration paths | Branch protection `restrict_pushes: true` |
| Migration immutability: previously-released files cannot be modified | CI check SEC-DC-TEST-03: `git diff` against main for numbered files below HEAD |

---

## 4. Encryption Design

### 4.1 Encryption at Rest

| Layer | Mechanism | Key Management | Rotation |
|-------|-----------|----------------|----------|
| RDS storage volumes | AES-256 via AWS KMS | `aws/rds` managed key | Automatic (AWS-managed annual rotation) |
| RDS automated backups | Same KMS key as primary storage | Inherited from instance | Same as primary |
| RDS snapshots | Same KMS key | Inherited | Same |
| Secrets Manager secret | AES-256 via `aws/secretsmanager` managed key | AWS-managed | Automatic |
| CloudWatch Logs | AES-256 via `aws/logs` managed key | AWS-managed | Automatic |

**Decision**: AWS-managed keys (not customer-managed CMK) per tech-stack-decisions.md rationale — single team, single environment, insufficient operational benefit for CMK overhead at current scale.

### 4.2 Encryption in Transit

| Connection Path | Protocol | Configuration |
|-----------------|----------|---------------|
| Pipeline → RDS | TLS 1.2+ | `sslmode=verify-full` in connection string; RDS CA bundle (`rds-combined-ca-bundle.pem`) pinned in pipeline |
| Local test → Docker PG | Plaintext (localhost only) | Acceptable: ephemeral container with synthetic data, no network exposure |
| GitHub Actions → AWS STS | HTTPS/TLS 1.2+ | AWS SDK default; enforced by STS endpoint |
| GitHub Actions → Secrets Manager | HTTPS/TLS 1.2+ | AWS SDK default; VPC endpoint if runner is VPC-connected |

**Connection String Assembly** (pipeline runtime):

```typescript
// Assembled at runtime — never stored in repository or CI YAML
const secret = await secretsManager.getSecretValue({
  SecretId: 'data-contracts/database-url'
});
const { host, port, username, password, dbname } = JSON.parse(secret.SecretString);
const DATABASE_URL = `postgresql://${username}:${password}@${host}:${port}/${dbname}?sslmode=verify-full&sslrootcert=/path/to/rds-ca-bundle.pem`;
```

### 4.3 TLS Verification Enforcement

The `drizzle.config.ts` must enforce TLS when executing in CI:

```typescript
// drizzle.config.ts
import { defineConfig } from 'drizzle-kit';
import fs from 'node:fs';

export default defineConfig({
  schema: './src/schema/index.ts',
  out: './src/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL!, // Contains sslmode=verify-full
    ssl: process.env.CI ? {
      rejectUnauthorized: true,
      ca: fs.readFileSync(process.env.RDS_CA_BUNDLE_PATH || '/etc/ssl/certs/rds-combined-ca-bundle.pem', 'utf8'),
    } : undefined, // Local dev uses Docker without TLS
  },
});
```

---

## 5. Input Validation Strategy

### 5.1 Schema-Level Validation (This Package)

The `data-contracts` package enforces structural constraints at the database level:

| Constraint Type | Implementation | Example |
|-----------------|----------------|---------|
| NOT NULL | Drizzle `.notNull()` | `email: varchar(255).notNull()` |
| UNIQUE | Drizzle `.unique()` | `cognitoSub: varchar(255).notNull().unique()` |
| Foreign Key | Drizzle `references()` | `userId: uuid().references(() => users.id)` |
| Default values | Drizzle `.default()` / `.defaultRandom()` | `id: uuid().primaryKey().defaultRandom()` |
| Type bounds | Column type definition | `varchar(255)` — DB rejects strings > 255 chars |
| JSONB defaults | Drizzle `.default()` | `skills: jsonb().notNull().default('[]')` |

### 5.2 Type-Level Validation (Exported to Consumers)

Drizzle's `.$type<T>()` generic provides compile-time type contracts:

```typescript
// src/schema/user-profiles.ts
export const userProfiles = pgTable('user_profiles', {
  // ...
  skills: jsonb('skills')
    .notNull()
    .default(sql`'[]'::jsonb`)
    .$type<string[]>(),  // Compile-time: consumers must pass string[]
  socialLinks: jsonb('social_links')
    .notNull()
    .default(sql`'{}'::jsonb`)
    .$type<Record<string, string>>(), // Compile-time: consumers must pass Record<string,string>
});
```

### 5.3 Runtime Validation (Consumer Responsibility — Documented Contract)

This package does NOT perform runtime validation (it has no runtime). It documents the validation contract that consuming packages MUST implement:

| Field | Validation Rule | Recommended Library (Consumer) | Traces To |
|-------|-----------------|-------------------------------|-----------|
| `skills` | Array of strings; each element max 64 chars; max 50 items | `zod` schema: `z.array(z.string().max(64)).max(50)` | domain-entities.md §2.2 |
| `social_links` | Record of string keys (platform slug) to URL strings; max 20 entries | `zod` schema: `z.record(z.string(), z.string().url()).refine(obj => Object.keys(obj).length <= 20)` | domain-entities.md §2.2 |
| `email` | Valid email format; max 255 chars | `zod`: `z.string().email().max(255)` | domain-entities.md §2.1 |
| `display_name` | Optional string; max 255 chars | `zod`: `z.string().max(255).optional()` | domain-entities.md §2.1 |
| `avatar_url` | Optional valid URL; max 1024 chars | `zod`: `z.string().url().max(1024).optional()` | domain-entities.md §2.1 |
| `bio` | Optional text; no strict max (text type) | `zod`: `z.string().optional()` | domain-entities.md §2.2 |

**Exported validation schemas** (optional utility for consumers):

```typescript
// src/validation/user-profile.schema.ts — consumers MAY import this
import { z } from 'zod';

export const skillsSchema = z.array(z.string().max(64)).max(50);
export const socialLinksSchema = z.record(z.string(), z.string().url())
  .refine(obj => Object.keys(obj).length <= 20, { message: 'Maximum 20 social links' });
```

### 5.4 Migration File Validation

Migration SQL files are not user input but require integrity validation:

| Check | Enforcement | When |
|-------|-------------|------|
| No dynamic SQL generation | Human review + CI lint | Every PR |
| No user-supplied values embedded | Human review + synthetic data check (SEC-DC-TEST-08) | Every PR |
| Valid SQL syntax | `drizzle-kit migrate` against ephemeral DB in CI | Pre-merge |
| Rollback correctness | Down migration tested against cumulative state | Pre-deploy validation |

---

## 6. Security Headers

**Not applicable** to this unit. The `data-contracts` package has no HTTP surface — it is a build-time schema library. Security headers (CSP, HSTS, X-Frame-Options, X-Content-Type-Options) are the responsibility of the `web-shell` (frontend) and `platform-api` (backend HTTP) units.

---

## 7. Secrets Management

### 7.1 Secret Inventory

| Secret | Storage Location | Consumers | Rotation |
|--------|-----------------|-----------|----------|
| Database credentials (username + password) | AWS Secrets Manager: `data-contracts/database-url` | Migration pipeline IAM role only | 30-day automatic rotation via Lambda rotator |
| RDS CA certificate bundle | Pipeline image filesystem (`/etc/ssl/certs/rds-combined-ca-bundle.pem`) or downloaded at runtime from AWS | Pipeline runtime | Updated when AWS rotates RDS CA (annual; AWS publishes new bundle) |
| GitHub OIDC token | Ephemeral (generated per workflow run) | STS AssumeRoleWithWebIdentity | Per-job (< 1 hour TTL) |

### 7.2 Secret Lifecycle

```
┌────────────────────────────────────────────────────────┐
│ AWS Secrets Manager                                    │
│                                                        │
│ Secret: data-contracts/database-url                    │
│ ┌────────────────────────────────────────────────────┐ │
│ │ Current version: AWSCURRENT                        │ │
│ │ Previous version: AWSPREVIOUS                      │ │
│ │                                                    │ │
│ │ Rotation configuration:                            │ │
│ │   Interval: 30 days                               │ │
│ │   Lambda: rds-password-rotator                     │ │
│ │   Strategy: single-user rotation                   │ │
│ │                                                    │ │
│ │ Access policy:                                     │ │
│ │   Allow: data-contracts-migration-role             │ │
│ │   Deny: * (all others)                            │ │
│ └────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────┘
```

### 7.3 Secret Never-Stored Guarantee

The following locations MUST NOT contain the database URL or credentials:

| Location | Enforcement |
|----------|-------------|
| `.env` files in repository | `.gitignore` + `gitleaks` PR scan (SEC-DC-TEST-01) |
| GitHub Actions workflow YAML | Code review; never use `env:` with plaintext secrets |
| Docker images / layers | Multi-stage build; credentials injected at container runtime only |
| CI build logs | `::add-mask::` for any value retrieved from Secrets Manager |
| `drizzle.config.ts` source | File references `process.env.DATABASE_URL` — the value is runtime-injected |
| Application package source | DDL authority lint (SEC-DC-TEST-04) confirms no DB config in consumers |

### 7.4 Rotation Lambda Design

```typescript
// Lambda: rds-password-rotator (managed alongside IaC)
// Rotation steps (AWS standard single-user rotation):
// 1. createSecret: Generate new password (32 chars, alphanumeric + special)
// 2. setSecret: ALTER ROLE migration_runner PASSWORD '<new>'
// 3. testSecret: Attempt connection with new credentials
// 4. finishSecret: Mark AWSCURRENT; old becomes AWSPREVIOUS
```

---

## 8. Audit Logging Design

### 8.1 Migration Execution Audit Record

Every `drizzle-kit migrate` execution emits a structured JSON log entry to CloudWatch Logs:

```json
{
  "timestamp": "2026-07-28T14:30:00.000Z",
  "event": "migration.executed",
  "correlationId": "run-<github-run-id>-<attempt>",
  "actor": {
    "type": "pipeline",
    "runId": "12345678",
    "repository": "<org>/<repo>",
    "branch": "<integration-branch>",
    "commitSha": "abc123def456",
    "iamRole": "arn:aws:iam::<account>:role/data-contracts-migration-role"
  },
  "target": {
    "dbIdentifier": "aws-debut-shared-pg16",
    "host": "<rds-endpoint>",
    "database": "aws_debut"
  },
  "migrations": [
    {
      "file": "0001_create_users.sql",
      "status": "applied",
      "durationMs": 120
    }
  ],
  "outcome": "success",
  "totalDurationMs": 450
}
```

### 8.2 Log Group Configuration

| Setting | Value | Rationale |
|---------|-------|-----------|
| Log group name | `/aws/migration/data-contracts` | Namespaced; easy to find in CloudWatch |
| Retention | 90 days (hot) + S3 archive (cold, 1 year) | SEC-DC-AUDIT-01 immutable audit; compliance retention |
| Encryption | `aws/logs` managed KMS key | Data protection at rest |
| Access | Read: operations team IAM group; Write: migration pipeline role only | Least privilege |
| Metric filter | `{ $.outcome = "failure" }` → CloudWatch Alarm → SNS → on-call | SEC-DC-AUDIT-02 failure alerting |

### 8.3 AWS CloudTrail Coverage

CloudTrail automatically captures:
- `AssumeRoleWithWebIdentity` calls (who assumed the migration role)
- `GetSecretValue` calls (when secrets were accessed)
- `CreateLogStream`, `PutLogEvents` (audit log writes)
- RDS Data API calls if using Data API path

CloudTrail events are append-only, cross-account auditable, and retained for 90 days in Event History (or indefinitely in a Trail → S3).

### 8.4 Failure Alerting Chain

```
Migration failure detected
  → CloudWatch Logs Metric Filter ($.outcome = "failure")
    → CloudWatch Alarm (threshold: 1 in 1 minute)
      → SNS Topic: data-contracts-migration-failures
        → Email/Slack notification to on-call
        → (Future: PagerDuty integration)
```

---

## 9. Compliance Controls Traceability

| Security Requirement ID | Design Implementation | Verification Method |
|------------------------|----------------------|---------------------|
| SEC-DC-AUTH-01 | OIDC pipeline role (Section 2.1); trust policy restricts to integration branch | SEC-DC-TEST-02: IAM policy analysis |
| SEC-DC-AUTH-02 | No human credentials for shared RDS; private subnet (Section 2.2) | SEC-DC-NET-01 enforcement; network scan |
| SEC-DC-AUTH-03 | OIDC token < 1h TTL; no static AWS keys anywhere (Section 2.1) | gitleaks scan (SEC-DC-TEST-01); IAM audit |
| SEC-DC-AUTHZ-01 | Least-privilege IAM policy (Section 3.1); explicit deny of wildcards | SEC-DC-TEST-02: automated policy analysis tool |
| SEC-DC-AUTHZ-02 | CODEOWNERS + branch ruleset (Section 3.3) | GitHub API audit; ruleset configuration as code |
| SEC-DC-AUTHZ-03 | generate vs migrate separation documented (Section 2.2 vs 2.1) | CI workflow separates jobs; generate has no DB env vars |
| SEC-DC-AUTHZ-04 | Branch protection prevents direct push (Section 3.3) | GitHub branch protection API check |
| SEC-DC-DAR-01 | RDS aws/rds KMS key, AES-256 (Section 4.1) | AWS Config rule: `rds-storage-encrypted` |
| SEC-DC-DAR-02 | Backup encrypted with same key, 7-day retention (Section 4.1) | AWS Config rule: `db-instance-backup-enabled` |
| SEC-DC-DAR-03 | Synthetic data only in migrations; PII scan in CI (Section 5.4) | SEC-DC-TEST-08 |
| SEC-DC-DAR-04 | JSONB columns documented with data classification (Section 5.3) | Schema documentation review; no credential storage contract |
| SEC-DC-DIT-01 | TLS 1.2+ sslmode=verify-full with RDS CA bundle (Section 4.2, 4.3) | SEC-DC-TEST-06: TLS verification integration test |
| SEC-DC-DIT-02 | DATABASE_URL from Secrets Manager at runtime (Section 7.2) | SEC-DC-TEST-01: gitleaks; never-stored checklist (Section 7.3) |
| SEC-DC-NET-01 | Private subnet, no public IP, SG port 5432 from pipeline SG only (Section 1 diagram) | AWS Config; VPC flow logs audit |
| SEC-DC-NET-02 | Pipeline accesses via VPC-connected runner or RDS Proxy (Section 1 diagram) | Network architecture review; no direct internet path |
| SEC-DC-NET-03 | No 0.0.0.0/0 ingress; restricted outbound (Section 3.1 note) | Security group audit; AWS Config rule |
| SEC-DC-SEC-01 | Secrets Manager with 30-day rotation (Section 7.1, 7.4) | Secrets Manager rotation status check |
| SEC-DC-SEC-02 | Runtime-only assembly; never-stored guarantee (Section 7.3) | SEC-DC-TEST-01 + CI log audit |
| SEC-DC-SEC-03 | drizzle.config.ts references env var, not value (Section 4.3) | Code review; gitleaks |
| SEC-DC-SEC-04 | RDS IAM auth planned; interim rotated password (Section 2.3) | Tech decision documented; migration path clear |
| SEC-DC-AUDIT-01 | Structured JSON to CloudWatch with correlation ID (Section 8.1) | Audit log format validation test |
| SEC-DC-AUDIT-02 | Failure metric filter + alarm + SNS (Section 8.4) | Alarm trigger test with synthetic failure |
| SEC-DC-GDPR-01 | CASCADE/SET NULL strategy documented per FK (domain-entities.md) | Schema review; deletion integration test |
| SEC-DC-GDPR-02 | JSONB columns classified (PII, UGC, system metadata) in schema docs | Documentation review |
| SEC-DC-GDPR-03 | PII columns listed for DSAR tooling (Section 5.3 table) | Schema export utility validates column list |

---

## 10. Network Security Design

### 10.1 VPC Architecture (data-contracts relevant subset)

```
┌─────────────────────────── AWS VPC ───────────────────────────┐
│                                                                │
│  ┌──── Private Subnet A (AZ-a) ────┐                         │
│  │                                   │                         │
│  │  ┌─────────────────────────────┐  │                         │
│  │  │ RDS PostgreSQL 16 (Primary) │  │                         │
│  │  │ SG: sg-rds-data-contracts   │  │                         │
│  │  │ Port 5432 inbound from:     │  │                         │
│  │  │   - sg-pipeline-runner      │  │                         │
│  │  │   - sg-ecs-platform-api     │  │                         │
│  │  └─────────────────────────────┘  │                         │
│  └───────────────────────────────────┘                         │
│                                                                │
│  ┌──── Private Subnet B (AZ-b) ────┐                         │
│  │  (Multi-AZ standby — future)    │                         │
│  └───────────────────────────────────┘                         │
│                                                                │
│  ┌──── Pipeline Subnet ─────────────┐                         │
│  │  GitHub Actions self-hosted       │                         │
│  │  runner (or VPC endpoint for      │                         │
│  │  CodeBuild alternative)           │                         │
│  │  SG: sg-pipeline-runner           │                         │
│  │  Outbound: port 5432 to sg-rds   │                         │
│  └───────────────────────────────────┘                         │
│                                                                │
│  VPC Endpoints (PrivateLink):                                  │
│  • com.amazonaws.<region>.secretsmanager                       │
│  • com.amazonaws.<region>.logs                                 │
│  • com.amazonaws.<region>.sts                                  │
└────────────────────────────────────────────────────────────────┘
```

### 10.2 Security Group Rules

**sg-rds-data-contracts** (attached to RDS instance):

| Direction | Protocol | Port | Source/Destination | Purpose |
|-----------|----------|------|-------------------|---------|
| Inbound | TCP | 5432 | sg-pipeline-runner | Migration execution |
| Inbound | TCP | 5432 | sg-ecs-platform-api | Runtime queries (consuming services) |
| Outbound | TCP | 443 | VPC endpoint prefix list | AWS service calls (monitoring) |

**sg-pipeline-runner** (attached to pipeline compute):

| Direction | Protocol | Port | Source/Destination | Purpose |
|-----------|----------|------|-------------------|---------|
| Outbound | TCP | 5432 | sg-rds-data-contracts | Migration execution |
| Outbound | TCP | 443 | VPC endpoint prefix list | Secrets Manager, STS, CloudWatch |

---

## 11. STRIDE Mitigation Implementation

| Threat | Mitigation Design | Implemented By |
|--------|-------------------|----------------|
| **Spoofing** (unauthorized migration) | OIDC trust policy pinned to repo+branch (Section 3.2); no static keys; STS session < 1h | IAM trust policy + pipeline workflow |
| **Tampering** (migration file modification) | Immutability CI check (SEC-DC-TEST-03); mandatory human review (CODEOWNERS); branch protection | GitHub Actions workflow + branch ruleset |
| **Repudiation** (untraceable schema change) | CloudWatch structured audit log (Section 8.1); CloudTrail API events (Section 8.3); correlation ID per run | Pipeline audit emission script + CloudTrail |
| **Information Disclosure** (credential leak) | Secrets Manager runtime-only (Section 7); `::add-mask::` in logs; gitleaks (Section 7.3) | Pipeline workflow + CI scan |
| **Denial of Service** (bad migration locks DB) | Transaction-per-migration; pre-deploy validation on ephemeral DB; statement timeout; alerting (Section 8.4) | drizzle-kit transactional mode + CI validation |
| **Elevation of Privilege** (developer accesses shared DB) | Private subnet + SG (Section 10); no human credentials (Section 2.2); IAM boundary | VPC architecture + IAM policy |

---

## 12. Implementation Checklist

| Priority | Item | Owner | Bolt |
|----------|------|-------|------|
| P0 | IAM OIDC provider + migration role with least-privilege policy | IaC (Bolt 01) | 01 |
| P0 | RDS instance in private subnet with KMS encryption | IaC (Bolt 01) | 01 |
| P0 | Security group restricting port 5432 to pipeline SG | IaC (Bolt 01) | 01 |
| P0 | Secrets Manager secret with DATABASE_URL | IaC (Bolt 01) | 01 |
| P0 | Pipeline workflow: OIDC auth + Secrets Manager fetch + migrate | CI (Bolt 01) | 01 |
| P1 | CloudWatch log group + audit emission in pipeline | CI (Bolt 01) | 01 |
| P1 | gitleaks + DDL lint + immutability check in CI | CI (Bolt 01) | 01 |
| P1 | TLS verification test (SEC-DC-TEST-06) | Test (Bolt 01) | 01 |
| P2 | Secrets Manager rotation Lambda (30-day) | IaC (Bolt 02) | 02 |
| P2 | CloudWatch alarm + SNS for migration failure | IaC (Bolt 02) | 02 |
| P2 | VPC endpoints for Secrets Manager, STS, Logs | IaC (Bolt 02) | 02 |
| P3 | RDS IAM authentication (replacing password) | IaC (future) | 03+ |
| P3 | Multi-AZ standby | IaC (future) | 03+ |

---

## Review
**Reviewer**: aidlc-architecture-reviewer-agent
**Status**: PENDING
