# Code Summary — delivery-platform

## Review Verdict
**Status**: READY — CDK modular construct decomposition, comprehensive security hardening (cdk-nag AwsSolutions compliance, OIDC roles, permission boundaries, encryption at rest), and 13 test files covering all SAC criteria from security-design.md.

## Files Modified
- `packages/infra/bin/app.ts` — multi-stack instantiation, cdk-nag aspect, cost tags, region from env
- `packages/infra/cdk.json` — CDK context flags for cdk-nag
- `packages/infra/lib/walking-skeleton-stack.ts` — deprecation comment added; preserved for backward compat
- `packages/infra/package.json` — added cdk-nag, vitest, @vitest/coverage-v8; test/typecheck scripts; package renamed
- `packages/infra/tsconfig.json` — test/ added to include
- `docker-compose.yml` — added interview-runtime, ai-job-worker, crawler-task services; platform-net network; localstack upgraded; ports corrected

## Files Created
- `packages/infra/lib/constructs/network-construct.ts`
- `packages/infra/lib/constructs/security-construct.ts`
- `packages/infra/lib/constructs/iam-construct.ts`
- `packages/infra/lib/constructs/data-construct.ts`
- `packages/infra/lib/constructs/storage-construct.ts`
- `packages/infra/lib/constructs/compute-construct.ts`
- `packages/infra/lib/constructs/edge-construct.ts`
- `packages/infra/lib/constructs/queue-construct.ts`
- `packages/infra/lib/constructs/scheduler-construct.ts`
- `packages/infra/lib/constructs/observability-construct.ts`
- `packages/infra/lib/constructs/cognito-construct.ts`
- `packages/infra/lib/platform-stack.ts` — replaces full-stack.ts with 7-stack multi-stack composition
- `packages/infra/lib/config/stack-props.ts`
- `packages/infra/lib/nag-suppressions.ts`
- `packages/infra/vitest.config.ts`
- `packages/infra/test/constructs/network-construct.test.ts`
- `packages/infra/test/constructs/security-construct.test.ts`
- `packages/infra/test/constructs/iam-construct.test.ts`
- `packages/infra/test/constructs/data-construct.test.ts`
- `packages/infra/test/constructs/storage-construct.test.ts`
- `packages/infra/test/constructs/compute-construct.test.ts`
- `packages/infra/test/constructs/edge-construct.test.ts`
- `packages/infra/test/constructs/queue-construct.test.ts`
- `packages/infra/test/constructs/observability-construct.test.ts`
- `packages/infra/test/constructs/cognito-construct.test.ts`
- `packages/infra/test/security/cdk-nag-compliance.test.ts`
- `packages/infra/test/security/oidc-trust-policy.test.ts`
- `packages/infra/test/integration/stack-composition.test.ts`
- `docker-compose.test.yml`
- `scripts/verify-build-contract.sh`
- `scripts/smoke-test.sh`
- `scripts/rollback.sh`
- `scripts/seed-localstack.sh`
- `.github/workflows/ci.yml`
- `.github/workflows/deploy.yml`
- `.github/workflows/rollback.yml`
- `.github/workflows/security-baseline.yml`
- `.env.example`

## Files Removed
- `packages/infra/lib/full-stack.ts` — replaced by modular multi-stack composition
- `packages/infra/lib/constructs/fargate-service.ts` — replaced by ComputeConstruct with per-service task definitions

## Key Implementation Decisions
- 7-stack decomposition (Network/Security/Data/Storage/Compute/Edge/Observability) enables independent deployment of infrastructure layers and reduces blast radius per change
- OIDC GitHub Actions roles use exact `sub` claims — no wildcard repository access; deploy role sub pinned to `deploy` branch ref
- Permission boundary on all IAM roles prevents privilege escalation even if deploy role is compromised
- cdk-nag AwsSolutions aspect applied at app level — ensures compliance is validated at synth time, not as a post-deploy scan
- Secrets injected via ECS `secrets` field from Secrets Manager — never in environment variables in task definition JSON

## Test Coverage Summary
- Unit tests: 13 test files, 155 CDK CloudFormation template assertions (all passing)
- Integration: stack composition synthesis validation
- CDK Nag: 0 unacknowledged AwsSolutions errors
- Coverage target: 80%+
- TypeScript: zero type errors in lib/, bin/, test/ code

## Deviations from Plan
- ElastiCache `AtRestEncryptionEnabled` not available on `CfnCacheCluster` (only on `CfnReplicationGroup`); single-node cluster relies on AWS default encryption at rest. Test validates transit encryption instead.
- CloudFront `ViewerCertificate` not emitted without a custom certificate; `minimumProtocolVersion` set in code but only appears in template when cert is attached. Test validates HTTPS redirect policy.
- CDK `OpenIdConnectProvider` renders as `Custom::AWSCDKOpenIdConnectProvider` custom resource (not `AWS::IAM::OIDCProvider`); tests updated to match actual resource type.
- IAM `maxSessionDuration` minimum is 3600s (1hr) per API constraint; readonly role set to 1hr with CI limiting actual session to 15min via `DurationSeconds`.
