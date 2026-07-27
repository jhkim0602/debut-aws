# Business Rules — workspace-collaboration

## Upstream Coverage

- Consumes: `inception/units-generation/unit-of-work.md` §UoW-09
- Consumes: `inception/application-design/components.md` §U3, §8 security
- Consumes: `inception/application-design/component-methods.md` §5 CollaborationGateway, WorkspaceMembershipPort
- Consumes: `inception/requirements-analysis/requirements.md` §FR-COL, §NFR-REL
- Consumes: `construction/workspace-collaboration/functional-design/domain-entities.md`

## Business Rules

### BR-WC-01 — Handshake Before Any Room Operation

No room join, subscription, document load, or message operation may proceed until `CollaborationGateway.authenticateHandshake` has completed successfully for the current socket connection. Any attempt to call room operations before successful handshake is rejected.

| Criterion | Pass | Fail |
|-----------|------|------|
| Socket has a valid `RealtimePrincipal` attached | Handshake complete | `REALTIME_UNAUTHORIZED` (connection terminated) |
| `joinWorkspace` called before handshake | — | `REALTIME_UNAUTHORIZED` |
| `postChat` called before handshake | — | `REALTIME_UNAUTHORIZED` |
| `persistDocumentUpdate` called before handshake | — | `REALTIME_UNAUTHORIZED` |

---

### BR-WC-02 — JWT Verification via D2BootstrapJwtVerifier

The Socket.IO handshake token must be verified by the injected `D2BootstrapJwtVerifier`. No other identity source (transport header, client-asserted user ID, shared secret) is accepted.

| Criterion | Pass | Fail |
|-----------|------|------|
| JWT passes D2BootstrapJwtVerifier verification | Principal extracted | `REALTIME_UNAUTHORIZED` |
| `x-user-id` header present without JWT | — | `REALTIME_UNAUTHORIZED` (header ignored) |
| Expired JWT presented | — | `REALTIME_UNAUTHORIZED` |
| Malformed token (not a JWT) | — | `REALTIME_UNAUTHORIZED` |

---

### BR-WC-03 — Membership Check for Room Join

Before a socket may join a workspace room, U3's `WorkspaceMembershipPort.check` must return a valid `MembershipGrant` for the principal's subject and the requested workspace ID.

| Criterion | Pass | Fail |
|-----------|------|------|
| Membership `status = ACTIVE` | Grant returned | `ACCESS_RESOURCE_FORBIDDEN` |
| Membership `status = INVITED` | — | `ACCESS_RESOURCE_FORBIDDEN` (must accept invite first) |
| Membership `status = REMOVED` | — | `ACCESS_RESOURCE_FORBIDDEN` |
| No membership row exists | — | `ACCESS_RESOURCE_FORBIDDEN` |
| Workspace `status = DELETED` | — | `ACCESS_RESOURCE_FORBIDDEN` |
| Expired invite (`invite_expires_at` past) | — | `ACCESS_RESOURCE_FORBIDDEN` |

---

### BR-WC-04 — Write Permission for Document Updates

Only members with `role = OWNER` or `role = EDITOR` may call `persistDocumentUpdate`. `VIEWER` role members receive read-only access.

| Criterion | Pass | Fail |
|-----------|------|------|
| Requester `role in {OWNER, EDITOR}` | Update accepted | `ACCESS_RESOURCE_FORBIDDEN` |
| Requester `role = VIEWER` | — | `ACCESS_RESOURCE_FORBIDDEN` |
| Document `status = DELETED` | — | `VALIDATION_NOT_FOUND` |
| `idempotencyKey` already processed | No-op (idempotent) | — |

---

### BR-WC-05 — Durable Update Ack Before Client Proceeds

`PersistedUpdateAck` is returned only after the database write succeeds. The client must not broadcast the Yjs update to other peers until it receives the ack. If the database write fails, the error is sent to the originating client; no partial broadcast occurs.

| Criterion | Pass | Fail |
|-----------|------|------|
| DB write succeeds → ack returned | Client receives ack with `serverVersion` | — |
| DB write fails → error returned | Client receives `REALTIME_PERSISTENCE_FAILED` | Partial broadcast without ack (protocol violation) |
| Ack returned before DB confirms | — | Protocol violation |

---

### BR-WC-06 — Revocation Enforcement

When `WorkspaceMembershipPort.observeRevocation` emits a `Revocation` event for a connected socket, all further mutations from that socket in the affected workspace are rejected within the next protected event (or at reauthorization time). The socket is disconnected after a grace period.

| Criterion | Pass | Fail |
|-----------|------|------|
| Revocation observed → mutations blocked within next event cycle | Mutations rejected | Permission bypass after revocation |
| Socket receives `REALTIME_MEMBERSHIP_REVOKED` error event | Notified | Silent revocation |
| Socket disconnects within `REVOCATION_GRACE_MS` (e.g. 5000 ms) | Disconnected | Socket stays connected indefinitely |

---

### BR-WC-07 — Owner Invariant for Workspace

Every workspace must always have exactly one `ACTIVE` member with `role = OWNER`. Owner removal without transfer is rejected.

| Criterion | Pass | Fail |
|-----------|------|------|
| Workspace has ≥ 1 active OWNER | Invariant satisfied | `CONFLICT_WORKSPACE_NO_OWNER` |
| Owner attempts to leave without transfer | — | `CONFLICT_WORKSPACE_NO_OWNER` |
| Ownership transfer is atomic | Single transaction | Transient state with no owner |
| Resulting active member count ≤ `max_members` | Within limit | `CONFLICT_WORKSPACE_FULL` |

---

### BR-WC-08 — Stop-Before-Start Deployment Constraint

Until a Redis-based (or equivalent) coordination POC passes, the ECS service must run with exactly one active task at any time. Zero-downtime rolling deployments are not permitted until the coordination gate is passed.

| Criterion | Pass | Fail |
|-----------|------|------|
| ECS service `desiredCount = 1` and `minimumHealthyPercent = 0` (stop-before-start) | One active task | Two tasks simultaneously active (split-brain) |
| New deployment terminates old task before starting new | Sequential | Overlap period with diverged in-memory state |
| `minimumHealthyPercent > 0` set without coordination POC approval | — | Architecture violation |

This is a deployment contract, not an application logic rule. It is documented here because application correctness depends on it.

---

### BR-WC-09 — Presence is Ephemeral

Presence state is not persisted to PostgreSQL and is not replicated across tasks. When a socket disconnects, its presence entry is removed. Stale presence (no heartbeat > 30 s) is pruned by a local timer.

| Criterion | Pass | Fail |
|-----------|------|------|
| Presence removed on socket `disconnect` event | Removed | Ghost presence retained |
| Stale presence (no heartbeat > 30 s) pruned | Cleaned up | Memory leak / incorrect presence |
| Presence survives process restart | — | Not applicable; presence is ephemeral by design |

---

### BR-WC-10 — Chat Message Idempotency

Chat message submission is idempotent via `client_message_id`. A second submission with the same `client_message_id` returns the existing message without creating a duplicate.

| Criterion | Pass | Fail |
|-----------|------|------|
| `client_message_id` is unique per submission | New row created | Duplicate (unique constraint violation) |
| Duplicate `client_message_id` submitted | Existing message returned (no-op) | Error returned for a valid idempotent retry |
| `content` length ≤ 2000 chars | Valid | `VALIDATION_BODY_INVALID` |

---

### BR-WC-11 — No U2 Module Import

U3 (`workspace-collaboration`) must not have a compile-time import of any U2 application module. The D2 composition root injects all dependencies. This is enforced by a static import boundary check in CI.

| Criterion | Pass | Fail |
|-----------|------|------|
| No `import` from `@platform/identity`, `@platform/career-*`, `@platform/community`, etc. | Clean | Architecture violation |
| All U2-provided functionality consumed through injected ports | Ports used | Direct module import |

---

### BR-WC-12 — Document Access Restricted to Workspace Members

A document may only be loaded or updated by a user who is an active member of the workspace that owns the document.

| Criterion | Pass | Fail |
|-----------|------|------|
| `workspace_documents.workspace_id` membership check passes | Access granted | `ACCESS_RESOURCE_FORBIDDEN` |
| Document in a different workspace requested via valid workspace session | — | `ACCESS_RESOURCE_FORBIDDEN` |
| Deleted document (`status = DELETED`) requested | — | `VALIDATION_NOT_FOUND` |

## Review

Verdict: READY (gate: false — per-unit iteration)
