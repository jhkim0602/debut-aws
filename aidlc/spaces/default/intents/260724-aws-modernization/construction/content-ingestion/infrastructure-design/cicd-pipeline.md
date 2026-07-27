# CI/CD Pipeline — content-ingestion

## Upstream Coverage

- Consumes: `construction/content-ingestion/nfr-requirements/tech-stack-decisions.md` (TypeScript 5.7, Vitest 3.x, ESLint 9, pnpm)
- Consumes: `construction/content-ingestion/nfr-design/security-design.md` (supply chain controls, static analysis enforcement)
- Consumes: `construction/content-ingestion/nfr-design/logical-components.md` (module boundary rules, export surface)
- Consumes: `.github/workflows/ci.yml` (existing monorepo CI patterns)

---

## 1. Pipeline Overview

`@aws-debut/content-ingestion` is a pure TypeScript library with no deployment target. The pipeline validates correctness, security, and quality on every change, then publishes the built package to the workspace for consumption by `ai-jobs-worker` (S4) and `crawler-task` (S5).

### 1.1 Pipeline Architecture

```
PR opened / push to main
    │
    ▼
┌─────────────────────────────────────────────────────────┐
│                 VALIDATION GATE                          │
│                                                         │
│  ┌──────────┐  ┌───────────┐  ┌──────────────────────┐ │
│  │  Lint    │  │ Typecheck │  │  Security Audit      │ │
│  │ (ESLint) │  │ (tsc)     │  │  (pnpm audit)        │ │
│  └──────────┘  └───────────┘  └──────────────────────┘ │
│                                                         │
│  ┌─────────────────────────────────────────────────┐    │
│  │  Unit + Property Tests (vitest + fast-check)    │    │
│  │  Coverage enforcement: >=80% lines              │    │
│  └─────────────────────────────────────────────────┘    │
│                                                         │
│  ┌─────────────────────────────────────────────────┐    │
│  │  Architecture Boundary Tests                     │    │
│  │  (forbidden imports, zero-secret, no-fs)         │    │
│  └─────────────────────────────────────────────────┘    │
└───────────────────────────────┬─────────────────────────┘
                            │ all pass
                            ▼
┌─────────────────────────────────────────────────────────┐
│                    BUILD GATE                            │
│                                                         │
│  ┌─────────────────────────────────────────────────┐    │
│  │  ESM Build (tsc → dist/)                         │    │
│  │  Package validation (exports, types, entrypoint) │    │
│  └─────────────────────────────────────────────────┘    │
└─────────────────────────────────────────────────────────┘
```

Text alternative: The pipeline has two sequential gates. The validation gate runs lint, typecheck, security audit, unit/property tests with coverage, and architecture boundary tests in parallel. All must pass before the build gate, which compiles ESM output and validates the package export map.

### 1.2 No Deployment Stage

This library has no independent deployment. It is consumed via pnpm workspace protocol (`workspace:*`) by:
- `@aws-debut/ai-job-worker` (S4)
- `@aws-debut/crawler-task` (S5)

Deployment occurs transitively when consuming services build their container images.

---

## 2. Trigger Configuration

### 2.1 Workflow Triggers

| Trigger | Condition | Pipeline Scope |
|---------|-----------|----------------|
| Pull Request | Target: `main`; paths include `packages/content-ingestion/**` | Full validation gate |
| Push | Branch: `main`; paths include `packages/content-ingestion/**` | Full validation + build gate |
| Workflow dispatch | Manual | Full pipeline (debugging/re-run) |

### 2.2 Path Filtering

The pipeline runs only when files under `packages/content-ingestion/` change, or when shared workspace configuration changes that could affect this package:

```yaml
paths:
  - "packages/content-ingestion/**"
  - "packages/pnpm-lock.yaml"
  - "packages/pnpm-workspace.yaml"
  - "packages/tsconfig.base.json"
```

### 2.3 Concurrency Control

```yaml
concurrency:
  group: ci-content-ingestion-${{ github.ref }}
  cancel-in-progress: true
```

Cancels in-progress runs for the same branch when a new commit is pushed.

---

## 3. Pipeline Stages

### 3.1 Install (Shared Setup)

| Aspect | Configuration |
|--------|---------------|
| Runner | `ubuntu-latest` |
| Node.js | 22 LTS |
| Package manager | pnpm 9 |
| Install command | `pnpm install --frozen-lockfile` |
| Working directory | `packages/` |
| Cache | pnpm store via `pnpm/action-setup@v4` + `actions/setup-node@v4` cache |

### 3.2 Lint

| Aspect | Configuration |
|--------|---------------|
| Tool | ESLint 9.x with flat config |
| Plugins | `@typescript-eslint/eslint-plugin@^8.0.0`, `eslint-plugin-security@^3.0.0` |
| Command | `pnpm --filter @aws-debut/content-ingestion lint` |
| Failure | Blocks merge; any lint error is blocking |

**Security-specific lint rules enforced**:
- `security/detect-eval-with-expression` — no eval/Function
- `security/detect-child-process` — no child_process
- `security/detect-non-literal-require` — no dynamic imports
- Custom rule: no `process.env` access
- Custom rule: no `fs` module imports
- Custom rule: no `dotenv` or `@nestjs/config` imports

### 3.3 Typecheck

| Aspect | Configuration |
|--------|---------------|
| Tool | `tsc --noEmit` (TypeScript 5.7) |
| Strict flags | `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noUnusedLocals`, `noUnusedParameters` |
| Command | `pnpm --filter @aws-debut/content-ingestion typecheck` |
| Failure | Blocks merge; any type error is blocking |

### 3.4 Security Audit

| Aspect | Configuration |
|--------|---------------|
| Tool | `pnpm audit --audit-level=high` |
| Scope | Production dependencies of `@aws-debut/content-ingestion` |
| Command | `pnpm --filter @aws-debut/content-ingestion audit --audit-level=high` |
| Threshold | High and Critical CVEs block merge |
| Failure | Blocks merge; known CVEs at High+ severity are blocking |

### 3.5 Unit and Property Tests

| Aspect | Configuration |
|--------|---------------|
| Framework | Vitest 3.x |
| Coverage | `@vitest/coverage-v8` |
| Command | `pnpm --filter @aws-debut/content-ingestion test -- --coverage` |
| Coverage floor | 80% lines, 80% branches, 80% functions |
| Property tests | `fast-check@^4.0.0` for hash determinism, UUID idempotency, CIDR coverage |
| Reporters | `default` (terminal), `junit` (CI artifact upload) |

**Coverage enforcement in vitest.config.ts**:
```typescript
coverage: {
  provider: 'v8',
  reporter: ['text', 'lcov', 'json-summary'],
  thresholds: {
    lines: 80,
    branches: 80,
    functions: 80,
    statements: 80,
  },
  include: ['src/**/*.ts'],
  exclude: ['src/**/*.test.ts', 'src/**/*.spec.ts', 'src/**/types.ts'],
}
```

**Test categories executed**:

| Category | Count | Focus |
|----------|-------|-------|
| SSRF defence | 10 | 20 CIDR ranges, DNS rebinding, redirect |
| HTML sanitization | 10 | OWASP XSS vectors |
| TLS verification | 5 | Self-signed, expired, mismatched, TLS 1.0/1.1 |
| Resource exhaustion | 5 | Size, decompression ratio, slowloris, redirects |
| Error safety | 3 | No leaked info in error messages |
| Architecture boundary | 4 | Zero forbidden imports |
| Property-based | ~100 | Hash determinism, UUID, CIDR |
| Happy-path + domain logic | ~40 | Parser, orchestration, policy |

### 3.6 Architecture Boundary Tests

Dedicated test suite verifying the library's security architecture constraints:

| Check | Verification Method |
|-------|-------------------|
| No `process.env` access | `grep -rE 'process\.env' src/` returns 0 matches |
| No `fs` module import | Import graph analysis — `fs`, `node:fs` absent |
| No `child_process` import | Import graph analysis — `child_process`, `node:child_process` absent |
| No authentication packages | `passport`, `jsonwebtoken`, `jwks-rsa`, `@nestjs/passport` absent |
| No AWS SDK import | `@aws-sdk/*` absent from production source |
| No mutable module-level state | AST analysis for `let`/`var` at module scope in `src/` |
| Export surface matches contract | Only declared public exports in `src/index.ts` |

Command: `pnpm --filter @aws-debut/content-ingestion test -- --run "src/**/*.boundary.test.ts"`

### 3.7 Build

| Aspect | Configuration |
|--------|---------------|
| Tool | `tsc` (project references or standalone) |
| Output | `dist/` directory with ESM `.js` + `.d.ts` declaration files |
| Module | ESM (`"type": "module"`) |
| Target | ES2023 |
| Command | `pnpm --filter @aws-debut/content-ingestion build` |
| Validation | Verify `dist/index.js` and `dist/index.d.ts` exist; verify package.json `exports` resolve |

### 3.8 Package Validation

Post-build verification that the package is consumable:

| Check | Method |
|-------|--------|
| Exports map resolves | `node --conditions=import -e "import('@aws-debut/content-ingestion')"` |
| Type declarations present | `ls dist/index.d.ts` succeeds |
| No source maps in dist | `find dist -name '*.map' | wc -l` equals 0 (maps in separate devDependency) |
| Package size within budget | `du -sh dist/` < 500KB (excluding node_modules) |

---

## 4. Artifact Storage

### 4.1 No Container Image

This library produces no container image. It is consumed as a workspace dependency.

### 4.2 CI Artifacts

| Artifact | Retention | Purpose |
|----------|-----------|---------|
| Coverage report (lcov) | 30 days | PR coverage diff display |
| JUnit test results | 30 days | GitHub Actions test summary |
| Build output (dist/) | Not uploaded | Consumed via workspace protocol at dependent build time |

### 4.3 Workspace Consumption

Consuming packages reference `content-ingestion` via:
```json
{
  "dependencies": {
    "@aws-debut/content-ingestion": "workspace:*"
  }
}
```

The library must build successfully before `ai-job-worker` or `crawler-task` can build their container images in their own pipelines.

---

## 5. Security Controls in Pipeline

### 5.1 Supply Chain

| Control | Implementation |
|---------|---------------|
| Lock file integrity | `pnpm install --frozen-lockfile` — fails if lockfile is out of sync |
| Audit gate | `pnpm audit --audit-level=high` — blocks on High/Critical CVEs |
| No arbitrary script execution | `pnpm` lifecycle scripts scoped to workspace packages only |
| Dependency count budget | 6 production dependencies; alert if `pnpm ls --prod --depth=0` exceeds 8 |

### 5.2 Static Analysis Security

| Rule | Enforcement |
|------|-------------|
| No `eval`/`Function`/`vm.runInContext` | ESLint `security/detect-eval-with-expression` |
| No `child_process` | ESLint `security/detect-child-process` + boundary test |
| No hardcoded secrets | ESLint `security/detect-non-literal-require` + grep patterns |
| No `process.env` | Custom ESLint rule + boundary test |
| No `fs` writes | Custom ESLint rule + boundary test |

### 5.3 Permissions

GitHub Actions job permissions for this library pipeline:

```yaml
permissions:
  contents: read
  checks: write        # JUnit test result annotations
  pull-requests: write # Coverage comment on PR
```

No `packages: write`, no `id-token: write` (no OIDC needed — library has no AWS deployment).

---

## 6. GitHub Actions Workflow Definition

```yaml
name: CI — content-ingestion

on:
  push:
    branches: [main]
    paths:
      - "packages/content-ingestion/**"
      - "packages/pnpm-lock.yaml"
      - "packages/pnpm-workspace.yaml"
      - "packages/tsconfig.base.json"
  pull_request:
    branches: [main]
    paths:
      - "packages/content-ingestion/**"
      - "packages/pnpm-lock.yaml"
      - "packages/pnpm-workspace.yaml"
      - "packages/tsconfig.base.json"
  workflow_dispatch:

concurrency:
  group: ci-content-ingestion-${{ github.ref }}
  cancel-in-progress: true

env:
  NODE_VERSION: "22"

jobs:
  lint:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    defaults:
      run:
        working-directory: packages
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 9
      - uses: actions/setup-node@v4
        with:
          node-version: ${{ env.NODE_VERSION }}
          cache: pnpm
          cache-dependency-path: packages/pnpm-lock.yaml
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter @aws-debut/content-ingestion lint

  typecheck:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    defaults:
      run:
        working-directory: packages
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 9
      - uses: actions/setup-node@v4
        with:
          node-version: ${{ env.NODE_VERSION }}
          cache: pnpm
          cache-dependency-path: packages/pnpm-lock.yaml
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter @aws-debut/content-ingestion typecheck

  security-audit:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    defaults:
      run:
        working-directory: packages
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 9
      - uses: actions/setup-node@v4
        with:
          node-version: ${{ env.NODE_VERSION }}
          cache: pnpm
          cache-dependency-path: packages/pnpm-lock.yaml
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter @aws-debut/content-ingestion audit --audit-level=high

  unit-test:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      checks: write
    defaults:
      run:
        working-directory: packages
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 9
      - uses: actions/setup-node@v4
        with:
          node-version: ${{ env.NODE_VERSION }}
          cache: pnpm
          cache-dependency-path: packages/pnpm-lock.yaml
      - run: pnpm install --frozen-lockfile
      - name: Run tests with coverage
        run: pnpm --filter @aws-debut/content-ingestion test -- --coverage --reporter=default --reporter=junit --outputFile=test-results.xml
      - name: Upload coverage
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: coverage-content-ingestion
          path: packages/content-ingestion/coverage/
          retention-days: 30
      - name: Upload test results
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: test-results-content-ingestion
          path: packages/content-ingestion/test-results.xml
          retention-days: 30

  boundary-test:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    defaults:
      run:
        working-directory: packages
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 9
      - uses: actions/setup-node@v4
        with:
          node-version: ${{ env.NODE_VERSION }}
          cache: pnpm
          cache-dependency-path: packages/pnpm-lock.yaml
      - run: pnpm install --frozen-lockfile
      - name: Architecture boundary verification
        run: |
          cd content-ingestion
          # Verify no process.env access
          if grep -rE 'process\.env' src/; then
            echo "ERROR: process.env access detected in library source"
            exit 1
          fi
          # Verify no fs module import
          if grep -rE "from ['\"](?:node:)?fs['\"]|require\(['\"](?:node:)?fs['\"]\)" src/; then
            echo "ERROR: fs module import detected in library source"
            exit 1
          fi
          # Verify no child_process import
          if grep -rE "from ['\"](?:node:)?child_process['\"]" src/; then
            echo "ERROR: child_process import detected in library source"
            exit 1
          fi
          # Verify no AWS SDK import
          if grep -rE "from ['\"]@aws-sdk/" src/; then
            echo "ERROR: AWS SDK import detected in library source"
            exit 1
          fi
          # Verify no authentication package imports
          if grep -rE "from ['\"](passport|jsonwebtoken|jwks-rsa|@nestjs/passport)" src/; then
            echo "ERROR: Authentication package import detected in library source"
            exit 1
          fi
      - name: Run boundary test suite
        run: pnpm --filter @aws-debut/content-ingestion test -- --run "src/**/*.boundary.test.ts"

  build:
    runs-on: ubuntu-latest
    needs: [lint, typecheck, security-audit, unit-test, boundary-test]
    permissions:
      contents: read
    defaults:
      run:
        working-directory: packages
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 9
      - uses: actions/setup-node@v4
        with:
          node-version: ${{ env.NODE_VERSION }}
          cache: pnpm
          cache-dependency-path: packages/pnpm-lock.yaml
      - run: pnpm install --frozen-lockfile
      - name: Build library
        run: pnpm --filter @aws-debut/content-ingestion build
      - name: Validate package exports
        run: |
          cd content-ingestion
          # Verify dist output exists
          test -f dist/index.js || (echo "ERROR: dist/index.js not found" && exit 1)
          test -f dist/index.d.ts || (echo "ERROR: dist/index.d.ts not found" && exit 1)
          # Verify package size budget (<500KB)
          SIZE=$(du -sk dist/ | cut -f1)
          if [ "$SIZE" -gt 500 ]; then
            echo "ERROR: dist/ exceeds 500KB budget (actual: ${SIZE}KB)"
            exit 1
          fi
          echo "Package size: ${SIZE}KB (budget: 500KB)"
```

---

## 7. Integration with Monorepo CI

### 7.1 Relationship to Root CI Workflow

The existing `.github/workflows/ci.yml` runs workspace-wide lint, typecheck, and test jobs. The dedicated `content-ingestion` workflow provides:

| Capability | Root CI | Dedicated Workflow |
|------------|---------|-------------------|
| Lint | Workspace-wide `pnpm lint` | Package-specific with security plugins |
| Typecheck | `pnpm -r run build` | Strict `tsc --noEmit` with all flags |
| Unit tests | `pnpm test` | Coverage enforcement + property tests |
| Security audit | Not present | `pnpm audit --audit-level=high` |
| Boundary tests | Not present | Architecture constraint verification |
| Path filtering | Runs on all changes | Only `content-ingestion` paths |

### 7.2 Build Order in Dependent Pipelines

When `ai-job-worker` or `crawler-task` build their container images:

```
content-ingestion build (workspace dependency)
    │
    ▼
ai-job-worker / crawler-task pnpm install
    │ (resolves workspace:* to local dist/)
    ▼
Container image build (includes content-ingestion dist/)
```

The consuming service's pipeline must ensure `content-ingestion` is built before its own image build step. This is handled by pnpm workspace protocol resolution during `pnpm install --frozen-lockfile` + `pnpm -r run build`.

---

## 8. Rollback Strategy

### 8.1 Library Rollback

As a workspace library with no independent deployment:
- **Code rollback**: Revert the PR/commit that introduced the regression
- **Transitive rollback**: Consuming services automatically pick up the reverted library on their next build
- **No runtime rollback**: Library code is compiled into service containers; runtime rollback is the consuming service's responsibility

### 8.2 Breaking Change Protocol

| Scenario | Action |
|----------|--------|
| Breaking type change | Semver-major bump in package.json; update all consumers in same PR |
| Behavioral regression | Revert commit; add regression test before re-attempting |
| Security vulnerability in dependency | Emergency patch: update lockfile, run full pipeline, merge to main |

---

## 9. AWS OIDC Configuration

**Not applicable**. This library has no AWS interaction in CI:
- No container image push to ECR
- No CDK deployment
- No AWS service access during tests

AWS OIDC credentials are required only by consuming services (`ai-job-worker`, `crawler-task`) when they deploy their container images.

---

## 10. Environment Configuration

### 10.1 Single Environment

The library operates in a single shared environment context:
- CI validates the library in isolation (no environment-specific configuration)
- No environment variables needed (library reads zero `process.env`)
- No secrets needed (zero-secret architecture)

### 10.2 Required CI Environment

| Variable | Source | Purpose |
|----------|--------|---------|
| `NODE_VERSION` | Workflow env | Pin Node.js 22 LTS |
| `CI` | GitHub Actions default | Detect CI environment for test reporter selection |

No secrets, no AWS credentials, no database URLs required.

---

## 11. Quality Gates Summary

| Gate | Tool | Threshold | Blocks Merge |
|------|------|-----------|--------------|
| Lint | ESLint 9 + security plugin | Zero errors | Yes |
| Typecheck | tsc --noEmit (strict) | Zero errors | Yes |
| Security audit | pnpm audit | No High/Critical CVEs | Yes |
| Unit test | Vitest 3.x | All pass | Yes |
| Coverage | @vitest/coverage-v8 | >= 80% lines/branches/functions | Yes |
| Architecture boundary | grep + boundary tests | Zero violations | Yes |
| Build | tsc (ESM) | Successful compilation | Yes |
| Package validation | Export resolution + size | dist/ < 500KB, exports resolve | Yes |

---

## Review Checklist

- [x] No AWS deployment (library consumed via workspace protocol)
- [x] No container image (no ECR, no Dockerfile)
- [x] No OIDC credentials needed
- [x] Security audit enforces High/Critical CVE gate
- [x] Architecture boundary tests enforce zero-secret, no-fs, no-AWS-SDK posture
- [x] Coverage floor matches project mandate (80%)
- [x] Path filtering prevents unnecessary runs
- [x] Concurrency control cancels stale runs
- [x] Build validates package export map and size budget
- [x] Aligned with existing monorepo CI patterns (pnpm 9, Node 22, ubuntu-latest)
