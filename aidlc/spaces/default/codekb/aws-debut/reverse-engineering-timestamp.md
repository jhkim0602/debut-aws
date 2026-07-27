# AWS Debut Reverse Engineering Freshness Record

## Scan Identity

| Field | Value |
|---|---|
| Repository | `/Users/junghwan/Desktop/aws-debut` |
| Repository name | `aws-debut` |
| Commit | `1fef80ca1bb9ce25f8d6ac4087defadcb77ef652` |
| Developer scan timestamp | `2026-07-24T11:41:51Z` |
| Synthesis date | `2026-07-24` |
| Active AI-DLC space | `default` |
| Active intent | `260724-aws-modernization` |
| Project type | Brownfield |
| Scope/depth | Enterprise / Comprehensive |
| CodeKB directory | `aidlc/spaces/default/codekb/aws-debut/` |

## Evidence Status

- **OBSERVED**: Static repository contents, configuration, manifests, lockfiles, schemas, migrations, route/event declarations, tests, and deployment descriptors were inspected.
- **UNVERIFIED**: Builds, package installation, type checks, linters, tests, coverage, local or deployed runtime behavior, external providers, network boundaries, environment variables, secret validity, live database/RLS state, performance, accessibility, backup/restore, and CI/CD execution were not exercised.
- No secret values were read or recorded.
- No product source was modified by Reverse Engineering.

## Included Scope

**OBSERVED** scan scope:

- Repository root coordination and documentation.
- `web`: Next.js UI/BFF, components, libraries, API routes, Supabase/Prisma integration, migrations, tests, and Vercel configuration.
- `ai-interview`: FastAPI APIs, schemas, database/repository code, interview/report/runtime/transcript/provider layers, tests, and Render configuration.
- `workspace-server`: Socket.IO, Yjs, persistence bridge, schema, package metadata, and Render configuration.
- `crawler`: Technology-blog and developer-event Python/SQL/schema pipelines, CLIs, dependency metadata, and diagnostics.
- Relevant project documentation and configuration used to identify build/deployment and dependency relationships.

## Excluded from Application Counts

**OBSERVED** count exclusions:

- `.agents`
- `.codex`
- `aidlc`
- `.git`
- `node_modules`
- `.next`
- caches
- vendored/generated dependency trees

These framework/runtime directories remain part of the repository but were not counted as product application code.

## Static Inventory Snapshot

| Item | Observed count/state |
|---|---|
| `web` code/schema/migration files | 717 |
| `web` TS/TSX files | 669 |
| Non-API page files | 62 |
| `/api` route files/method exports | 124 / 161 |
| Total HTTP route files/method exports including auth callback | 125 / 162 |
| `web` component TS/TSX files | 309 |
| `web` library TS files | 100 |
| `ai-interview` Python files/app modules/test files | 72 / 55 / 9 |
| FastAPI endpoints | 23 HTTP + 1 WebSocket |
| `workspace-server` source/schema files | 12 |
| `crawler` Python/SQL/schema files | 25 |
| `web` Prisma schema | 61 models / 11 enums |
| `workspace-server` follower schema | 37 models / 9 enums |
| `web` migration directories/SQL files | 31 / 31 |
| Automated-test inventory | `web`: 14 files/49 cases; FastAPI: 9 files/119 methods; workspace/crawler: none found |

Counts are **OBSERVED** static evidence. Runtime inclusion and test results are **UNVERIFIED**.

## Governing Constraints at Scan Time

1. The approved 62-page UI/UX and intended-feature contract is protected until runtime baseline approval.
2. Current implementation quality is not assumed correct.
3. Unsafe, incomplete, deprecated, dead, or apparently unused behavior is documented as retain/refactor/replace/removal-candidate input, not promoted to intended requirements.
4. Only synthetic data may be used.
5. EKS and Kubernetes-specific resources, Helm, add-ons, and pipelines are excluded.
6. Reverse Engineering makes no irreversible deletion or replacement decision.

## Freshness and Re-Scan Triggers

This CodeKB snapshot should be treated as stale when any of the following occurs:

- Repository HEAD differs materially from the recorded commit.
- Routes, events, schemas, migrations, package manifests, lockfiles, provider adapters, deployment descriptors, or trust boundaries change.
- A runtime baseline supplies evidence that contradicts static interpretation.
- Live database/RLS or deployed environment inventory becomes available.
- Removal/replacement candidates gain or lose consumers.

On re-scan, update all nine artifacts together so counts, relationships, classifications, and this freshness marker remain consistent.

## Next Verification Checkpoint

Before product modernization changes:

1. Run builds/tests and capture objective results.
2. Capture and approve all 62 page routes and state/viewport variants.
3. Verify deployed/environment/auth/network boundaries.
4. Compare live synthetic-data database/RLS objects with Prisma, migrations, runtime DDL, and crawler SQL.
5. Exercise representative HTTP, WebSocket, Socket.IO, Yjs, and crawler flows using synthetic data only.
