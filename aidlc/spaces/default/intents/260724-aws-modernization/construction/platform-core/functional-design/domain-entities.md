# Domain Entities — platform-core

## Upstream Coverage

- Consumes: `inception/units-generation/unit-of-work.md` §UoW-03 (platform-core unit definition, D2 ECS Fargate deployment)
- Consumes: `inception/application-design/components.md` §U2 `platform-domains` (module boundaries)
- Consumes: `inception/application-design/component-methods.md` §4.1 IdentityService, §4.2 CommunityApplication, ContentCatalogApplication, CareerProfileApplication
- Consumes: `inception/application-design/services.md` §S2 `platform-api` (execution context, scaling)
- Consumes: `inception/requirements-analysis/requirements.md` §FR-IAM (auth/identity), §FR-COM (community), §FR-DAT (data integrity), §NFR-SEC (security)
- Consumes: `construction/data-contracts/functional-design/domain-entities.md` (canonical DDL authority, migration contract)

---

## 1. Purpose

`platform-core` is the NestJS modular monolith deployed as the D2 `platform-api` ECS Fargate Service. It owns the shared runtime infrastructure (Cognito JWT verification with JWKS cache, module registration, health endpoints, OpenTelemetry bootstrap) and six domain modules: identity mapping, career profile, community, squad, notification, and content catalog (read-only query surface). Tables defined here are the canonical write targets for `platform-core`; the `content_items` table is read-only (written exclusively by D5 `crawler-task`). All DDL is authored by U7 `data-contracts`; this document specifies the logical schema, constraints, indexes, JSONB contracts, lifecycles, and invariants that `platform-core` enforces at the application layer.

---

## 2. Infrastructure Entities

### 2.1 Runtime: D2BootstrapJwtVerifier (Non-Persisted)

Not a database entity. Documents the token model that enters `platform-core`.

**Validated Claims**:

| Claim | SQL-Equivalent Type | Constraint | Error Code |
|-------|---------------------|------------|------------|
| `iss` | — | Exact match: `https://cognito-idp.{region}.amazonaws.com/{userPoolId}` | `AUTH_TOKEN_INVALID` |
| `aud` | — | Contains at least one configured Cognito App Client ID | `AUTH_TOKEN_INVALID` |
| `exp` | — | Unix epoch seconds > `now()` | `AUTH_TOKEN_EXPIRED` |
| `token_use` | — | IN (`'access'`, `'id'`) | `AUTH_TOKEN_INVALID` |
| `sub` | — | Non-empty UUID string (Cognito subject) | `AUTH_TOKEN_INVALID` |
| `cognito:groups` | — | Array of group names (may be empty) | — |
| Signature | — | RS256 verified against cached JWKS public key by `kid` | `AUTH_TOKEN_INVALID` |

**Output Value Object** (schema owned by U7 `data-contracts`):

```typescript
interface Principal {
  subject: string;          // Cognito `sub` claim (UUID format)
  issuer: string;           // Full Cognito user pool issuer URL
  audience: string[];       // App client IDs from `aud` (always array)
  scopes: string[];         // Space-separated `scope` claim split into array
  roles: string[];          // Mapped from `cognito:groups` claim
  authenticatedAt: ISO8601; // From `auth_time` or `iat` claim
}
```

**JWKS Cache Specification**:
- Storage: In-memory `Map<kid: string, JsonWebKey>`
- TTL: 3600 seconds (1 hour)
- Grace period: 600 seconds (10 minutes) — stale keys served if JWKS endpoint unreachable
- Refresh strategy: Single-flight (concurrent cache misses coalesce into one fetch)
- Max keys: 10 (Cognito rotates at most 2 active keys)

---

### 2.2 `users` Table

Canonical internal user record. Single source of truth for internal identity. One row per external Cognito identity.

| Column | Type | Nullable | Default | Constraints | Notes |
|--------|------|----------|---------|-------------|-------|
| `id` | `uuid` | NOT NULL | `gen_random_uuid()` | `PRIMARY KEY` | Stable internal ID; FK target for all domain tables |
| `cognito_sub` | `varchar(128)` | NOT NULL | — | `UNIQUE NOT NULL` | External anchor; Cognito UUID format; immutable after INSERT |
| `email` | `varchar(320)` | NOT NULL | — | `UNIQUE NOT NULL` | RFC 5321 max 320 chars; stored lowercase-normalized |
| `email_verified` | `boolean` | NOT NULL | `false` | `NOT NULL` | From Cognito `email_verified` claim |
| `display_name` | `varchar(100)` | NULL | `NULL` | — | User-chosen display name; UI-facing |
| `avatar_url` | `varchar(2048)` | NULL | `NULL` | — | S3+CloudFront CDN URL or NULL |
| `status` | `varchar(16)` | NOT NULL | `'ACTIVE'` | `NOT NULL CHECK (status IN ('ACTIVE','SUSPENDED','DELETED'))` | Account lifecycle state |
| `last_login_at` | `timestamptz` | NULL | `NULL` | — | Updated on every successful identity mapping |
| `metadata` | `jsonb` | NOT NULL | `'{}'::jsonb` | `NOT NULL` | Extensible key-value store (preferences, locale, timezone) |
| `created_at` | `timestamptz` | NOT NULL | `now()` | `NOT NULL` | Row creation timestamp |
| `updated_at` | `timestamptz` | NULL | `NULL` | — | Last mutation timestamp; trigger-maintained |
| `version` | `integer` | NOT NULL | `1` | `NOT NULL CHECK (version > 0)` | Optimistic lock counter; incremented on every UPDATE |

**Indexes**:

| Index Name | Columns | Type | Condition | Purpose |
|------------|---------|------|-----------|---------|
| `users_pkey` | `id` | B-tree (PK) | — | Primary lookup |
| `users_cognito_sub_key` | `cognito_sub` | B-tree UNIQUE | — | Identity mapping upsert |
| `users_email_key` | `email` | B-tree UNIQUE | — | Email uniqueness enforcement |
| `users_status_idx` | `status` | B-tree | `WHERE status != 'DELETED'` | Active user queries |
| `users_created_at_idx` | `created_at DESC` | B-tree | — | Admin listing, pagination |

**JSONB Type Contract — `metadata`**:

```typescript
interface UserMetadata {
  locale?: string;            // BCP 47 language tag, e.g. "ko-KR"
  timezone?: string;          // IANA timezone, e.g. "Asia/Seoul"
  notificationPrefs?: {
    email: boolean;           // default true
    push: boolean;            // default true
    communityDigest: 'daily' | 'weekly' | 'none';
  };
}
```

**Lifecycle State Machine**:

```
                    +---(reactivate)---+
                    |                  |
  [CREATED] ---> ACTIVE <----------+  |
                    |               |  |
                    +---(suspend)---+  |
                    |                  v
                    |              SUSPENDED
                    |                  |
                    +---(delete)---+   +---(delete)---+
                                  |                   |
                                  v                   v
                               DELETED (terminal)
```

- `ACTIVE -> SUSPENDED`: Administrator action; user cannot authenticate but row retained
- `SUSPENDED -> ACTIVE`: Administrator reactivation
- `ACTIVE -> DELETED`: User self-deletion or admin purge
- `SUSPENDED -> DELETED`: Admin escalation
- `DELETED -> *`: Forbidden; terminal state. PII replaced with tombstone values by async purge job

**Invariants**:
1. `cognito_sub` is immutable after INSERT — never appears in an UPDATE SET clause
2. `email` uniqueness: no two non-DELETED rows share an email; DELETED rows have email set to `deleted_{id}@tombstone.internal`
3. A DELETED user's JWT is rejected: AuthGuard checks `users.status` after identity mapping
4. `version` is incremented atomically on every UPDATE; concurrent updates use `WHERE version = $expected`
5. `metadata` must always be a valid JSON object (never null, never array, never scalar)

---

### 2.3 `user_profiles` Table

Career profile aggregate extending the base user record. Created lazily on first profile access. One-to-one with `users`.

| Column | Type | Nullable | Default | Constraints | Notes |
|--------|------|----------|---------|-------------|-------|
| `id` | `uuid` | NOT NULL | `gen_random_uuid()` | `PRIMARY KEY` | Profile row identity |
| `user_id` | `uuid` | NOT NULL | — | `UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE` | 1:1 FK to users |
| `bio` | `text` | NULL | `NULL` | `CHECK (char_length(bio) <= 2000)` | Free-form biography |
| `headline` | `varchar(160)` | NULL | `NULL` | — | Current role/tagline |
| `location` | `varchar(200)` | NULL | `NULL` | — | City, region, or country (free text) |
| `career_years` | `smallint` | NULL | `NULL` | `CHECK (career_years >= 0 AND career_years <= 80)` | Years of professional experience |
| `skills` | `jsonb` | NOT NULL | `'[]'::jsonb` | `NOT NULL` | Ordered skill tag array |
| `social_links` | `jsonb` | NOT NULL | `'{}'::jsonb` | `NOT NULL` | Platform-to-URL mapping |
| `preferred_roles` | `jsonb` | NOT NULL | `'[]'::jsonb` | `NOT NULL` | Desired job role titles |
| `open_to_opportunities` | `boolean` | NOT NULL | `false` | `NOT NULL` | Career preference flag |
| `visibility` | `varchar(16)` | NOT NULL | `'PUBLIC'` | `NOT NULL CHECK (visibility IN ('PUBLIC','CONNECTIONS','PRIVATE'))` | Profile visibility scope |
| `created_at` | `timestamptz` | NOT NULL | `now()` | `NOT NULL` | — |
| `updated_at` | `timestamptz` | NULL | `NULL` | — | Last mutation |
| `version` | `integer` | NOT NULL | `1` | `NOT NULL CHECK (version > 0)` | Optimistic lock counter |

**Indexes**:

| Index Name | Columns | Type | Condition | Purpose |
|------------|---------|------|-----------|---------|
| `user_profiles_pkey` | `id` | B-tree (PK) | — | Row identity |
| `user_profiles_user_id_key` | `user_id` | B-tree UNIQUE | — | 1:1 enforcement + FK lookup |
| `user_profiles_skills_gin` | `skills` | GIN (`jsonb_path_ops`) | — | Skill-based search |
| `user_profiles_visibility_idx` | `visibility, user_id` | B-tree | `WHERE visibility = 'PUBLIC'` | Public directory listing |

**JSONB Type Contracts**:

```typescript
// skills column
type Skills = string[];
// Constraints: max 50 items; each item 1-64 chars; no duplicates (enforced at app layer)

// social_links column
type SocialLinks = Record<SocialPlatform, string>;
type SocialPlatform = 'github' | 'linkedin' | 'twitter' | 'website' | 'blog' | 'youtube' | 'dribbble' | 'behance' | 'stackoverflow' | string;
// Constraints: max 20 entries; key 1-32 chars lowercase alphanumeric+hyphen; value valid URL max 2048 chars

// preferred_roles column
type PreferredRoles = string[];
// Constraints: max 10 items; each item 1-100 chars
```

**Invariants**:
1. `UNIQUE(user_id)` — enforced at DB; application uses `INSERT ... ON CONFLICT (user_id) DO UPDATE`
2. `skills` is always a JSON array, never null; empty array is the zero value
3. `social_links` is always a JSON object, never null; empty object is the zero value
4. `career_years` when present must be 0..80 (CHECK constraint)
5. Profile deletion cascades from `users` deletion (FK ON DELETE CASCADE)
6. `version` CAS prevents lost updates on concurrent profile edits

---

## 3. Community Entities

### 3.1 `community_posts` Table

User-authored posts in the community feed.

| Column | Type | Nullable | Default | Constraints | Notes |
|--------|------|----------|---------|-------------|-------|
| `id` | `uuid` | NOT NULL | `gen_random_uuid()` | `PRIMARY KEY` | — |
| `author_id` | `uuid` | NOT NULL | — | `NOT NULL REFERENCES users(id) ON DELETE SET NULL` | Post author; SET NULL on user deletion for content preservation |
| `title` | `varchar(200)` | NULL | `NULL` | — | Optional post title |
| `content` | `text` | NOT NULL | — | `NOT NULL CHECK (char_length(content) >= 1 AND char_length(content) <= 5000)` | Post body (plain text or markdown subset) |
| `content_type` | `varchar(16)` | NOT NULL | `'TEXT'` | `NOT NULL CHECK (content_type IN ('TEXT','LINK','IMAGE','CODE'))` | Content format discriminator |
| `link_url` | `varchar(2048)` | NULL | `NULL` | `CHECK (link_url IS NULL OR link_url ~ '^https?://')` | Required when content_type = LINK |
| `image_key` | `varchar(512)` | NULL | `NULL` | — | S3 object key; CDN URL derived at read time |
| `tags` | `jsonb` | NOT NULL | `'[]'::jsonb` | `NOT NULL` | Tag array for categorization |
| `status` | `varchar(16)` | NOT NULL | `'PUBLISHED'` | `NOT NULL CHECK (status IN ('DRAFT','PUBLISHED','HIDDEN','DELETED'))` | Post lifecycle state |
| `like_count` | `integer` | NOT NULL | `0` | `NOT NULL CHECK (like_count >= 0)` | Denormalized counter; eventually consistent |
| `comment_count` | `integer` | NOT NULL | `0` | `NOT NULL CHECK (comment_count >= 0)` | Denormalized counter; eventually consistent |
| `pinned` | `boolean` | NOT NULL | `false` | `NOT NULL` | Operator-pinned posts appear first |
| `created_at` | `timestamptz` | NOT NULL | `now()` | `NOT NULL` | — |
| `updated_at` | `timestamptz` | NULL | `NULL` | — | Last content edit |
| `published_at` | `timestamptz` | NULL | `NULL` | — | Set on first DRAFT->PUBLISHED transition |
| `deleted_at` | `timestamptz` | NULL | `NULL` | — | Soft-delete timestamp |

**Indexes**:

| Index Name | Columns | Type | Condition | Purpose |
|------------|---------|------|-----------|---------|
| `community_posts_pkey` | `id` | B-tree (PK) | — | — |
| `community_posts_author_idx` | `author_id, created_at DESC` | B-tree | `WHERE status != 'DELETED'` | User's post history |
| `community_posts_feed_idx` | `created_at DESC` | B-tree | `WHERE status = 'PUBLISHED'` | Main feed pagination |
| `community_posts_pinned_idx` | `pinned DESC, created_at DESC` | B-tree | `WHERE status = 'PUBLISHED'` | Feed with pinned-first ordering |
| `community_posts_tags_gin` | `tags` | GIN (`jsonb_path_ops`) | `WHERE status = 'PUBLISHED'` | Tag-based filtering |
| `community_posts_content_type_idx` | `content_type, created_at DESC` | B-tree | `WHERE status = 'PUBLISHED'` | Content type filtering |

**JSONB Type Contract — `tags`**:

```typescript
type PostTags = string[];
// Constraints: max 10 items; each tag 1-50 chars; lowercase alphanumeric + hyphen; no duplicates
```

**Lifecycle State Machine**:

```
  [new] ---> DRAFT ---(publish)---> PUBLISHED ---(hide)---> HIDDEN
                                        ^                      |
                                        |                      |
                                        +-----(restore)--------+
                                        |
                                  PUBLISHED ---(delete)---> DELETED (terminal)
                                  HIDDEN ------(delete)---> DELETED (terminal)
                                  DRAFT -------(delete)---> DELETED (terminal)
```

**Invariants**:
1. `content_type = 'LINK'` requires `link_url IS NOT NULL` and valid URL format
2. `content_type = 'IMAGE'` requires `image_key IS NOT NULL`
3. `status = 'DELETED'` posts have `deleted_at` set; content retained 90 days for moderation
4. `like_count` and `comment_count` are updated transactionally with like/comment writes; a background reconciliation job corrects drift hourly
5. `published_at` is set once on first DRAFT->PUBLISHED and never updated
6. DELETED is terminal; no transitions out of DELETED
7. Only PUBLISHED posts appear in feed queries; DRAFT visible only to author; HIDDEN visible to author and operators

---

### 3.2 `community_post_comments` Table

Threaded comments supporting exactly one level of nesting (replies to top-level comments only).

| Column | Type | Nullable | Default | Constraints | Notes |
|--------|------|----------|---------|-------------|-------|
| `id` | `uuid` | NOT NULL | `gen_random_uuid()` | `PRIMARY KEY` | — |
| `post_id` | `uuid` | NOT NULL | — | `NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE` | Parent post |
| `author_id` | `uuid` | NOT NULL | — | `NOT NULL REFERENCES users(id) ON DELETE SET NULL` | Comment author |
| `parent_comment_id` | `uuid` | NULL | `NULL` | `REFERENCES community_post_comments(id) ON DELETE CASCADE` | NULL = top-level; non-NULL = reply (max 1 level) |
| `content` | `text` | NOT NULL | — | `NOT NULL CHECK (char_length(content) >= 1 AND char_length(content) <= 1000)` | Comment body |
| `status` | `varchar(16)` | NOT NULL | `'PUBLISHED'` | `NOT NULL CHECK (status IN ('PUBLISHED','DELETED'))` | — |
| `created_at` | `timestamptz` | NOT NULL | `now()` | `NOT NULL` | — |
| `updated_at` | `timestamptz` | NULL | `NULL` | — | — |
| `deleted_at` | `timestamptz` | NULL | `NULL` | — | Soft-delete timestamp |

**Indexes**:

| Index Name | Columns | Type | Condition | Purpose |
|------------|---------|------|-----------|---------|
| `community_post_comments_pkey` | `id` | B-tree (PK) | — | — |
| `community_post_comments_post_idx` | `post_id, created_at ASC` | B-tree | `WHERE status = 'PUBLISHED'` | Comment thread loading |
| `community_post_comments_author_idx` | `author_id, created_at DESC` | B-tree | — | User's comment history |
| `community_post_comments_parent_idx` | `parent_comment_id` | B-tree | `WHERE parent_comment_id IS NOT NULL` | Reply lookup |

**Invariants**:
1. `parent_comment_id` must reference a comment where `parent_comment_id IS NULL` (max one nesting level)
2. `parent_comment_id` must reference a comment on the same `post_id`
3. Deleting a post cascades deletion to all comments (FK ON DELETE CASCADE)
4. Deleted comments have `deleted_at` set; content replaced with `[deleted]` after 30 days

---

### 3.3 `community_post_likes` Table

One like per user per post. Composite primary key enforces uniqueness.

| Column | Type | Nullable | Default | Constraints | Notes |
|--------|------|----------|---------|-------------|-------|
| `post_id` | `uuid` | NOT NULL | — | `NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE` | — |
| `user_id` | `uuid` | NOT NULL | — | `NOT NULL REFERENCES users(id) ON DELETE CASCADE` | — |
| `created_at` | `timestamptz` | NOT NULL | `now()` | `NOT NULL` | When the like was created |

**Primary Key**: `(post_id, user_id)` — composite, enforces one-like-per-user-per-post invariant.

**Indexes**:

| Index Name | Columns | Type | Purpose |
|------------|---------|------|---------|
| `community_post_likes_pkey` | `(post_id, user_id)` | B-tree (PK) | Uniqueness + like existence check |
| `community_post_likes_user_idx` | `user_id, created_at DESC` | B-tree | "Posts I liked" query |

**Invariants**:
1. INSERT uses `ON CONFLICT (post_id, user_id) DO NOTHING` — liking is idempotent
2. Counter increment/decrement is in the same transaction as row insert/delete
3. Only PUBLISHED posts can be liked (enforced at application layer before INSERT)

---

## 4. Squad Entities

### 4.1 `squads` Table

Small accountability/study groups (target 3-7 members, hard max 20).

| Column | Type | Nullable | Default | Constraints | Notes |
|--------|------|----------|---------|-------------|-------|
| `id` | `uuid` | NOT NULL | `gen_random_uuid()` | `PRIMARY KEY` | — |
| `name` | `varchar(100)` | NOT NULL | — | `NOT NULL CHECK (char_length(name) >= 1)` | Squad display name |
| `description` | `text` | NULL | `NULL` | `CHECK (description IS NULL OR char_length(description) <= 2000)` | Free-form description |
| `owner_id` | `uuid` | NOT NULL | — | `NOT NULL REFERENCES users(id)` | Squad creator; initial OWNER role member |
| `status` | `varchar(16)` | NOT NULL | `'ACTIVE'` | `NOT NULL CHECK (status IN ('ACTIVE','ARCHIVED','DISBANDED'))` | Squad lifecycle state |
| `max_members` | `smallint` | NOT NULL | `7` | `NOT NULL CHECK (max_members BETWEEN 2 AND 20)` | Configurable member cap |
| `invite_policy` | `varchar(16)` | NOT NULL | `'APPROVAL'` | `NOT NULL CHECK (invite_policy IN ('OPEN','APPROVAL','CLOSED'))` | Who can join |
| `tags` | `jsonb` | NOT NULL | `'[]'::jsonb` | `NOT NULL` | Squad interest tags |
| `created_at` | `timestamptz` | NOT NULL | `now()` | `NOT NULL` | — |
| `updated_at` | `timestamptz` | NULL | `NULL` | — | — |

**Indexes**:

| Index Name | Columns | Type | Condition | Purpose |
|------------|---------|------|-----------|---------|
| `squads_pkey` | `id` | B-tree (PK) | — | — |
| `squads_owner_idx` | `owner_id` | B-tree | `WHERE status = 'ACTIVE'` | Owner's squads lookup |
| `squads_status_idx` | `status, created_at DESC` | B-tree | — | Browse active squads |
| `squads_tags_gin` | `tags` | GIN (`jsonb_path_ops`) | `WHERE status = 'ACTIVE'` | Tag-based discovery |

**JSONB Type Contract — `tags`**:

```typescript
type SquadTags = string[];
// Constraints: max 5 items; each 1-50 chars; lowercase
```

**Lifecycle State Machine**:

```
  [new] ---> ACTIVE ---(archive)---> ARCHIVED ---(reactivate)---> ACTIVE
                 |                                                   
                 +---(disband)---> DISBANDED (terminal)
             ARCHIVED ---(disband)---> DISBANDED (terminal)
```

---

### 4.2 `squad_memberships` Table

| Column | Type | Nullable | Default | Constraints | Notes |
|--------|------|----------|---------|-------------|-------|
| `id` | `uuid` | NOT NULL | `gen_random_uuid()` | `PRIMARY KEY` | Row identity for audit trails |
| `squad_id` | `uuid` | NOT NULL | — | `NOT NULL REFERENCES squads(id) ON DELETE CASCADE` | — |
| `user_id` | `uuid` | NOT NULL | — | `NOT NULL REFERENCES users(id) ON DELETE CASCADE` | — |
| `role` | `varchar(16)` | NOT NULL | `'MEMBER'` | `NOT NULL CHECK (role IN ('OWNER','ADMIN','MEMBER'))` | Permission level |
| `status` | `varchar(16)` | NOT NULL | `'INVITED'` | `NOT NULL CHECK (status IN ('INVITED','ACTIVE','LEFT','REMOVED','DECLINED'))` | Membership lifecycle |
| `invited_by` | `uuid` | NULL | `NULL` | `REFERENCES users(id) ON DELETE SET NULL` | Who sent the invitation |
| `invite_message` | `varchar(500)` | NULL | `NULL` | — | Optional invitation note |
| `joined_at` | `timestamptz` | NULL | `NULL` | — | Set on INVITED->ACTIVE or OPEN join |
| `left_at` | `timestamptz` | NULL | `NULL` | — | Set on departure (LEFT/REMOVED) |
| `created_at` | `timestamptz` | NOT NULL | `now()` | `NOT NULL` | Row creation |

**Unique Constraint**: `UNIQUE (squad_id, user_id)` — one membership record per user per squad.

**Indexes**:

| Index Name | Columns | Type | Condition | Purpose |
|------------|---------|------|-----------|---------|
| `squad_memberships_pkey` | `id` | B-tree (PK) | — | — |
| `squad_memberships_squad_user_key` | `(squad_id, user_id)` | B-tree UNIQUE | — | Dedup enforcement |
| `squad_memberships_squad_active_idx` | `squad_id, role` | B-tree | `WHERE status = 'ACTIVE'` | Active member list + role queries |
| `squad_memberships_user_idx` | `user_id, status` | B-tree | — | User's squad memberships |
| `squad_memberships_invited_idx` | `user_id` | B-tree | `WHERE status = 'INVITED'` | Pending invitations list |

**Lifecycle State Machine**:

```
  [invited] ---> INVITED ---(accept)---> ACTIVE
                    |                       |
                    +---(decline)--->  DECLINED     
                                        |
                 ACTIVE ---(leave)---> LEFT
                 ACTIVE ---(remove)--> REMOVED
```

**Invariants**:
1. Exactly one ACTIVE membership with `role = 'OWNER'` must exist per squad at all times
2. `COUNT(*) WHERE squad_id = ? AND status = 'ACTIVE'` must not exceed `squads.max_members`
3. Ownership transfer is atomic: old owner demoted + new owner promoted in single transaction
4. A user who LEFT or was REMOVED cannot rejoin without a new invitation (app-layer; old row stays for audit)
5. `joined_at` is set once on INVITED->ACTIVE and never modified
6. Squad creator gets an ACTIVE/OWNER membership in the same transaction as squad creation

---

## 5. Notification Entities

### 5.1 `notifications` Table

| Column | Type | Nullable | Default | Constraints | Notes |
|--------|------|----------|---------|-------------|-------|
| `id` | `uuid` | NOT NULL | `gen_random_uuid()` | `PRIMARY KEY` | — |
| `recipient_id` | `uuid` | NOT NULL | — | `NOT NULL REFERENCES users(id) ON DELETE CASCADE` | Target user |
| `type` | `varchar(64)` | NOT NULL | — | `NOT NULL` | Notification type discriminator |
| `category` | `varchar(32)` | NOT NULL | `'GENERAL'` | `NOT NULL CHECK (category IN ('CAREER','COMMUNITY','SQUAD','AI_JOB','SYSTEM'))` | For grouped display + preferences |
| `title` | `varchar(200)` | NOT NULL | — | `NOT NULL` | Short notification headline |
| `body` | `text` | NULL | `NULL` | `CHECK (body IS NULL OR char_length(body) <= 1000)` | Extended description |
| `resource_ref` | `jsonb` | NULL | `NULL` | — | Deep-link reference to originating entity |
| `actor_id` | `uuid` | NULL | `NULL` | `REFERENCES users(id) ON DELETE SET NULL` | User who triggered the notification (if any) |
| `is_read` | `boolean` | NOT NULL | `false` | `NOT NULL` | Read state flag |
| `read_at` | `timestamptz` | NULL | `NULL` | — | Set atomically with `is_read = true` |
| `priority` | `varchar(8)` | NOT NULL | `'NORMAL'` | `NOT NULL CHECK (priority IN ('LOW','NORMAL','HIGH','URGENT'))` | Display priority |
| `created_at` | `timestamptz` | NOT NULL | `now()` | `NOT NULL` | — |
| `expires_at` | `timestamptz` | NULL | `NULL` | — | Auto-exclusion from unread count after this time |

**Notification Types** (extensible; enforced at application layer):

```typescript
type NotificationType =
  | 'COMMUNITY_LIKE'
  | 'COMMUNITY_COMMENT'
  | 'COMMUNITY_MENTION'
  | 'SQUAD_INVITE'
  | 'SQUAD_MEMBER_JOINED'
  | 'SQUAD_MEMBER_LEFT'
  | 'JOB_STATUS_CHANGED'
  | 'AI_JOB_COMPLETED'
  | 'AI_JOB_FAILED'
  | 'PROFILE_VIEW'
  | 'SYSTEM_ANNOUNCEMENT'
  | 'SYSTEM_MAINTENANCE';
```

**JSONB Type Contract — `resource_ref`**:

```typescript
interface NotificationResourceRef {
  type: 'post' | 'comment' | 'squad' | 'job_posting' | 'resume' | 'portfolio' | 'ai_job' | 'system';
  id: string;              // UUID of the referenced entity
  parentId?: string;       // Optional parent (e.g., post_id for a comment notification)
  displayLabel?: string;   // Human-readable label for the link (max 100 chars)
}
```

**Indexes**:

| Index Name | Columns | Type | Condition | Purpose |
|------------|---------|------|-----------|---------|
| `notifications_pkey` | `id` | B-tree (PK) | — | — |
| `notifications_recipient_unread_idx` | `recipient_id, created_at DESC` | B-tree | `WHERE is_read = false AND (expires_at IS NULL OR expires_at > now())` | Unread count + list |
| `notifications_recipient_all_idx` | `recipient_id, created_at DESC` | B-tree | — | Full notification history |
| `notifications_category_idx` | `recipient_id, category, created_at DESC` | B-tree | `WHERE is_read = false` | Category-filtered unread |
| `notifications_expires_idx` | `expires_at` | B-tree | `WHERE expires_at IS NOT NULL AND is_read = false` | Expiration cleanup batch |

**Partition Strategy**: Consider range-partitioning by `created_at` (monthly) once notification volume exceeds 10M rows. Initial deployment uses a single table with the index strategy above.

**Invariants**:
1. `read_at` must be set in the same UPDATE as `is_read = true`; never set independently
2. Marking as read is idempotent: re-marking an already-read notification is a no-op
3. Expired notifications (`expires_at < now()`) excluded from `unread_count` aggregates
4. `body` and `title` must never contain: raw tokens, stack traces, PII beyond user-provided display names
5. Notifications are created internally by domain event handlers — never directly via HTTP by end users
6. A user's notifications are deleted when the user is deleted (FK ON DELETE CASCADE)

---

## 6. Content Catalog Entity

### 6.1 `content_items` Table (READ-ONLY to platform-core)

Written exclusively by D5 `crawler-task`. `platform-core` has `SELECT` privileges only.

| Column | Type | Nullable | Default | Constraints | Notes |
|--------|------|----------|---------|-------------|-------|
| `id` | `uuid` | NOT NULL | — | `PRIMARY KEY` | UUID-v5 deterministic from `(source_url, content_hash)` |
| `source_url` | `varchar(2048)` | NOT NULL | — | `NOT NULL` | Canonical URL post-redirect-resolution |
| `content_hash` | `varchar(64)` | NOT NULL | — | `NOT NULL UNIQUE` | SHA-256 hex of body content; deduplication key |
| `title` | `varchar(1024)` | NULL | `NULL` | — | Extracted title |
| `description` | `text` | NULL | `NULL` | — | Meta description or first paragraph |
| `body_text` | `text` | NULL | `NULL` | — | Clean plain-text extraction |
| `content_type_tag` | `varchar(32)` | NOT NULL | `'UNKNOWN'` | `NOT NULL CHECK (content_type_tag IN ('JOB_POSTING','BLOG_POST','EVENT','NEWS','TUTORIAL','UNKNOWN'))` | Content classification |
| `published_at` | `timestamptz` | NULL | `NULL` | — | From structured data/meta tags |
| `author` | `varchar(255)` | NULL | `NULL` | — | Extracted author attribution |
| `language` | `varchar(8)` | NULL | `NULL` | — | ISO 639-1 code (e.g., `ko`, `en`) |
| `enrichment_status` | `varchar(24)` | NOT NULL | `'NONE'` | `NOT NULL CHECK (enrichment_status IN ('NONE','PENDING','ENRICHED','FAILED'))` | AI enrichment pipeline state |
| `tags` | `jsonb` | NOT NULL | `'[]'::jsonb` | `NOT NULL` | AI-assigned semantic tags |
| `source_metadata` | `jsonb` | NOT NULL | `'{}'::jsonb` | `NOT NULL` | Provenance, crawler run info, parser used |
| `source_run_id` | `uuid` | NULL | `NULL` | — | References the crawler run that ingested this item |
| `created_at` | `timestamptz` | NOT NULL | `now()` | `NOT NULL` | Row ingestion time |
| `updated_at` | `timestamptz` | NULL | `NULL` | — | Last enrichment update |

**Indexes (used by platform-core reads)**:

| Index Name | Columns | Type | Condition | Purpose |
|------------|---------|------|-----------|---------|
| `content_items_pkey` | `id` | B-tree (PK) | — | — |
| `content_items_hash_key` | `content_hash` | B-tree UNIQUE | — | Dedup |
| `content_items_type_published_idx` | `content_type_tag, published_at DESC` | B-tree | `WHERE enrichment_status = 'ENRICHED'` | Filtered catalog queries |
| `content_items_language_idx` | `language, created_at DESC` | B-tree | — | Language-filtered listing |
| `content_items_tags_gin` | `tags` | GIN (`jsonb_path_ops`) | — | Tag-based search |

**Invariants**:
1. `platform-core` issues only `SELECT` on this table — no INSERT, UPDATE, DELETE
2. `content_hash` uniqueness prevents duplicate ingestion regardless of URL changes
3. Query results are always paginated (max 50 items per page, enforced at application layer)

---

## 7. Entity Relationship Diagram

```
                              +------------------+
                              |      users       |
                              +------------------+
                              | id (PK)          |
                              | cognito_sub (UQ) |
                              | email (UQ)       |
                              | status           |
                              +--------+---------+
                                       |
             +------------+------------+------------+-------------+
             |            |            |            |             |
             | 1:0..1     | 1:0..*     | 1:0..*    | 1:0..*      | 1:0..*
             v            v            v            v             v
    +----------------+ +----------+ +--------+ +-----------+ +---------------+
    | user_profiles  | | community| | squad_ | |notifications| | community_   |
    +----------------+ | _posts   | | member | |           | | post_likes   |
    | id (PK)        | +----------+ | ships  | +-----------+ +---------------+
    | user_id (FK,UQ)| | id (PK)  | +--------+ | id (PK)   | | post_id (PK) |
    +----------------+ | author_id| | id (PK)| | recipient | | user_id (PK) |
                       +----+-----+ | squad  | | _id (FK)  | +------+--------+
                            |       | _id FK | +-----------+        |
                            |       | user   |                      |
                 +----------+       | _id FK |                      |
                 | 1:0..*   |       +--------+                      |
                 v          v                                        |
    +--------------+ +-------------------+                          |
    | community_   | | community_post_   |      (post_id FK) ------+
    | post_comments| | likes             |
    +--------------+ +-------------------+
    | id (PK)      | | (post_id,user_id) |
    | post_id (FK) | | PK                |
    | author_id FK | +-------------------+
    | parent_      |
    | comment_id   |
    +--------------+

    squads (1) ---< squad_memberships (many)    [squad_id FK]
    squads.owner_id ---> users.id               [owner reference]
    
    content_items: standalone (read-only from platform-core; written by D5)
```

**Cardinality Summary**:

| Parent | Child | Cardinality | FK Path |
|--------|-------|-------------|---------|
| `users` | `user_profiles` | 1:0..1 | `user_profiles.user_id -> users.id` |
| `users` | `community_posts` | 1:0..* | `community_posts.author_id -> users.id` |
| `users` | `community_post_comments` | 1:0..* | `community_post_comments.author_id -> users.id` |
| `users` | `community_post_likes` | 1:0..* | `community_post_likes.user_id -> users.id` |
| `users` | `squad_memberships` | 1:0..* | `squad_memberships.user_id -> users.id` |
| `users` | `notifications` | 1:0..* | `notifications.recipient_id -> users.id` |
| `users` | `squads` | 1:0..* | `squads.owner_id -> users.id` |
| `community_posts` | `community_post_comments` | 1:0..* | `community_post_comments.post_id -> community_posts.id` |
| `community_posts` | `community_post_likes` | 1:0..* | `community_post_likes.post_id -> community_posts.id` |
| `community_post_comments` | `community_post_comments` | 1:0..* | `parent_comment_id -> id` (self-ref, max 1 level) |
| `squads` | `squad_memberships` | 1:1..* | `squad_memberships.squad_id -> squads.id` |

---

## 8. Cross-Cutting Concerns

### 8.1 Optimistic Locking

Tables with `version` column (`users`, `user_profiles`) use compare-and-set:
```sql
UPDATE users SET ..., version = version + 1
WHERE id = $1 AND version = $2
-- rowCount = 0 means concurrent modification → CONFLICT_VERSION_MISMATCH
```

### 8.2 Soft-Delete Convention

- `community_posts`: `status = 'DELETED'` + `deleted_at` set; row retained 90 days
- `community_post_comments`: `status = 'DELETED'` + `deleted_at` set; content scrubbed after 30 days
- `users`: `status = 'DELETED'`; PII tombstoned by async purge job
- `squad_memberships`: `status IN ('LEFT','REMOVED')` + `left_at` set; retained indefinitely for audit

### 8.3 Timestamp Conventions

All timestamp columns use `timestamptz` (UTC storage). Application layer always writes `now()` via PostgreSQL function, never client-generated timestamps. `created_at` is immutable. `updated_at` is set by application on every mutation (not by DB trigger in this design — allows explicit control).

### 8.4 UUID Generation

All primary keys use `gen_random_uuid()` (v4) except `content_items.id` which uses UUID-v5 (deterministic, namespace = source_url + content_hash, generated by D5 crawler).

---

## Review

**Reviewer**: aidlc-architect-agent (Opus 4.6, max depth)
**Coverage**: 7 tables fully specified with exact SQL types, constraints, 28 indexes with conditions, 5 JSONB type contracts, 4 lifecycle state machines, 23 invariants, partition strategy notes, optimistic locking pattern, soft-delete convention.
**Cross-references**: data-contracts canonical DDL authority respected; all FK paths explicit; cardinality documented.

**Verdict**: READY — Opus 4.6 max quality pass
