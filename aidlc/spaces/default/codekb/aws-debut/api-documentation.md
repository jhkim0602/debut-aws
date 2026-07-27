# AWS Debut API Documentation

## Evidence and Contract Status

- **OBSERVED**: This is a static inventory of route declarations and real-time event names at commit `1fef80ca1bb9ce25f8d6ac4087defadcb77ef652`.
- **UNVERIFIED**: Request/response examples, status codes, runtime reachability, deployed base URLs, authentication enforcement, authorization, RLS behavior, provider success, timeouts, and backward compatibility were not exercised.
- **OBSERVED**: No centralized OpenAPI contract for the whole product, shared request-validation strategy, consistent error envelope, or consistent rate-limiting layer was found.
- Existing weak, incomplete, deprecated, or dead contracts are discovery evidence and candidate inputs—not intended requirements.

## Next.js HTTP Surface

### Inventory Summary

**OBSERVED**: `web/app/api/**/route.ts` contains 124 files exporting 161 methods:

| Method | Exports |
|---|---:|
| GET | 54 |
| POST | 57 |
| PATCH | 20 |
| PUT | 6 |
| DELETE | 24 |
| **Total** | **161** |

An additional **OBSERVED** `GET /auth/callback` exists outside `/api`, yielding 125 route files and 162 total method exports.

### Route Groups

| Prefix/group | Files | Methods | Primary static responsibility |
|---|---:|---:|---|
| `/api/ai` | 1 | 1 | AI helper capability |
| `/api/career` | 23 | 26 | Career profile, planning, portfolio, and related workflows |
| `/api/collab` | 1 | 2 | Yjs document persistence bridge |
| `/api/comments` | 3 | 3 | Comment operations |
| `/api/community` | 1 | 1 | Community access |
| `/api/interview` | 15 | 16 | Interview BFF, sessions, reports, and compatibility paths |
| `/api/livekit` | 3 | 3 | LiveKit integration/token-related routes |
| `/api/my` | 26 | 39 | User-scoped resources |
| `/api/notifications` | 1 | 3 | Notification read/update/delete operations |
| `/api/posts` | 2 | 3 | Post operations |
| `/api/resume` | 1 | 1 | Resume operation |
| `/api/squads` | 8 | 10 | Squad membership/content operations |
| `/api/users` | 1 | 1 | User operation |
| `/api/workspaces` | 38 | 52 | Workspace, board, chat, membership, and persistence operations |

### Cross-Cutting Signals

- **OBSERVED**: 91 of 124 route files contain an explicit static authentication signal.
- **OBSERVED**: 93 use Supabase-related code, 80 use Prisma-related code, and 10 perform external `fetch` calls.
- **UNVERIFIED**: These signals do not prove correct authentication, authorization, input validation, transactionality, or error handling.
- **OBSERVED risk**: `/api/interview/livekit/token` contains an arbitrary room/identity token-minting concern without an observed authorization boundary.
- **OBSERVED removal candidates**: Some Next.js interview chat/analyze/portfolio-chat compatibility paths return HTTP 410. Consumer reachability and intended replacement paths are **UNVERIFIED**.

## FastAPI HTTP and WebSocket Surface

### Declared Endpoints

**OBSERVED**: FastAPI declares 23 HTTP endpoints and one WebSocket endpoint.

| Method | Path | Static purpose | Status/classification input |
|---|---|---|---|
| GET | `/health` | Process health | Dependency awareness **UNVERIFIED** |
| POST | `/v1/interview/parse-job` | Parse job input | Retain behavior candidate |
| POST | `/v1/interview/parse-resume` | Parse resume input | Retain behavior candidate |
| POST | `/v1/interview/session/start` | Start interview session | Retain behavior candidate |
| POST | `/v1/interview/chat` | Interview chat | **OBSERVED** 410/deprecated behavior; removal candidate |
| POST | `/v1/interview/analyze` | Interview analysis | **OBSERVED** 410/deprecated behavior; removal candidate |
| GET | `/v1/interview/sessions` | List sessions | Auth/ownership **UNVERIFIED** |
| GET | `/v1/interview/sessions/{session_id}` | Get session | Auth/ownership **UNVERIFIED** |
| POST | `/v1/interview/sessions/{session_id}/prepare-opening` | Prepare opening turn | Retain behavior candidate |
| GET | `/v1/interview/sessions/{session_id}/report-status` | Get report status | Retain behavior candidate |
| POST | `/v1/interview/sessions/{session_id}/retry-report` | Retry report | Idempotency/retry bounds **UNVERIFIED** |
| POST | `/v1/interview/sessions/{session_id}/complete` | Complete session | Transaction semantics **UNVERIFIED** |
| GET | `/v1/interview/health` | Interview-specific health | Dependencies **UNVERIFIED** |
| POST | `/v1/interview/livekit/token` | Create LiveKit token | **OBSERVED** 501/incomplete; replace or removal candidate |
| POST | `/v1/interview/portfolio/analyze-public-repo` | Analyze public repository | GitHub/provider limits **UNVERIFIED** |
| POST | `/v1/interview/portfolio/session/start` | Start portfolio session | Retain behavior candidate |
| POST | `/v1/interview/portfolio/chat` | Portfolio chat | **OBSERVED** 410/deprecated behavior; removal candidate |
| GET | `/admin/health` | Admin health | **OBSERVED** no cryptographic admin auth signal; secure/replace candidate |
| GET | `/admin/sessions` | Admin session list | **OBSERVED** privileged data surface; secure/replace candidate |
| GET | `/admin/sessions/{session_id}` | Admin session detail | **OBSERVED** privileged data surface; secure/replace candidate |
| POST | `/admin/debug/stt` | Speech-to-text diagnostic | **OBSERVED** privileged provider operation; secure/replace candidate |
| POST | `/admin/debug/tts` | Text-to-speech diagnostic | **OBSERVED** privileged provider operation; secure/replace candidate |
| POST | `/v1/resume/normalize` | Normalize resume | Retain behavior candidate |
| WS | `/v1/interview/ws/client` | Client voice interview WebSocket | Identity, limits, framing, reconnect **UNVERIFIED** |

### Identity Contract Concern

- **OBSERVED**: Direct FastAPI identity uses an `x-user-id` header.
- **OBSERVED**: No cryptographic Supabase access-token validation was found on this direct identity path.
- **UNVERIFIED**: A deployed gateway or private-network control may compensate, but no such control was verified.
- **Classification input**: Replace the identity assertion mechanism or place it behind a verified authenticated gateway contract; do not retain spoofable behavior as a requirement.

## Socket.IO Collaboration Contract

### Inbound Events

**OBSERVED** inbound event families:

| Family | Events |
|---|---|
| Workspace/presence | `join`, `voice:update` |
| Board | `board:join`, `board:update` |
| Chat room | `chat:join`, `chat:leave` |
| Chat channel | `chat:get_channels`, `chat:create_channel`, `chat:delete_channel` |
| Chat message | `chat:get_messages`, `chat:message`, `chat:update_message`, `chat:delete_message` |
| Typing | `chat:typing` |

**OBSERVED** callback envelope:

```json
{"success": true, "data": {}}
```

or:

```json
{"success": false, "error": "message"}
```

The shape is static evidence; payload schemas and runtime consistency are **UNVERIFIED**.

### Outbound Events

**OBSERVED** outbound families include:

- `workspace:readonly`
- Presence, voice, and board updates
- Chat channel and message create/update/delete events
- Typing-state events

**UNVERIFIED**: Delivery ordering, duplicate handling, backpressure, authorization, replay/reconnect, room isolation, and error propagation.

### Real-Time Security Concerns

- **OBSERVED**: Socket.IO allows a permissive origin configuration and accepts client-asserted identifiers.
- **OBSERVED**: Chat authorization is not consistently bound to authenticated socket identity.
- **OBSERVED**: Board relay code lacks an observed membership validation boundary.
- **Classification input**: Refactor or replace the handshake and per-event authorization contract while retaining approved collaboration behavior.

## Yjs and Internal Persistence Contracts

### Yjs Protocol

- **OBSERVED**: Native Yjs synchronization and awareness protocols are supported.
- **OBSERVED**: `doc:*` rooms require an HMAC token in code.
- **OBSERVED**: Non-document rooms can proceed without that token.
- **UNVERIFIED**: Token issuance, expiry, audience, replay resistance, membership binding, room isolation, state recovery, and multi-instance operation.

### Internal HTTP

**OBSERVED** workspace-server internal operations:

| Method | Path | Purpose |
|---|---|---|
| POST | `/internal/yjs/docs/{uuid}/reset` | Reset a Yjs document |
| POST | `/internal/yjs/docs/{uuid}/flush` | Flush a Yjs document |
| GET | `/api/collab/docs/{docId}/state` | Load document state through `web` |
| PUT | `/api/collab/docs/{docId}/state` | Persist document state through `web` |
| GET/PUT-like route behavior | `/api/workspaces/{id}/whiteboard` | Load or persist whiteboard state |

- **OBSERVED**: Calls use `BFF_URL` and `x-internal-secret`.
- **UNVERIFIED**: Exact whiteboard method exports, network restriction, secret rotation, audience, replay protection, timeout/retry/idempotency behavior, and failure recovery.

## Crawler Command Contracts

**OBSERVED** executable interfaces:

```text
python -m src.apps.tech_blog.cli
python -m src.apps.dev_event.cli --limit N
python list_models.py
```

- Tech-blog output can use configured Supabase or JSON persistence.
- Developer-event ingestion has a Supabase SQL setup artifact.
- `list_models.py` is diagnostic, not a business ingestion API.
- **UNVERIFIED**: Exit codes, logs, retry behavior, idempotency, scheduling, concurrency, quotas, and result schemas.

## Contract Modernization Inputs

| Classification | Contract input |
|---|---|
| **Retain** | User-visible semantics that pass the approved synthetic-data baseline |
| **Refactor** | Central request validation, authenticated principal propagation, authorization policy, error envelopes, idempotency, request limits, rate limits, timeouts, and observability |
| **Replace** | Spoofable `x-user-id`, arbitrary LiveKit identity/room minting, permissive socket identity, unauthenticated admin/debug access, and weak internal-secret trust |
| **Removal candidate** | Confirmed 410/501 compatibility routes, unconsumed board gateway, test-only endpoints/pages, mock auth, and deprecated shims |

No deletion or incompatible change is approved by this inventory.

## Required Contract Verification

1. Generate machine-readable inventories for all 162 HTTP method exports and every real-time event/payload.
2. Exercise representative success, auth failure, authorization failure, invalid input, not-found, conflict, provider failure, timeout, and rate-limit cases using synthetic data.
3. Verify the actual principal and trust chain at browser, Next.js, FastAPI, Socket.IO/Yjs, internal HTTP, and database/RLS boundaries.
4. Confirm all consumers before classifying any 410/501/deprecated/test/mock surface for removal.
5. Establish versioned schemas and compatibility rules before moving or replacing any API.
