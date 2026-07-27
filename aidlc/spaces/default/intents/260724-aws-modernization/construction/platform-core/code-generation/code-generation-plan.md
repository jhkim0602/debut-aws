# Code Generation Plan — platform-core

## Upstream Coverage

- Consumes: `construction/platform-core/functional-design/domain-entities.md`
- Consumes: `construction/platform-core/functional-design/business-logic-model.md`
- Consumes: `construction/platform-core/functional-design/business-rules.md`
- Consumes: `construction/platform-core/nfr-design/security-design.md`
- Consumes: `construction/platform-core/nfr-design/logical-components.md`
- Consumes: `construction/platform-core/nfr-design/performance-design.md`
- Consumes: `construction/platform-core/nfr-design/reliability-design.md`
- Consumes: `construction/platform-core/nfr-requirements/tech-stack-decisions.md`
- Consumes: `inception/units-generation/unit-of-work.md` section UoW-03

## Target

- Package: `/Users/junghwan/Desktop/aws-debut/packages/platform-api`
- Test runner: Jest (existing in package.json)
- Existing tests: 3 spec files (identity.service.spec, profile.service.spec, health.controller.spec) + 1 e2e
- Gap: Comprehensive unit + integration coverage needed (target 80% line per module)

---

## Gap Analysis Summary

| Area | Current State | Target State | Gap |
|------|--------------|--------------|-----|
| Principal interface | Flat {sub, email, cognitoUsername} | Full {subject, issuer, audience, scopes, roles, authenticatedAt} | Rewrite |
| AuthGuard | Thin PassportGuard wrapper | Full pipeline: JWKS cache, identity mapping, status check | Major rewrite |
| JWKS cache | Delegated entirely to `jwks-rsa` library | Custom JwksCacheService with TTL/grace/single-flight/circuit-breaker | New component |
| Identity mapping | select+insert (no upsert, no status) | Upsert ON CONFLICT, status gate, last_login_at, email sync | Rewrite |
| Profile DTO | 3 optional fields (displayName, bio, avatarUrl) | Full: bio, headline, location, career_years, skills[], social_links{}, preferred_roles[], open_to_opportunities, visibility | Rewrite |
| Profile service | No optimistic locking, no JSONB validation | Version-based CAS, array/object bounds validation | Enhance |
| Community module | Legacy schema (communities, communityPosts, communityComments) | New schema (community_posts, community_post_comments, community_post_likes) with lifecycle state machine | Rewrite |
| Squad module | Does not exist | Full lifecycle, membership, invitation, ownership transfer | New |
| Notification module | Basic CRUD with flat schema | Category, resource_ref, priority, expiry, batch mark-read, ownership-scoped | Rewrite |
| Content catalog | Uses old schema (contentSources, contentItems, contentTags) | Read-only from new content_items table, paginated max 50 | Rewrite |
| Health check | DB only | DB + JWKS cache + SQS | Enhance |
| Error handling | NestJS defaults (raw HttpException) | AppError codes + HttpErrorEnvelope + HttpExceptionFilter | New |
| Correlation ID | None | AsyncLocalStorage middleware | New |
| Security headers | None | Helmet with strict CSP, HSTS, X-Frame-Options | New |
| CORS | Open (app.enableCors()) | Explicit allowlist from config | Fix |
| Rate limiting | None | Redis-backed sliding window (RateLimitGuard) | New (deferred — Redis dependency) |
| Redis/Cache module | None | ioredis client, identity cache, rate limit counters | New (deferred — infrastructure not in this Bolt) |
| Outbox module | None | Transactional outbox + SQS relay | New (deferred — SQS dependency) |
| Telemetry module | Raw tracing.ts | Proper NestJS module with OTel SDK, metrics, custom spans | Enhance |
| Audit service | None | Structured logging for auth/authz/mutation events | New |
| Request size limit | None | express.json limit 1mb | Fix |

---

## Scope Decision

This plan addresses the **core application logic** that can be implemented and tested without external AWS infrastructure (Redis, SQS). Infrastructure-dependent modules (CacheModule, OutboxModule, SQS relay) are deferred to the `delivery-platform` unit or a subsequent Bolt where infrastructure is provisioned. Rate limiting and Redis-backed identity cache are stubbed with interfaces but not wired to real Redis.

---

## Implementation Steps

### Phase 1: Shared Infrastructure Foundation

- [x] **Step 1.1** — Create `src/common/errors/app-error.ts`: Define `AppError` class with error codes enum (AUTH_TOKEN_MISSING, AUTH_TOKEN_INVALID, AUTH_TOKEN_EXPIRED, ACCESS_RESOURCE_FORBIDDEN, VALIDATION_BODY_INVALID, VALIDATION_NOT_FOUND, CONFLICT_VERSION_MISMATCH, CONFLICT_STATE_TRANSITION, CONFLICT_SQUAD_NO_OWNER, CONFLICT_SQUAD_FULL, INTERNAL_UNEXPECTED) and `Result<T, E>` type.
  - Traces to: BR-PC-01 through BR-PC-14 (all error codes)

- [x] **Step 1.2** — Create `src/common/errors/http-exception.filter.ts`: Global exception filter that maps `AppError` to `HttpErrorEnvelope` ({error, code, correlationId, timestamp}) with correct HTTP status codes (401, 403, 404, 409, 422, 500).
  - Traces to: business-logic-model.md section 2 (request pipeline)

- [x] **Step 1.3** — Create `src/common/correlation/correlation.middleware.ts`: Middleware that reads `X-Correlation-Id` header or generates UUID; stores in `AsyncLocalStorage`; exposes via `getCorrelationId()` utility.
  - Traces to: logical-components.md C4 CorrelationMiddleware

- [x] **Step 1.4** — Create `src/common/audit/audit.service.ts`: Injectable service for structured audit event logging. Writes JSON to stdout with fields: timestamp, level, category, correlationId, userId, action, resourceType, resourceId, decision, reason, durationMs, service, version.
  - Traces to: security-design.md section 7

- [x] **Step 1.5** — Update `src/main.ts`: Add helmet middleware, restrict CORS to config-driven origins, set `express.json({ limit: '1mb' })`, change `forbidNonWhitelisted` to `false`, register global `HttpExceptionFilter`, register `CorrelationMiddleware`.
  - Traces to: security-design.md section 5, section 9; nfr-design section 4.3

- [x] **Step 1.6** — Add `helmet` and `ioredis` to `package.json` dependencies. Add `@faker-js/faker` and `nock` to devDependencies.
  - Traces to: tech-stack-decisions.md section 2.6, section 5.3

### Phase 2: Authentication Rewrite

- [x] **Step 2.1** — Rewrite `src/auth/jwt.strategy.ts`: Replace `Principal` interface with full specification: `{subject, issuer, audience: string[], scopes: string[], roles: string[], authenticatedAt: string}`. Map `cognito:groups` to application roles (admin->ADMIN, operator->OPERATOR, default->USER). Extract from JWT claims properly.
  - Traces to: domain-entities.md section 2.1 Principal value object; BR-PC-01

- [x] **Step 2.2** — Create `src/auth/jwks-cache.service.ts`: In-memory JWKS cache with TTL (3600s), grace period (600s), single-flight refresh via promise coalescing, max 10 keys, KID regex validation. Inject ConfigService for Cognito region/pool.
  - Traces to: domain-entities.md JWKS Cache Specification; security-design.md section 1.2

- [x] **Step 2.3** — Rewrite `src/auth/auth.guard.ts`: Replace thin PassportGuard with a full `CanActivate` guard that: extracts Bearer token, verifies via JwksCacheService, maps identity via IdentityService, checks user status (ACTIVE/SUSPENDED/DELETED), attaches RequestContext with Principal + correlationId. Handle missing token (AUTH_TOKEN_MISSING), invalid/expired (AUTH_TOKEN_INVALID/EXPIRED).
  - Traces to: business-logic-model.md section 2; security-design.md section 1.1

- [x] **Step 2.4** — Create `src/auth/role.guard.ts`: Decorator-driven guard that checks `principal.roles` against required roles. Deny-by-default for routes without `@Public()` decorator.
  - Traces to: security-design.md section 2.1 Layer 2

- [x] **Step 2.5** — Create `src/auth/public.decorator.ts`: Metadata decorator to mark endpoints as public (bypass AuthGuard).
  - Traces to: security-design.md section 2.1

- [x] **Step 2.6** — Create `src/auth/request-context.ts`: Interface for `RequestContext` containing Principal, correlationId, UserIdentity. Create `@Ctx()` parameter decorator to extract from request.
  - Traces to: business-logic-model.md section 2

- [x] **Step 2.7** — Update `src/auth/auth.module.ts`: Register JwksCacheService, updated AuthGuard, RoleGuard. Export necessary providers.
  - Traces to: logical-components.md C1 AuthModule

### Phase 3: Identity Module Rewrite

- [x] **Step 3.1** — Rewrite `src/identity/identity.service.ts`: Implement `mapExternalIdentity` using PostgreSQL `INSERT ... ON CONFLICT (cognito_sub) DO UPDATE SET email, email_verified, last_login_at, display_name`. Check user status after mapping (SUSPENDED/DELETED -> ACCESS_RESOURCE_FORBIDDEN). Implement `authorizeOwnedResource` for U2-owned resources.
  - Traces to: business-logic-model.md section 3.3, 3.4; BR-PC-02, BR-PC-03, BR-PC-04

- [x] **Step 3.2** — Create `src/identity/identity.repository.ts`: Drizzle-based repository with `upsertByCognitoSub`, `findById`, `findBySub`, `updateStatus` methods. Use parameterized queries for all operations.
  - Traces to: domain-entities.md section 2.2 users table

- [x] **Step 3.3** — Update `src/identity/identity.controller.ts`: Return structured response from `getMe` endpoint. Add status check validation.
  - Traces to: BR-PC-04

- [x] **Step 3.4** — Update `src/identity/identity.module.ts`: Register repository, export IdentityService for AuthGuard consumption.
  - Traces to: logical-components.md C5 IdentityModule

### Phase 4: Career Profile Module Rewrite

- [x] **Step 4.1** — Rewrite `src/profile/update-profile.dto.ts`: Full DTO with all fields from domain-entities.md section 2.3: bio (max 2000), headline (max 160), location (max 200), career_years (0-80 integer), skills (array max 50, each max 64 chars), social_links (object max 20 entries, values max 2048 URL), preferred_roles (array max 10, each max 100), open_to_opportunities (boolean), visibility (PUBLIC/CONNECTIONS/PRIVATE). Use class-validator decorators.
  - Traces to: domain-entities.md section 2.3 JSONB contracts; BR-PC-05

- [x] **Step 4.2** — Create `src/profile/profile.repository.ts`: Drizzle repository with `findByUserId`, `upsertByUserId` (ON CONFLICT user_id DO UPDATE), `getByUserIdWithVersion` for optimistic locking.
  - Traces to: domain-entities.md section 2.3; BR-PC-05

- [x] **Step 4.3** — Rewrite `src/profile/profile.service.ts`: Implement `getOrCreateProfile` (lazy creation with defaults per business-logic-model.md section 4.1) and `updateProfile` (JSONB bounds validation, optimistic locking via version CAS). Return `Result<ProfileView, AppError>`.
  - Traces to: business-logic-model.md section 4.1, 4.2; BR-PC-05

- [x] **Step 4.4** — Update `src/profile/profile.controller.ts`: Use `@Ctx()` decorator, return structured responses, apply AuthGuard.
  - Traces to: logical-components.md C6 CareerProfileModule

- [x] **Step 4.5** — Update `src/profile/profile.module.ts`: Register ProfileRepository.
  - Traces to: logical-components.md C6

### Phase 5: Community Module Rewrite

- [x] **Step 5.1** — Create `src/community/dto/create-post.dto.ts`: content (1-5000 chars), contentType (TEXT/LINK/IMAGE/CODE), linkUrl (optional, valid HTTPS when contentType=LINK), imageKey (optional), tags (max 10, each 1-50 chars lowercase), title (optional max 200).
  - Traces to: domain-entities.md section 3.1; BR-PC-06

- [x] **Step 5.2** — Create `src/community/dto/add-comment.dto.ts`: postId (UUID), content (1-1000 chars), parentCommentId (optional UUID).
  - Traces to: domain-entities.md section 3.2; BR-PC-08

- [x] **Step 5.3** — Create `src/community/repositories/post.repository.ts`: Drizzle repository for `community_posts` table. Methods: create, findById, listFeed (paginated, PUBLISHED only, pinned-first), listByAuthor, updateStatus, softDelete.
  - Traces to: domain-entities.md section 3.1

- [x] **Step 5.4** — Create `src/community/repositories/comment.repository.ts`: Drizzle repository for `community_post_comments` table. Methods: create, findById, listByPost (paginated), softDelete.
  - Traces to: domain-entities.md section 3.2

- [x] **Step 5.5** — Create `src/community/repositories/like.repository.ts`: Drizzle repository for `community_post_likes` table. Methods: insertIdempotent (ON CONFLICT DO NOTHING), remove, hasUserLiked, countForPost.
  - Traces to: domain-entities.md section 3.3

- [x] **Step 5.6** — Create `src/community/post.service.ts`: Implement createPost, getPost, listFeed (paginated max 50), updatePost, deletePost (soft-delete with state machine: DRAFT->PUBLISHED->HIDDEN->DELETED transitions per BR-PC-06). Owner + Operator authorization checks.
  - Traces to: business-logic-model.md section 5.1; BR-PC-06

- [x] **Step 5.7** — Create `src/community/like.service.ts`: Implement likePost (idempotent via ON CONFLICT DO NOTHING + conditional counter increment in transaction) and unlikePost (delete + conditional counter decrement in transaction).
  - Traces to: business-logic-model.md section 5.2; BR-PC-07

- [x] **Step 5.8** — Create `src/community/comment.service.ts`: Implement addComment with nesting validation (parent_comment_id must reference a top-level comment on the same post; reject reply-to-reply), comment count increment in transaction.
  - Traces to: business-logic-model.md section 5.3; BR-PC-08

- [x] **Step 5.9** — Rewrite `src/community/community.controller.ts`: REST endpoints for posts CRUD, likes toggle, comments. Apply AuthGuard. Pagination via query params (limit max 50, offset).
  - Traces to: logical-components.md C7 CommunityModule

- [x] **Step 5.10** — Rewrite `src/community/community.module.ts`: Register all repositories and services. Remove old community service.
  - Traces to: logical-components.md C7

### Phase 6: Squad Module (New)

- [x] **Step 6.1** — Create `src/squad/dto/create-squad.dto.ts`: name (1-100 chars), description (optional max 2000), maxMembers (2-20, default 7), invitePolicy (OPEN/APPROVAL/CLOSED), tags (max 5, each 1-50 chars).
  - Traces to: domain-entities.md section 4.1

- [x] **Step 6.2** — Create `src/squad/dto/invite-member.dto.ts`: userId (UUID), inviteMessage (optional max 500).
  - Traces to: domain-entities.md section 4.2

- [x] **Step 6.3** — Create `src/squad/squad.repository.ts`: Drizzle repository for `squads` table. Methods: create, findById, listActive (paginated), listByOwner, updateStatus.
  - Traces to: domain-entities.md section 4.1

- [x] **Step 6.4** — Create `src/squad/membership.repository.ts`: Drizzle repository for `squad_memberships` table. Methods: create, findBySquadAndUser, listActiveBySquad, listByUser, updateRole, updateStatus, countActiveMembers.
  - Traces to: domain-entities.md section 4.2

- [x] **Step 6.5** — Create `src/squad/squad.service.ts`: Implement createSquad (create squad + OWNER membership in transaction), archiveSquad, disbandSquad, listSquads (paginated).
  - Traces to: business-logic-model.md section 6.1; BR-PC-09

- [x] **Step 6.6** — Create `src/squad/membership.service.ts`: Implement inviteMember, acceptInvite, declineInvite, leaveSquad (block if OWNER without transfer), removeMember, transferOwnership (atomic role swap in transaction per BR-PC-09). Enforce max_members constraint.
  - Traces to: business-logic-model.md section 6.2; BR-PC-09

- [x] **Step 6.7** — Create `src/squad/squad.controller.ts`: REST endpoints for squad CRUD, membership management, invitation flow. Apply AuthGuard.
  - Traces to: logical-components.md C8 SquadModule

- [x] **Step 6.8** — Create `src/squad/squad.module.ts`: Register repositories, services, controller.
  - Traces to: logical-components.md C8

### Phase 7: Notification Module Rewrite

- [x] **Step 7.1** — Create `src/notification/dto/list-notifications.dto.ts`: Query DTO with category filter (CAREER/COMMUNITY/SQUAD/AI_JOB/SYSTEM), isRead filter, limit (max 50, default 20), offset.
  - Traces to: domain-entities.md section 5.1

- [x] **Step 7.2** — Create `src/notification/dto/mark-read.dto.ts`: notificationIds (UUID array, max 100).
  - Traces to: BR-PC-10

- [x] **Step 7.3** — Create `src/notification/notification.repository.ts`: Drizzle repository for `notifications` table. Methods: create, listForRecipient (paginated, filter by category/read status, exclude expired), markReadBatch (ownership-scoped), getUnreadCount (exclude expired).
  - Traces to: domain-entities.md section 5.1

- [x] **Step 7.4** — Rewrite `src/notification/notification.service.ts`: Implement createNotification (internal, fire-and-forget with error logging per business-logic-model.md section 7.1), listNotifications (ownership-scoped, paginated), markRead (idempotent batch per BR-PC-10), getUnreadCount.
  - Traces to: business-logic-model.md section 7.1, 7.2; BR-PC-10

- [x] **Step 7.5** — Rewrite `src/notification/notification.controller.ts`: Endpoints for list (GET), mark-read (PATCH), unread count (GET). All ownership-scoped via AuthGuard + principal.subject filter.
  - Traces to: logical-components.md C9 NotificationModule

- [x] **Step 7.6** — Update `src/notification/notification.module.ts`: Register new repository.
  - Traces to: logical-components.md C9

### Phase 8: Content Catalog Module Rewrite

- [x] **Step 8.1** — Create `src/content-catalog/dto/list-content.dto.ts`: Query DTO with contentTypeTag (JOB_POSTING/BLOG_POST/EVENT/NEWS/TUTORIAL/UNKNOWN), language (ISO 639-1), publishedAfter (ISO date), limit (max 50, default 20), offset.
  - Traces to: domain-entities.md section 6.1; BR-PC-11

- [x] **Step 8.2** — Create `src/content-catalog/content.repository.ts`: Drizzle repository with SELECT-ONLY access to `content_items` table. Methods: list (paginated, filtered by type/language/enrichment status), findById, count. NO insert/update/delete methods.
  - Traces to: domain-entities.md section 6.1; BR-PC-11

- [x] **Step 8.3** — Rewrite `src/content-catalog/content-catalog.service.ts`: Implement listContent with pagination (max 50 enforced), filter by contentTypeTag/language/publishedAfter. Return structured ContentPage response.
  - Traces to: business-logic-model.md section 8; BR-PC-11

- [x] **Step 8.4** — Rewrite `src/content-catalog/content-catalog.controller.ts`: Single GET endpoint with query params. Apply AuthGuard.
  - Traces to: logical-components.md C10

- [x] **Step 8.5** — Update `src/content-catalog/content-catalog.module.ts`: Register new repository.
  - Traces to: logical-components.md C10

### Phase 9: Health Module Enhancement

- [x] **Step 9.1** — Rewrite `src/health/health.controller.ts`: Add `/health` (readiness: DB + SQS), `/health/live` (liveness: always 200 if process running). DB check with 500ms timeout. Return 200 for healthy, 503 for unhealthy.
  - Traces to: business-logic-model.md section 9; BR-PC-13

- [x] **Step 9.2** — Update `src/health/health.module.ts`: Declare health indicators.
  - Traces to: logical-components.md C3

### Phase 10: App Module Integration

- [x] **Step 10.1** — Update `src/app.module.ts`: Add SquadModule to imports. Remove legacy modules that are out of scope for this unit (WorkspaceModule belongs to U3, ResumeModule/CoverLetterModule/PortfolioModule/JobApplicationModule/InterviewModule/AiJobModule belong to other units). Keep only: AuthModule, IdentityModule, ProfileModule (renamed CareerProfileModule), CommunityModule, SquadModule, NotificationModule, ContentCatalogModule, HealthModule.
  - Traces to: business-logic-model.md section 1 Module Architecture

- [x] **Step 10.2** — Update `src/common/drizzle.provider.ts`: Add pool configuration (min 5, max 20, idle timeout 30s, statement timeout 5000ms) per tech-stack-decisions.md section 3.1.
  - Traces to: tech-stack-decisions.md section 3.1; logical-components.md C11

---

## Test Steps

### Unit Tests (per-module, 10-15 tests each)

- [x] **Test 1** — `src/common/errors/http-exception.filter.spec.ts`
  - Verify AppError -> HttpErrorEnvelope mapping for all error codes
  - Verify correct HTTP status codes (401, 403, 404, 409, 422, 500)
  - Verify correlationId inclusion in response
  - Verify sensitive data not leaked in error responses
  - (4 tests)

- [x] **Test 2** — `src/common/correlation/correlation.middleware.spec.ts`
  - Verify reads existing X-Correlation-Id header
  - Verify generates UUID when header absent
  - Verify stores in AsyncLocalStorage and is retrievable
  - (3 tests)

- [x] **Test 3** — `src/common/audit/audit.service.spec.ts`
  - Verify structured JSON output format
  - Verify correlationId inclusion
  - Verify sensitive fields not logged
  - (3 tests)

- [x] **Test 4** — `src/auth/jwks-cache.service.spec.ts`
  - Verify cache hit returns key without fetch
  - Verify cache miss triggers JWKS fetch
  - Verify stale cache served during grace period
  - Verify single-flight coalesces concurrent requests
  - Verify max 10 keys limit enforced
  - Verify KID regex validation
  - Verify expired cache triggers refresh
  - Verify fetch failure returns stale within grace
  - Verify fetch failure after grace returns null
  - (9 tests)

- [x] **Test 5** — `src/auth/auth.guard.spec.ts`
  - Verify missing Authorization header returns AUTH_TOKEN_MISSING
  - Verify invalid JWT signature returns AUTH_TOKEN_INVALID
  - Verify expired JWT returns AUTH_TOKEN_EXPIRED
  - Verify wrong issuer returns AUTH_TOKEN_INVALID
  - Verify wrong audience returns AUTH_TOKEN_INVALID
  - Verify valid token resolves Principal with correct fields
  - Verify roles mapped from cognito:groups
  - Verify SUSPENDED user returns ACCESS_RESOURCE_FORBIDDEN
  - Verify DELETED user returns ACCESS_RESOURCE_FORBIDDEN
  - Verify ACTIVE user passes through
  - Verify RequestContext attached to request
  - (11 tests)

- [x] **Test 6** — `src/auth/role.guard.spec.ts`
  - Verify ADMIN role passes role check
  - Verify USER without required role is rejected
  - Verify multiple roles requirement (any match)
  - Verify @Public() bypasses all auth
  - (4 tests)

- [x] **Test 7** — `src/identity/identity.service.spec.ts` (rewrite existing)
  - Verify mapExternalIdentity creates new user on first login
  - Verify mapExternalIdentity returns existing user on subsequent login
  - Verify email updated on identity mapping
  - Verify last_login_at updated on mapping
  - Verify SUSPENDED user returns ACCESS_RESOURCE_FORBIDDEN
  - Verify DELETED user returns ACCESS_RESOURCE_FORBIDDEN
  - Verify authorizeOwnedResource grants access to owner
  - Verify authorizeOwnedResource grants access to ADMIN
  - Verify authorizeOwnedResource denies non-owner
  - Verify authorizeOwnedResource returns NOT_FOUND for missing resource
  - Verify cognito_sub immutability (never in UPDATE)
  - (11 tests)

- [x] **Test 8** — `src/profile/profile.service.spec.ts` (rewrite existing)
  - Verify getOrCreateProfile returns existing profile
  - Verify getOrCreateProfile creates with defaults when none exists
  - Verify updateProfile with valid skills array
  - Verify updateProfile rejects skills > 50 items
  - Verify updateProfile rejects individual skill > 64 chars
  - Verify updateProfile rejects social_links > 20 entries
  - Verify updateProfile with valid career_years (0-80)
  - Verify updateProfile rejects career_years > 80
  - Verify updateProfile rejects career_years < 0
  - Verify optimistic locking conflict (version mismatch)
  - Verify visibility enum validation (PUBLIC/CONNECTIONS/PRIVATE)
  - Verify upsert creates profile if not exists
  - (12 tests)

- [x] **Test 9** — `src/community/post.service.spec.ts`
  - Verify createPost with valid TEXT content
  - Verify createPost with LINK contentType requires valid linkUrl
  - Verify createPost rejects content > 5000 chars
  - Verify createPost rejects tags > 10 items
  - Verify listFeed returns only PUBLISHED posts
  - Verify listFeed pagination (limit max 50)
  - Verify listFeed pinned-first ordering
  - Verify deletePost transitions PUBLISHED->DELETED
  - Verify deletePost from DELETED state rejected (terminal)
  - Verify HIDDEN->PUBLISHED restore transition
  - Verify only author or operator can hide post
  - Verify non-owner cannot delete post
  - (12 tests)

- [x] **Test 10** — `src/community/like.service.spec.ts`
  - Verify likePost inserts row and increments counter
  - Verify likePost is idempotent (second like is no-op)
  - Verify unlikePost removes row and decrements counter
  - Verify unlikePost on non-liked post is no-op
  - Verify cannot like non-PUBLISHED post
  - Verify cannot like non-existent post (VALIDATION_NOT_FOUND)
  - Verify counter stays consistent (no double increment)
  - (7 tests)

- [x] **Test 11** — `src/community/comment.service.spec.ts`
  - Verify addComment to published post succeeds
  - Verify addComment rejects content > 1000 chars
  - Verify reply to top-level comment succeeds
  - Verify reply to reply is rejected (max 1 nesting level)
  - Verify reply must reference same post_id
  - Verify comment on non-PUBLISHED post rejected
  - Verify comment on non-existent post rejected
  - Verify comment_count incremented in transaction
  - Verify addComment with null parentCommentId creates top-level
  - (9 tests)

- [x] **Test 12** — `src/squad/squad.service.spec.ts`
  - Verify createSquad creates squad and OWNER membership atomically
  - Verify createSquad defaults maxMembers to 7
  - Verify archiveSquad transitions ACTIVE->ARCHIVED
  - Verify disbandSquad transitions to DISBANDED (terminal)
  - Verify cannot disband already DISBANDED squad
  - Verify listSquads returns only ACTIVE
  - Verify squad creator is ACTIVE OWNER immediately
  - (7 tests)

- [x] **Test 13** — `src/squad/membership.service.spec.ts`
  - Verify inviteMember creates INVITED membership
  - Verify acceptInvite transitions INVITED->ACTIVE with joined_at
  - Verify declineInvite transitions INVITED->DECLINED
  - Verify leaveSquad transitions ACTIVE->LEFT with left_at
  - Verify OWNER cannot leave without transferring ownership
  - Verify removeMember transitions ACTIVE->REMOVED
  - Verify transferOwnership atomic role swap (old OWNER->MEMBER, new->OWNER)
  - Verify transferOwnership target must be ACTIVE member
  - Verify max_members enforcement (reject invite when full)
  - Verify duplicate membership rejected (UNIQUE constraint)
  - (10 tests)

- [x] **Test 14** — `src/notification/notification.service.spec.ts`
  - Verify createNotification stores all fields
  - Verify createNotification failure does not propagate (fire-and-forget)
  - Verify listNotifications ownership-scoped (only recipient's)
  - Verify listNotifications pagination (max 50)
  - Verify listNotifications excludes expired
  - Verify listNotifications filters by category
  - Verify markRead sets is_read=true and read_at atomically
  - Verify markRead is idempotent (already-read unchanged)
  - Verify markRead ownership-scoped (cannot mark other user's)
  - Verify getUnreadCount excludes expired notifications
  - (10 tests)

- [x] **Test 15** — `src/content-catalog/content-catalog.service.spec.ts`
  - Verify listContent returns paginated results
  - Verify listContent enforces max 50 limit
  - Verify listContent filters by contentTypeTag
  - Verify listContent filters by language
  - Verify listContent filters by publishedAfter
  - Verify no write methods exist on repository
  - Verify empty result returns empty page (not error)
  - (7 tests)

- [x] **Test 16** — `src/health/health.controller.spec.ts` (rewrite existing)
  - Verify healthy returns 200 with all checks up
  - Verify DB failure returns 503
  - Verify DB check timeout at 500ms
  - Verify /health/live always returns 200
  - (4 tests)

### Integration Tests (E2E with TestingModule)

- [x] **Test 17** — Update `test/profile.e2e-spec.ts`: Align with new schema (new DTO fields, community post endpoints, squad endpoints, notification endpoints). Remove references to legacy endpoints (resumes, jobs, interviews, ai-jobs) that belong to other units.
  - Verify POST /community/posts creates post
  - Verify GET /community/posts returns paginated feed
  - Verify POST /community/posts/:id/like is idempotent
  - Verify POST /community/posts/:id/comments validates nesting
  - Verify POST /squads creates squad with owner membership
  - Verify GET /notifications scoped to requesting user
  - Verify PATCH /notifications/read marks batch as read
  - Verify GET /content returns paginated content
  - Verify profile update with full DTO fields
  - (10 integration tests)

---

## File Inventory (New/Modified)

### New Files
| Path | Purpose |
|------|---------|
| `src/common/errors/app-error.ts` | Error codes and Result type |
| `src/common/errors/http-exception.filter.ts` | Global exception filter |
| `src/common/errors/http-exception.filter.spec.ts` | Unit tests |
| `src/common/correlation/correlation.middleware.ts` | Correlation ID |
| `src/common/correlation/correlation.middleware.spec.ts` | Unit tests |
| `src/common/audit/audit.service.ts` | Audit event logger |
| `src/common/audit/audit.service.spec.ts` | Unit tests |
| `src/auth/jwks-cache.service.ts` | JWKS cache with TTL/grace |
| `src/auth/jwks-cache.service.spec.ts` | Unit tests |
| `src/auth/auth.guard.spec.ts` | Unit tests for rewritten guard |
| `src/auth/role.guard.ts` | Role-based guard |
| `src/auth/role.guard.spec.ts` | Unit tests |
| `src/auth/public.decorator.ts` | Public route decorator |
| `src/auth/request-context.ts` | RequestContext interface + decorator |
| `src/identity/identity.repository.ts` | Drizzle repository |
| `src/profile/profile.repository.ts` | Drizzle repository |
| `src/community/dto/create-post.dto.ts` | Post creation DTO |
| `src/community/dto/add-comment.dto.ts` | Comment DTO |
| `src/community/repositories/post.repository.ts` | Posts repository |
| `src/community/repositories/comment.repository.ts` | Comments repository |
| `src/community/repositories/like.repository.ts` | Likes repository |
| `src/community/post.service.ts` | Post service |
| `src/community/post.service.spec.ts` | Unit tests |
| `src/community/like.service.ts` | Like service |
| `src/community/like.service.spec.ts` | Unit tests |
| `src/community/comment.service.ts` | Comment service |
| `src/community/comment.service.spec.ts` | Unit tests |
| `src/squad/dto/create-squad.dto.ts` | Squad creation DTO |
| `src/squad/dto/invite-member.dto.ts` | Invitation DTO |
| `src/squad/squad.repository.ts` | Squads repository |
| `src/squad/membership.repository.ts` | Memberships repository |
| `src/squad/squad.service.ts` | Squad service |
| `src/squad/squad.service.spec.ts` | Unit tests |
| `src/squad/membership.service.ts` | Membership service |
| `src/squad/membership.service.spec.ts` | Unit tests |
| `src/squad/squad.controller.ts` | REST controller |
| `src/squad/squad.module.ts` | NestJS module |
| `src/notification/dto/list-notifications.dto.ts` | Query DTO |
| `src/notification/dto/mark-read.dto.ts` | Mark-read DTO |
| `src/notification/notification.repository.ts` | Drizzle repository |
| `src/notification/notification.service.spec.ts` | Unit tests |
| `src/content-catalog/dto/list-content.dto.ts` | Query DTO |
| `src/content-catalog/content.repository.ts` | Read-only repository |
| `src/content-catalog/content-catalog.service.spec.ts` | Unit tests |

### Modified Files
| Path | Change |
|------|--------|
| `src/main.ts` | Helmet, CORS config, body limit, exception filter, correlation |
| `src/app.module.ts` | Add SquadModule, remove out-of-scope modules |
| `src/auth/jwt.strategy.ts` | Full Principal interface, role mapping |
| `src/auth/auth.guard.ts` | Full pipeline (JWKS + identity + status) |
| `src/auth/auth.module.ts` | Register new services |
| `src/auth/principal.decorator.ts` | Align with new Principal type |
| `src/identity/identity.service.ts` | Upsert, status gate, authorizeOwnedResource |
| `src/identity/identity.service.spec.ts` | Full rewrite |
| `src/identity/identity.controller.ts` | Structured response |
| `src/identity/identity.module.ts` | Register repository |
| `src/profile/update-profile.dto.ts` | Full field set with validators |
| `src/profile/profile.service.ts` | Lazy creation, JSONB validation, optimistic locking |
| `src/profile/profile.service.spec.ts` | Full rewrite |
| `src/profile/profile.controller.ts` | New decorators, structured response |
| `src/profile/profile.module.ts` | Register repository |
| `src/community/community.service.ts` | Remove (replaced by post/like/comment services) |
| `src/community/community.controller.ts` | Full rewrite for new endpoints |
| `src/community/community.module.ts` | Register new services/repos |
| `src/notification/notification.service.ts` | Full rewrite per new schema |
| `src/notification/notification.controller.ts` | Ownership-scoped endpoints |
| `src/notification/notification.module.ts` | Register repository |
| `src/content-catalog/content-catalog.service.ts` | Read-only with pagination |
| `src/content-catalog/content-catalog.controller.ts` | Paginated GET endpoint |
| `src/content-catalog/content-catalog.module.ts` | Register repository |
| `src/health/health.controller.ts` | Add /health/live, multi-indicator |
| `src/health/health.controller.spec.ts` | Rewrite |
| `src/health/health.module.ts` | Declare indicators |
| `src/common/drizzle.provider.ts` | Pool config (min/max/timeout) |
| `package.json` | Add helmet, ioredis, @faker-js/faker, nock |
| `test/profile.e2e-spec.ts` | Align with new modules and endpoints |

---

## Execution Order

1. Phase 1 (foundation) must complete first — all other phases depend on AppError, HttpExceptionFilter, CorrelationMiddleware
2. Phase 2 (auth) must complete before Phases 3-8 — all modules depend on the new AuthGuard and Principal
3. Phase 3 (identity) must complete before Phases 4-8 — identity mapping is used by all domain modules
4. Phases 4-8 (profile, community, squad, notification, content-catalog) can run in parallel after Phase 3
5. Phase 9 (health) can run in parallel with Phases 4-8
6. Phase 10 (app module integration) runs last after all modules are complete
7. Tests run after their corresponding implementation phase

## Deferred (Not in This Plan)

- CacheModule (Redis client): requires ElastiCache infrastructure
- OutboxModule (SQS relay): requires SQS infrastructure
- RateLimitGuard (Redis-backed): requires CacheModule
- IdentityCacheService (Redis-backed): requires CacheModule
- TelemetryModule (full OTel bootstrap): low risk, can be enhanced later
- CircuitBreakerService: requires Redis for distributed state
- Counter reconciliation background job: operational concern for later
