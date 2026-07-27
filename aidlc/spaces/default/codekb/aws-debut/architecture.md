# AWS Debut Current-State Architecture

## Evidence Status and Boundaries

- **OBSERVED**: Static source/configuration evidence was analyzed at commit `1fef80ca1bb9ce25f8d6ac4087defadcb77ef652`.
- **UNVERIFIED**: The diagrams describe code-declared calls and protocols; they do not prove that any deployment is reachable, correctly configured, secure, or behaviorally complete.
- **Protected boundary**: The 62-page UI/UX and intended-feature contract cannot be changed before baseline approval.
- **Program constraints**: Synthetic data only; EKS and Kubernetes-specific designs are excluded.
- Existing code paths are modeled as current-state evidence, including unsafe or incomplete behavior. They are not target-state requirements.

## Architecture Analysis

### System Overview

**OBSERVED**: The repository is a polyglot, multi-process application with four workload roots but no root-level workspace manifest or build orchestrator:

1. `web`: a Next.js application combining UI, server rendering, BFF/API routes, authentication integration, persistence clients, and provider adapters.
2. `ai-interview`: a FastAPI service for interview, voice, report, resume-normalization, and portfolio workflows.
3. `workspace-server`: a Node.js Socket.IO/Yjs collaboration service with callbacks into `web` for persistence.
4. `crawler`: Python command-line ingestion pipelines for technology blogs and developer events.

All four workloads contain Supabase/PostgreSQL integration evidence. `web` is the dominant schema owner in source, while `workspace-server`, `ai-interview`, and crawler SQL introduce overlapping or separately managed data definitions.

### Dominant Architectural Style

**OBSERVED**: The current style is a hybrid distributed application:

- A large Next.js modular-monolith-shaped deployable acts as UI, BFF, and major data-access layer.
- FastAPI is an independently deployable domain service for interview/portfolio processing.
- Socket.IO/Yjs is an independently deployable stateful real-time collaboration service.
- The crawler is an independently invoked batch/CLI workload.
- Supabase/PostgreSQL is a shared integration point across multiple workloads.
- External provider calls are embedded behind varying degrees of adapter code.

This is not a clean microservice architecture: independent processes share database concepts, schema authority is fragmented, authentication semantics vary, and contracts are not centrally versioned. It is also not a single modular monolith because voice WebSockets and real-time collaboration require separate long-lived runtimes.

### Current Component Relationships

```mermaid
flowchart LR
    Browser["Browser and 62-page UI"]
    Web["Next.js web UI and BFF"]
    Interview["FastAPI ai-interview"]
    Workspace["Socket.IO and Yjs workspace-server"]
    Crawler["Python crawler CLIs"]
    Database[("Supabase PostgreSQL")]
    Auth["Supabase Auth"]
    AI["Gemini, Vertex, OpenAI and Fireworks-compatible AI"]
    Speech["Google Speech and STT or TTS providers"]
    LiveKit["LiveKit"]
    GitHub["GitHub API"]
    Content["RSS, Firecrawl and web sources"]

    Browser --> Web
    Browser --> Interview
    Browser --> Workspace
    Web --> Auth
    Web --> Database
    Web --> Interview
    Web --> LiveKit
    Interview --> Database
    Interview --> AI
    Interview --> Speech
    Interview --> LiveKit
    Interview --> GitHub
    Workspace --> Web
    Workspace --> Database
    Crawler --> Content
    Crawler --> AI
    Crawler --> Database
```

<!-- Text fallback: The browser uses Next.js, FastAPI voice endpoints, and the Socket.IO/Yjs server. Next.js, FastAPI, workspace-server, and crawler connect to Supabase/PostgreSQL. Workloads also call authentication, AI, speech, LiveKit, GitHub, RSS, Firecrawl, and web providers. -->

**UNVERIFIED**: The effective deployed network paths, trust boundaries, CORS/origin behavior, DNS, TLS termination, and actual database reachability were not exercised.

## Interaction Diagrams

### Authentication and Profile Establishment

```mermaid
sequenceDiagram
    actor User
    participant Browser
    participant Web as Next.js web
    participant Auth as Supabase Auth
    participant DB as Supabase PostgreSQL

    User->>Browser: Choose password or OAuth sign-in
    Browser->>Web: Start authentication flow
    Web->>Auth: Authenticate or initiate provider redirect
    Auth-->>Web: Callback with authorization code
    Web->>Auth: Exchange code for session
    Web->>DB: Ensure application profile exists
    DB-->>Web: Profile result
    Web-->>Browser: Session cookies and redirect
    Browser->>Web: Request protected-looking page or API
    Web->>Auth: Refresh or read session in middleware
    Web-->>Browser: Page or API response
```

<!-- Text fallback: A user starts password or OAuth login through Next.js. Supabase Auth returns a callback, Next.js exchanges it for a session, ensures a database profile, sets session state, and later refreshes the session in middleware. Static evidence does not prove route authorization. -->

- **OBSERVED**: Supabase password, Google, and GitHub OAuth integration, callback exchange, profile creation/ensure logic, and session-refresh middleware exist.
- **UNVERIFIED**: Middleware refreshes sessions but does not itself prove authorization of each route. Redirects, cookie attributes, RLS enforcement, and deployed provider configuration need runtime verification.

### Interview Session and Report Flow

```mermaid
sequenceDiagram
    actor User
    participant Browser
    participant Web as Next.js web and BFF
    participant API as FastAPI ai-interview
    participant Provider as AI speech and LiveKit providers
    participant DB as PostgreSQL

    User->>Browser: Select job and resume
    Browser->>Web: Request interview preparation
    Web->>API: Parse inputs and start session
    API->>Provider: Invoke configured AI or parsing provider
    Provider-->>API: Parsed or generated result
    API->>DB: Persist session state
    API-->>Web: Session identifier and opening data
    Browser->>API: Connect voice WebSocket
    loop Interview turns
        Browser->>API: Send audio or text turn
        API->>Provider: STT, model inference, or TTS
        Provider-->>API: Transcript or generated response
        API->>DB: Persist turns and evaluation signals
        API-->>Browser: Stream response state
    end
    Web->>API: Complete session or request report
    API->>DB: Persist report or job status
    API-->>Web: Report status or report
    Web-->>Browser: Render interview result
```

<!-- Text fallback: Next.js prepares an interview through FastAPI. FastAPI calls AI and speech providers, persists the session, and the browser may use a direct voice WebSocket for turns. Completion writes report data and returns status through the web experience. Every runtime step remains unverified. -->

- **OBSERVED**: Static routes support parsing, session start, chat, analysis, voice WebSocket, report status, retry, and completion.
- **UNVERIFIED**: Direct FastAPI identity accepts `x-user-id` without observed cryptographic Supabase-token verification. The actual edge/network protections, provider success, streaming semantics, and report job lifecycle are unverified.

### Real-Time Workspace Collaboration Flow

```mermaid
sequenceDiagram
    actor User
    participant Browser
    participant Realtime as workspace-server
    participant Web as Next.js internal persistence
    participant DB as PostgreSQL

    User->>Browser: Open workspace
    Browser->>Realtime: Join Socket.IO workspace and Yjs room
    Realtime-->>Browser: Presence, chat, voice, board, sync, or awareness state
    Browser->>Realtime: Send chat, board, voice, or Yjs update
    Realtime-->>Browser: Broadcast update to room participants
    Realtime->>Web: Persist or load Yjs and whiteboard state
    Note over Realtime,Web: x-internal-secret on internal calls
    Web->>DB: Read or write canonical state
    DB-->>Web: Persistence result
    Web-->>Realtime: State or acknowledgement
    Realtime-->>Browser: Callback success or error
```

<!-- Text fallback: The browser joins Socket.IO and Yjs rooms on workspace-server. The service broadcasts presence, chat, voice, board, synchronization, and awareness messages, then calls internal Next.js persistence endpoints using a shared secret; Next.js reads or writes PostgreSQL. -->

- **OBSERVED**: Socket.IO callbacks use `{success:true,data}` or `{success:false,error}` shapes. Yjs document rooms have HMAC token code, and internal persistence uses `x-internal-secret`.
- **UNVERIFIED**: Socket identity binding, workspace membership, board authorization, non-document room access, secret rotation/audience/replay controls, conflict recovery, and persistence durability are unverified.

### Crawler Ingestion Flow

```mermaid
sequenceDiagram
    actor Operator
    participant CLI as Python crawler CLI
    participant Sources as RSS web and Firecrawl sources
    participant AI as Google GenAI
    participant Store as Supabase or JSON storage

    Operator->>CLI: Run tech-blog or dev-event command
    CLI->>Sources: Fetch feed, page, or event data
    Sources-->>CLI: Source records
    opt Enrichment configured
        CLI->>AI: Classify or summarize content
        AI-->>CLI: Enriched fields
    end
    CLI->>Store: Upsert normalized records
    Store-->>CLI: Write result
    CLI-->>Operator: Batch summary or diagnostic output
```

<!-- Text fallback: An operator manually runs a crawler command. The crawler fetches RSS/web/Firecrawl sources, may call Google GenAI for enrichment, and writes normalized records to Supabase or JSON. No committed scheduler was observed. -->

- **OBSERVED**: Tech-blog and developer-event module CLIs and a model diagnostic script exist.
- **UNVERIFIED**: Scheduling, idempotency, retry behavior, source terms, deduplication quality, enrichment accuracy, and production execution are unverified.

## Data Ownership and Trust Boundaries

| Boundary | Static evidence | Architectural concern |
|---|---|---|
| Browser to `web` | Next.js pages, route handlers, Supabase session integration | **OBSERVED** distributed per-handler auth; centralized authorization contract absent |
| Browser to FastAPI | HTTP plus `/v1/interview/ws/client` | **OBSERVED** `x-user-id` identity path; spoofing risk unless an **UNVERIFIED** external control compensates |
| Browser to workspace-server | Socket.IO and Yjs | **OBSERVED** client-asserted identifiers and permissive origins; membership and identity binding **UNVERIFIED** |
| workspace-server to `web` | Internal persistence endpoints with shared secret | **OBSERVED** single secret mechanism; rotation, audience, replay resistance, and network restriction **UNVERIFIED** |
| Workloads to database | Prisma, Supabase clients, raw SQL, FastAPI startup DDL | **OBSERVED** multiple writers and schema definitions; migration authority is fragmented |
| Workloads to providers | AI, speech, LiveKit, GitHub, Firecrawl, RSS/web | **OBSERVED** several direct adapters/configurations; failure, quota, and fallback behavior **UNVERIFIED** |

The database is a coupling hotspot: `web` has the broadest schema and migration set, `workspace-server` carries a lagging follower schema, FastAPI mutates six tables at startup, and crawler SQL manages an additional ingestion table. Runtime ownership and live drift are unverified.

## Architectural Health and Classification

| Area | Health | Classification input | Rationale |
|---|---|---|---|
| Approved UI/UX and user journeys | Protected | **Retain** | Product contract is approved; implementation quality is not |
| Next.js as UI/BFF boundary | At risk | **Refactor** | High cohesion for delivery but excessive data/auth/provider responsibility |
| Interview process boundary | At risk | **Refactor or replace selected internals** | Separate runtime fits voice/AI needs; identity, runtime DDL, and incomplete endpoints need redesign |
| Collaboration process boundary | Degraded security posture | **Refactor or replace protocol edges** | Long-lived runtime is justified; client identity and room authorization are insufficiently evidenced |
| Crawler batch boundary | At risk | **Refactor** | CLI isolation is useful; scheduling, contracts, tests, and reliability controls are absent |
| Shared database integration | Degraded | **Refactor** | No single migration/schema authority and multiple write paths |
| Explicitly dead/incomplete surfaces | Degraded | **Removal candidate** | 410, 501, parser-test, mock-auth, unconsumed gateway, and deprecated-shim evidence requires consumer confirmation |

No irreversible disposition is made here. Each candidate requires runtime evidence, contract tests, migration/rollback design, and user approval.

## Architecture Synthesis Decisions

### Decision 1: Model the Repository as a Hybrid Distributed System

- **Context**: Four separately configured runtimes exist, with long-lived voice/collaboration protocols and shared data.
- **Decision**: Document current boundaries as a hybrid distributed system rather than calling it either a monolith or microservices.
- **Consequences**: Network, identity, contract, and data-ownership risks remain visible; the label does not endorse the boundaries.
- **Alternatives considered**: “Microservices” was rejected because data ownership and contracts are not independent. “Monolith” was rejected because FastAPI, Socket.IO/Yjs, and crawler runtimes are separately executed/deployed.
- **Security implication**: Every process boundary must be treated as a trust boundary until verified.

### Decision 2: Separate Behavioral Retention from Implementation Retention

- **Context**: UI/UX and intended features are protected, while current quality is explicitly not assumed correct.
- **Decision**: Apply retain/refactor/replace/removal-candidate classifications to behavior and implementation separately.
- **Consequences**: Modernization can replace unsafe internals without silently changing the product contract.
- **Alternatives considered**: Retaining all code would preserve defects; treating all code as disposable would endanger the baseline.
- **Security implication**: Unsafe identity and authorization behavior cannot be promoted into requirements merely because it exists.

### Decision 3: Keep Target Architecture Open Until Baseline and POCs

- **Context**: Current providers and boundaries have not been runtime-verified; AWS-only is the target direction, while EKS is excluded.
- **Decision**: This artifact records current state and candidate dispositions only. Application Design will choose target boundaries from baseline and synthetic-data POCs.
- **Consequences**: Decisions remain reversible and evidence-driven; no premature service mapping is introduced.
- **Alternatives considered**: Immediate provider-by-provider replacement was rejected for lack of equivalence evidence. A big-bang rewrite was rejected by the approved staged-migration constraint.
- **Security implication**: Target choices must include explicit authentication, authorization, secrets, network, data-protection, and audit contracts.

## Required Verification and Next Design Inputs

1. Run all builds/tests and establish failure and coverage baselines.
2. Capture the 62-page route/UI contract with set difference zero.
3. Inventory actual deployed domains, origins, TLS, network restrictions, environment separation, and secret injection.
4. Exercise synthetic end-to-end authentication/profile, interview HTTP/WS, collaboration Socket.IO/Yjs, and crawler flows.
5. Compare live database/RLS/functions/buckets/indexes with Prisma, migrations, runtime DDL, and crawler SQL.
6. Define authenticated principals and authorization checks at every boundary before selecting target services.
7. Use the verified evidence to decide which current boundaries to retain, consolidate, extract, replace, or retire; do not reintroduce EKS in this intent.
