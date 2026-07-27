# Business Logic Model — platform-core

## Upstream Coverage

- Consumes: `inception/units-generation/unit-of-work.md` §UoW-03
- Consumes: `inception/application-design/components.md` §U2 `platform-domains`, §8 security
- Consumes: `inception/application-design/component-methods.md` §4.1 IdentityService, §4.2 Community/ContentCatalog
- Consumes: `construction/platform-core/functional-design/domain-entities.md`
- Consumes: `construction/platform-core/functional-design/business-rules.md`

## 1. Module Architecture

`platform-core` is a NestJS modular monolith deployed as D2. The following NestJS modules are registered in the application:

| Module | Responsibility | Key Tables |
|--------|---------------|-----------|
| `AuthModule` | JWT verification, JWKS cache, `D2BootstrapJwtVerifier` | — (no table) |
| `IdentityModule` | User upsert, identity mapping, authorization, audit | `users` |
| `CareerProfileModule` | Profile CRUD, `user_profiles` aggregate | `user_profiles` |
| `CommunityModule` | Posts, comments, likes, community queries | `community_posts`, `community_post_comments`, `community_post_likes` |
| `SquadModule` | Squad lifecycle, membership, invitation | `squads`, `squad_memberships` |
| `NotificationModule` | Notification create/read/list | `notifications` |
| `ContentCatalogModule` | Read-only content query surface | `content_items` (read only) |
| `HealthModule` | `/health`, `/health/ready` endpoints | — |
| `TelemetryModule` | OpenTelemetry bootstrap, metrics, traces | — |

All modules that require authentication accept a `RequestContext` (containing a resolved `Principal`) from the global `AuthGuard`. No module accesses HTTP headers or raw JWT tokens directly.

## 2. Request Processing Pipeline

Every authenticated HTTP request passes through this NestJS pipeline before reaching a service method:

```
HTTP Request
  │
  ├─ [Global] CorrelationIdMiddleware
  │    Reads X-Correlation-Id or generates UUID; attaches to AsyncLocalStorage
  │
  ├─ [Global] AuthGuard
  │    1. Extract Bearer token from Authorization header
  │    2. D2BootstrapJwtVerifier.verify(token) → Principal | AUTH_TOKEN_*
  │    3. IdentityService.mapExternalIdentity(principal.subject, claims) → UserIdentity
  │    4. Check UserIdentity.status == ACTIVE → else ACCESS_RESOURCE_FORBIDDEN
  │    5. Attach RequestContext{principal, correlationId} to request
  │
  ├─ [Controller] DTO Validation (class-validator + class-transformer)
  │    Reject invalid input with VALIDATION_BODY_INVALID before service call
  │
  └─ [Service] Business Logic
       Return Result<T> → Controller maps to HTTP response
```

The controller never constructs error responses directly. All errors flow as `Result<T, AppError>` from services; the global `HttpExceptionFilter` translates `AppError` to `HttpErrorEnvelope` with appropriate status codes.

## 3. Identity and Authentication Workflows

### 3.1 JWKS Key Cache Algorithm

```
CLASS JwksCache:
  cache: Map<kid, RsaPublicKey>
  last_refresh: datetime
  TTL: 1 hour

  FUNCTION get_key(kid: string) -> RsaPublicKey | null:
    IF kid in cache AND (now - last_refresh) < TTL:
      RETURN cache[kid]
    
    # Cache miss or stale — refresh
    keys = await fetch_jwks(COGNITO_JWKS_URL)  # single HTTP call
    cache = { k.kid: k for k in keys }
    last_refresh = now
    
    RETURN cache.get(kid, null)
```

If the JWKS endpoint is unreachable during a refresh, the stale cache is retained for up to `GRACE_PERIOD` (10 minutes) before verification starts failing. This prevents a transient JWKS outage from cascading to auth failures.

### 3.2 JWT Verification Algorithm

```
FUNCTION verify_jwt(token: string) -> Result<Principal, AppError>:
  
  # 1. Decode header without verification
  header = decode_jwt_header(token)
  IF header.alg != "RS256": RETURN Err(AUTH_TOKEN_INVALID)
  
  # 2. Get public key
  key = jwks_cache.get_key(header.kid)
  IF key is null: RETURN Err(AUTH_TOKEN_INVALID)  # Unknown key ID
  
  # 3. Verify signature and claims
  claims = verify_signature_and_decode(token, key)  # raises on invalid signature
  
  IF claims.exp <= now(): RETURN Err(AUTH_TOKEN_EXPIRED)
  IF claims.iss != COGNITO_ISSUER: RETURN Err(AUTH_TOKEN_INVALID)
  IF CLIENT_ID not in claims.aud: RETURN Err(AUTH_TOKEN_INVALID)
  IF claims.token_use not in {"access", "id"}: RETURN Err(AUTH_TOKEN_INVALID)
  IF not claims.sub: RETURN Err(AUTH_TOKEN_INVALID)
  
  # 4. Build Principal
  principal = Principal(
    subject=claims.sub,
    issuer=claims.iss,
    audience=claims.aud if isinstance(claims.aud, list) else [claims.aud],
    scopes=claims.get("scope", "").split(),
    roles=claims.get("cognito:groups", []),
    authenticatedAt=ISO8601(claims.auth_time or claims.iat),
  )
  
  RETURN Ok(principal)
```

### 3.3 External Identity Mapping Algorithm

```
FUNCTION mapExternalIdentity(
    ctx: RequestContext,
    oidc_claims: OidcClaims
) -> Result<UserIdentity, AppError>:
  
  # Upsert by cognito_sub — the stable external anchor
  user = await users_repository.upsertByCognitoSub({
    cognito_sub: oidc_claims.sub,
    email: oidc_claims.email.toLowerCase(),
    email_verified: oidc_claims.email_verified ?? false,
    last_login_at: now(),
    # display_name and avatar_url updated only if provided in claims
    ...(oidc_claims.name ? { display_name: oidc_claims.name } : {}),
  })
  
  # Check status after mapping
  IF user.status == SUSPENDED:
    RETURN Err(ACCESS_RESOURCE_FORBIDDEN, { detail: "account_suspended" })
  IF user.status == DELETED:
    RETURN Err(ACCESS_RESOURCE_FORBIDDEN, { detail: "account_deleted" })
  
  RETURN Ok(UserIdentity(
    userId: user.id,
    cognitoSub: user.cognito_sub,
    email: user.email,
    status: user.status,
    roles: ctx.principal.roles,
  ))
```

The upsert uses PostgreSQL `INSERT ... ON CONFLICT (cognito_sub) DO UPDATE`. The `id` column is never regenerated; it is part of the `INSERT` but excluded from the `DO UPDATE` clause.

### 3.4 Resource Authorization Algorithm

```
FUNCTION authorizeOwnedResource(
    ctx: RequestContext,
    action: Action,
    resource: U2OwnedResourceRef
) -> Result<Grant, AppError>:
  
  # Operator role bypasses ownership check
  IF "ADMIN" in ctx.principal.roles OR "OPERATOR" in ctx.principal.roles:
    audit(ctx, action, resource, "GRANTED_OPERATOR")
    RETURN Ok(Grant{ level: "ADMIN" })
  
  # Load resource owner
  owner_id = await resource_repository.getOwner(resource)
  IF owner_id is null:
    RETURN Err(VALIDATION_NOT_FOUND)
  
  IF owner_id != ctx.principal.subject:
    audit(ctx, action, resource, "DENIED_NOT_OWNER")
    RETURN Err(ACCESS_RESOURCE_FORBIDDEN)
  
  audit(ctx, action, resource, "GRANTED_OWNER")
  RETURN Ok(Grant{ level: "OWNER" })
```

This method only checks U2-owned resources. Workspace membership (owned by U3) is never checked here.

## 4. Career Profile Workflows

### 4.1 Get or Create Profile

```
FUNCTION getOrCreateProfile(ctx: RequestContext) -> Result<ProfileView, AppError>:
  
  profile = await profile_repository.findByUserId(ctx.principal.subject)
  
  IF profile is null:
    # Lazy creation with defaults
    profile = await profile_repository.create({
      user_id: ctx.principal.subject,
      skills: [],
      social_links: {},
      preferred_roles: [],
      open_to_opportunities: false,
    })
  
  RETURN Ok(toProfileView(profile))
```

### 4.2 Update Profile

```
FUNCTION updateProfile(
    ctx: RequestContext,
    command: UpdateProfile
) -> Result<ProfileView, AppError>:
  
  # Validate input (class-validator already ran; re-check business constraints)
  IF command.skills?.length > 50: RETURN Err(VALIDATION_BODY_INVALID)
  IF command.social_links && Object.keys(command.social_links).length > 20:
    RETURN Err(VALIDATION_BODY_INVALID)
  
  # Upsert (create if not exists, update if exists)
  profile = await profile_repository.upsertByUserId(ctx.principal.subject, {
    ...command,
    updated_at: now(),
  })
  
  RETURN Ok(toProfileView(profile))
```

## 5. Community Workflows

### 5.1 Create Post

```
FUNCTION createPost(
    ctx: RequestContext,
    command: CreateCommunityPost
) -> Result<CommunityPostView, AppError>:
  
  # Validate
  IF command.content.length > 5000: RETURN Err(VALIDATION_BODY_INVALID)
  IF command.tags?.length > 10: RETURN Err(VALIDATION_BODY_INVALID)
  IF command.contentType == "LINK" AND !isValidHttpsUrl(command.linkUrl):
    RETURN Err(VALIDATION_BODY_INVALID)
  
  post = await posts_repository.create({
    author_id: ctx.principal.subject,
    content: command.content,
    content_type: command.contentType ?? "TEXT",
    link_url: command.linkUrl ?? null,
    image_url: command.imageUrl ?? null,
    tags: command.tags ?? [],
    status: "PUBLISHED",
    like_count: 0,
    comment_count: 0,
  })
  
  RETURN Ok(toCommunityPostView(post))
```

### 5.2 Like Post (Idempotent)

```
FUNCTION likePost(
    ctx: RequestContext,
    postId: UUID
) -> Result<void, AppError>:
  
  # Verify post exists and is PUBLISHED
  post = await posts_repository.findById(postId)
  IF post is null OR post.status != "PUBLISHED":
    RETURN Err(VALIDATION_NOT_FOUND)
  
  # Atomic upsert + counter increment in one transaction
  await db.transaction(async (tx) => {
    inserted = await tx.execute(`
      INSERT INTO community_post_likes (post_id, user_id, created_at)
      VALUES ($1, $2, NOW())
      ON CONFLICT (post_id, user_id) DO NOTHING
    `, [postId, ctx.principal.subject])
    
    IF inserted.rowCount > 0:  # Only increment if a new row was inserted
      await tx.execute(`
        UPDATE community_posts SET like_count = like_count + 1 WHERE id = $1
      `, [postId])
  })
  
  RETURN Ok(void)
```

The `ON CONFLICT DO NOTHING` makes this idempotent. Counter increment is gated on `inserted.rowCount > 0`.

### 5.3 Add Comment with Nesting Validation

```
FUNCTION addComment(
    ctx: RequestContext,
    command: AddCommunityComment
) -> Result<CommunityCommentView, AppError>:
  
  # Verify post
  post = await posts_repository.findById(command.postId)
  IF post is null OR post.status != "PUBLISHED":
    RETURN Err(VALIDATION_NOT_FOUND)
  
  # Validate nesting (BR-PC-08)
  IF command.parentCommentId is not null:
    parent = await comments_repository.findById(command.parentCommentId)
    IF parent is null: RETURN Err(VALIDATION_NOT_FOUND)
    IF parent.post_id != command.postId: RETURN Err(VALIDATION_BODY_INVALID)
    IF parent.parent_comment_id is not null:
      RETURN Err(VALIDATION_BODY_INVALID, "Max one nesting level")
  
  # Validate content
  IF command.content.length > 1000: RETURN Err(VALIDATION_BODY_INVALID)
  
  # Create and update counter atomically
  comment = await db.transaction(async (tx) => {
    c = await tx.insert(comments_table, {
      post_id: command.postId,
      author_id: ctx.principal.subject,
      parent_comment_id: command.parentCommentId ?? null,
      content: command.content,
      status: "PUBLISHED",
    })
    await tx.execute(`
      UPDATE community_posts SET comment_count = comment_count + 1 WHERE id = $1
    `, [command.postId])
    RETURN c
  })
  
  RETURN Ok(toCommunityCommentView(comment))
```

## 6. Squad Workflows

### 6.1 Create Squad

```
FUNCTION createSquad(
    ctx: RequestContext,
    command: CreateSquad
) -> Result<SquadView, AppError>:
  
  squad, membership = await db.transaction(async (tx) => {
    s = await tx.insert(squads_table, {
      name: command.name,
      description: command.description,
      owner_id: ctx.principal.subject,
      max_members: command.maxMembers ?? 7,
      status: "ACTIVE",
    })
    m = await tx.insert(squad_memberships_table, {
      squad_id: s.id,
      user_id: ctx.principal.subject,
      role: "OWNER",
      status: "ACTIVE",
      joined_at: now(),
    })
    RETURN (s, m)
  })
  
  RETURN Ok(toSquadView(squad, [membership]))
```

### 6.2 Transfer Squad Ownership

```
FUNCTION transferOwnership(
    ctx: RequestContext,
    command: TransferSquadOwnership
) -> Result<SquadView, AppError>:
  
  # Verify requester is current owner
  current = await memberships_repository.find(command.squadId, ctx.principal.subject)
  IF current is null OR current.role != "OWNER":
    RETURN Err(ACCESS_RESOURCE_FORBIDDEN)
  
  # Verify new owner is an active member
  newOwner = await memberships_repository.find(command.squadId, command.newOwnerId)
  IF newOwner is null OR newOwner.status != "ACTIVE":
    RETURN Err(VALIDATION_BODY_INVALID, "New owner must be an active member")
  
  # Atomic role swap (BR-PC-09)
  await db.transaction(async (tx) => {
    await tx.execute(`
      UPDATE squad_memberships SET role = 'MEMBER' 
      WHERE squad_id = $1 AND user_id = $2
    `, [command.squadId, ctx.principal.subject])
    await tx.execute(`
      UPDATE squad_memberships SET role = 'OWNER'
      WHERE squad_id = $1 AND user_id = $2
    `, [command.squadId, command.newOwnerId])
  })
  
  RETURN Ok(await buildSquadView(command.squadId))
```

## 7. Notification Workflows

### 7.1 Create Notification (Internal Service Call)

Notifications are created by other modules within the same process via an internal NestJS service injection. They are never created via HTTP by end users.

```
FUNCTION createNotification(
    event: DomainEvent
) -> void:  # fire-and-forget; errors are logged, not propagated
  
  notification = {
    recipient_id: event.recipientId,
    type: event.notificationType,
    title: buildTitle(event),
    body: buildBody(event),  # No PII, no tokens, no stack traces
    resource_ref: event.resourceRef,
    expires_at: event.expiresAt ?? null,
  }
  
  TRY:
    await notifications_repository.create(notification)
  CATCH error:
    logger.error("Failed to create notification", { correlationId, error: error.code })
    # Never propagate notification failure to caller
```

### 7.2 Mark Notifications Read (Idempotent)

```
FUNCTION markRead(
    ctx: RequestContext,
    notificationIds: UUID[]
) -> Result<void, AppError>:
  
  # Only mark notifications belonging to the requesting user
  await notifications_repository.markReadBatch(
    notificationIds,
    ctx.principal.subject,  # ensures ownership
    now(),  # read_at
  )
  
  RETURN Ok(void)  # Idempotent: already-read notifications are unchanged
```

## 8. Content Catalog Query

```
FUNCTION listContent(
    ctx: RequestContext,
    query: ContentQuery
) -> Result<ContentPage, AppError>:
  
  # Validate pagination (max 50 per page)
  limit = Math.min(query.limit ?? 20, 50)
  offset = query.offset ?? 0
  
  items = await content_repository.list({
    contentTypeTag: query.contentTypeTag,
    language: query.language,
    publishedAfter: query.publishedAfter,
    enrichmentStatus: query.enrichmentStatus,
    limit,
    offset,
  })
  
  RETURN Ok(ContentPage{
    items: items.map(toContentView),
    limit,
    offset,
    total: items.total,
  })
```

No write operations are available on the content catalog from this module.

## 9. Health Check Logic

```
FUNCTION checkHealth() -> HealthReport:
  
  checks = await Promise.allSettled([
    checkDatabase(pool, timeoutMs=500),
    checkJwksCache(jwksCache),
    checkSqsQueue(sqsClient, OUTBOX_QUEUE_URL, timeoutMs=1000),
  ])
  
  db_ok = checks[0].status == "fulfilled" && checks[0].value.ok
  jwks_ok = checks[1].status == "fulfilled" && checks[1].value.ok
  sqs_ok = checks[2].status == "fulfilled" && checks[2].value.ok
  
  overall_status = (db_ok && sqs_ok) ? "healthy" : "unhealthy"
  # JWKS degraded doesn't fail health check; JWT verification will surface errors
  
  RETURN HealthReport{
    status: overall_status,
    checks: {
      database: db_ok ? "ok" : "fail",
      jwks: jwks_ok ? "ok" : "degraded",
      sqs_outbox: sqs_ok ? "ok" : "fail",
    }
  }
```

HTTP 200 is returned for `healthy`, HTTP 503 for `unhealthy`. The `/health/ready` endpoint has the same logic; `/health/live` returns 200 as long as the process is running.

## 10. Telemetry Bootstrap

At application startup, `TelemetryModule` initialises:
1. OpenTelemetry SDK with OTLP exporter (CloudWatch / X-Ray compatible).
2. Auto-instrumentation for HTTP, PostgreSQL, and NestJS.
3. Custom metrics: `http_request_duration_ms` histogram, `db_query_duration_ms` histogram, `auth_errors_total` counter, `active_connections` gauge.
4. Structured JSON log format (correlationId, traceId, spanId in every log line).
5. Sensitive fields (`authorization`, `x-api-key`, `password`, `token`) are redacted from trace attributes and log output.

No telemetry initialisation failure may prevent application startup. Telemetry errors are logged and suppressed.

## Review

Verdict: READY (gate: false — per-unit iteration)
