# AWS Debut Dependencies

## Evidence and Dependency Semantics

- **OBSERVED**: Dependencies are derived from source imports, manifests, lockfiles, route/event code, schema definitions, and deployment configuration at commit `1fef80ca1bb9ce25f8d6ac4087defadcb77ef652`.
- **UNVERIFIED**: Successful installation, runtime resolution, deployed connectivity, version compatibility, provider availability, retries, fallbacks, and failure behavior were not exercised.
- A declared dependency is current-state evidence, not an approved target dependency.
- No secret values were inspected or recorded.

## Internal Workload Dependency Graph

```text
[Browser] -----> [web]
    |               |
    |               +-----> [ai-interview]
    |               |
    |               +-----> [Supabase Auth and PostgreSQL]
    |               |
    |               +-----> [External providers]
    |
    +-----------> [ai-interview voice WebSocket]
    |
    +-----------> [workspace-server Socket.IO and Yjs]
                       |
                       +-----> [web internal persistence APIs]
                       |
                       +-----> [Supabase PostgreSQL]

[crawler] ------> [Supabase PostgreSQL or JSON]
    |
    +-----------> [RSS web Firecrawl and GenAI]
```

**UNVERIFIED**: This shows statically declared direction, not proven network topology or deployed reachability.

## Internal Dependency Matrix

| Consumer | Provider | Interface | Static evidence | Risk/classification input |
|---|---|---|---|---|
| Browser | `web` | Next.js pages, SSR, HTTP APIs | 62 pages; 124 `/api` route files | Retain behavior; baseline all pages/methods |
| Browser | `ai-interview` | Voice WebSocket | `/v1/interview/ws/client` | Replace/refactor identity and protocol controls |
| Browser | `workspace-server` | Socket.IO and Yjs | Join/chat/voice/board/sync events | Refactor principal/room authorization |
| `web` | `ai-interview` | HTTP BFF calls | Interview API clients/routes | Version/error/timeout contract absent |
| `web` | Supabase Auth | OAuth/session API | Password, Google, GitHub flows | Runtime cookie/provider/RLS behavior unverified |
| `web` | PostgreSQL | Prisma and Supabase client | 61-model schema; 31 migrations | Candidate schema authority; mixed access refactor |
| `workspace-server` | `web` | Internal HTTP | Yjs state and whiteboard persistence | Shared-secret trust refactor |
| `workspace-server` | PostgreSQL | Prisma/follower schema | 37-model schema | 24-model drift; ownership refactor |
| `ai-interview` | PostgreSQL | psycopg/repositories/startup DDL | Six table families | Replace runtime DDL with migration authority |
| `crawler` | Supabase/JSON | Client/upsert or file persistence | Tech-blog/dev-event pipelines | Contract, idempotency, scheduling refactor |

## Shared Data Dependencies

### Schema Sources

| Source | Scope | Observed size | Dependency concern |
|---|---|---:|---|
| `web/prisma/schema.prisma` | Auth plus public/application data | 61 models, 11 enums | Broadest schema; live authority unverified |
| `web/prisma/migrations` | RLS, indexes, functions, buckets, domain tables | 31 migration directories/files | Application order and live status unverified |
| `workspace-server` Prisma schema | Collaboration follower model | 37 models, 9 enums | 24 models behind `web`; drift risk |
| FastAPI startup DDL | Interview, turns, reports, signals, jobs, portfolio | 6 table families | Startup mutation, concurrency, rollback risk |
| Crawler Supabase setup SQL | Developer-event ingestion | Separate SQL setup | Outside one observed migration chain |

### Coupling Consequences

- **OBSERVED**: Multiple processes can write related PostgreSQL data through Prisma, Supabase clients, psycopg, raw SQL, and runtime DDL.
- **UNVERIFIED**: Transaction boundaries, foreign-key/RLS enforcement, migration order, connection pooling, lock behavior, backup/restore, and schema compatibility.
- **Refactor input**: Establish one migration authority and explicit data ownership before moving any workload.
- **Protected semantics**: Preserve verified relationships, transactions, and authorization meaning using synthetic-data migration rehearsals.

## External Runtime Dependencies

| Provider/category | Consumer workloads | Purpose | Static version/evidence | Runtime status |
|---|---|---|---|---|
| Supabase Auth | `web` | Authentication/session | Supabase JS 2.108.2, SSR 0.12.0 | **UNVERIFIED** |
| Supabase PostgreSQL | All four | Relational persistence | Prisma/Supabase/psycopg/SQL | **UNVERIFIED** |
| Gemini AI Studio | `web`, FastAPI | Generation/analysis | Vercel provider and Google SDKs | **UNVERIFIED** |
| Google Vertex AI | `web` | Managed AI provider path | Vertex provider 4.0.143 | **UNVERIFIED** |
| OpenAI | FastAPI | STT/provider path | OpenAI 2.24.0 | **UNVERIFIED** |
| Google Speech | FastAPI | Speech processing | 2.37.0 | **UNVERIFIED** |
| Fireworks-compatible endpoint | AI configuration | Alternative inference | Configuration evidence | **UNVERIFIED** |
| LiveKit | Browser, `web`, FastAPI | Real-time media | Client 2.17.0; server 2.15.0 | **UNVERIFIED** |
| GitHub API | `web`, FastAPI | Repository/portfolio analysis | Source adapters | **UNVERIFIED** |
| Firecrawl | Crawler | Web extraction | 4.13.4 | **UNVERIFIED** |
| RSS/web sources | Crawler | Content/event ingestion | feedparser 6.0.12 and fetchers | **UNVERIFIED** |
| Google GenAI | Crawler | Enrichment | 2.8.0 | **UNVERIFIED** |
| Vercel Analytics | `web` | Analytics | Package/config evidence | **UNVERIFIED** |

## Build-Time and Toolchain Dependencies

| Workload | Dependency authority evidence | Conflict/gap |
|---|---|---|
| `web` | `package.json` plus `package-lock.json` | Docs say pnpm; Supabase manifest uses `latest`; postinstall generates Prisma |
| `ai-interview` | `pyproject.toml` plus `uv.lock` | Generated requirements is another representation; compatibility unverified |
| `workspace-server` | `package.json`, `package-lock.json`, `pnpm-lock.yaml` | Dual lockfiles; no build/lint/test script |
| `crawler` | `pyproject.toml`, `uv.lock`, manual requirements | Requirements drift from pyproject/lock |
| Root | None | No workspace/package/build orchestrator |

**OBSERVED**: The repository has no committed CI workflow, Docker orchestration, Makefile, or IaC coordinating these dependencies.

## Dependency Risk Register

| Risk | Static evidence | Impact | Classification input |
|---|---|---|---|
| Principal-chain mismatch | Supabase session vs `x-user-id` vs socket IDs vs HMAC/shared secret | Cross-boundary impersonation/authorization failure | Replace/refactor |
| Schema drift | Three schema mechanisms plus crawler SQL | Deployment/data corruption and hidden coupling | Refactor |
| Provider fan-out | Multiple AI/speech/media/content providers | Quota, latency, compatibility, cost, fallback complexity | Refactor behind ports after POC |
| Package-manager drift | npm/pnpm and uv/requirements conflicts | Non-reproducible builds | Refactor |
| Unbounded remote-call behavior | No consistent timeout/retry/circuit/rate-limit evidence | Cascading failure/resource exhaustion | Refactor |
| Fire-and-forget behavior | Notification and async code signals | Lost work and invisible failure | Refactor |
| File fallback corruption | JSON repository swallows parse/read errors | Silent data loss | Replace error handling; retain fallback only if justified |
| Missing health depth | Basic health endpoints without observed dependency checks | False-green deployment | Refactor |

## Retain, Refactor, Replace, and Removal Inputs

- **Retain**: Only dependencies necessary for behavior that passes the approved baseline and whose operational burden fits the team.
- **Refactor**: Wrap external providers in explicit ports, version internal contracts, centralize identity semantics, and establish timeouts/retries/idempotency/observability.
- **Replace**: Unsafe identity assertions, fragile shared-secret-only trust, runtime schema mutation, or provider paths that fail approved equivalence POCs.
- **Removal candidate**: Duplicate SDKs, stale lock/requirements representations, unconsumed integrations, deprecated shims, and test/mock dependencies in production paths after consumer verification.
- **Constraint**: EKS/Kubernetes dependencies are prohibited for this intent.

## Required Dependency Verification

1. Perform clean, locked installs and dependency-tree/SBOM generation for every workload.
2. Verify licenses and vulnerabilities without modifying source.
3. Exercise every internal and external dependency with synthetic requests, including timeout, error, quota, and retry cases.
4. Compare live database/RLS objects to every schema source and nominate one migration authority.
5. Trace actual consumers before removing any dependency or compatibility path.
6. Define provider replacement gates using functional quality, latency, reliability, cost, maintainability, and rollback evidence.
