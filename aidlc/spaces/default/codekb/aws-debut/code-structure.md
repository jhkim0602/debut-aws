# AWS Debut Code Structure

## Evidence Status and Counting Rules

- **OBSERVED**: Counts are from a static scan of commit `1fef80ca1bb9ce25f8d6ac4087defadcb77ef652`.
- **OBSERVED**: Application counts exclude `.agents`, `.codex`, `aidlc`, `.git`, `node_modules`, `.next`, caches, and vendored/generated dependency trees.
- **UNVERIFIED**: Module reachability, import-time behavior, build inclusion, runtime route accessibility, and deployed artifact composition were not executed.
- Static presence does not make unsafe, deprecated, incomplete, test-only, or apparently dead code an intended product requirement.

## Repository Topology

| Path | Role | Language/runtime | Static size indicators |
|---|---|---|---|
| repository root | Coordination, docs, shared configuration | Mixed | No root package/workspace manifest, Dockerfile, Makefile, or IaC |
| `web/` | Next.js UI, BFF/API, auth, data access, providers | TypeScript/React/Node.js | 717 code/schema/migration files; 669 TS/TSX; 62 pages; 124 API route files |
| `ai-interview/` | Interview, voice, report, resume, portfolio service | Python/FastAPI | 72 Python files; 55 app modules; 9 test files |
| `workspace-server/` | Real-time collaboration gateway and persistence bridge | TypeScript/Node.js | 12 source/schema files |
| `crawler/` | Technology blog and developer-event ingestion | Python CLI/batch | 25 Python/SQL/schema files |
| docs/assets | Product and project imagery | Static assets | Repository README references Markdown reports that are absent |

## `web` Structure

### Application and API

- **OBSERVED**: `web/app/**/page.tsx` contains exactly 62 non-API page files.
- **OBSERVED**: `web/app/api/**/route.ts` contains exactly 124 route files exporting 161 HTTP methods.
- **OBSERVED**: `web/app/auth/callback/route.ts` adds one non-`/api` GET route, producing 125 route files and 162 method exports in total.
- **UNVERIFIED**: Source presence does not prove build success, route reachability, redirect correctness, or authorization.

The app-router tree is both product UI and server boundary. API route groups are:

| Group | Route files | Method exports |
|---|---:|---:|
| `ai` | 1 | 1 |
| `career` | 23 | 26 |
| `collab` | 1 | 2 |
| `comments` | 3 | 3 |
| `community` | 1 | 1 |
| `interview` | 15 | 16 |
| `livekit` | 3 | 3 |
| `my` | 26 | 39 |
| `notifications` | 1 | 3 |
| `posts` | 2 | 3 |
| `resume` | 1 | 1 |
| `squads` | 8 | 10 |
| `users` | 1 | 1 |
| `workspaces` | 38 | 52 |

### Components and Libraries

- **OBSERVED**: 309 component TS/TSX files were found.
- **OBSERVED** component concentrations: career 73, community 16, interview 36, job-postings 15, notification 1, resume 10, site-helper 2, tech-blog 16, workspace 70. Remaining files are shared/layout/support components.
- **OBSERVED**: 100 library TypeScript files were found.
- **OBSERVED** library concentrations: interview 31, server 18, job-postings 8, site-helper 6, Supabase 4, AI 2, actions 2. Remaining files provide cross-cutting utilities and feature support.

### Data and Configuration

- `web/prisma/schema.prisma`: **OBSERVED** canonical-in-repository PostgreSQL schema candidate with 61 models and 11 enums.
- `web/prisma/migrations/`: **OBSERVED** 31 migration directories containing 31 SQL files, including RLS, indexes, functions, buckets, career, and workspace changes.
- `web/package.json` and `web/package-lock.json`: **OBSERVED** npm build/dependency definition.
- Next.js, TypeScript, ESLint, Tailwind, Prisma, Supabase, LiveKit, and deployment configuration are colocated under `web`.
- **UNVERIFIED**: The live database and deployment do not yet have a proven match to these definitions.

## `ai-interview` Structure

**OBSERVED**: The FastAPI code is separated into API, schemas, database access, interview orchestration, reports, runtime/voice, transcript, and provider-related layers. Its 55 application modules cover:

| Module family | Responsibility | Classification input |
|---|---|---|
| API/router modules | HTTP and WebSocket surface | Refactor around authenticated contracts |
| schemas | Request/response data shapes | Retain concepts; central contract validation needed |
| database/repository modules | Session, turn, signal, report-job, portfolio persistence | Refactor to one migration authority |
| interview orchestration | Session start, turn processing, completion | Retain intended behavior; runtime baseline required |
| report pipeline | Analysis, status, retry, report construction | Retain intended behavior; reliability unverified |
| runtime/transcript | Voice WebSocket, STT/TTS, transcript flow | Refactor or replace unsafe/incomplete edges after POC |
| providers | Gemini, OpenAI, Google speech, GitHub, LiveKit integrations | Adapter candidates; provider equivalence unverified |

- **OBSERVED**: Startup code creates or alters six interview-related tables.
- **OBSERVED**: `llm_gemini.py` is approximately 1,836 lines, indicating concentrated provider/orchestration responsibility.
- **UNVERIFIED**: Import graph correctness, startup DDL outcome, database transactions, provider behavior, and deployed Python version compatibility.

## `workspace-server` Structure

**OBSERVED**: This is a small but high-risk Node.js/TypeScript service containing:

- Socket.IO server setup and workspace event handling.
- Presence and voice-state relays.
- Chat channel/message/typing handlers.
- Board-room relay behavior.
- Yjs synchronization and awareness handling.
- Internal calls to `web` for Yjs and whiteboard persistence.
- A follower Prisma schema with 37 models and 9 enums.

The follower schema is **OBSERVED** to lag the `web` schema by 24 models. The small source count does not imply low complexity: stateful connections, fan-out, authentication, room membership, and persistence recovery are cross-cutting concerns.

**UNVERIFIED**: Web consumers, socket lifecycle, scaling behavior, state recovery, and deployed persistence semantics.

## `crawler` Structure

**OBSERVED** module/application entry points:

- `python -m src.apps.tech_blog.cli`
- `python -m src.apps.dev_event.cli --limit N`
- `list_models.py` diagnostic script

**OBSERVED**: The tech-blog pipeline supports configurable Supabase or JSON persistence. Developer-event SQL setup is separate. RSS/web/Firecrawl fetching and Google GenAI enrichment dependencies are present.

**UNVERIFIED**: No committed HTTP API or scheduler was found. Operational invocation, retry policy, deduplication, source compliance, and production persistence remain unverified.

## Code Patterns and Coupling Hotspots

| Pattern or hotspot | Evidence | Classification input |
|---|---|---|
| UI/BFF/data/provider co-location | Next.js app plus 124 API routes and 100 library modules | Refactor into explicit feature and infrastructure boundaries |
| Per-handler cross-cutting logic | 91 route files with static auth signals; no centralized contract/error/rate-limit layer | Refactor |
| Mixed persistence styles | Prisma, Supabase, SQL migrations, runtime DDL, follower schema | Refactor schema and transaction ownership |
| Large files | `career-portfolios.ts` 3,802 lines; docs view 3,489; several 1,000–2,650-line files | Split by reasons-to-change after baseline |
| Suppression density | 163 suppressions or `as any` uses across 58 files; 87 TODO markers | Refactor based on risk, not mechanical cleanup |
| Independent long-lived runtimes | FastAPI voice WebSocket and Socket.IO/Yjs | Retain process need; redesign contracts/security |
| Provider coupling | Multiple AI/speech/content providers with varied adapters | Introduce stable ports after equivalence POC |
| Deprecated/incomplete surfaces | 410/501 handlers, parser-test, mock auth, deprecated shims | Removal candidates pending consumer verification |

## Change-Safety Classification

- **Retain**: Page/interaction contracts, domain concepts, stable external contracts verified by baseline, and process separation justified by long-lived protocols.
- **Refactor**: Large modules, distributed cross-cutting concerns, mixed data access, schema duplication, and build/test configuration.
- **Replace**: Only implementation edges shown unsafe or unable to meet approved contracts, after a replacement contract and rollback path exist.
- **Removal candidate**: Statically dead, deprecated, mock, test-only, 410, or 501 surfaces. No source is authorized for deletion by this artifact.

## Required Structural Verification

1. Produce a build manifest for each root and prove which files enter each artifact.
2. Generate a full import/dependency graph and identify cycles and high fan-in/fan-out modules.
3. Reconcile all 62 source pages against the protected route inventory with set difference zero.
4. Reconcile 124 `/api` route files and 161 methods against runtime responses and authentication requirements.
5. Compare live database objects to all Prisma/SQL/startup-DDL definitions.
6. Identify real consumers of 410/501, parser-test, mock-auth, board, and deprecated-shim paths before disposition.
