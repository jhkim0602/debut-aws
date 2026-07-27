# AWS Debut Technology Stack

## Evidence and Version Semantics

- **OBSERVED**: Versions below come from repository manifests and lockfiles at commit `1fef80ca1bb9ce25f8d6ac4087defadcb77ef652`.
- **UNVERIFIED**: No package installation, build, runtime import, deployment, provider handshake, or vulnerability scan was executed.
- Lockfile-resolved versions are recorded where available. Manifest ranges, deployment runtime pins, and generated requirements can diverge.
- EKS/Kubernetes technology is not part of the approved target scope and is not a modernization candidate in this intent.

## Web Application Stack

| Technology | Locked version | Static role | Status/notes |
|---|---:|---|---|
| Next.js | 14.2.14 | App Router UI, SSR, route handlers/BFF | **OBSERVED**; build **UNVERIFIED** |
| React | 18.3.1 | UI rendering | **OBSERVED** |
| React DOM | 18.3.1 | Browser/server rendering | **OBSERVED** |
| TypeScript | 5.9.3 | Static typing/build input | Strict config **OBSERVED**; build ignores type errors |
| ESLint | 8.57.1 | Linting | Config **OBSERVED**; Next build ignores lint failures |
| Tailwind CSS | 3.4.19 | Styling | UI output and breakpoints **UNVERIFIED** |
| Prisma | 5.22.0 | PostgreSQL schema/client/migrations | Live schema match **UNVERIFIED** |
| Supabase JS | 2.108.2 | Auth/database/storage integration | Manifest uses `latest`; lock resolves this version |
| Supabase SSR | 0.12.0 | Server/browser session integration | Runtime cookie/session behavior **UNVERIFIED** |
| Vercel AI SDK | 6.0.156 | AI integration | Provider behavior **UNVERIFIED** |
| Google AI provider | 3.0.80 | AI SDK Google integration | **UNVERIFIED** |
| Vertex provider | 4.0.143 | Vertex integration | **UNVERIFIED** |
| LiveKit client | 2.17.0 | Browser real-time media | **UNVERIFIED** |
| LiveKit server | 2.15.0 | Server token/API integration | Authorization **UNVERIFIED** |
| Vercel Analytics | Manifest/lock present | Web analytics | Deployment behavior **UNVERIFIED** |

**OBSERVED tooling**:

- npm scripts: `build`, `dev`, `start`, `lint`, plus two narrow `tsx`-driven tests.
- `package-lock.json` is committed.
- Prisma generation runs in postinstall.
- Documentation references pnpm despite npm lock/script evidence.
- Vercel configuration selects region `icn1`.

## Interview Service Stack

| Technology | Locked/configured version | Static role | Status/notes |
|---|---:|---|---|
| Python | `>=3.10`; Render pin 3.13.7 | Service runtime | Import/build compatibility **UNVERIFIED** |
| FastAPI | 0.133.0 | HTTP/WebSocket application | **OBSERVED** |
| Uvicorn | 0.41.0 | ASGI server | **OBSERVED** |
| Pydantic | 2.12.5 | Request/config schemas | **OBSERVED** |
| OpenAI Python | 2.24.0 | Provider/STT integration | Runtime use **UNVERIFIED** |
| Google GenAI | 1.65.0 | Gemini integration | Runtime use **UNVERIFIED** |
| Google Generative AI | 0.8.6 | Legacy/parallel Gemini SDK | Duplication/deprecation review required |
| Google Speech | 2.37.0 | Speech integration | Runtime use **UNVERIFIED** |
| psycopg | 3.3.3 | PostgreSQL access | Pooling/transactions **UNVERIFIED** |
| HTTPX | 0.28.1 | Outbound HTTP | Timeout/retry policy **UNVERIFIED** |
| LiveKit Python integration | Manifest/lock present | Media/token capability | One route returns 501 |

**OBSERVED tooling**:

- `pyproject.toml`, `uv.lock`, and generated requirements are committed.
- `uv` is the Python dependency workflow.
- Render deployment configuration is committed.
- Nine `unittest` files are present.
- No Ruff, Black, mypy, or coverage configuration was found.

## Collaboration Service Stack

| Technology | Locked version | Static role | Status/notes |
|---|---:|---|---|
| Node.js | Deployment/runtime configured | Server runtime | Exact deployed runtime **UNVERIFIED** |
| TypeScript | Project dependency/config | Source typing | Strict config **OBSERVED**; no build script |
| `tsx` | Project dependency | Start/watch execution | Source is executed directly |
| Socket.IO | 4.8.3 | Bidirectional event transport | Auth/scaling **UNVERIFIED** |
| `ws` | 8.19.0 | WebSocket support | **OBSERVED** |
| Yjs | 13.6.29 | Shared document model | Persistence/scaling **UNVERIFIED** |
| `y-websocket` | 3.0.0 | Yjs sync protocol | **OBSERVED** |
| Prisma | Project dependency/schema | Follower data model/client | Schema drift **OBSERVED** |

**OBSERVED tooling**:

- `tsx` start/watch scripts exist.
- No build, lint, or test script exists.
- Both `package-lock.json` and `pnpm-lock.yaml` are committed.
- Render deployment configuration is committed.

## Crawler Stack

| Technology | Locked version | Static role | Status/notes |
|---|---:|---|---|
| Python | pyproject/runtime configuration | CLI/batch runtime | Execution **UNVERIFIED** |
| Supabase Python | 2.27.0 | Ingestion persistence | Runtime connection **UNVERIFIED** |
| feedparser | 6.0.12 | RSS parsing | Source behavior **UNVERIFIED** |
| Firecrawl | 4.13.4 | Web extraction | Quotas/terms/runtime **UNVERIFIED** |
| Google GenAI | 2.8.0 | Content enrichment | Different major line from FastAPI SDK |
| JSON/filesystem | Standard library/custom code | Optional tech-blog persistence | Corruption/recovery **UNVERIFIED** |

**OBSERVED tooling**:

- `pyproject.toml` and `uv.lock` are present.
- A manually maintained requirements file differs from pyproject/lock evidence.
- Module CLIs exist; no committed scheduler, HTTP server, tests, formatter, linter, or type-checker configuration was found.

## Data and Storage Stack

| Technology | Static evidence | Role | Status |
|---|---|---|---|
| PostgreSQL | Prisma schemas, SQL migrations, psycopg, Supabase clients | Primary relational store | **OBSERVED**; live version/topology **UNVERIFIED** |
| Supabase | Auth, database, storage/RLS migrations, clients | Managed backend integration | **OBSERVED**; deployed project/config **UNVERIFIED** |
| Prisma schema | `web`: 61 models/11 enums; workspace: 37/9 | ORM/data model | Drift **OBSERVED** |
| SQL migrations | 31 `web` migration directories/files | RLS/index/function/bucket/schema changes | Application/live status **UNVERIFIED** |
| FastAPI startup DDL | Six table families | Interview/portfolio schema mutation | **OBSERVED** anti-pattern candidate |
| Crawler setup SQL | Developer events | Ingestion schema setup | Migration authority **UNVERIFIED** |

## External Provider Stack

| Provider | Consumers | Static purpose | Runtime status |
|---|---|---|---|
| Supabase Auth | `web` | Password, Google, GitHub OAuth | **UNVERIFIED** |
| Gemini AI Studio | `web`, FastAPI | AI generation/analysis | **UNVERIFIED** |
| Google Vertex AI | `web` | AI provider path | **UNVERIFIED** |
| Google Speech | FastAPI | Speech recognition/synthesis support | **UNVERIFIED** |
| OpenAI | FastAPI | STT/provider support | **UNVERIFIED** |
| Fireworks-compatible configuration | AI paths | Alternative provider | **UNVERIFIED** |
| LiveKit | Browser, `web`, FastAPI | Real-time media | **UNVERIFIED** |
| GitHub API | `web`, FastAPI | Public repository/portfolio analysis | **UNVERIFIED** |
| Firecrawl | Crawler | Content extraction | **UNVERIFIED** |
| RSS/web sources | Crawler | Content and event input | **UNVERIFIED** |
| Vercel Analytics | `web` | Analytics | **UNVERIFIED** |

No secret values were read or recorded.

## Build and Deployment Technology

| Workload | Build/dependency evidence | Deployment evidence | Gap |
|---|---|---|---|
| `web` | npm/Next.js/Prisma; package lock | Vercel config, `icn1` | Lint/type errors ignored in build; runtime **UNVERIFIED** |
| `ai-interview` | uv/pyproject/uv.lock/requirements | Render config; Python 3.13.7 | No committed container/IaC/CI |
| `workspace-server` | `tsx`; dual locks | Render config | No build/lint/test script |
| `crawler` | uv/module CLIs | No committed scheduler/deployment definition | Manual invocation only in source evidence |
| Root | No workspace orchestrator | No environment/IaC definition | Reproducible whole-system build absent |

No AWS infrastructure implementation or IaC was found. AWS-only remains a target direction to be designed later; this inventory does not map components to services.

## Stack Modernization Inputs

- **Retain**: Languages/frameworks that meet the verified contract and remain maintainable by the team; no retention is inferred from presence alone.
- **Refactor**: Align package managers, lockfiles, runtime pins, build gates, schema migration authority, and provider adapter boundaries.
- **Replace**: Provider SDKs or platform integrations only after synthetic-data equivalence POCs and rollback criteria.
- **Removal candidate**: Duplicate/legacy SDK paths, stale generated requirements, test/mock tooling in production paths, and deprecated shims after consumer confirmation.
- **Constraint**: Do not introduce EKS or Kubernetes-specific tooling.

## Required Version and Runtime Verification

1. Reproduce clean installs from each authoritative lockfile.
2. Run builds, type checks, linters, and tests under the committed/deployment runtime versions.
3. Produce an SBOM and vulnerability/license scan without exposing secrets.
4. Resolve npm/pnpm and pyproject/requirements drift to one authority per workload.
5. Verify provider SDK compatibility, configured model/API availability, quotas, and fallback behavior using synthetic inputs.
