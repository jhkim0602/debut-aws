**Collaborator:** aidlc-devsecops-agent

## Contribution

### Evidence-backed findings

- **[EVIDENCE] CI/security enforcement is absent, not merely incomplete.** The inspected commit contains no project-owned CI workflow, CodeBuild buildspec, SAST/DAST configuration, secret scanner, dependency-security gate, SBOM job, IaC scanner, container scanner, or protected promotion/rollback automation. External platform settings remain unverified (`evidence.md`; `code-quality-assessment.md`).
- **[EVIDENCE] Existing lint and type signals are not release gates.** `web` has strict TypeScript and Next ESLint configuration, but `web/next.config.mjs` explicitly ignores both lint and type errors during builds. Its package scripts expose lint plus two narrow tests, while `workspace-server` has only start/dev scripts and the Python workloads have no committed formatter/linter/type-checker configuration (`technology-stack.md`; `code-quality-assessment.md`).
- **[EVIDENCE] Reproducible dependency foundations exist but authority is fragmented.** npm and uv lockfiles are committed, yet `workspace-server` has npm and pnpm locks, Python requirements drift from pyproject/uv evidence, and some manifest dependencies are floating or broadly ranged. No vulnerability, license, or SBOM result proves the locked graphs acceptable (`dependencies.md`; `technology-stack.md`).
- **[EVIDENCE] Secret handling has partial hygiene but no preventive control.** Local environment files and a named service-account JSON path are ignored, and deployment manifests declare secret-valued variables without embedding their values. This does not establish pre-commit/CI history scanning, rotation, least-privilege access, or an AWS secrets authority (`.gitignore`; Render manifests; `dependencies.md`).
- **[EVIDENCE] Deployment configuration proves build/start intent only.** Vercel/Render files exist, but approval protection, immutable provenance, security checks, deploy health, rollback execution, and actual cadence are unverified. No AWS IaC or container artifact exists yet, so IaC/container gates must activate when those artifact types are introduced rather than be claimed as current controls (`evidence.md`; `technology-stack.md`).
- **[EVIDENCE] Security risk is concentrated at identity and real-time boundaries.** Static evidence identifies trusted `x-user-id`, unauthenticated-looking admin surfaces, permissive/client-asserted Socket.IO identity, inconsistent room membership checks, Yjs policy gaps, and a shared internal secret without evidenced rotation/audience/replay controls. These are remediation inputs, not practices to preserve (`code-quality-assessment.md`; `architecture.md`).

### Fixed guardrails

- **[FIXED]** Use synthetic data only; do not place personal data, resumes, interview audio/transcripts, email, or chat data in builds, DAST, migration rehearsals, or demonstrations.
- **[FIXED]** Preserve approved UI/UX and intended feature behavior, but do not grandfather an unsafe, incomplete, dead, or deprecated implementation into the security baseline.
- **[FIXED]** EKS, Kubernetes resources, Helm, cluster add-ons, and Kubernetes-specific pipeline controls remain out of scope.
- **[FIXED]** In the single AWS account, keep dev, staging, and production-like environments logically isolated and describe the highest environment as production-like.
- **[FIXED]** Merge only after tests and lint pass; deploy a green merge to staging, then require a separate manual approval for production-like promotion. The 4–8 week target must not remove these gates.

### Recommended defaults requiring human affirmation

- **[HUMAN DECISION — recommended default]** Adopt one portfolio-grade CI control set rather than overlapping scanners: formatter/linter/type-check per workload; one SAST engine; secret scanning on every PR plus history/baseline scan; dependency and license scan from authoritative lockfiles; SBOM generation; and synthetic-data tests. Block new Critical/High findings, while pre-existing findings require an owner, justification, expiry, and ratcheted remediation.
- **[HUMAN DECISION — recommended default]** Run DAST against the logically isolated staging deployment before production-like promotion for release candidates that change exposed HTTP/WebSocket/Socket.IO/Yjs boundaries. Do not run intrusive DAST against production-like or with real data.
- **[HUMAN DECISION — recommended default]** Add IaC scanning when CDK/CloudFormation/Terraform is introduced and image scanning only if container images are selected. Do not add Kubernetes scanners or force containers solely to create pipeline evidence.
- **[HUMAN DECISION — recommended default]** Use short-lived AWS federation/OIDC with a least-privilege role per logical environment; prohibit long-lived AWS access keys in CI. Pin third-party CI actions, minimize workflow token permissions, build once, record commit plus artifact digest/SBOM, and promote the same immutable artifact.
- **[HUMAN DECISION — recommended default]** Keep the production-like approval independent from the deploy job, make emergency bypass named and audited, and require post-deploy smoke/security-health evidence. A failed smoke check, authorization probe, or health threshold should stop promotion and invoke the workload's tested rollback procedure.

### Human decisions still required

1. Select the single tools for SAST, secret scanning, dependency/license scanning, SBOM, and later IaC/image scanning; confirm the proposed Critical/High blocking threshold and time-boxed waiver policy.
2. Decide whether security gates block immediately or use a short baseline-ratchet period, including its end date and who owns existing findings.
3. Name the production-like approver/quorum and emergency-break-glass authority; the deploy initiator should not self-approve.
4. Define per-workload rollback triggers, rollback mechanism, maximum recovery time, smoke/security probes, and artifact/SBOM retention.
5. Confirm the CI platform and AWS federation model after Application and Infrastructure Design; the choice must preserve single-account logical isolation and must not reintroduce EKS.

## Positions

- **AGREE:** Keep the lead draft's distinction between fixed baseline, evidence-based candidate, and human decision — repository presence does not prove an effective security practice.
- **AGREE:** Make lint, type checking, tests, coverage, security checks, immutable provenance, staging smoke checks, and rollback evidence part of the delivery path — these close directly evidenced gaps without changing protected product behavior.
- **AGREE:** Start with continuous delivery to staging plus manual production-like promotion; add progressive delivery only when workload risk and operating capacity justify it.
- **OBJECT:** “Make security scans blocking” is too undifferentiated — the integrated practice must name scanner scope, severity threshold, baseline treatment, waiver owner, justification, and expiry so existing debt cannot either deadlock CI or pass forever.
- **OBJECT:** The draft does not explicitly cover secret scanning, dependency/license policy, SBOM, pinned CI actions, least-privilege OIDC, or build-once artifact-digest promotion — add these as proposed controls subject to the human choices above.
- **OBJECT:** DAST, IaC scanning, and image scanning should not be universal per-PR gates — DAST belongs on an isolated deployed target, while IaC/image checks become mandatory only when those artifact types exist.
- **OBJECT:** Manual approval alone is not a rollback control — promotion needs named authority, non-self-approval, objective smoke/security-health criteria, an auditable emergency path, and a rehearsed per-workload rollback.
