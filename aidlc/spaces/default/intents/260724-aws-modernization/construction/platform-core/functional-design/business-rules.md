# Business Rules — platform-core

## Upstream Coverage

- Consumes: `inception/units-generation/unit-of-work.md` §UoW-03
- Consumes: `inception/application-design/components.md` §U2, §8 security
- Consumes: `inception/application-design/component-methods.md` §4.1 IdentityService, §4.2 Community, ContentCatalog
- Consumes: `inception/requirements-analysis/requirements.md` §FR-IAM, §FR-COM, §FR-DAT, §NFR-SEC
- Consumes: `construction/platform-core/functional-design/domain-entities.md`

## Business Rules

### BR-PC-01 — JWT Verification is the Only Identity Trust Boundary

No request may create a `Principal` from a transport header value (e.g. `X-User-Id`, `X-Forwarded-User`). The only valid `Principal` construction path is through `D2BootstrapJwtVerifier.verify`, which validates the Cognito JWT's issuer, audience, expiry, token-use, signature, and subject claims.

| Criterion | Pass | Fail |
|-----------|------|------|
| `Authorization: Bearer <token>` header is present and parses as a JWT | Token present | `AUTH_TOKEN_MISSING` |
| JWT issuer matches configured Cognito user pool URL | Match | `AUTH_TOKEN_INVALID` |
| JWT audience contains configured client ID | Present | `AUTH_TOKEN_INVALID` |
| JWT `exp` claim is in the future | Not expired | `AUTH_TOKEN_EXPIRED` |
| JWT `token_use` is `access` or `id` | Allowed value | `AUTH_TOKEN_INVALID` |
| JWT signature verifies against cached JWKS | Valid | `AUTH_TOKEN_INVALID` |
| `X-User-Id` or similar header is present but no JWT | — | `AUTH_TOKEN_MISSING` (header ignored) |

---

### BR-PC-02 — External Identity Mapping (First Login Upsert)

On every authenticated request, `IdentityService.mapExternalIdentity` performs an upsert of `users` by `cognito_sub`. If the row does not exist, it is created. If it exists, `last_login_at` is updated. The mapping `cognito_sub → internal user.id` is stable and never changes.

| Criterion | Pass | Fail |
|-----------|------|------|
| `cognito_sub` is present in verified JWT | Present | `AUTH_TOKEN_INVALID` |
| Upsert produces exactly one `users` row per `cognito_sub` | One row | Database constraint violation (should not occur; surfaced as `INTERNAL_UNEXPECTED`) |
| `users.cognito_sub` is never changed after row creation | Immutable | Implementation error |
| `users.email` is updated if Cognito claims a new email | Updated | Data inconsistency |

---

### BR-PC-03 — Resource Authorization Scope

`IdentityService.authorizeOwnedResource` evaluates ownership of U2-owned resources only. It does not consult workspace membership (owned by U3) or any cross-service data.

| Criterion | Pass | Fail |
|-----------|------|------|
| Requesting principal's `subject` matches resource `owner_id` | Owner match → `GRANTED` | `ACCESS_RESOURCE_FORBIDDEN` |
| Requesting principal has `role: ADMIN` (operator) | Admin role → `GRANTED` | `ACCESS_RESOURCE_FORBIDDEN` |
| Resource type is a U2-owned resource type | Valid resource type | `VALIDATION_BODY_INVALID` |
| Workspace membership check is attempted via this method | — | Architecture violation (must not happen) |

---

### BR-PC-04 — User Status Enforcement

Requests from `SUSPENDED` or `DELETED` users are rejected after identity mapping. The JWT may still be cryptographically valid; status is checked against the `users` table after mapping.

| Criterion | Pass | Fail |
|-----------|------|------|
| `users.status = ACTIVE` | Allow request | `ACCESS_RESOURCE_FORBIDDEN` (status: SUSPENDED/DELETED) |
| `users.status = SUSPENDED` | — | `ACCESS_RESOURCE_FORBIDDEN` |
| `users.status = DELETED` | — | `ACCESS_RESOURCE_FORBIDDEN` |

---

### BR-PC-05 — Profile 1:1 Invariant

Each user has at most one `user_profiles` row. Upsert operations use `ON CONFLICT (user_id) DO UPDATE`. A user without a profile row is valid (profile created lazily).

| Criterion | Pass | Fail |
|-----------|------|------|
| `COUNT(user_profiles WHERE user_id = ?) = 0 OR 1` | Valid | Database constraint violation |
| Second `create` call for same user | Idempotent upsert (no error) | Duplicate row (should not occur) |
| `career_years` is a non-negative integer when provided | Valid | `VALIDATION_BODY_INVALID` |
| `skills` array has ≤ 50 entries, each ≤ 64 chars | Valid | `VALIDATION_BODY_INVALID` |
| `social_links` has ≤ 20 entries | Valid | `VALIDATION_BODY_INVALID` |

---

### BR-PC-06 — Community Post Lifecycle

Community posts follow a defined state machine. State transitions are enforced by the application layer; the database stores the current state only.

| Transition | Allowed Actors | Pass Condition | Fail |
|------------|---------------|----------------|------|
| `DRAFT → PUBLISHED` | Author | Content non-empty | `VALIDATION_BODY_INVALID` |
| `PUBLISHED → HIDDEN` | Author, Operator | — | `ACCESS_RESOURCE_FORBIDDEN` |
| `HIDDEN → PUBLISHED` | Author, Operator | — | `ACCESS_RESOURCE_FORBIDDEN` |
| `PUBLISHED → DELETED` | Author, Operator | — | — |
| `HIDDEN → DELETED` | Author, Operator | — | — |
| `DELETED → *` | None | — | `CONFLICT_STATE_TRANSITION` |

Additional post validation:
| Criterion | Pass | Fail |
|-----------|------|------|
| `content` length ≤ 5000 chars | Valid | `VALIDATION_BODY_INVALID` |
| `content_type = LINK` has valid HTTPS `link_url` | Valid | `VALIDATION_BODY_INVALID` |
| `tags` array has ≤ 10 entries | Valid | `VALIDATION_BODY_INVALID` |

---

### BR-PC-07 — Community Like Idempotency

Liking a post is idempotent. A second like from the same user on the same post is a no-op, not an error. The `like_count` counter is not double-incremented.

| Criterion | Pass | Fail |
|-----------|------|------|
| Like from user who has not liked post | Row inserted; counter incremented | — |
| Like from user who has already liked post | No-op; counter unchanged | `CONFLICT_*` would be incorrect here — must be no-op |
| Unlike when no like exists | No-op (idempotent) | — |
| Unlike removes row and decrements counter atomically | Counter consistent | Counter inconsistency |

---

### BR-PC-08 — Comment Nesting Limit

Comments support at most one level of nesting. A reply to a reply is rejected.

| Criterion | Pass | Fail |
|-----------|------|------|
| `parent_comment_id` refers to a comment with `parent_comment_id = null` | Valid (top-level parent) | `VALIDATION_BODY_INVALID` ("max one nesting level") |
| `parent_comment_id` refers to a comment that is a reply | — | `VALIDATION_BODY_INVALID` |
| `parent_comment_id` refers to a comment on a different post | — | `VALIDATION_BODY_INVALID` |
| Comment `content` ≤ 1000 chars | Valid | `VALIDATION_BODY_INVALID` |

---

### BR-PC-09 — Squad Owner Invariant

Every squad must have exactly one member with `role = OWNER` at all times. Ownership transfer is allowed but the old owner must be demoted and the new owner promoted in the same transaction.

| Criterion | Pass | Fail |
|-----------|------|------|
| `COUNT(squad_memberships WHERE squad_id = ? AND role = OWNER AND status = ACTIVE) = 1` | Invariant satisfied | `INTERNAL_UNEXPECTED` (database bug) |
| Owner attempts to leave without transferring ownership | — | `CONFLICT_SQUAD_NO_OWNER` |
| Ownership transfer demotes old owner atomically | Atomic transaction | Orphaned squad |
| `squad_memberships.status = ACTIVE` count ≤ `squads.max_members` | Within limit | `CONFLICT_SQUAD_FULL` |

---

### BR-PC-10 — Notification Read State

Marking a notification as read is idempotent. `read_at` is set once and never changed. Expired notifications are excluded from unread counts.

| Criterion | Pass | Fail |
|-----------|------|------|
| `mark_read` on already-read notification | No-op | — |
| `read_at` is set in same transaction as `read = true` | Consistent | `read_at` null when `read = true` |
| Notification past `expires_at` excluded from `unread_count` | Correct count | Stale count |
| Notification `body` contains no PII beyond user-provided data | Clean | Privacy violation |
| Notification `body` contains no stack traces or token values | Clean | Security violation |

---

### BR-PC-11 — Content Catalog Read-Only Access

`platform-core` is a read-only consumer of `content_items`. No INSERT, UPDATE, or DELETE may originate from platform-core on this table.

| Criterion | Pass | Fail |
|-----------|------|------|
| `ContentCatalogApplication` uses only `SELECT` on `content_items` | Read-only | Architecture violation |
| D5 `crawler-task` is the sole writer of `content_items` | Single writer | Architecture violation |
| Content query results are paginated (max 50 items per page) | Paginated | Unbounded query risk |

---

### BR-PC-12 — Module Boundary: No Cross-Module Direct Table Access

Each NestJS module in `platform-core` may only access its own repositories. Inter-module calls must go through application service interfaces. No module may issue raw SQL against another module's tables.

| Criterion | Pass | Fail |
|-----------|------|------|
| `CommunityModule` accesses only `community_*` tables | Correct | Architecture violation |
| `SquadModule` accesses only `squad_*` tables | Correct | Architecture violation |
| `NotificationModule` accesses only `notifications` table | Correct | Architecture violation |
| Cross-module call uses an injected application service port | Port used | Direct repository injection across modules |

---

### BR-PC-13 — Health Check Coverage

The NestJS application exposes `/health` and `/health/ready` endpoints that check all critical dependencies. A failing dependency must be reflected in the health status.

| Criterion | Pass | Fail |
|-----------|------|------|
| PostgreSQL connection pool responds within 500 ms | Healthy | Unhealthy |
| Cognito JWKS endpoint was last refreshed within TTL | Fresh | Degraded (JWT verification may fail) |
| SQS queue connectivity (for outbox relay) | Reachable | Unhealthy |
| Endpoint returns HTTP 200 when healthy | 200 | — |
| Endpoint returns HTTP 503 when any critical dependency fails | 503 | — |

---

### BR-PC-14 — Input Validation at Every HTTP Boundary

All incoming HTTP request bodies and query parameters are validated against their NestJS DTO schema before reaching any service layer. Invalid inputs are rejected with `VALIDATION_BODY_INVALID` without touching any database.

| Criterion | Pass | Fail |
|-----------|------|------|
| DTO validation passes | Request proceeds | `VALIDATION_BODY_INVALID` (HTTP 422) |
| Unknown fields in request body | Stripped by whitelist (not rejected) | Pass-through of arbitrary fields |
| SQL injection attempt in string field | Sanitised by parameterised query | Injection executed |
| Correlation ID header missing | Generated by framework | Request rejected (should be optional) |

## Review

Verdict: READY (gate: false — per-unit iteration)
