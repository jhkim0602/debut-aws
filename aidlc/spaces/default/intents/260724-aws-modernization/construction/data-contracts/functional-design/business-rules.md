# Business Rules — data-contracts (Bolt 01: Walking Skeleton Minimal)

## Upstream Coverage
- Consumes: unit-of-work.md §UoW-01, requirements.md §FR-IAM §FR-DAT, components.md §U7, component-methods.md §schema-authority, services.md §data-contracts

## 1. Schema Authority Rules

**BR-DC-01 Single DDL Authority**
No other UoW or runtime service may issue `CREATE TABLE`, `ALTER TABLE`, or `DROP TABLE` SQL. All structural changes must be made in `packages/data-contracts/src/schema/` and applied via `drizzle-kit generate` + `drizzle-kit migrate`.
- Violation check: CI lint step confirms no raw DDL string in `platform-api/`, `interview-runtime/`, or `ai-job-worker/`.

**BR-DC-02 Migration Sequence Immutability**
Once a numbered migration file (e.g. `0001_create_users.sql`) is committed to `main`, its content must never be modified. Schema corrections require a new numbered migration.

**BR-DC-03 No Runtime DDL**
Application startup code must not execute schema mutations. Migrations are run by the `drizzle-kit migrate` CLI or the deployment pipeline, never inside application `bootstrap()`.

## 2. Identity Mapping Rules

**BR-DC-04 Cognito Sub Uniqueness**
`users.cognito_sub` has a UNIQUE constraint. The `platform-core` AuthAdapter issues an upsert keyed on `cognito_sub` at login. Duplicate sub values are rejected at the DB level and must surface as a 409 Conflict at the API.

**BR-DC-05 Email Uniqueness**
`users.email` has a UNIQUE constraint. If a Cognito account changes its email, the upsert must update the stored email. Duplicate email during insert is a DB constraint error surfaced as 409 Conflict.

**BR-DC-06 Internal ID is the FK Anchor**
All cross-table foreign keys reference `users.id` (UUID), never `users.cognito_sub`. External systems (Cognito callbacks, HTTP headers) always provide `cognito_sub`; `platform-core` resolves it to `id` before persisting related rows.

## 3. Profile Rules

**BR-DC-07 One Profile per User**
The `UNIQUE(user_id)` constraint on `user_profiles` enforces a 1:1 relationship. `platform-core` may upsert a profile row but must never insert a second row for the same `user_id`.

**BR-DC-08 JSONB Default Non-Null**
`skills` and `social_links` columns have `default '[]'` and `default '{}'` respectively at the DB level. Application code must never write `null` to these columns. API input validation must reject null and coerce an absent value to the empty collection.

**BR-DC-09 Skills Array Bounds**
`skills`: each element is a non-empty string ≤ 64 characters; maximum 50 elements. Elements exceeding either bound are rejected at the API boundary with a 422 Unprocessable Entity response.

**BR-DC-10 Social Links Bounds**
`social_links`: maximum 20 key-value pairs. Keys are platform slugs (lowercase alphanumeric, hyphens allowed, max 32 chars). Values are non-empty URL strings (must pass basic URL format check). Invalid entries are rejected at the API boundary with a 422 response.

## 4. Timestamp Rules

**BR-DC-11 created_at is Immutable**
`created_at` is set by `defaultNow()` at INSERT time and must never be updated by application code.

**BR-DC-12 updated_at is Explicit**
Application code (service layer) is responsible for setting `updated_at` on every UPDATE. It is not managed by a DB trigger in this schema. A missing `updated_at` on a row that has been updated is a defect.

## 5. Constraint Validation Pass/Fail Criteria

| Rule | Pass | Fail |
|------|------|------|
| BR-DC-01 | `grep -r "CREATE TABLE\|ALTER TABLE" packages/{platform-api,interview-runtime,ai-job-worker}` returns no matches | Any match found |
| BR-DC-04 | Duplicate cognito_sub insert returns DB unique violation | No violation thrown |
| BR-DC-07 | Second profile insert for same user_id returns DB unique violation | No violation thrown |
| BR-DC-08 | SELECT skills FROM user_profiles returns `[]` when not set | Returns NULL |
| BR-DC-09 | POST /profile with 51 skills returns HTTP 422 | Request accepted |

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY (gate: false — per-unit iteration, no gate required at this step)
