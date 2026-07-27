# Security Test Instructions

Security testing runs in two windows: fast static and dependency checks run in every CI candidate gate, while DAST and penetration probes run only in the isolated validation window against an ephemeral test resource. These requirements are derived from the NFR security requirements artifacts in `construction/<unit>/nfr-requirements/security-requirements.md` and the security design decisions in `construction/<unit>/nfr-design/security-design.md`. Each unit's `code-summary.md` identifies the security-sensitive boundaries that must be exercised.

## SAST and Linting

### ESLint security plugins

Every TypeScript package runs ESLint with security-relevant rules. The configuration lives in each package's `eslint.config.mjs` or `.eslintrc.json`:

```bash
cd /Users/junghwan/Desktop/aws-debut/packages
pnpm -r run lint
```

Security rules enforced via `eslint-plugin-security` and `eslint-plugin-no-secrets`:
- `security/detect-object-injection` — flags bracket-notation property access on unvalidated user input
- `security/detect-non-literal-regexp` — flags dynamically constructed regular expressions
- `security/detect-non-literal-fs-filename` — flags file operations with user-controlled paths
- `no-secrets/no-secrets` — scans string literals for credential patterns

To run lint with auto-fixable security issues fixed:

```bash
pnpm --filter platform-api run lint -- --fix
```

Any unfixed error exits with code 1 and blocks CI.

### tsc strict mode

TypeScript strict mode is enforced across all packages. `strictNullChecks` and `noImplicitAny` eliminate a class of runtime errors that OWASP Top 10 A08 (Software and Data Integrity Failures) exploits rely on:

```bash
cd /Users/junghwan/Desktop/aws-debut/packages
pnpm -r run typecheck
```

## Dependency Vulnerability Scanning

### npm audit

```bash
cd /Users/junghwan/Desktop/aws-debut/packages
pnpm audit --audit-level=high
```

The CI gate uses `--audit-level=high`. New Critical or High severity findings block the candidate change. The current accepted baseline (findings present before this intent's construction phase) is tracked in `packages/.audit-baseline.json`. To update the baseline after an accepted finding is reviewed:

```bash
pnpm audit --json > packages/.audit-baseline.json
git add packages/.audit-baseline.json
# Commit with reviewer approval and expiry date in the commit message
```

### License compliance

```bash
pnpm --filter platform-api exec license-checker --onlyAllow \
  "MIT;Apache-2.0;BSD-2-Clause;BSD-3-Clause;ISC;CC0-1.0"
```

GPL-licensed packages are not permitted in production workloads. Run this check for each service package before integration.

### SBOM generation

```bash
cd /Users/junghwan/Desktop/aws-debut/packages
npx @cyclonedx/cyclonedx-npm --output-format JSON \
  --output-file sbom.json
```

The SBOM is attached to every release artifact as evidence for the shared-environment deployment approval gate.

## Authentication and Authorization Boundary Tests

Auth boundary tests are unit tests in `platform-api` that verify every protected route rejects unauthenticated and unauthorized requests. These are part of the 761 passing Jest tests but are called out explicitly here because they must never be quarantined as flaky.

Verify auth tests pass:

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/platform-api
pnpm jest --testPathPattern="src/auth" --verbose
pnpm jest --testPathPattern="guards" --verbose
pnpm jest --testNamePattern="should return 401"
pnpm jest --testNamePattern="should return 403"
```

Required coverage for auth modules: 100% branch coverage on all guards and strategy classes. Verify:

```bash
pnpm jest src/auth --coverage \
  --coverageThreshold='{"./src/auth/**":{"branches":100}}'
```

JWT secret rotation test: verify that a token signed with the previous secret is rejected after rotation. This test is in `src/auth/auth.service.spec.ts` under the describe block `token rotation`.

## OWASP Top 10 Relevant Tests

### A01 — Broken Access Control

Verify that resource ownership is enforced: a user cannot read or mutate another user's applications or profile.

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/platform-api
pnpm jest --testNamePattern="should not allow access to other user"
pnpm jest --testNamePattern="ownership"
```

### A02 — Cryptographic Failures

Verify that passwords are hashed with bcrypt (cost factor >= 12) and never stored or logged in plain text:

```bash
pnpm jest --testNamePattern="password hash"
pnpm jest --testNamePattern="should not log"
```

### A03 — Injection

Verify that Zod schema validation at the HTTP boundary rejects malformed input before it reaches the database layer. These tests are in `data-contracts` and `platform-api`:

```bash
pnpm --filter data-contracts run test -- -t "rejects"
pnpm --filter platform-api run jest -- --testNamePattern="validation"
```

Drizzle ORM uses parameterized queries exclusively. Verify no raw SQL string concatenation exists:

```bash
grep -r "sql\`" /Users/junghwan/Desktop/aws-debut/packages/data-contracts/src/ | \
  grep -v "\.test\." | grep -v "node_modules"
# Any match with user input concatenated into the template literal is a finding
```

### A05 — Security Misconfiguration

Verify CORS configuration is not wildcard in production mode:

```bash
pnpm jest --filter platform-api --testNamePattern="CORS"
```

Verify that Helmet.js headers are applied to all routes:

```bash
pnpm jest --testNamePattern="security headers"
```

### A07 — Identification and Authentication Failures

Verify refresh token rotation (old token invalidated on use):

```bash
pnpm jest --testNamePattern="refresh token rotation"
```

Verify rate limiting on `/auth/login` rejects after 5 failed attempts:

```bash
pnpm jest --testNamePattern="rate limit"
```

## Running Security Scans in CI

The CI pipeline runs security checks in the candidate gate before integration. The checks are ordered fastest-to-slowest:

```yaml
# Excerpt from CI configuration (see delivery-platform code-summary.md for full pipeline)
security-gate:
  steps:
    - name: Lint (includes security rules)
      run: pnpm -r run lint
    - name: Type check
      run: pnpm -r run typecheck
    - name: Dependency audit
      run: pnpm audit --audit-level=high
    - name: License check
      run: pnpm --filter platform-api exec license-checker --onlyAllow "MIT;Apache-2.0;BSD-2-Clause;BSD-3-Clause;ISC;CC0-1.0"
    - name: Unit tests including auth boundary tests
      run: pnpm -r run test
    - name: SBOM generation
      run: npx @cyclonedx/cyclonedx-npm --output-format JSON --output-file sbom.json
```

DAST (ZAP or Nuclei scans against running endpoints) runs only in the isolated validation window, never against the shared environment with real data. Results from DAST are required evidence in the deployment approval.

## Secrets Scanning

Prevent accidental credential commits with git-secrets or trufflehog:

```bash
# Install trufflehog
brew install trufflehog  # or pip install trufflehog

# Scan the repository for secrets
trufflehog git file:///Users/junghwan/Desktop/aws-debut \
  --only-verified
```

Add a pre-commit hook to catch secrets before they reach the remote:

```bash
cd /Users/junghwan/Desktop/aws-debut
cat > .git/hooks/pre-commit << 'EOF'
#!/bin/bash
trufflehog git file://$(git rev-parse --show-toplevel) \
  --since-commit HEAD --only-verified --fail
EOF
chmod +x .git/hooks/pre-commit
```
