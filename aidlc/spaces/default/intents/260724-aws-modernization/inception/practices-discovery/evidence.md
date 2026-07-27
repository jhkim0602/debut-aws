# Practices Discovery Evidence

## Scope and Method

- Brownfield project; Practices Discovery ran at Comprehensive depth and Comprehensive test strategy against commit `1fef80ca1bb9ce25f8d6ac4087defadcb77ef652`.
- Static repository and Git evidence identifies current-state facts and risks, not correct behavior or intended practice. Approved UI/UX and intended functions are protected; code is classified separately as retain, refactor, replace, or removal candidate.
- Existing tests, deployment files, README claims, and code paths were not treated as proof that a control works. Runtime, external platform, and deployed-environment claims remain unverified unless explicitly noted.

## Participants and Evidence Reviewed

- **Lead — `aidlc-pipeline-deploy-agent`:** inspected all six CodeKB consumes, Git history and branch visibility, build/test scripts, lint/type settings, lockfiles, Vercel/Render manifests, and absent repository-owned CI, AWS IaC, promotion, health, and rollback evidence. It drafted the branching, CI/CD, environment, provenance, staging, approval, and rollback practices.
- **Support — `aidlc-quality-agent`:** inspected the observed 14 TypeScript test files/49 `node:test` cases, nine Python test files/119 `unittest` methods, absent `workspace-server` and crawler suites, absent measured coverage/browser baselines, ignored Next.js build checks, and the protected 62-route contract. It required cost-tiered gates, per-workload coverage, focused E2E, staged browser expansion, bounded quarantine, and evidence that tests do not preserve known defects.
- **Support — `aidlc-developer-agent`:** inspected strict TypeScript settings, missing formatter and Python quality authorities, mixed handler responsibilities, inconsistent HTTP/WebSocket/Socket.IO errors, silent fallbacks, schema drift/runtime DDL, large and suppressed hotspots, and 410/501/mock/deprecated candidates. It required explicit boundary contracts, one migration authority, language-idiomatic structure, and evidence-based legacy disposition.
- **Support — `aidlc-devsecops-agent`:** inspected the absence of committed SAST/DAST, secret/dependency/license/SBOM/IaC/image controls; fragmented dependency authorities; partial secret hygiene; unverified deployment protections; and identity, authorization, room, and service-trust risks. It required GitHub Actions with AWS OIDC, least privilege, build-once provenance, severity ratchets, staging DAST where applicable, objective health gates, and rehearsed rollback.

## Six Declared Brownfield Consumes

| Consume | Integrated evidence | Status |
|---|---|---|
| `aidlc/spaces/default/codekb/aws-debut/code-structure.md` | Four workload roots; 62 pages; 124 `/api` route files; duplicated schema mechanisms; large/suppressed hotspots; 410/501/mock/deprecated removal candidates; no root orchestration | Static inventory observed; reachability and build inclusion unverified |
| `aidlc/spaces/default/codekb/aws-debut/technology-stack.md` | Next.js/React/TypeScript, FastAPI/Python, Socket.IO/Yjs, crawler CLIs, npm/uv and drifted authorities, Vercel/Render configuration, no committed AWS implementation or IaC | Configuration observed; install/build/runtime/provider behavior unverified |
| `aidlc/spaces/default/codekb/aws-debut/dependencies.md` | Shared PostgreSQL and identity trust boundaries, schema and package-manager drift, provider fan-out, missing consistent timeout/retry/idempotency, silent/fallback risks | Static coupling observed; runtime failure behavior unverified |
| `aidlc/spaces/default/codekb/aws-debut/code-quality-assessment.md` | Partial web/FastAPI tests, no measured coverage, no real-time/crawler suites, ignored type/lint build failures, no committed CI, security/reliability gaps | Presence/absence observed; no check was executed |
| `aidlc/spaces/default/codekb/aws-debut/architecture.md` | Hybrid distributed current state, shared data and trust boundaries, authentication/profile sequence, protected 62-page contract, target architecture open, EKS excluded | Static relationships observed; deployment topology and controls unverified |
| `aidlc/spaces/default/codekb/aws-debut/business-overview.md` | Approved UI/UX and intended journeys, four capability workloads, synthetic-data-only constraint, reversible disposition model, baseline required before product change | Protected contract and recorded constraints accepted |

## Repository and Git Findings

- `main` is the only visible local/remote branch. Two commits by one author, both named `first commit`, provide no reliable evidence of historical review, branch lifetime, merge style, release cadence, or team convention.
- No committed `.github/workflows`, CodeBuild buildspec, root build/test orchestrator, AWS IaC, SAST/DAST, secret/dependency/license/SBOM gate, promotion protection, deployment-health record, or rollback automation was found.
- Vercel and Render files prove intended build/start configuration only. README auto-deploy claims, external settings, protection rules, cadence, health, and rollback remain unverified.
- Current coverage is unknown. Existing test counts and strict compiler settings do not prove green execution, while Next.js currently permits lint/type failures through its build and two workloads have no observed automated suites.

## Eight Human Interview Decisions

1. **Risk-based review:** human review is mandatory for security, infrastructure, database, shared-contract, and production-like changes; lower-risk fallback requires a separate Codex reviewer context plus all CI; direct-to-`main` is emergency recovery only.
2. **Walking Skeleton:** the first slice is authentication/profile and must demonstrate UI → API → database → AWS staging → observability → rollback, then leave a result report for human approval.
3. **Testing:** use a risk-based hybrid, parallelize feature and test work, separate fast pull-request gates from heavy staging gates, target at least 80% line coverage per workload, and prevent changed-code regression.
4. **UI regression:** start with the complete route inventory and approved desktop/mobile baseline; block critical Chromium flows on pull requests and expand browsers/accessibility at staging and release; quarantine expires within one sprint and is owned and traceable.
5. **CI/security:** use GitHub Actions and AWS OIDC; TypeScript uses Prettier/ESLint/`tsc`, Python uses Ruff/mypy; scan secrets, SAST, dependencies/licenses, and SBOM; block new Critical/High findings and ratchet accepted debt; activate IaC/image scans only when those artifacts exist.
6. **Production-like approval:** the project owner verifies independent review, green CI, staging smoke/security health, and migration/rollback evidence; critical failure stops or rolls back; emergency bypass is auditable and reviewed afterward.
7. **Error and structure:** validate boundary inputs, use stable transport-specific error codes/envelopes and trace IDs, permit only observable tested fallbacks, and retain language-idiomatic physical structure organized by feature/domain responsibility.
8. **Schema and legacy:** Application Design selects one migration authority, follower schemas are generated/validated or removed, runtime DDL becomes versioned migration, and legacy exits active source/deployment only after consumer, equivalence, migration, and rollback evidence is approved.

The consolidated answer set was explicitly confirmed with `Looks correct`.

## Remaining Uncertainty

- The actual clean-install, build, lint, type, test, coverage, visual, accessibility, security, performance, migration, deployment, smoke, and rollback results have not yet been produced.
- External GitHub, Vercel, Render, Supabase, DNS, AWS, provider, and deployment-history configuration remains unverified.
- Application Design must still select target workload boundaries, AWS services, the concrete single migration authority, follower-schema disposition, deployment strategy per workload, and any justified progressive-delivery mechanism. EKS is not a candidate.
- Later requirements/design must set measurable latency, throughput, availability, RTO/RPO, rollback thresholds, artifact/SBOM retention, deployment windows/freeze policy, crawler schedule, and the final approved browser/state/accessibility matrix.
- Consumer tracing and runtime evidence are still required before any 410/501, mock, deprecated, duplicate, or apparently unconsumed surface is removed.
