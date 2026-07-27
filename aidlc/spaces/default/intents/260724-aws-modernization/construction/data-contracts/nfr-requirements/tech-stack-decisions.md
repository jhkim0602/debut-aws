# Tech Stack Decisions — data-contracts

## Upstream Coverage
Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for data-contracts (domain-entities.md, business-rules.md, business-logic-model.md)

---

## 1. Runtime & Language

| Decision | Choice | Version | Rationale |
|----------|--------|---------|-----------|
| Language | TypeScript | 5.7.x (strict mode) | Single language across all packages; strict mode catches null/undefined errors at compile time; Drizzle ORM provides first-class TypeScript type inference for schema definitions. |
| Runtime (scripts) | Bun | 1.1.x | Project-wide runtime for tooling and scripts; ~20ms startup (vs ~300ms Node.js); native TypeScript execution without compilation step; used by AI-DLC tooling already in `.claude/tools/`. |
| Runtime (CI migration) | Node.js | 22.x LTS | `drizzle-kit` CLI runs on Node.js; CI environments (GitHub Actions) use `actions/setup-node`; Bun compatibility with drizzle-kit is not yet production-validated for migration execution. |
| Module system | ESM (NodeNext) | ES2022 target | `"type": "module"` in package.json; `"module": "NodeNext"` in tsconfig; aligns with ecosystem direction and tree-shaking in consumers. |
| Type checking | tsc | 5.7.x | `strict: true`, `declaration: true` for .d.ts generation; consumers import types without compiling this package's source. |

### Constraints Respected
- NFR-MNT-002: TypeScript with executable toolchain (tsc strict)
- Project decision: Bun as script runtime
- Build-time target: `tsc < 10s` (no bundler needed for a spec package)

## 2. Framework & Libraries

| Decision | Choice | Version | Rationale |
|----------|--------|---------|-----------|
| ORM / Schema DSL | Drizzle ORM | 0.44.x | Type-safe schema-as-code; generates SQL migrations deterministically; no runtime overhead in this package (schema definitions only); supports PostgreSQL natively; team already adopted. |
| Migration CLI | drizzle-kit | 0.30.x | Official companion to drizzle-orm; `generate` produces numbered SQL files from schema diffs; `migrate` applies them transactionally; supports `down` scripts for rollback. |
| PostgreSQL driver (dev only) | pg | 8.13.x | Required by drizzle-kit for migration execution and introspection; devDependency only — not shipped to consumers. |
| Type definitions | @types/pg | 8.11.x | TypeScript type stubs for the pg driver; devDependency. |

### Package Role Clarification
This package exports:
1. Drizzle table definitions (schema objects) — consumed by `platform-api`, `interview-runtime`, etc. for query building
2. Inferred TypeScript types (`InferSelectModel`, `InferInsertModel`) — consumed for type safety without runtime coupling
3. Enum definitions — shared across all consumers for type consistency
4. Migration SQL files — consumed by the deployment pipeline only

It does NOT export:
- A database connection
- Query execution functions
- Runtime middleware or services

## 3. Database & Storage

| Decision | Choice | Version/Config | Rationale |
|----------|--------|----------------|-----------|
| Database engine | PostgreSQL | 16.x | Team decision from Application Design; supports JSONB, UUIDs, custom enums, partial indexes, CTEs; Drizzle ORM has native pg support; AWS RDS Aurora PostgreSQL compatible or standard RDS. |
| AWS database service | Amazon RDS for PostgreSQL | 16.x | Single shared environment; no EKS dependency; managed patching, backups, encryption; supports IAM authentication for passwordless access from pipeline. |
| Instance class (initial) | db.t4g.medium | 2 vCPU, 4 GB RAM | Sufficient for 10M rows per major table at project scale; cost-effective for shared environment; vertically scalable without migration. |
| Storage | gp3 (20 GB initial, auto-scaling) | Up to 1 TB | Baseline 3000 IOPS; sufficient for schema with 30+ tables at projected row counts. |
| Encryption at rest | AWS KMS (aws/rds managed key) | AES-256 | NFR-SEC-002 compliance; no customer-managed key complexity at current scale. |
| Backup | Automated daily snapshots | 7-day retention | NFR-REL-003 RPO 24h; NFR-OPS-005 backup retention 7 days. |
| Connection pooling | RDS Proxy (future) | N/A | Not required for Bolt 01 (single consumer); planned for multi-consumer phase to manage connection limits. |

### Schema Scale Targets
- Up to 10M rows per major table (users, resume_documents, job_postings, content_items, community_posts)
- 30+ tables with foreign-key relationships
- JSONB columns for flexible structured data (skills, config, metadata)
- Partial indexes for hot queries (e.g., unread notifications)

## 4. AWS Services

| Service | Purpose | Configuration | Rationale |
|---------|---------|---------------|-----------|
| Amazon RDS (PostgreSQL 16) | Primary data store | Single-AZ initially; Multi-AZ for production readiness when approved | NFR-REL-001 99.5% availability; single shared environment constraint. |
| AWS Secrets Manager | DATABASE_URL and DB credentials | Automatic rotation (30-day interval); accessed by pipeline IAM role only | NFR-SEC-002, SEC-DC-SEC-01. |
| AWS IAM (OIDC federation) | Pipeline authentication | GitHub Actions OIDC provider → STS AssumeRoleWithWebIdentity → migration-specific IAM role | NFR-SEC-004 no static keys; SEC-DC-AUTH-03. |
| AWS KMS | Encryption at rest | aws/rds managed key for RDS; aws/secretsmanager for Secrets Manager | NFR-SEC-002. |
| Amazon CloudWatch | Migration execution audit logs | Pipeline log group with 30-day retention | SEC-DC-AUDIT-01; NFR-OPS-005. |
| AWS VPC | Network isolation | Private subnets for RDS; security groups restricting port 5432 to approved sources | SEC-DC-NET-01. |

### Services Explicitly Excluded
- Amazon EKS / ECS (this package has no runtime component)
- Amazon DynamoDB (relational data model with FK constraints requires PostgreSQL)
- Amazon Aurora Serverless v2 (cost-effective only at unpredictable scale; fixed instance more predictable for shared environment)

## 5. Testing Stack

| Tool | Purpose | Version | Rationale |
|------|---------|---------|-----------|
| Vitest | Unit tests for schema validation helpers and type assertions | 3.x | Project-wide JS/TS test runner; fast ESM-native execution; compatible with Bun. |
| tsc --noEmit | Type correctness verification | 5.7.x | Ensures all schema definitions, enum references, and exported types compile cleanly under strict mode. Build-time target < 10s. |
| drizzle-kit generate (dry-run) | Migration generation correctness | 0.30.x | Verifies schema changes produce expected SQL without DB connection; deterministic output. |
| drizzle-kit migrate (isolated) | Migration application test | 0.30.x | Runs against ephemeral PostgreSQL container (testcontainers or Docker Compose); validates forward + rollback. |
| testcontainers (or docker compose) | Ephemeral PostgreSQL for integration tests | postgres:16-alpine | Deterministic, isolated, disposable; no shared-state contamination; synthetic data only. |
| gitleaks | Secret scanning | 8.x | CI pre-commit and PR check; prevents credential leakage. |
| npm audit / pnpm audit | Dependency vulnerability scan | Built-in | Catches Critical/High CVEs in drizzle-orm, pg, and transitive deps. |
| Custom CI lint (grep-based) | DDL authority enforcement | N/A | BR-DC-01 compliance: confirms no raw DDL in consuming packages. |

### Test Coverage Target
- Type compilation: 100% of exported types must compile under strict mode
- Migration forward/backward: every numbered migration tested against empty DB and cumulative state
- Schema constraint validation: unit tests for UNIQUE, FK, NOT NULL, JSONB defaults
- NFR-MNT-001: 80% line coverage for any runtime helper utilities (test-utils.ts, enum validation)

## 6. Alternatives Rejected

| Alternative | Rejected In Favor Of | Rationale |
|-------------|---------------------|-----------|
| **Prisma ORM** | Drizzle ORM | Prisma requires a proprietary schema language (.prisma) separate from TypeScript; generates a heavy client runtime (~2MB); migration engine is less transparent; Drizzle provides native TypeScript schema-as-code with zero runtime overhead for a spec package. |
| **TypeORM** | Drizzle ORM | TypeORM uses decorator-based entity definitions requiring experimental decorators and reflect-metadata; migration generation is less deterministic; type inference is weaker; heavier runtime. |
| **Knex.js (raw migrations)** | Drizzle ORM + drizzle-kit | Knex provides migrations but no type-safe schema DSL; consumers would not get inferred TypeScript types from table definitions; requires separate type maintenance. |
| **Raw SQL migrations (no ORM)** | Drizzle ORM | No type inference for consumers; schema drift between SQL and TypeScript types; higher maintenance burden for a multi-consumer architecture. |
| **Amazon Aurora Serverless v2** | Amazon RDS standard | Aurora Serverless v2 minimum is 0.5 ACU (~$43/month idle) vs db.t4g.medium (~$55/month always-on); for a single shared environment with predictable load, standard RDS is simpler to reason about and has more predictable cost. Aurora Serverless considered for future scale. |
| **Amazon DynamoDB** | PostgreSQL (RDS) | The schema has 30+ tables with foreign-key constraints, UNIQUE constraints, JSONB, partial indexes, and relational joins. DynamoDB's single-table design would sacrifice referential integrity and require application-level consistency enforcement. |
| **Supabase (managed Postgres)** | AWS RDS | Project mandates AWS-only target state; Supabase adds an external dependency outside the AWS perimeter; RDS provides equivalent managed PostgreSQL with better IAM integration. |
| **Node.js for all scripting** | Bun | Project already standardized on Bun for tooling (~20ms startup vs ~300ms); TypeScript execution without transpilation step; AI-DLC hooks already use Bun. |
| **Sequelize** | Drizzle ORM | Legacy-style ORM with weaker TypeScript support; heavier runtime; less idiomatic for modern ESM TypeScript projects. |
| **Atlas (migration tool)** | drizzle-kit | Atlas is a standalone migration tool requiring HCL or SQL schema definition; adopting it loses the single-source TypeScript schema DSL that Drizzle provides; adds another tool to the chain. |
| **Customer-managed KMS key** | AWS-managed key (aws/rds) | At current scale (single team, single environment), a customer-managed key adds operational overhead (key rotation policy management, cross-account sharing setup) without proportional security benefit. Revisit if multi-account or compliance regime requires it. |
| **RDS IAM Authentication** | Password-based + Secrets Manager rotation | RDS IAM auth is the preferred long-term path (SEC-DC-SEC-04); however, drizzle-kit's connection handling currently expects a standard connection string. Initial implementation uses rotated password via Secrets Manager; migration to IAM auth is planned when drizzle-kit supports `aws-sdk` token generation natively or via a wrapper. |

### Decision Traceability

| Decision | Traces To |
|----------|-----------|
| Drizzle ORM as schema authority | FR-DAT-001, BR-DC-01, NFR-MNT-004 |
| PostgreSQL 16 on RDS | Application Design ADR, FR-DAT-002, NFR-REL-001 |
| TypeScript strict mode | NFR-MNT-002, project convention |
| Bun for local scripts | Project convention, Prerequisites section of CLAUDE.md |
| AWS Secrets Manager for credentials | NFR-SEC-002, NFR-SEC-004, SEC-DC-SEC-01 |
| OIDC federation (no static keys) | NFR-SEC-004, project Forbidden list |
| Private subnet + SG isolation | NFR-SEC-003, SEC-DC-NET-01 |
| 7-day backup retention | NFR-OPS-005, NFR-REL-003 |
| Single shared environment | Project constraint §5; team correction 2026-07-27 |
| No EKS/Kubernetes | Project Forbidden; intent decision |

---

## Review
**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY
