**Collaborator:** aidlc-developer-agent

## Contribution

### Fixed constraints

- **[Fixed]** Approved UI/UX and intended feature behavior are the protected contract; current implementation details are not. Code must therefore be classified independently as **retain, refactor, replace, or removal candidate**, and known defects, incomplete or unsafe paths, and dead legacy must not be promoted into target requirements.
- **[Fixed]** Development, tests, migration rehearsals, and demonstrations use synthetic data only. EKS and Kubernetes-specific implementation are excluded.
- **[Fixed]** Replaced legacy must leave the active source/deployment tree after its consumer, migration, rollback, and equivalence evidence is approved; the transition baseline belongs in a Git tag or archive branch.
- **[Fixed]** Portfolio value does not justify a forced microservice split, repository-wide style rewrite, or new abstraction without a demonstrated boundary, failure mode, or verification benefit.

### Evidence-backed findings

- **Naming and tool authority:** `web/tsconfig.json` enables strict TypeScript and `web/.eslintrc.json` provides a minimal Next.js rule base, but `web/next.config.mjs` allows builds to ignore type and lint failures and no Prettier configuration is present. `workspace-server/tsconfig.json` is strict but its `package.json` has no build, lint, or test script. The Python roots use idiomatic snake-case files but have no committed Ruff, Black, mypy, or coverage configuration. These are **observed, inconsistent local conventions**, not an affirmed cross-repository style.
- **File and layer organization:** the Next.js App Router commonly combines authentication, input parsing, persistence, business decisions, and response serialization in route handlers; FastAPI shows partial API/schema/domain/runtime/repository separation; `workspace-server` uses gateway/service modules but still accepts transport payload identities directly; the crawler has app/common/shared separation. A single physical folder pattern should not be imposed across all four runtimes. The useful convergence point is explicit feature ownership and stable boundary contracts.
- **Error handling:** error behavior is inconsistent across boundaries. Next.js handlers return raw `{error}`, `{success:false,error}`, domain objects, and sometimes `error.message` on HTTP 500; `crawler/src/common/storage/json_repo.py` converts every read/parse failure into an empty list; Python and TypeScript contain broad or empty catch paths; FastAPI uses `detail`; Socket.IO callbacks use `{success,data}` or `{success,error}`. Silent fallback can turn corruption or dependency failure into valid-looking empty state, while raw exception messages can leak internals.
- **Boundary contracts:** the codebase has at least four contract families—browser/Next HTTP, Next/FastAPI HTTP and WebSocket, browser/Socket.IO/Yjs, and shared PostgreSQL/provider adapters. Their request validation, principal propagation, error taxonomy, timeout/retry behavior, versioning, and correlation identifiers are not governed by one observable contract. The `web` Prisma schema/migrations, lagging `workspace-server` schema, FastAPI startup DDL, and crawler SQL also show that schema ownership is unresolved.
- **Refactoring signals:** very large modules, 163 suppressions or `as any` uses, distributed cross-cutting logic, duplicate SDK lines, and multiple dependency authorities identify risk hotspots; line count or stylistic difference alone is not a deletion or rewrite trigger. Refactor by reason-to-change behind characterization, contract, visual, and E2E baselines.
- **Disposition evidence:** 410/501 handlers, mock auth, deprecated shims, and apparently unconsumed gateways remain removal candidates until callers and intended behavior are checked. Long-lived voice and collaboration runtimes may justify separate processes, but that does not protect their current identity, error, persistence, or provider implementations.

### Recommended practices for human affirmation

- Adopt one formatter, linter, type checker, dependency authority, and executable check command **per workload/language**, with a measured warning-to-error ratchet rather than a broad style-only rewrite.
- Validate external input once at each HTTP, WebSocket, Socket.IO/Yjs, CLI, and persistence boundary; convert it to typed internal data; map expected domain failures and unexpected failures to a documented transport-specific envelope without exposing raw exceptions.
- Require errors to be explicit: no silent catch, empty-state substitution, or fire-and-forget loss unless the fallback is named, observable, tested, and contractually safe. Preserve causal context and correlation IDs at operation boundaries.
- Organize new and substantially changed code by feature/domain within each workload, separating transport handlers, use-case/domain logic, persistence, and external-provider adapters only where the boundary has distinct tests or change reasons. Avoid repository-pattern, event-bus, or microservice abstractions for simple local CRUD.
- Establish one migration authority and schema contract. Any follower schema should be generated/validated from that authority or removed; runtime DDL should migrate to versioned, rehearsed migrations with rollback and synthetic-data integrity checks.
- Treat internal HTTP, WebSocket, Socket.IO/Yjs events, provider ports, and database schemas as versioned contracts with shared/generated schemas where practical. Contract tests should cover success, validation, authorization, timeout, retry/idempotency, and incompatible-version behavior.
- Keep classification reversible: **retain** verified product behavior and justified process roles; **refactor** mixed responsibilities and duplicated cross-cutting policy; **replace** unsafe boundary implementations only after an equivalence POC and rollback plan; **remove** confirmed dead legacy only after consumer proof.

### Human decisions still needed

1. Choose the TypeScript formatter/import-export policy and the Python formatter, linter, and type-checker set; decide the baseline ratchet and whether warnings block.
2. Choose the expected-failure convention per language (typed exceptions, `Result`, or a documented hybrid) and the canonical HTTP/WebSocket/Socket.IO error envelope and error-code taxonomy.
3. Name the migration/schema authority and decide whether the `workspace-server` follower schema is generated, narrowed, or removed, plus when FastAPI startup DDL exits the runtime path.
4. Confirm target ownership boundaries for `web`, `ai-interview`, `workspace-server`, and `crawler`; decide which existing process boundaries remain, consolidate, or become adapters without changing protected behavior.
5. Approve disposition criteria for 410/501, mock, deprecated, and apparently unconsumed surfaces after runtime consumer tracing; do not turn their current presence or absence into a product decision.

## Positions

- **AGREE:** The lead draft correctly separates fixed baselines, evidence-based candidates, and human decisions; this prevents repository accidents from becoming affirmed practice.
- **AGREE:** Broad style-only rewrites should wait for protected UI, contract, and test baselines, and large files should be split by responsibility and risk rather than line count alone.
- **AGREE:** One tool authority per workload and blocking quality checks are appropriate target practices, provided enforcement begins from a measured baseline instead of assuming the current tree is green.
- **OBJECT:** The current Code Style draft is too general on error and boundary contracts; it should explicitly prohibit silent failure and raw exception leakage and require typed validation plus stable transport-specific error mapping if the human affirms those rules.
- **OBJECT:** “Single product with four workload roots” must not be interpreted as one framework, one folder convention, or a mandatory microservice/monorepo redesign. Shared contracts and a lightweight root verification entry point are sufficient until Application Design proves a stronger boundary.
- **OBJECT:** Recommended `Result`/exception, module-layout, schema-authority, and legacy-disposition rules are not hard constraints yet. They belong in `discovered-rules.md` only after the human selects them during the interview.
