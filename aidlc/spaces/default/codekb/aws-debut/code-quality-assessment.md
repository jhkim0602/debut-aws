# AWS Debut Code Quality Assessment

## Assessment Status

- **OBSERVED**: This assessment is based on static repository evidence at commit `1fef80ca1bb9ce25f8d6ac4087defadcb77ef652`.
- **UNVERIFIED**: No build, type check, lint, test, coverage, security scan, deployment, performance test, accessibility test, visual regression, or end-to-end flow was executed.
- Test-file and test-method counts are inventory only; they are not pass-rate or coverage claims.
- Existing implementation quality is explicitly not assumed correct. Approved UI/UX and intended features remain protected while unsafe, incomplete, deprecated, or dead implementation is classified for later decisions.

## Quality Summary

| Dimension | Static finding | Assessment |
|---|---|---|
| Product regression protection | 62 pages, but no committed complete visual/E2E baseline | Degraded for modernization safety |
| Type/lint gates | Strict TypeScript and ESLint evidence; Next build ignores type/lint errors | Degraded enforcement |
| Unit tests | Web and FastAPI tests exist | At risk; execution and coverage unverified |
| Real-time/batch tests | No workspace-server or crawler tests found | Degraded |
| Coverage | No committed coverage config/report found | Unknown |
| CI/CD | No committed CI workflow found | Degraded |
| Reproducible builds | Multiple roots, dual/drifting lock representations, no root orchestrator | At risk |
| Architecture boundaries | Mixed UI/BFF/data/provider concerns and shared schema ownership | At risk |
| Security | Several explicit identity/auth/room/admin concerns | Degraded |
| Observability/recovery | No centralized traces, dependency health, backup/restore automation | Degraded |
| Documentation | README/config exist; referenced QA/performance reports are absent | At risk |

## Automated Test Inventory

### `web`

- **OBSERVED**: 14 `.test.ts` files containing 49 `node:test` cases.
- **OBSERVED**: Package scripts expose only two narrow `tsx`-driven test selections rather than a single comprehensive suite.
- **OBSERVED**: No Playwright or Cypress suite and no coverage configuration/report were found.
- **UNVERIFIED**: Pass/fail/skip results, browser behavior, database/provider isolation, flakiness, and line/branch coverage.

### `ai-interview`

- **OBSERVED**: 9 Python `unittest` files containing 119 test methods.
- **OBSERVED**: A large voice-runtime test file is approximately 2,650 lines.
- **UNVERIFIED**: Discovery completeness, execution under Python 3.13.7, provider mocking, database isolation, race behavior, and coverage.

### `workspace-server`

- **OBSERVED**: No automated test files or test script were found.
- Missing risk coverage includes handshake identity, membership authorization, event payloads, callback envelopes, room isolation, Yjs synchronization/awareness, reset/flush, persistence failures, reconnect, ordering, duplicate handling, and multi-instance behavior.

### `crawler`

- **OBSERVED**: No automated test files were found.
- Missing risk coverage includes source parsing, deduplication, normalization, enrichment, retries, idempotency, partial batches, quota/errors, JSON corruption, and database writes.

## Static Quality Controls

| Workload | Control evidence | Gap |
|---|---|---|
| `web` | Strict TypeScript config; ESLint; Next build script | `ignoreBuildErrors` and ignored lint failures allow red checks into builds; React strict mode disabled |
| `ai-interview` | Pydantic/runtime typing and unittest | No Ruff, Black, mypy, or coverage configuration |
| `workspace-server` | Strict TypeScript config | No build, lint, or test script |
| `crawler` | Python project/lock metadata | No formatter, linter, type checker, test, or coverage config |
| Root | Git repository and documentation | No committed CI, root build/test orchestration, Docker, or IaC |

**UNVERIFIED**: The tools may be run externally, but no committed evidence was found.

## Maintainability and Technical Debt

### Complexity and Concentration

- **OBSERVED**: `web/lib/career-portfolios.ts` is approximately 3,802 lines.
- **OBSERVED**: A documentation view is approximately 3,489 lines.
- **OBSERVED**: Several other files are approximately 1,000–2,650 lines, including portfolio render/editor, voice runtime tests, FastAPI `llm_gemini.py`, and Yjs/voice modules.
- **OBSERVED**: 87 TODO markers were found.
- **OBSERVED**: 163 suppressions or `as any` uses occur across 58 files.
- **Assessment**: These are hotspot signals, not automatic defects. Split/refactor only by responsibility and verified behavior, not line count alone.

### Cross-Cutting Duplication

- Authentication, validation, authorization, and error handling are distributed across route/event handlers.
- Prisma, Supabase, psycopg, raw SQL, and startup DDL create multiple persistence patterns.
- `web` and workspace-server Prisma schemas drift.
- Multiple Google AI SDK generations coexist, and crawler/FastAPI use different lines.
- npm/pnpm and pyproject/requirements representations drift.

### Reliability Signals

- **OBSERVED**: Next builds can ignore type and lint errors.
- **OBSERVED**: A JSON file repository swallows parse/read errors.
- **OBSERVED**: FastAPI performs schema DDL at process startup.
- **OBSERVED**: Database pooling is optional rather than a consistently proven default.
- **OBSERVED**: Some notification behavior is fire-and-forget.
- **UNVERIFIED**: Actual failure frequency, data loss, race behavior, retry success, and production impact.

## Security and Privacy Assessment

These are evidence-backed risks requiring design and runtime validation, not exploit-confirmation claims.

| Finding | Static status | Severity input | Classification |
|---|---|---|---|
| FastAPI trusts `x-user-id` without observed cryptographic Supabase-token verification | **OBSERVED** | High | Replace/refactor identity contract |
| `/admin/*` health/session/debug surfaces lack observed admin authentication | **OBSERVED** | High | Secure/replace or remove after consumer check |
| Next interview LiveKit token route accepts arbitrary room/identity concern | **OBSERVED** | High | Replace/refactor authorization |
| Socket.IO origin is permissive and identifiers are client asserted | **OBSERVED** | High | Replace/refactor handshake |
| Chat/board membership is not consistently bound to socket identity | **OBSERVED** | High | Refactor per-event authorization |
| Non-`doc:*` Yjs rooms can bypass document-token check | **OBSERVED** | High | Refactor room policy |
| Internal shared secret lacks observed rotation/audience/replay design | **OBSERVED** | High | Replace/refactor service trust |
| No consistent rate/request-limit layer found | **OBSERVED absence** | High availability/abuse risk | Add after measurable NFR design |
| RLS/live environment behavior | **UNVERIFIED** | High | Compare live DB with source policies |

Only synthetic data is allowed. Actual personal data, interview audio/transcripts, resumes, email, or chat data must not enter verification or migration rehearsal.

## Dead, Deprecated, and Incomplete Evidence

Potential dispositions remain reversible:

| Evidence | Current classification | Required proof before disposition |
|---|---|---|
| Next/FastAPI chat, analyze, and portfolio-chat return 410 | Removal candidate | Confirm all UI, external, and historical consumers |
| FastAPI LiveKit route returns 501 | Replace or removal candidate | Decide intended media contract and caller use |
| Parser-test page | Removal/developer-tool candidate | Confirm route/UI baseline and ownership |
| Workspace mock auth | Removal candidate | Confirm environment use and replacement auth |
| Board gateway with no observed web consumer | Removal candidate | Runtime/client telemetry or full consumer search |
| Deprecated shims | Removal candidate | Contract compatibility and migration evidence |

No source deletion is authorized during Reverse Engineering.

## Documentation and Delivery Assessment

- **OBSERVED**: Repository and workload README/configuration files exist.
- **OBSERVED**: README references QA and performance Markdown reports that are absent.
- **OBSERVED**: Documentation describes git-hook deployment behavior without a committed CI pipeline.
- **OBSERVED**: `web` documentation references pnpm while a package lock and npm scripts are committed.
- **OBSERVED**: Vercel and Render configuration exists; no AWS implementation or IaC exists.
- **UNVERIFIED**: External CI/CD, dashboards, runbooks, backups, environments, or deployment protections may exist outside the repository.

## Retain, Refactor, Replace, Removal Inputs

- **Retain**: Verified product behavior and useful test intent; keep the 62-page UI contract protected.
- **Refactor**: Enforce build checks, centralize cross-cutting policies, split hotspots by responsibility, establish one schema authority, add observability and reproducible orchestration.
- **Replace**: Unsafe identity/auth mechanisms, silent-error paths, runtime DDL, or provider paths that cannot meet verified contracts.
- **Removal candidate**: Confirmed dead/deprecated/mock/test-only/incomplete code after consumer and baseline review.
- **Do not assume**: A static passing-looking code path is correct, secure, or required.

## Required Quality Baseline

1. Run clean builds, type checks, linters, and every discoverable test; record totals, failures, skips, duration, and environment.
2. Capture all 62 pages at approved viewports and states with visual and interaction baselines; prove route-set difference zero.
3. Add representative synthetic-data E2E and contract probes for auth/profile, interview HTTP/WS, collaboration Socket.IO/Yjs, and crawler ingestion.
4. Compare live synthetic-data DB/RLS/functions/buckets/indexes with every source schema/migration mechanism.
5. Verify deployed boundaries and repeat the security assessment with actual gateway/origin/network controls.
6. Establish coverage targets and CI enforcement in later requirements/design; do not report the org default 80% as currently achieved.
