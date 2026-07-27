# Deployment Architecture — data-contracts

## Upstream Coverage

Consumes:
- `construction/data-contracts/nfr-design/security-design.md` (pipeline authentication, VPC placement, security groups)
- `construction/data-contracts/nfr-requirements/tech-stack-decisions.md` (RDS PostgreSQL 16, Drizzle ORM, drizzle-kit, Node.js 22 LTS for CI)
- `inception/application-design/services.md` (service catalog S1–S5, single-account AWS placement)

---

## 1. Unit Execution Model

The `data-contracts` package is a **spec-kind unit with no persistent runtime deployment**. It does not run as an ECS Service, Lambda function, or long-lived process. Its AWS execution footprint is:

1. **Migration pipeline** — A GitHub Actions workflow that assumes an IAM role via OIDC and executes `drizzle-kit migrate` against the shared RDS instance
2. **RDS PostgreSQL instance** — The database that stores the schema this unit defines (shared with consuming services S2, S3, S5)

```
┌──────────────────────────────────────────────────────────────────────┐
│ GitHub Actions Runner (ephemeral, GitHub-hosted)                      │
│                                                                      │
│  ┌────────────────────────────────────────────────────────────────┐  │
│  │ Job: migrate                                                    │  │
│  │ • actions/checkout                                              │  │
│  │ • actions/setup-node@v4 (Node.js 22 LTS)                       │  │
│  │ • aws-actions/configure-aws-credentials@v4 (OIDC)              │  │
│  │ • Fetch DATABASE_URL from Secrets Manager                       │  │
│  │ • pnpm install --frozen-lockfile                                │  │
│  │ • drizzle-kit migrate --config drizzle.config.ts                │  │
│  │ • Emit audit record to CloudWatch Logs                          │  │
│  └────────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────┘
         │
         │ TLS 1.2+ (sslmode=verify-full)
         │ via public internet → RDS public endpoint disabled
         │ → requires VPC connectivity (self-hosted runner or
         │   AWS CodeBuild in VPC — see §3 Connectivity Options)
         ▼
┌──────────────────────────────────────────────────────────────────────┐
│ Amazon RDS for PostgreSQL 16                                         │
│ Region: us-east-1 │ AZ: us-east-1a (primary)                        │
│ Instance: db.t4g.medium (2 vCPU, 4 GB RAM)                          │
│ Storage: gp3, 20 GB initial, auto-scaling to 1 TB                   │
│ Subnet group: private subnets only (no public accessibility)         │
│ Security group: sg-rds-data-contracts                                │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 2. AWS Region and AZ Placement

| Resource | Region | AZ | Rationale |
|----------|--------|-----|-----------|
| RDS PostgreSQL 16 (primary) | us-east-1 | us-east-1a | Single-AZ initially per tech-stack-decisions.md; project constraint: one shared environment |
| RDS Multi-AZ standby (future) | us-east-1 | us-east-1b | Planned for production readiness when approved |
| VPC private subnets (DB subnet group) | us-east-1 | us-east-1a, us-east-1b | Two AZs for subnet group requirement even with single-AZ RDS |
| Secrets Manager secret | us-east-1 | Regional | Managed service, region-scoped |
| CloudWatch Logs | us-east-1 | Regional | Managed service, region-scoped |

---

## 3. Pipeline Connectivity Options

Since RDS has no public accessibility (SEC-DC-NET-01), the migration pipeline requires VPC connectivity. Two options, evaluated for Bolt 01:

### Option A: AWS CodeBuild in VPC (Recommended for Bolt 01)

| Aspect | Detail |
|--------|--------|
| Trigger | GitHub Actions workflow calls `aws codebuild start-build` |
| VPC placement | CodeBuild project in same private subnet as pipeline runner SG |
| Security group | sg-pipeline-runner (outbound 5432 to sg-rds-data-contracts) |
| Credentials | CodeBuild service role with same permissions as migration role |
| Cost | Pay-per-build (~$0.005/min for arm1.small); no idle cost |
| Advantage | No self-hosted runner infrastructure to maintain |

### Option B: GitHub Actions Self-Hosted Runner in VPC

| Aspect | Detail |
|--------|--------|
| Placement | EC2 or ECS task in pipeline subnet |
| Security group | sg-pipeline-runner |
| Cost | EC2 instance cost (t4g.micro ~$6/month) or ECS spot |
| Advantage | Full GitHub Actions ecosystem; no CodeBuild indirection |
| Disadvantage | Runner maintenance, patching, availability |

**Decision**: Option A (CodeBuild) for Bolt 01. Simpler operations, no idle infrastructure, VPC-native. GitHub Actions orchestrates but delegates DB-touching work to CodeBuild.

---

## 4. RDS Instance Configuration

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Engine | PostgreSQL 16.x | Team decision; Drizzle ORM native support |
| Instance class | db.t4g.medium | 2 vCPU, 4 GB RAM; sufficient for 10M rows/table at project scale |
| Storage type | gp3 | 3000 baseline IOPS, 125 MB/s throughput |
| Allocated storage | 20 GB (auto-scaling enabled, max 1 TB) | Initial size with headroom |
| Multi-AZ | Disabled (Bolt 01) | Single shared environment; cost optimization |
| Public accessibility | Disabled | SEC-DC-NET-01; private subnets only |
| DB subnet group | private-db-subnets (us-east-1a, us-east-1b) | Required two AZs for subnet group |
| Parameter group | custom-pg16-data-contracts | `log_statement=ddl`, `log_connections=on` |
| Deletion protection | Enabled | Prevent accidental deletion |
| Backup retention | 7 days | NFR-REL-003 RPO 24h; automated daily snapshots |
| Backup window | 03:00–04:00 UTC | Low-activity period |
| Maintenance window | Sun 04:00–05:00 UTC | After backup window |
| Performance Insights | Enabled (7-day retention, free tier) | Migration query analysis |
| Enhanced Monitoring | Enabled (60s granularity) | OS-level metrics for right-sizing |
| Storage encryption | Enabled (aws/rds KMS key) | SEC-DC-DAR-01 |
| IAM DB authentication | Disabled (Bolt 01); planned future | SEC-DC-SEC-04 roadmap |
| CA certificate | rds-ca-rsa2048-g1 | TLS verification anchor |

---

## 5. Network Architecture (data-contracts subset)

```
┌─────────────────────────── VPC: 10.0.0.0/16 ───────────────────────────┐
│                                                                          │
│  ┌──── Private Subnet A: 10.0.10.0/24 (us-east-1a) ────┐              │
│  │  • RDS PostgreSQL 16 primary instance                 │              │
│  │  • SG: sg-rds-data-contracts                          │              │
│  └───────────────────────────────────────────────────────┘              │
│                                                                          │
│  ┌──── Private Subnet B: 10.0.11.0/24 (us-east-1b) ────┐              │
│  │  • RDS Multi-AZ standby (future)                      │              │
│  │  • DB subnet group member                             │              │
│  └───────────────────────────────────────────────────────┘              │
│                                                                          │
│  ┌──── Private Subnet C: 10.0.20.0/24 (us-east-1a) ────┐              │
│  │  • CodeBuild pipeline project (VPC-connected)         │              │
│  │  • SG: sg-pipeline-runner                             │              │
│  └───────────────────────────────────────────────────────┘              │
│                                                                          │
│  VPC Endpoints (Interface, private DNS enabled):                         │
│  • com.amazonaws.us-east-1.secretsmanager                                │
│  • com.amazonaws.us-east-1.logs                                          │
│  • com.amazonaws.us-east-1.sts                                           │
│  • com.amazonaws.us-east-1.codebuild (for GitHub Actions integration)    │
│                                                                          │
└──────────────────────────────────────────────────────────────────────────┘
```

Note: These subnets are shared infrastructure provisioned by a base VPC stack. The data-contracts unit consumes them; it does not own the VPC definition.

---

## 6. Auto-Scaling

**Not applicable** for this unit. The `data-contracts` package has no persistent runtime process. The RDS instance uses fixed compute (db.t4g.medium) with storage auto-scaling only.

| Scaling Dimension | Policy | Trigger |
|-------------------|--------|---------|
| RDS storage | Auto-scaling | Free storage < 10% of allocated |
| RDS compute | Manual vertical scaling | When Performance Insights shows sustained CPU > 80% |
| Pipeline concurrency | GitHub Actions concurrency group (1) | Prevents concurrent migrations |

---

## 7. Service Discovery and DNS

**Not applicable** for service discovery. RDS endpoint is accessed via:

| Access Method | Endpoint | Consumer |
|---------------|----------|----------|
| Writer endpoint | `<cluster-id>.cluster-<hash>.us-east-1.rds.amazonaws.com:5432` | Migration pipeline, S2, S3, S5 |
| Reader endpoint (future) | `<cluster-id>.cluster-ro-<hash>.us-east-1.rds.amazonaws.com:5432` | Read replicas when needed |

The endpoint hostname is stored in Secrets Manager as part of the connection string, not hardcoded in application config.

---

## 8. Load Balancer / API Gateway

**Not applicable**. This unit has no HTTP surface. The RDS instance is accessed via TCP/5432 from authorized security groups only. No ALB, NLB, or API Gateway is involved.

---

## 9. Deployment Strategy

Since this unit deploys schema changes (not a running service), the deployment strategy is migration-specific:

| Aspect | Strategy |
|--------|----------|
| Forward migration | Transactional per-file (drizzle-kit default) |
| Rollback | Down migration scripts tested in CI; manual trigger via pipeline |
| Concurrency protection | GitHub Actions concurrency group: `data-contracts-migrate` (cancel-in-progress: false) |
| Validation gate | Migration must pass against ephemeral DB in CI before shared-environment execution |
| Immutability | Previously-applied migration files cannot be modified (CI check) |
| Ordering | Sequential numbered files (0001_, 0002_, ...); no parallel execution |

---

## Review
**Reviewer**: aidlc-architecture-reviewer-agent
**Status**: PENDING
