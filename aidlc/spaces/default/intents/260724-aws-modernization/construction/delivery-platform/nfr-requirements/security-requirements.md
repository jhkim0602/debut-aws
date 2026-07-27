# Security Requirements — delivery-platform

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for delivery-platform

---

## 1. Authentication Requirements

### 1.1 GitHub Actions to AWS (OIDC Federation)

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-DP-AUTH-001 | GitHub Actions MUST authenticate to AWS exclusively via OIDC federation (AssumeRoleWithWebIdentity). No static AWS access keys, secret keys, or session tokens stored in repository secrets or environment variables. | `grep -rn 'AWS_ACCESS_KEY_ID\|AWS_SECRET_ACCESS_KEY' .github/` returns 0 results. CloudTrail shows only `sts:AssumeRoleWithWebIdentity` for CI/CD sessions. |
| SEC-DP-AUTH-002 | OIDC trust policy MUST restrict the `sub` claim to the specific repository and permitted branches/environments (e.g., `repo:org/repo:environment:shared`). Wildcard `sub` claims are forbidden. | IAM role trust policy JSON contains exact `StringEquals` or `StringLike` conditions on `token.actions.githubusercontent.com:sub` matching only the approved repository and ref patterns. |
| SEC-DP-AUTH-003 | OIDC session credentials MUST have a maximum duration of 1 hour (default GitHub Actions OIDC token lifetime). No manual session duration extension beyond 3600s. | `DurationSeconds` in assume-role calls is absent or <= 3600. |
| SEC-DP-AUTH-004 | Docker Compose local development MUST NOT require real AWS credentials. LocalStack MUST be used for local AWS service simulation with test-only credentials (`test`/`test`). | `.env.example` contains only `AWS_ACCESS_KEY_ID=test`, `AWS_SECRET_ACCESS_KEY=test`, `AWS_ENDPOINT_URL=http://localhost:4566`. |

### 1.2 ECR Image Pull/Push

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-DP-AUTH-005 | ECR authentication MUST use the OIDC-derived session credentials. `docker login` tokens MUST be obtained via `aws ecr get-login-password` during CI execution only. | No stored ECR passwords in repository secrets. CI logs show `aws ecr get-login-password` before `docker push`. |
| SEC-DP-AUTH-006 | ECR repository policy MUST restrict push to the CI deploy role ARN and pull to ECS task execution roles only. | `aws ecr get-repository-policy` shows explicit principal restrictions. No `*` principal. |

---

## 2. Authorization Rules

### 2.1 IAM Role Separation

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-DP-AUTHZ-001 | Each deployable (D1-D5) MUST have a dedicated ECS task execution role and task role. No shared task roles across services. | CDK stack defines 5 distinct `TaskDefinition` resources each with unique `executionRole` and `taskRole` ARNs. |
| SEC-DP-AUTHZ-002 | CI pipeline MUST use a dedicated deploy role with permissions scoped to: ECS service update, ECR push, CloudFormation/CDK deploy, S3 deployment-audit write, SSM read, Secrets Manager read. No `AdministratorAccess` or `PowerUserAccess`. | IAM policy document for the deploy role contains explicit resource ARNs. No `Resource: "*"` except for `ecr:GetAuthorizationToken` (required by API). |
| SEC-DP-AUTHZ-003 | CDK bootstrap role MUST be separate from the deploy role with minimal CloudFormation execution permissions. | CDK bootstrap uses `--trust` with a distinct role ARN. CloudTrail confirms different role ARNs for bootstrap vs. deploy. |
| SEC-DP-AUTHZ-004 | ECS task roles MUST follow least-privilege per service purpose: platform-api gets Bedrock invoke + SQS send + RDS connect; interview-runtime gets Bedrock + Transcribe + Polly + RDS; crawler-task gets Bedrock + outbound HTTPS; ai-job-worker gets SQS receive + Bedrock + S3 read. | Each task role policy grants only the actions and resources required by that service. CDK Nag `AwsSolutions-IAM5` (no wildcards in actions) passes. |
| SEC-DP-AUTHZ-005 | No IAM policy MUST use wildcard (`*`) resource without documented justification, owner, and expiry date in the CDK code comments. | CDK Nag scan returns 0 unacknowledged `AwsSolutions-IAM5` findings. |

### 2.2 Network Authorization

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-DP-AUTHZ-006 | Security groups MUST restrict inbound access: ALB accepts 443 only from internet; ECS tasks accept traffic only from ALB security group on service ports; RDS accepts 5432 only from ECS task security groups; ElastiCache accepts 6379 only from ECS task security groups. | CDK-generated SecurityGroup rules match the stated restrictions. No `0.0.0.0/0` inbound on RDS or ElastiCache. |
| SEC-DP-AUTHZ-007 | ECS tasks MUST NOT have public IP addresses. All outbound internet access routes through NAT Gateway. | `assignPublicIp` is `DISABLED` in all Fargate task network configurations. Private subnets have NAT Gateway route. |

---

## 3. Data Protection

### 3.1 Encryption at Rest

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-DP-DATA-001 | RDS PostgreSQL MUST use AWS-managed encryption (AES-256, `aws/rds` KMS key) for storage encryption. | CDK `DatabaseInstance` has `storageEncrypted: true`. RDS describe-db-instances shows `StorageEncrypted: true`. |
| SEC-DP-DATA-002 | S3 buckets (deployment audit, SBOM, static assets) MUST enforce SSE-S3 or SSE-KMS default encryption. Bucket policy MUST deny `PutObject` without encryption header. | CDK `Bucket` uses `encryption: BucketEncryption.S3_MANAGED` minimum. Bucket policy includes `aws:SecureTransport` condition. |
| SEC-DP-DATA-003 | ECR images MUST be encrypted at rest with AES-256 (default ECR encryption). | ECR repository `encryptionConfiguration` confirms `AES256` or `KMS`. |
| SEC-DP-DATA-004 | ElastiCache Redis MUST use at-rest encryption. | CDK `CfnReplicationGroup` has `atRestEncryptionEnabled: true`. |
| SEC-DP-DATA-005 | CloudWatch Logs MUST be encrypted with the default service encryption key. | Log groups do not disable encryption. |

### 3.2 Encryption in Transit

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-DP-DATA-006 | All client-facing endpoints MUST terminate TLS 1.2+ at the ALB or CloudFront level. HTTP (port 80) MUST redirect to HTTPS. | ALB listener on 443 with ACM certificate. Port 80 listener has redirect action to 443. CloudFront `ViewerProtocolPolicy: redirect-to-https`. |
| SEC-DP-DATA-007 | RDS connections from ECS tasks MUST use TLS (`sslmode=verify-full` or `require` with RDS CA bundle). | Connection strings in SSM/Secrets Manager include `?sslmode=require`. Application database config enforces SSL. |
| SEC-DP-DATA-008 | ElastiCache connections MUST use in-transit encryption (TLS). | CDK `CfnReplicationGroup` has `transitEncryptionEnabled: true`. Connection strings use `rediss://` scheme. |
| SEC-DP-DATA-009 | Inter-service communication (ECS task to ECS task via ALB internal) MUST use HTTPS or internal TLS where supported. | Internal ALB listener uses port 443 with internal certificate, or service mesh TLS is configured. |

---

## 4. Network Security

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-DP-NET-001 | VPC MUST use at least 2 Availability Zones with public subnets (ALB, NAT Gateway), private subnets (ECS tasks), and isolated subnets (RDS, ElastiCache). | CDK VPC construct defines `subnetConfiguration` with PUBLIC, PRIVATE_WITH_EGRESS, and PRIVATE_ISOLATED subnet types across 2+ AZs. |
| SEC-DP-NET-002 | RDS and ElastiCache MUST reside in isolated subnets with no internet gateway route. | Subnet route tables for isolated subnets contain no `0.0.0.0/0` route. |
| SEC-DP-NET-003 | VPC Flow Logs MUST be enabled (at minimum REJECT traffic) and delivered to CloudWatch Logs with 30-day retention. | CDK `FlowLog` resource exists. CloudWatch Log Group `/aws/vpc/flowlogs` with retention 30 days. |
| SEC-DP-NET-004 | No SSH/RDP bastion host. Database access for debugging uses AWS Systems Manager Session Manager port forwarding only. | No EC2 instances with port 22/3389 inbound rules. SSM endpoint or NAT egress available for SSM Agent if needed. |
| SEC-DP-NET-005 | WAF (AWS WAFv2) SHOULD be attached to CloudFront or ALB with at minimum: rate limiting (1000 req/5min per IP), AWS managed rule groups (AWSManagedRulesCommonRuleSet, AWSManagedRulesKnownBadInputsRuleSet). | CDK `CfnWebACL` resource with specified rule groups. WAF association with ALB or CloudFront ARN. |

---

## 5. Secret Management

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-DP-SEC-001 | Application secrets (database credentials, Cognito client secret, API keys) MUST be stored in AWS Secrets Manager with automatic rotation where supported (RDS credentials). | No secrets in CDK code, environment variables in task definitions, or `.env` files committed to git. ECS task definitions reference `secrets` from Secrets Manager ARNs. |
| SEC-DP-SEC-002 | Configuration values (non-secret: service URLs, feature flags, log levels) MUST be stored in AWS Systems Manager Parameter Store (SecureString for semi-sensitive, String for public config). | CDK uses `ssm.StringParameter` for configuration. Task definitions use `environment` for non-secret or `secrets` referencing SSM SecureString. |
| SEC-DP-SEC-003 | The IaC codebase MUST NOT contain any plaintext secrets, credentials, passwords, or API keys. CDK Nag `AwsSolutions-SMG4` (Secrets Manager rotation) and custom rules for hardcoded strings MUST pass. | `git secrets --scan` returns 0 findings. CDK Nag scan returns 0 secrets-related findings. `trufflehog` or equivalent pre-commit hook configured. |
| SEC-DP-SEC-004 | Docker Compose `.env.local` MUST be gitignored. `.env.example` MUST contain only placeholder values and LocalStack test credentials. | `.gitignore` contains `.env.local`. `.env.example` has no real credentials (all values are `changeme`, `test`, or `placeholder`). |
| SEC-DP-SEC-005 | GitHub repository secrets MUST be limited to: OIDC role ARN(s) and AWS account ID. No AWS keys, database passwords, or application secrets. | GitHub repository settings show only approved secret names. All runtime secrets are in Secrets Manager, referenced by ARN. |
| SEC-DP-SEC-006 | Secrets Manager secrets MUST have resource policies restricting access to specific ECS task role ARNs. No `Principal: "*"`. | `aws secretsmanager get-resource-policy` shows explicit principal conditions. |

---

## 6. Compliance & Regulatory

### 6.1 OWASP Top 10 (2021) Mitigations in IaC/CI

| OWASP Category | Delivery-Platform Mitigation | Verification |
|---|---|---|
| A01:2021 Broken Access Control | IAM least-privilege per service (SEC-DP-AUTHZ-001~005); security group restrictions (SEC-DP-AUTHZ-006~007); no public DB access | CDK Nag scan + manual IAM review |
| A02:2021 Cryptographic Failures | TLS everywhere (SEC-DP-DATA-006~009); encryption at rest (SEC-DP-DATA-001~005); no plaintext secrets (SEC-DP-SEC-003) | CDK Nag + `tls-checker` smoke test |
| A03:2021 Injection | Not directly applicable to IaC; CDK constructs generate validated CloudFormation. CI pipeline uses `--frozen-lockfile` to prevent supply chain injection. | lockfile integrity check in CI |
| A05:2021 Security Misconfiguration | CDK Nag rules (`AwsSolutions-*`, `HIPAA-*` subset for encryption); no default VPC usage; explicit security groups | CDK Nag zero Critical/High |
| A06:2021 Vulnerable Components | CI dependency scanning (Snyk/Trivy); ECR image scanning on push; SBOM generation | CI security-scan job pass |
| A07:2021 Authentication Failures | OIDC-only authentication (SEC-DP-AUTH-001~003); no static credentials | CloudTrail audit |
| A08:2021 Software and Data Integrity | Immutable container images with digest pinning; SBOM attached to each release; signed commits (recommended) | Image digest verification in deploy step |
| A09:2021 Security Logging and Monitoring | VPC Flow Logs (SEC-DP-NET-003); CloudWatch alarms; CloudTrail enabled; deployment audit log | Log group retention and alarm existence |
| A10:2021 Server-Side Request Forgery | Not directly applicable to IaC layer; mitigated in application code via content-ingestion safe-fetch | N/A for this unit |

### 6.2 GDPR Considerations

| ID | Requirement | Acceptance Criteria |
|---|---|---|
| SEC-DP-GDPR-001 | IaC MUST NOT provision resources that store or process real personal data. All environments use synthetic data only (per NFR-SEC-007). | No production data sources referenced in CDK. Seed scripts use synthetic fixtures only. |
| SEC-DP-GDPR-002 | CloudWatch Logs MUST have 30-day retention to support right-to-erasure timelines. No indefinite log retention. | All CDK LogGroup resources specify `retentionDays: 30`. |
| SEC-DP-GDPR-003 | S3 lifecycle policies MUST auto-expire deployment artifacts after 90 days and backups after 7 days (per NFR-OPS-005). | CDK `LifecycleRule` configurations match stated retention periods. |
| SEC-DP-GDPR-004 | Application logs MUST NOT contain PII (email, name, phone). Correlation IDs use opaque user identifiers only (per NFR-OPS-004). | Log format specification excludes PII fields. Smoke test log inspection confirms no PII patterns. |

---

## 7. STRIDE Threat Summary

| Threat | Attack Vector | Mitigation | Residual Risk |
|---|---|---|---|
| **S**poofing | Attacker forges GitHub OIDC token to assume deploy role | Trust policy restricts `sub` claim to exact repo/branch/environment (SEC-DP-AUTH-002). GitHub's OIDC provider is the only trusted issuer. | Low — requires GitHub infrastructure compromise |
| **T**ampering | Malicious PR modifies CI workflow to exfiltrate secrets or deploy unauthorized code | Branch protection rules require review. Workflow files in `.github/` require CODEOWNERS approval. Environment protection rules gate `shared` deploy. | Medium — relies on branch protection configuration (outside IaC) |
| **R**epudiation | Deployment without audit trail; deny responsibility for a bad deploy | Deployment audit log to S3 with immutable object lock (SEC-DP-DATA-002). CloudTrail records all IAM actions. GitHub Actions run logs retained. | Low — multiple independent audit sources |
| **I**nformation Disclosure | ECR images expose secrets baked into layers; logs expose credentials | Multi-stage Docker builds exclude source/secrets from final image. Secrets injected at runtime via Secrets Manager (SEC-DP-SEC-001). Log filtering excludes sensitive values. | Low — standard container hygiene practices |
| **D**enial of Service | Attacker floods ALB or triggers excessive ECS scaling to exhaust budget | WAF rate limiting (SEC-DP-NET-005). ECS max task count caps. Budget alarms (NFR-OPS-006). ALB connection limits. | Medium — WAF mitigates volumetric; application-layer DoS requires additional rate limiting in app code |
| **E**levation of Privilege | Compromised ECS task escalates IAM permissions | Task roles have no `iam:*` permissions. No `sts:AssumeRole` to other roles. Security group prevents lateral movement to management plane. IMDSv2 required (no credential theft from metadata). | Low — strict role boundaries and IMDSv2 |

---

## 8. Security Test Acceptance Criteria

### 8.1 IaC Security Scanning

| Test | Tool | Pass Criteria | Frequency |
|---|---|---|---|
| CDK Nag compliance | `cdk-nag` v2.x with `AwsSolutions` pack | 0 Error-level findings. 0 unacknowledged Warning-level findings. | Every `cdk synth` (pre-commit and CI) |
| Static secret detection | `trufflehog` or `git-secrets` | 0 findings in committed files | Pre-commit hook + CI |
| Dependency vulnerability | Snyk or Trivy | 0 Critical/High without accepted exemption (owner + expiry) | CI on every push |
| Container image scan | ECR enhanced scanning (Inspector) | 0 Critical/High CVEs without accepted exemption | On ECR push |
| SBOM generation | Syft | Valid CycloneDX JSON produced for each image | CI build-images job |
| License compliance | `license-checker` | No GPL/AGPL dependencies in production images | CI security-scan job |

### 8.2 Infrastructure Security Verification

| Test | Method | Pass Criteria |
|---|---|---|
| No public RDS/ElastiCache endpoint | CDK assertion test + `aws rds describe-db-instances` | `PubliclyAccessible: false` for all instances |
| No public IP on ECS tasks | CDK assertion test | `assignPublicIp: DISABLED` in all task network configs |
| TLS on all endpoints | `testssl.sh` or `sslyze` against ALB/CloudFront | TLS 1.2+ only; no weak ciphers; valid certificate chain |
| IAM policy least-privilege | `iamlive` or `access-analyzer` after deploy | No unused permissions in task roles after 7-day observation |
| Security group no-ingress validation | CDK assertion test | No `0.0.0.0/0` ingress on any non-ALB security group |
| OIDC trust policy correctness | Unit test on CDK trust policy construct | `sub` condition matches only approved repo/branch patterns |
| Secret rotation | Secrets Manager audit | RDS credentials have rotation enabled with <= 30 day schedule |

### 8.3 CI Pipeline Security

| Test | Method | Pass Criteria |
|---|---|---|
| Frozen lockfile enforcement | `pnpm install --frozen-lockfile` in CI | Non-zero exit on lockfile mismatch |
| No secrets in build args | Dockerfile review + Hadolint | No `ARG` or `ENV` containing credential patterns |
| Image digest pinning | Deploy script verification | ECS task definitions reference image by `sha256:` digest, not mutable tag alone |
| Workflow file integrity | GitHub branch protection + CODEOWNERS | Changes to `.github/workflows/` require designated reviewer approval |
| Artifact immutability | ECR image tag immutability | ECR repository has `imageTagMutability: IMMUTABLE` |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — Security requirements are comprehensive (8 sections, 30+ testable requirements), each with concrete acceptance criteria (CLI commands, CDK assertions, CloudTrail audit). OWASP Top 10 and STRIDE coverage is present. Tech stack decisions (companion artifact) provide proper alternatives-rejected rationale across 6 categories. Minor Compose spec version inconsistency with domain-entities (3.8 vs 3.9) is non-blocking. ECS task execution role separation policy (SEC-DP-AUTHZ-001) versus the single shared execution role in domain-entities E-DP-06 is a design-level decision deferred to Infrastructure Design -- the security requirement correctly sets the policy target. All upstream NFR references are traceable. Unit kind (packaging) is properly reflected in scope -- no application-level business logic requirements intruded.
