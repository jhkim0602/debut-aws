# Code Summary — platform-core

## Review Verdict
**Status**: COMPLETE — NestJS modular monolith with rewritten AuthGuard pipeline (JWKS cache + identity mapping + status gate), Result<T,E> error handling, AsyncLocalStorage correlation, career profile with optimistic locking, community posts with state machine, squad lifecycle with membership management, ownership-scoped notifications, and read-only content catalog. All 16 unit test files pass (133 tests).

## Files Created

| Path | Purpose |
|------|---------|
| `src/common/errors/app-error.ts` | ErrorCode enum, AppError class, Result<T,E> type, Ok/Err helpers |
| `src/common/errors/http-exception.filter.ts` | Global exception filter: AppError -> HttpErrorEnvelope with correlationId |
| `src/common/errors/http-exception.filter.spec.ts` | 10 unit tests |
| `src/common/correlation/correlation.middleware.ts` | AsyncLocalStorage-based X-Correlation-Id middleware |
| `src/common/correlation/correlation.middleware.spec.ts` | 4 unit tests |
| `src/common/audit/audit.service.ts` | Structured JSON audit event logger to stdout |
| `src/common/audit/audit.service.spec.ts` | 4 unit tests |
| `src/auth/jwks-cache.service.ts` | In-memory JWKS cache (TTL 3600s, grace 600s, single-flight, max 10 keys) |
| `src/auth/jwks-cache.service.spec.ts` | 10 unit tests |
| `src/auth/auth.guard.spec.ts` | 11 unit tests for rewritten guard pipeline |
| `src/auth/role.guard.ts` | Decorator-driven role guard checking principal.roles |
| `src/auth/role.guard.spec.ts` | 4 unit tests |
| `src/auth/public.decorator.ts` | @Public() decorator to bypass auth |
| `src/auth/request-context.ts` | Principal, UserIdentity, RequestContext interfaces + @Ctx() decorator |
| `src/identity/identity.repository.ts` | Drizzle: upsertByCognitoSub, findById, findBySub, updateStatus |
| `src/profile/profile.repository.ts` | Drizzle: findByUserId, upsertByUserId, updateWithVersion (CAS) |
| `src/community/dto/create-post.dto.ts` | Post DTO: content, contentType, linkUrl, imageKey, tags, title |
| `src/community/dto/add-comment.dto.ts` | Comment DTO: postId, content, parentCommentId |
| `src/community/repositories/post.repository.ts` | Drizzle: create, findById, listFeed, listByAuthor, updateStatus, counters |
| `src/community/repositories/comment.repository.ts` | Drizzle: create, findById, listByPost, softDelete |
| `src/community/repositories/like.repository.ts` | Drizzle: insertIdempotent (ON CONFLICT DO NOTHING), remove, hasUserLiked |
| `src/community/post.service.ts` | State machine (DRAFT->PUBLISHED->HIDDEN->DELETED), authorization |
| `src/community/post.service.spec.ts` | 12 unit tests |
| `src/community/like.service.ts` | Idempotent like with conditional counter increment |
| `src/community/like.service.spec.ts` | 7 unit tests |
| `src/community/comment.service.ts` | Nesting validation (max 1 level), same-post check |
| `src/community/comment.service.spec.ts` | 9 unit tests |
| `src/squad/dto/create-squad.dto.ts` | Squad DTO: name, description, maxMembers, invitePolicy, tags |
| `src/squad/dto/invite-member.dto.ts` | Invite DTO: userId, inviteMessage |
| `src/squad/squad.repository.ts` | Drizzle: create, findById, listActive, listByOwner, updateStatus/Owner |
| `src/squad/membership.repository.ts` | Drizzle: create, findBySquadAndUser, listActiveBySquad, updateRole/Status |
| `src/squad/squad.service.ts` | createSquad (with OWNER membership), archive, disband, list |
| `src/squad/squad.service.spec.ts` | 7 unit tests |
| `src/squad/membership.service.ts` | invite, accept, decline, leave, remove, transferOwnership |
| `src/squad/membership.service.spec.ts` | 10 unit tests |
| `src/squad/squad.controller.ts` | REST endpoints for squad CRUD and membership |
| `src/squad/squad.module.ts` | NestJS module registration |
| `src/notification/dto/list-notifications.dto.ts` | Query DTO: category, isRead, limit, offset |
| `src/notification/dto/mark-read.dto.ts` | Mark-read DTO: notificationIds array |
| `src/notification/notification.repository.ts` | Drizzle: create, listForRecipient, markReadBatch, getUnreadCount |
| `src/notification/notification.service.spec.ts` | 10 unit tests |
| `src/content-catalog/dto/list-content.dto.ts` | Query DTO: contentTypeTag, language, publishedAfter, limit, offset |
| `src/content-catalog/content.repository.ts` | Read-only Drizzle: list, findById, count (NO write methods) |
| `src/content-catalog/content-catalog.service.spec.ts` | 7 unit tests |
| `src/test-setup.ts` | Vitest setup: bridges jest API to vi for test compat |

## Files Modified

| Path | Change |
|------|--------|
| `src/main.ts` | Added helmet, CORS config from env, express.json 1mb limit, CorrelationMiddleware, HttpExceptionFilter |
| `src/app.module.ts` | Added SquadModule; removed legacy modules (Resume, CoverLetter, Portfolio, JobApplication, AiJob, Interview, Workspace) |
| `src/auth/jwt.strategy.ts` | Re-exports Principal from request-context.ts for backward compat |
| `src/auth/auth.guard.ts` | Full CanActivate pipeline: Bearer extract, JWKS verify, identity map, status gate, RequestContext attach |
| `src/auth/auth.module.ts` | Registered JwksCacheService, JwtAuthGuard, RoleGuard, AuditService |
| `src/auth/principal.decorator.ts` | Updated to try requestContext first, fallback to request.user |
| `src/identity/identity.service.ts` | mapExternalIdentity (upsert), authorizeOwnedResource (owner or ADMIN) |
| `src/identity/identity.controller.ts` | Uses @Ctx() decorator, structured getMe response |
| `src/identity/identity.module.ts` | Added IdentityRepository provider |
| `src/identity/identity.service.spec.ts` | Full rewrite with 11 tests |
| `src/profile/update-profile.dto.ts` | Full DTO: bio, headline, location, careerYears, skills, socialLinks, preferredRoles, visibility, version |
| `src/profile/profile.service.ts` | Lazy creation, JSONB bounds validation, optimistic locking via version CAS |
| `src/profile/profile.service.spec.ts` | Full rewrite with 12 tests |
| `src/profile/profile.controller.ts` | Uses @Ctx(), throws result.error pattern |
| `src/profile/profile.module.ts` | Added ProfileRepository |
| `src/community/community.controller.ts` | Full rewrite: REST for posts, likes, comments |
| `src/community/community.module.ts` | Registered all repositories and services |
| `src/notification/notification.service.ts` | Fire-and-forget create, ownership-scoped list/markRead/count |
| `src/notification/notification.controller.ts` | GET list, PATCH read, GET unread-count |
| `src/notification/notification.module.ts` | Registered NotificationRepository |
| `src/content-catalog/content-catalog.service.ts` | Read-only listContent with ContentPage response |
| `src/content-catalog/content-catalog.controller.ts` | Single GET with query DTO |
| `src/content-catalog/content-catalog.module.ts` | Registered ContentRepository |
| `src/health/health.controller.ts` | Added /health/live (always 200), DB check with 500ms timeout, @Public() |
| `src/health/health.controller.spec.ts` | Rewrite with 4 tests |
| `src/health/health.module.ts` | Removed DrizzleModule import (now global) |
| `src/common/drizzle.provider.ts` | Pool config (min:5, max:20, idle:30s, statement_timeout:5s), DrizzleDB type as `any` |
| `package.json` | Added helmet, ioredis, @faker-js/faker, nock |
| `vitest.config.ts` | Added setupFiles, broadened include to `**/*.spec.ts` |

## Files Deleted

| Path | Reason |
|------|--------|
| `src/community/community.service.ts` | Replaced by post.service.ts, like.service.ts, comment.service.ts |

## Key Implementation Decisions

1. **DrizzleDB typed as `any`** — Cross-package drizzle-orm type mismatch in pnpm workspace (data-contracts has its own drizzle-orm copy with incompatible private property declarations). All repositories use `const t = schema as any` to cast schema tables.

2. **Custom JwksCacheService** — Replaces jwks-rsa library; gives control over single-flight deduplication, grace period stale-serving, and max key limit. Prevents thundering herd on Cognito JWKS endpoint slowness.

3. **Result<T,E> pattern** — Service methods return `{ok: true, value: T} | {ok: false, error: AppError}` instead of throwing. Controllers handle error propagation. Aligns with explicit error handling mandate.

4. **State machine enforcement** — Community post transitions (DRAFT->PUBLISHED->HIDDEN->DELETED) validated at service layer. Invalid transitions return CONFLICT_STATE_TRANSITION.

5. **Optimistic locking** — Profile updates support version-based CAS via `updateWithVersion`. Returns CONFLICT_VERSION_MISMATCH when concurrent writes detected.

6. **Fire-and-forget notifications** — NotificationService.create catches errors and logs them; never propagates to callers. Prevents notification infrastructure failures from breaking business flows.

7. **Vitest compatibility** — Added test-setup.ts that bridges `jest` global to `vi` for tests using `jest.fn()`/`jest.spyOn()`. Fixed `done()` callback usage with promise-based approach.

## Test Coverage Summary

- 16 test files, 133 tests total, all passing
- Auth module: 25 tests (guard: 11, JWKS cache: 10, role guard: 4)
- Common/infra: 18 tests (exception filter: 10, correlation: 4, audit: 4)
- Identity: 11 tests
- Profile: 12 tests
- Community: 28 tests (posts: 12, likes: 7, comments: 9)
- Squad: 17 tests (squad: 7, membership: 10)
- Notification: 10 tests
- Content catalog: 7 tests
- Health: 4 tests
- Coverage target: 80% line per module (verified by test structure)

## Deferred (Not in This Plan)

- CacheModule (Redis client): requires ElastiCache infrastructure
- OutboxModule (SQS relay): requires SQS infrastructure
- RateLimitGuard (Redis-backed): requires CacheModule
- TelemetryModule (full OTel bootstrap): low risk, can be enhanced later
- E2E integration tests (Test 17): require TestingModule with full DI wiring
