# Security Design — delivery-platform

## Upstream Coverage

| Artifact | Path |
|---|---|
| NFR Security Requirements | `construction/delivery-platform/nfr-requirements/security-requirements.md` |
| NFR Tech Stack Decisions | `construction/delivery-platform/nfr-requirements/tech-stack-decisions.md` |
| Domain Entities | `construction/delivery-platform/functional-design/domain-entities.md` |
| Business Rules | `construction/delivery-platform/functional-design/business-rules.md` |

Requirements traced: SEC-DP-AUTH-001~006, SEC-DP-AUTHZ-001~007, SEC-DP-DATA-001~009, SEC-DP-NET-001~005, SEC-DP-SEC-001~006, SEC-DP-GDPR-001~004.

Entity references: E-DP-05 (OIDCTrustBoundary), E-DP-06 (IAMRoleCatalog), E-DP-04 (IaCModuleCatalog), E-DP-07 (CIPipelineDefinition), E-DP-03 (ContainerBuildContract).

Business rule references: BR-DP-07 through BR-DP-14 (OIDC/IAM and secret management), BR-DP-26 (account-separation readiness).

Unit kind: packaging — security design scope is IaC deployment security, CI/CD credential management, supply chain controls, and compliance posture. Application-layer security patterns (auth middleware, input validation, session handling) belong to the consuming service units.

---

## 1. IaC / CDK Deployment Security

### 1.1 Least-Privilege CDK Deploy Role

The CDK deploy role (`github-actions-deploy`, E-DP-06) uses a permission boundary (`deploy-boundary`) to prevent privilege escalation regardless of the policy statements attached. The boundary denies `iam:CreateRole`, `iam:AttachRolePolicy`, and `iam:PutRolePolicy` unless the target role also carries the same boundary. This guarantees that even if the CI workflow is compromised, the attacker cannot create an unbounded admin role (BR-DP-10).

Effective permission set for the deploy role:

| Action Scope | Resources | Boundary Treatment |
|---|---|---|
| `ecs:UpdateService`, `ecs:DescribeServices`, `ecs:RegisterTaskDefinition` | Cluster ARN and service ARNs scoped to `platform-cluster` | Allowed within boundary |
| `ecr:PutImage`, `ecr:BatchCheckLayerAvailability`, `ecr:CompleteLayerUpload`, `ecr:GetAuthorizationToken` | ECR repository ARNs for D1-D5; `GetAuthorizationToken` requires `Resource: "*"` (API limitation — documented and acknowledged in CDK Nag) | Allowed; `GetAuthorizationToken` wildcard acknowledged |
| `cloudformation:CreateStack`, `cloudformation:UpdateStack`, `cloudformation:DescribeStacks`, `cloudformation:CreateChangeSet`, `cloudformation:ExecuteChangeSet` | CloudFormation stack ARNs for CDK stacks | Allowed within boundary |
| `s3:PutObject`, `s3:GetObject` | Deployment audit bucket ARN prefix `arn:aws:s3:::*-deploy-audit/*` | Allowed within boundary |
| `ssm:GetParameter`, `ssm:GetParametersByPath` | SSM path `/platform/*` | Allowed within boundary |
| `secretsmanager:GetSecretValue` | Secrets used by the deploy workflow only (CDK bootstrap secret) | Allowed within boundary; scoped by ARN |
| `iam:CreateRole`, `iam:AttachRolePolicy`, `iam:PutRolePolicy` | Only when `iam:PermissionsBoundary` condition matches `deploy-boundary` ARN | Conditionally allowed; any attempt without boundary denied |
| `sts:AssumeRole` | CDK bootstrap execution role only | Allowed within boundary |
| All other `iam:*`, `organizations:*`, `account:*` | Any resource | Denied by boundary |

The CDK `IamConstruct` encodes this boundary policy as a `ManagedPolicy` construct and attaches it to the deploy role at creation time. A CDK assertion test validates the boundary ARN is present on the role before any CloudFormation deployment.

The CDK bootstrap role (`cdk-cfn-exec`) is separate from the deploy role (SEC-DP-AUTHZ-003, BR-DP-09). The deploy role assumes the bootstrap execution role via `sts:AssumeRole`; the bootstrap role performs the actual CloudFormation resource creation. This two-role pattern means the deploy role never directly mutates infrastructure resources — CloudFormation executes on its behalf.

### 1.2 CDK Nag Compliance Posture

`cdk-nag` v2.x runs as a CDK `Aspect` applied at synthesis time, before any CloudFormation template leaves the developer machine or CI runner. The `AwsSolutions` rule pack is the baseline; the `HIPAA` encryption subset is applied for the encryption-at-rest checks.

Enforcement levels:

| Finding Level | Policy |
|---|---|
| Error (CDK Nag) | Pipeline fails; deploy is blocked unconditionally |
| Warning (CDK Nag) | Pipeline fails unless the finding has an active `NagSuppressions.addResourceSuppressions` entry with a documented reason, owner name, and expiry date in the code comment |

The only pre-acknowledged wildcard is `ecr:GetAuthorizationToken` on `Resource: "*"` (SEC-DP-AUTHZ-002), which the ECR API requires. Every suppression is surfaced in the CDK synth output and recorded in the audit log.

### 1.3 IaC Parameterization and Account Separation

All CDK constructs accept `accountId` and `region` as typed props (BR-DP-26, INV-DP-08). No AWS account ID, region, VPC ID, subnet ID, or literal ARN is hardcoded in construct logic. Resource identifiers flow from stack-level context objects or SSM lookups at synth time.

This design means:

- Future account separation (dev / staging / prod) requires only a new props file, not IaC rewrites.
- The CDK synth output is deterministic per input props, enabling reproducibility audits.
- A `grep -r "arn:aws:" lib/ | grep -v "props\.\|Fn\.\|this\."` check in CI catches any regression where a literal ARN is introduced.

---

## 2. Short-Lived AWS OIDC Credentials (GitHub Actions to AWS STS)

### 2.1 OIDC Federation Architecture

GitHub Actions obtains AWS credentials via `AssumeRoleWithWebIdentity` using the GitHub-issued OIDC JWT (SEC-DP-AUTH-001, BR-DP-07). The trust relationship is configured in the CDK `IamConstruct` using an `OpenIdConnectProvider` construct pointing to `token.actions.githubusercontent.com`.

Credential flow per CI job:

```
GitHub Actions Runner
  │
  ├── (1) Request OIDC JWT from GitHub token endpoint
  │         subject claim: repo:{org}/{repo}:ref:refs/heads/{branch}
  │         audience: sts.amazonaws.com
  │
  ├── (2) Call sts:AssumeRoleWithWebIdentity
  │         roleArn: {deploy-role-arn | readonly-role-arn}
  │         durationSeconds: 3600 (deploy) | 900 (readonly)
  │
  └── (3) Receive temporary STS credentials
            Valid for: 1 hour max (deploy), 15 minutes (readonly)
            Automatically expired — no rotation required
```

### 2.2 Trust Policy Design

Deploy role trust policy (E-DP-05):

```json
{
  "StringEquals": {
    "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
  },
  "StringLike": {
    "token.actions.githubusercontent.com:sub":
      "repo:{org}/{repo}:ref:refs/heads/{protected-branch}"
  }
}
```

Read-only role trust policy:

```json
{
  "StringEquals": {
    "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
  },
  "StringLike": {
    "token.actions.githubusercontent.com:sub": "repo:{org}/{repo}:*"
  }
}
```

Key design decisions:

- `StringLike` (not `StringEquals`) for `sub` on the read-only role permits PR event workflows, which carry variable sub claims. The read-only role has no mutating permissions, so this broader match is acceptable.
- `StringEquals` on `aud` is mandatory on both roles. An OIDC token addressed to a different audience is rejected at the STS layer even if the `sub` matches.
- Wildcard sub claims (e.g., `repo:*:*`) are forbidden (SEC-DP-AUTH-002). The CDK assertion test validates the trust policy JSON to confirm no wildcard principals or unconditioned `StringLike` patterns exist.
- Pull request workflows cannot assume the deploy role because their `sub` does not match the protected-branch pattern (BR-DP-11). This is enforced at the IAM level, independent of any `if:` condition in the workflow YAML.

### 2.3 No Static Credentials

GitHub repository secrets are limited to: OIDC deploy role ARN, OIDC read-only role ARN, and AWS account ID (SEC-DP-SEC-005). These three values are not secrets in the cryptographic sense — they are identifiers. No `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, database passwords, or application secrets are stored in GitHub.

The check `grep -rn 'AWS_ACCESS_KEY_ID\|AWS_SECRET_ACCESS_KEY' .github/` run in the CI `install-lint-typecheck` job (and as a pre-commit hook) enforces this constraint with zero tolerance.

---

## 3. Secrets Management

### 3.1 No Hardcoded Secrets in CDK Code

CDK constructs reference secrets by ARN, never by value (SEC-DP-SEC-001, BR-DP-12). The pattern used throughout `IaCModuleCatalog` constructs:

```typescript
// Correct: reference by ARN; value never touches CDK code
const dbSecret = secretsmanager.Secret.fromSecretCompleteArn(
  this,
  'DbSecret',
  props.dbSecretArn,   // ARN from stack props — not a value
);

// ECS task definition secret injection (value resolved at task launch by ECS agent)
taskDefinition.addContainer('app', {
  secrets: {
    DB_PASSWORD: ecs.Secret.fromSecretsManager(dbSecret, 'password'),
    // ...
  },
});
```

Secrets are injected into the ECS task environment by the ECS agent at container start using `secretsmanager:GetSecretValue`. The task execution role holds this permission, scoped to the ARN pattern for that service's secrets (SEC-DP-SEC-006, BR-DP-13). The secret value is never present in the CloudFormation template, CDK context, CDK output JSON, or CDK cdk.out directory.

### 3.2 Parameter Store for Configuration

Non-secret configuration values (service URLs, feature flags, log levels) are stored in SSM Parameter Store under the hierarchical path `/platform/{service}/{key}` (SEC-DP-SEC-002). String parameters are used for public configuration; SecureString parameters are used for semi-sensitive values such as internal service hostnames that should not appear in logs.

CDK constructs reference SSM values using `ssm.StringParameter.valueForStringParameter()` at synth time (for deploy-time values) or `ssm.StringParameter.fromStringParameterAttributes()` for values that change between deployments without a CDK re-synth.

### 3.3 Local Development Secrets Isolation

Docker Compose local development uses LocalStack with test-only credentials (`AWS_ACCESS_KEY_ID=test`, `AWS_SECRET_ACCESS_KEY=test`, `AWS_ENDPOINT_URL=http://localhost:4566`). These placeholder values are safe to commit in `.env.example` (SEC-DP-AUTH-004). The `.env.local` file (which may contain developer-specific overrides) is gitignored via `.gitignore` entry (SEC-DP-SEC-004).

The `ContainerBuildContract` (E-DP-03) requires `noSecrets: true` — enforced by scanning `docker history --no-trunc` in the `security-scan` CI job (Hadolint + `docker inspect` for `ARG`/`ENV` credential patterns).

### 3.4 Secret Masking in CI Logs

CI pipeline steps that read SSM or Secrets Manager values pipe through GitHub Actions `::add-mask::` (BR-DP-14). This prevents the resolved value from appearing in CI logs even if a step accidentally echoes environment variables. CloudWatch Log Groups have AWS-managed KMS encryption enabled at the CDK `ObservabilityConstruct` level (E-DP-11).

Application structured logs exclude fields named `password`, `secret`, `token`, `key`, and `authorization` from output via the logging configuration. This is enforced by the log format specification and verified by a smoke-log inspection test in CI that checks `grep -i "password\|secret\|token" cloudwatch-logs-sample.json` returns no cleartext matches.

---

## 4. Branch Protection and IaC Change Requirements

### 4.1 Protected Branch Enforcement

Deployment to the shared AWS environment is gated by a GitHub Environment (`shared`) with required reviewers (BR-DP-18). The environment protection rule is the last line of defense after all automated gates pass. A deployment cannot proceed without an explicit approval record in the GitHub Actions run log.

IaC changes (files under `packages/delivery-platform/`, `infrastructure/`, `.github/workflows/`) require CODEOWNERS approval from the designated infrastructure reviewer. This is enforced at the GitHub repository level and referenced by the CI pipeline via the `required_reviewers` condition in the `deploy-shared` job's `environment:` declaration.

### 4.2 CI Pipeline Integrity

Workflow files in `.github/workflows/` are protected by CODEOWNERS. Any change to a workflow file requires the infrastructure reviewer's approval before the branch can be merged (SEC-DP-AUTH from the STRIDE Tampering row). This prevents a malicious PR from modifying the CI pipeline to exfiltrate secrets or bypass gates.

The `security-scan` CI job runs at Stage 2, before image builds (Stage 3). This ordering (BR-DP-15, BR-DP-16) guarantees that no image with known Critical/High vulnerabilities is pushed to ECR. A bypass of the security scan stage would require modifying the `ci.yml` workflow, which itself requires CODEOWNERS approval.

### 4.3 Concurrency Locking

GitHub Actions `concurrency` groups prevent parallel deployments to the shared environment (BR-DP-27). The `deploy-shared` job is in group `deploy-shared-env` with `cancel-in-progress: false` (queue rather than cancel), ensuring CloudFormation stack operations are never interleaved.

---

## 5. Supply Chain Security

### 5.1 CDK and npm Dependency Pinning

All npm dependencies in `packages/delivery-platform/package.json` are pinned to exact versions or tight ranges:

- `aws-cdk-lib`: exact version (e.g., `2.175.3`) — no `^` or `~` for the CDK core package.
- `cdk-nag`: exact version.
- `constructs`: exact peer version compatible with CDK v2.
- Dev dependencies (vitest, TypeScript): exact version pins.

The `pnpm-lock.yaml` lockfile at the monorepo root pins all transitive dependencies. CI uses `pnpm install --frozen-lockfile` (BR-DP-15, `install-lint-typecheck` job step), which fails if the lockfile is out of sync with `package.json`. This prevents supply chain injection via unpinned transitive dependency resolution.

### 5.2 Dependency Vulnerability Scanning

Snyk CLI runs in the `security-scan` CI job against the full dependency tree (SEC-DP-DATA from the OWASP table, A06:2021). Trivy provides a complementary scan with no account requirement, covering OS-level packages in container images. The combined scan policy:

- New Critical or High findings block the pipeline (BR-DP-16).
- Accepted baseline findings require: owner, justification, remediation plan, and expiry ≤ 90 days.
- The `security-baseline.json` file is version-controlled and reviewed on every update.
- The daily `security-baseline.yml` scheduled workflow refreshes vulnerability data against pinned dependency versions. New findings found between PRs generate a GitHub Issue assigned to the infrastructure owner.

### 5.3 Container Image Scanning

ECR enhanced scanning (Amazon Inspector) runs automatically on every image push. Trivy also scans images in CI before push, providing a pre-push gate that catches vulnerabilities before they reach ECR (SEC-DP-DATA from the OWASP A06 row, tech-stack-decisions.md §2.5).

Image tag immutability is enabled on all ECR repositories (`imageTagMutability: IMMUTABLE`). Tags based on Git SHA are permanent — overwriting a deployed tag requires a new commit, preserving the audit trail (INV-DP-01).

### 5.4 SBOM Generation

Syft generates a CycloneDX JSON SBOM for each container image in the `security-scan` CI job. The SBOM is attached as a CI artifact and stored in the deployment audit S3 bucket alongside the `last-stable.json` record. This enables:

- Post-incident dependency auditing without re-running the build.
- License compliance review (GPL/AGPL detection via `license-checker`).
- Regulatory evidence for supply chain attestation.

### 5.5 Dockerfile Security (Hadolint)

Hadolint runs in the `security-scan` job against all five service Dockerfiles. It catches:

- `ARG` or `ENV` instructions containing credential patterns.
- `ADD` (use `COPY` instead for predictable behavior).
- Running as root (`USER` check, ContainerBuildContract BR-DP-02).
- Missing `--no-cache` on `apk` or `apt-get` (stale package index risk).

Zero Hadolint errors at `DL3*` and `SC*` levels are required for the security scan to pass. Warnings may be acknowledged with inline `# hadolint ignore=DL3008` comments that include a justification.

---

## 6. Compliance Controls for the Packaging Layer

### 6.1 OWASP Top 10 Coverage

| OWASP Category | Control in this Design | Evidence |
|---|---|---|
| A01 Broken Access Control | IAM least-privilege per service (§1.1); deploy role permission boundary (§1.1); OIDC trust scope (§2.2); no public DB/cache endpoints (SEC-DP-AUTHZ-006) | CDK Nag scan; CDK assertion tests |
| A02 Cryptographic Failures | TLS 1.2+ at ALB/CloudFront; RDS/ElastiCache in-transit TLS; all buckets SSE; no weak cipher suites | `testssl.sh` post-deploy; CDK Nag `AwsSolutions-ELB2` |
| A03 Injection | CDK constructs generate validated CloudFormation; `--frozen-lockfile` prevents supply chain injection (§5.1) | Lockfile integrity check in CI |
| A05 Security Misconfiguration | CDK Nag 0-Error policy (§1.2); no default VPC; explicit security groups; IMDSv2 required on ECS | CDK Nag report in CI artifact |
| A06 Vulnerable Components | Snyk + Trivy + ECR Inspector scanning (§5.2, §5.3); SBOM (§5.4); expiry-gated exemptions | CI security-scan job pass |
| A07 Authentication Failures | OIDC-only CI credentials (§2); no static keys; session duration limits (§2.2) | CloudTrail; `grep` CI check |
| A08 Software and Data Integrity | Immutable ECR tags (§5.3); SBOM per image (§5.4); digest-pinned ECS task definitions; `last-stable.json` records exact digests | ECR tag immutability setting; deploy script |
| A09 Security Logging and Monitoring | VPC Flow Logs; CloudTrail; CloudWatch alarms with alarm-before-breach thresholds (BR-DP-30); deployment audit log to S3 | Log group retention; alarm CDK assertions |

### 6.2 GDPR Compliance Controls

The packaging layer provisions infrastructure and controls where data lands:

- All CloudWatch Log Groups are configured with `retentionInDays: 30` (SEC-DP-GDPR-002). The CDK `ObservabilityConstruct` sets this on every log group. A CDK assertion test validates no log group has `retentionInDays: Infinity` or an absence of the retention property.
- S3 lifecycle rules on the deployment audit bucket expire deployment artifacts after 90 days and rollback state after 7 days (SEC-DP-GDPR-003). The CDK `Bucket` construct includes `LifecycleRule` configurations for both prefixes.
- No IaC construct provisions a resource that ingests or stores real personal data (SEC-DP-GDPR-001). Seed scripts use synthetic fixtures only (BR-DP-20).
- Application log format specification (enforced at `ObservabilityConstruct` metric filter configuration) excludes PII field names. This is a configuration boundary, not an application code control — the packaging layer cannot prevent an application from logging PII, but it creates the documented interface contract that application units are required to honor.

### 6.3 STRIDE Residual Risk Register

| Threat | Design Controls Applied | Residual Risk | Owner |
|---|---|---|---|
| Spoofing (OIDC forgery) | Exact `sub` claim restriction (§2.2); `aud` equality check | Low — requires GitHub OIDC infrastructure compromise | Platform Team |
| Tampering (malicious PR) | CODEOWNERS on workflow files (§4.2); deploy role blocked on PR sub claim (§2.2) | Medium — relies on GitHub branch protection; emergency bypass policy must be followed | Platform Team |
| Repudiation | S3 audit log with versioning (§3.1 pattern); CloudTrail; GitHub Actions run log retention | Low — three independent audit sources | Platform Team |
| Information Disclosure | No secrets in images (§3.3); runtime injection only (§3.1); CI log masking (§3.4) | Low — standard container hygiene applied | Platform Team |
| Denial of Service | WAF rate limiting (SEC-DP-NET-005); ECS max task count caps; Budget alarms | Medium — application-layer DoS requires app-side rate limiting in platform-core | platform-core unit |
| Elevation of Privilege | Permission boundary on deploy role (§1.1); IMDSv2; no lateral role assumption in task roles | Low — strict role boundaries at CDK construct level | Platform Team |

---

## 7. Security Acceptance Criteria

All criteria below are testable pass/fail. Criteria are organized by enforcement point to reflect when in the delivery pipeline each check fires.

### 7.1 Pre-Commit (Developer Workstation)

| Criterion ID | Description | Tool | Pass Signal |
|---|---|---|---|
| SAC-001 | No secrets in committed files | trufflehog pre-commit hook | Exit 0; 0 findings |
| SAC-002 | No `AWS_ACCESS_KEY_ID` or `AWS_SECRET_ACCESS_KEY` in `.github/` | grep pre-commit hook | Exit 0; 0 matches |
| SAC-003 | No literal ARNs hardcoded in CDK `lib/` constructs | `grep -r "arn:aws:" lib/ \| grep -v props\.\|Fn\.\|this\.` | 0 matches |

### 7.2 CI Stage 1 — Install, Lint, Typecheck

| Criterion ID | Description | Tool | Pass Signal |
|---|---|---|---|
| SAC-004 | Frozen lockfile integrity | `pnpm install --frozen-lockfile` | Exit 0 |
| SAC-005 | No static AWS credential references in workflow files | `grep` in lint step | 0 matches |
| SAC-006 | CDK TypeScript strict-mode compilation passes | `tsc --noEmit --strict` | Exit 0 |

### 7.3 CI Stage 1 — Unit Tests (CDK Assertions)

| Criterion ID | Description | Test Type | Pass Signal |
|---|---|---|---|
| SAC-007 | OIDC trust policy has exact `sub` condition — no wildcard on deploy role | CDK assertion | `Match.objectLike({ StringEquals: { "...sub": <exact-pattern> } })` |
| SAC-008 | Deploy role has permission boundary ARN attached | CDK assertion | `hasResourceProperties('AWS::IAM::Role', { PermissionsBoundary: Match.anyValue() })` |
| SAC-009 | All 5 ECS task definitions have unique `taskRoleArn` and `executionRoleArn` (no sharing) | CDK assertion | 5 distinct role ARN patterns in template |
| SAC-010 | No task role has `Resource: "*"` without `Condition` key | CDK assertion | `countResourcesLike` for wildcard resource returns 0 unacknowledged |
| SAC-011 | All S3 bucket `BlockPublicAccess` is BLOCK_ALL | CDK assertion | `hasResourceProperties('AWS::S3::Bucket', { PublicAccessBlockConfiguration: { BlockPublicAcls: true, ... } })` |
| SAC-012 | All RDS instances have `StorageEncrypted: true` and `PubliclyAccessible: false` | CDK assertion | Template resource property check |
| SAC-013 | All ECR repositories have `ImageTagMutability: IMMUTABLE` and enhanced scanning | CDK assertion | Template resource property check |
| SAC-014 | ECS secret references use `secrets` field, not `environment` | CDK assertion | No `valueFrom: null` in environment array for known secret names |
| SAC-015 | All CloudWatch Log Groups have `RetentionInDays` set | CDK assertion | `countResourcesLike` for log groups without retention returns 0 |
| SAC-016 | VPC has no `0.0.0.0/0` inbound on RDS or ElastiCache security groups | CDK assertion | Security group ingress rules inspection |
| SAC-017 | All ECS task network configs have `AssignPublicIp: DISABLED` | CDK assertion | `hasResourceProperties` on AWS::ECS::Service |

### 7.4 CI Stage 2 — Security Scan

| Criterion ID | Description | Tool | Pass Signal |
|---|---|---|---|
| SAC-018 | CDK Nag 0 Error findings | cdk-nag AwsSolutions pack | `cdk synth` exits 0 with 0 errors in nag output |
| SAC-019 | 0 unacknowledged CDK Nag Warning findings | cdk-nag | All warnings have active NagSuppression with owner + expiry |
| SAC-020 | 0 Critical/High dependency vulnerabilities without active exemption | Snyk + Trivy | Exit 0 after baseline filter |
| SAC-021 | SBOM generated (CycloneDX JSON) for each image | Syft | `sbom-{service}-{sha}.json` exists in CI artifacts |
| SAC-022 | 0 GPL/AGPL dependencies in production images | license-checker | Exit 0 |
| SAC-023 | 0 Dockerfile security violations | Hadolint DL3*/SC* | Exit 0 |
| SAC-024 | 0 secrets in image layers | docker history scan + Hadolint | `--no-arg-credentials` check passes |

### 7.5 CI Stage 3 — Build and Push

| Criterion ID | Description | Tool | Pass Signal |
|---|---|---|---|
| SAC-025 | Each pushed image tagged with 12-char Git SHA, not `latest` | Deploy script | Tag regex `^[0-9a-f]{12}$` matches |
| SAC-026 | Image digest (`sha256:`) recorded in build outputs | deploy script output | `image-digest` output variable populated |
| SAC-027 | ECR push uses OIDC-derived credentials only | CI log inspection | No `AWS_ACCESS_KEY_ID` set; `aws ecr get-login-password` present in logs |

### 7.6 Post-Deploy Verification

| Criterion ID | Description | Tool | Pass Signal |
|---|---|---|---|
| SAC-028 | TLS 1.2+ only on ALB and CloudFront; HTTP 80 redirects to HTTPS | `testssl.sh` / `sslyze` | No TLS 1.0/1.1; redirect confirmed |
| SAC-029 | RDS not publicly accessible | `aws rds describe-db-instances` | `PubliclyAccessible: false` |
| SAC-030 | ECS tasks have no public IP | `aws ecs describe-tasks` | `networkInterfaces[].attachmentId` — private IP only |
| SAC-031 | RDS credentials have rotation enabled, schedule ≤ 30 days | `aws secretsmanager describe-secret` | `RotationEnabled: true`, `RotationRules.AutomaticallyAfterDays ≤ 30` |
| SAC-032 | VPC Flow Logs enabled | `aws ec2 describe-flow-logs` | At least one flow log with REJECT traffic active |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — delivery-platform packaging unit; security design covers IaC deployment security, OIDC credentials, and supply chain controls
