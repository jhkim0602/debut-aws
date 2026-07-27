# AWS Debut Component Inventory

## Inventory Scope and Status

- **OBSERVED**: This inventory covers every workload root and every discovered architectural/functional component family at commit `1fef80ca1bb9ce25f8d6ac4087defadcb77ef652`.
- **UNVERIFIED**: Runtime reachability, deployment health, ownership enforcement, external-provider behavior, and effective consumers were not exercised.
- Health labels are risk triage, not final disposition: **healthy** means no material static warning in the scan, **at risk** means important verification/refactoring is needed, and **degraded** means explicit unsafe/incomplete/dead evidence exists.
- Approved UI/UX and intended behavior are protected separately from implementation health.

## Workload Inventory

| ID | Component | Responsibility | Direct dependencies | Health | Classification input |
|---|---|---|---|---|---|
| W-01 | `web` | Product UI, SSR, BFF/API, auth integration, data access, providers | Browser, Supabase, Prisma, FastAPI, workspace-server, LiveKit, AI/providers | At risk | Retain product contract; refactor internals |
| W-02 | `ai-interview` | Interview/portfolio HTTP, voice WS, reports, resume normalization | `web`, PostgreSQL, AI/speech, LiveKit, GitHub | Degraded | Retain intended capability; secure/refactor/replace selected edges |
| W-03 | `workspace-server` | Socket.IO/Yjs collaboration and persistence bridge | Browser, `web`, PostgreSQL | Degraded | Retain long-lived runtime need; refactor protocol/security |
| W-04 | `crawler` | Tech-blog and developer-event batch ingestion | RSS/web, Firecrawl, GenAI, Supabase/JSON | At risk | Refactor reliability/contracts |
| W-05 | Root coordination/docs | Project configuration and documentation | Four workload roots | At risk | Add reproducible orchestration and repair docs |

## `web` Component Families

### User Interface Components

**OBSERVED**: 309 component TS/TSX files exist.

| ID | Family | Static file count | Responsibility | Principal dependencies | Health/classification |
|---|---|---:|---|---|---|
| UI-01 | Career | 73 | Career profile, planning, portfolios, related views | Career APIs, Prisma/Supabase, AI adapters | At risk; refactor oversized domain modules |
| UI-02 | Community | 16 | Community navigation/content | Community/posts/comments APIs | At risk; auth/runtime unverified |
| UI-03 | Interview | 36 | Interview setup, session, voice/report UI | Interview BFF, FastAPI, LiveKit | At risk; preserve UX, baseline protocols |
| UI-04 | Job postings | 15 | Job discovery/display | Job-posting libraries/APIs | At risk; provider/data freshness unverified |
| UI-05 | Notification | 1 | Notification presentation | Notification APIs | At risk; delivery semantics unverified |
| UI-06 | Resume | 10 | Resume editing/normalization views | Resume APIs, FastAPI normalization | At risk |
| UI-07 | Site helper | 2 | Site-assistance UI | Site-helper libraries/providers | At risk |
| UI-08 | Tech blog | 16 | Ingested content presentation | Crawler-produced data, Supabase | At risk; ingestion freshness unverified |
| UI-09 | Workspace | 70 | Workspace, chat, board, document, presence UI | Workspace APIs, Socket.IO, Yjs | Degraded protocol risk; behavior protected |
| UI-10 | Shared/layout/support | 76 | Navigation, shells, primitives, cross-feature UI | Next.js/React/Tailwind | At risk; exact baseline required |

`UI-01` through `UI-10` total 309 files. **UNVERIFIED**: Rendering, accessibility, responsive behavior, state handling, and actual route usage.

### Application and Server Components

| ID | Component | Responsibility | Evidence | Health/classification |
|---|---|---|---|---|
| WEB-01 | App Router pages | 62 product pages | 62 non-API `page.tsx` files | Protected retain contract; runtime baseline pending |
| WEB-02 | API/BFF routes | Browser-facing server contract | 124 `/api` route files, 161 methods | At risk; central auth/validation/error/rate limits absent |
| WEB-03 | Auth callback | OAuth code exchange and profile ensure | `GET /auth/callback` | At risk; runtime cookie/redirect/RLS verification |
| WEB-04 | Session middleware | Supabase session refresh | Middleware integration | At risk; refresh is not route authorization |
| WEB-05 | Server libraries | Server-only helpers and cross-cutting access | 18 library TS files | At risk; boundary/fan-in analysis needed |
| WEB-06 | Interview libraries | Client/BFF interview orchestration | 31 library TS files | At risk; duplicates/couples FastAPI contract |
| WEB-07 | Job-posting libraries | Job data/provider handling | 8 library TS files | At risk |
| WEB-08 | Site-helper libraries | Assistance/provider behavior | 6 library TS files | At risk |
| WEB-09 | Supabase adapters | Auth/database client creation | 4 library TS files | Retain adapter concept; refactor policy consistency |
| WEB-10 | AI adapters | Model/provider calls | 2 library TS files | Refactor behind explicit ports after POC |
| WEB-11 | Server actions | Server-side mutations | 2 library TS files | At risk; auth/transaction contract unverified |
| WEB-12 | Other feature/shared libraries | Remaining utilities and domain helpers | 29 library TS files | At risk; import/cycle analysis pending |
| WEB-13 | Prisma schema/migrations | Broad application data model | 61 models, 11 enums, 31 migrations | At risk; candidate schema authority, live drift unverified |
| WEB-14 | LiveKit integration | Token and real-time media integration | 3 API route files plus client/server packages | Degraded token-authorization concern |

## `ai-interview` Components

| ID | Component family | Responsibility | Direct dependencies | Health/classification |
|---|---|---|---|---|
| AI-01 | FastAPI application | Process startup and router composition | Uvicorn, routers, configuration | At risk |
| AI-02 | Interview HTTP router | Parse/start/chat/analyze/session/report/livekit/portfolio routes | Services, repositories, providers | Degraded due 410/501 and identity concerns |
| AI-03 | Voice WebSocket router | `/v1/interview/ws/client` protocol | Runtime, transcript, speech/AI providers | Degraded; auth/limits/reconnect unverified |
| AI-04 | Admin router | Health, session inspection, STT/TTS debug | Database, speech providers | Degraded; no observed cryptographic admin auth |
| AI-05 | Resume router | `/v1/resume/normalize` | Resume schemas/services | At risk |
| AI-06 | Request/response schemas | API data shapes | Pydantic | Retain concept; consolidate/version contracts |
| AI-07 | Interview orchestration | Session and turn workflow | Repositories, runtime, providers | At risk; baseline required |
| AI-08 | Report pipeline | Analysis, jobs, status, retry | Database, AI providers | At risk; idempotency/failure recovery unverified |
| AI-09 | Voice runtime/transcript | STT, TTS, transcript and streaming state | Google/OpenAI/provider code | At risk; large/high-complexity modules |
| AI-10 | Provider adapters | Gemini, OpenAI, Google, GitHub, LiveKit | External services | At risk; equivalence/fallback/quotas unverified |
| AI-11 | Database/repositories | Six interview/portfolio table families | PostgreSQL/psycopg | Degraded schema-authority/runtime-DDL concern |
| AI-12 | Tests | Unit-level Python tests | `unittest` | At risk; execution/coverage unverified |

## `workspace-server` Components

| ID | Component | Responsibility | Dependencies | Health/classification |
|---|---|---|---|---|
| RT-01 | Socket.IO server/handshake | Connection setup, origins, client identity | Socket.IO, HTTP server | Degraded; origin and identity refactor/replace candidate |
| RT-02 | Presence/workspace | Join and presence/read-only state | Socket rooms, claimed user/workspace IDs | Degraded; membership binding unverified |
| RT-03 | Voice-state relay | `voice:update` fan-out | Socket rooms | At risk; auth and delivery unverified |
| RT-04 | Chat service | Channels, messages, typing | Socket.IO, persistence/data model | Degraded; auth not consistently socket-bound |
| RT-05 | Board relay | Board join/update | Socket rooms | Degraded; membership check and active consumer unverified |
| RT-06 | Yjs sync/awareness | Collaborative document protocol | Yjs, y-websocket, ws | At risk; `doc:*` HMAC only, non-doc bypass |
| RT-07 | Persistence bridge | Load/save Yjs and whiteboard through `web` | `BFF_URL`, internal secret, Next.js APIs | At risk; secret/retry/replay semantics unverified |
| RT-08 | Internal reset/flush | Document reset and flush operations | Internal secret, Yjs store | Degraded high-impact contract; authorization unverified |
| RT-09 | Follower Prisma schema | Local data types/model access | 37 models, 9 enums | Degraded; 24-model drift from `web` |
| RT-10 | Mock auth | Development authentication shortcut | Local configuration/code | Removal candidate after consumer/environment check |

## `crawler` Components

| ID | Component | Responsibility | Dependencies | Health/classification |
|---|---|---|---|---|
| CR-01 | Tech-blog CLI | Fetch, normalize, enrich, persist technical content | RSS/web, Firecrawl, GenAI, Supabase/JSON | At risk |
| CR-02 | Developer-event CLI | Fetch and persist developer events | Web sources, Supabase | At risk |
| CR-03 | Source adapters | RSS, web, Firecrawl access | External content endpoints | At risk; retries/terms/limits unverified |
| CR-04 | AI enrichment | Classification or summarization | Google GenAI | At risk; output quality/cost unverified |
| CR-05 | Supabase persistence | Upsert ingestion results | Supabase Python client, SQL setup | At risk; migration authority unverified |
| CR-06 | JSON persistence | Local/configurable fallback store | Filesystem | At risk; corruption/recovery semantics unverified |
| CR-07 | Model diagnostic | List available models | Google provider | Removal or developer-tool candidate; keep outside production artifact |
| CR-08 | Scheduler | Periodic invocation | None found | Missing component; operational requirement not yet defined |
| CR-09 | Tests | Automated crawler verification | None found | Missing component |

## External Platform Components

| ID | Component | Used by | Static role | Runtime status |
|---|---|---|---|---|
| EXT-01 | Supabase Auth | `web` | Password, Google, GitHub OAuth and session | **UNVERIFIED** |
| EXT-02 | Supabase PostgreSQL | All workloads | Shared persistence/integration point | **UNVERIFIED** |
| EXT-03 | Gemini AI Studio / Vertex | `web`, FastAPI, crawler | Generation/analysis/enrichment | **UNVERIFIED** |
| EXT-04 | OpenAI | FastAPI | Speech-to-text/provider capability | **UNVERIFIED** |
| EXT-05 | Google Speech | FastAPI | Speech processing | **UNVERIFIED** |
| EXT-06 | LiveKit | Browser, `web`, FastAPI | Real-time media/token integration | **UNVERIFIED** |
| EXT-07 | GitHub API | `web`/FastAPI | Public repository analysis/integration | **UNVERIFIED** |
| EXT-08 | Firecrawl | Crawler | Web extraction | **UNVERIFIED** |
| EXT-09 | RSS/web sources | Crawler | Content/event sources | **UNVERIFIED** |
| EXT-10 | Vercel Analytics | `web` | Web analytics | **UNVERIFIED** |
| EXT-11 | Fireworks-compatible endpoint | AI configuration | Alternative model-provider path | **UNVERIFIED** |

## Cross-Component Risks

1. **Identity fragmentation**: Supabase sessions, `x-user-id`, client-asserted Socket.IO identifiers, Yjs HMAC, and an internal shared secret do not form one verified principal chain.
2. **Shared-data coupling**: Multiple schema definitions and write mechanisms obscure ownership and migration order.
3. **Contract fragmentation**: HTTP, WebSocket, Socket.IO callbacks, Yjs native protocol, and CLI outputs lack a unified versioning/compatibility policy.
4. **Operational gaps**: No committed CI, IaC, container definitions, centralized tracing, dependency-aware health, or backup/restore automation was found.
5. **Uneven verification**: `workspace-server` and crawler have no automated tests; UI route-level visual/E2E coverage is not committed.

## Required Component Validation

- Resolve actual consumers and owners for every component, especially removal candidates.
- Bind each of the 62 source pages to value flow, shell, state matrix, responsive viewports, and approved outcome.
- Exercise each inter-component boundary with synthetic data and record auth, failure, timeout, retry, and recovery behavior.
- Compare the live schema/RLS surface to all schema-owning components.
- Convert health/classification inputs into final decisions only in later design gates with migration and rollback evidence.
