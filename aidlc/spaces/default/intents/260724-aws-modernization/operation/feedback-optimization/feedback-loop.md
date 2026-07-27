# Feedback Loop — Inputs to Next Ideation Cycle

## Upstream Coverage

- Consumes: `operation/observability-setup/dashboards.md` (monitoring gaps identified during design)
- Consumes: `operation/observability-setup/alarms.md` (operational coverage gaps)
- Consumes: `operation/observability-setup/slo-config.md` (SLO targets to re-evaluate)
- Consumes: `operation/deployment-execution/deployment-log.md` (deployment readiness gaps)
- Consumes: `operation/performance-validation/load-test-results.md` (validation deferred — gaps)
- Consumes: `operation/incident-response/incident-plan.md` (operational readiness gaps)

---

## Purpose

This document captures actionable improvement items discovered during the Operation phase that feed back into the next Ideation cycle. Each item is prioritized and tagged with the effort level and triggering condition.

---

## 1. High-Priority Improvements (Before First Production Traffic)

| ID | Item | Source | Effort | Trigger |
|----|------|--------|--------|---------|
| FB-01 | Execute load tests in isolated validation window | load-test-results.md (NOT YET EXECUTED) | Medium | Environment provisioned |
| FB-02 | Validate all 30 CloudWatch alarms fire correctly (test each) | alarms.md | Medium | Post-deploy day 1 |
| FB-03 | Validate composite alarm correlation (simulate multi-alarm) | alarms.md §Composite | High | Post-deploy day 1-3 |
| FB-04 | Verify ADOT sidecar metrics reach CloudWatch EMF namespace | dashboards.md + tracing-config.md | Low | Post-deploy day 1 |
| FB-05 | Confirm PagerDuty integration receives test pages | escalation-matrix.md | Low | Post-deploy day 1 |
| FB-06 | Run database migration rollback rehearsal | deployment-log.md Step 4 | Medium | Post-deploy day 2 |

---

## 2. Medium-Priority Improvements (First 2 Weeks)

| ID | Item | Source | Effort | Trigger |
|----|------|--------|--------|---------|
| FB-07 | Activate anomaly detection alarms (2-week training complete) | anomaly-config.md | Low | Week 3 |
| FB-08 | Establish actual SLO baseline from first 7 days of traffic | slo-config.md | Low | Day 7 |
| FB-09 | Validate auto-scaling triggers under real traffic patterns | alarms.md §Auto-Scaling | Medium | Traffic > 50 RPS |
| FB-10 | Test full rollback procedure end-to-end | deployment-log.md §Rollback | High | Week 2 |
| FB-11 | Confirm X-Ray service map shows all 4 services + dependencies | tracing-config.md | Low | Post-deploy day 3 |
| FB-12 | Add `lint` and `typecheck` scripts to remaining 7 packages | ci-pipeline quality-gates.md Action 1 | Medium | Before first feature PR |

---

## 3. Low-Priority Improvements (Ongoing Optimization)

| ID | Item | Source | Effort | Trigger |
|----|------|--------|--------|---------|
| FB-13 | Evaluate Fargate Spot for ai-job-worker | cost-analysis.md §3.2 | Low | After 30 days traffic data |
| FB-14 | Evaluate RDS Reserved Instance | cost-analysis.md §3.2 | Low | After 90 days stable usage |
| FB-15 | Add Firefox/WebKit E2E coverage to pre-deployment validation | team.md testing posture | High | After Chromium critical journeys stable |
| FB-16 | Implement per-endpoint SLO burn rate (beyond aggregate) | slo-config.md | Medium | After aggregate SLO stable |
| FB-17 | Add DAST scanning in isolated validation window | team.md deployment section | High | After first successful deployment |
| FB-18 | Evaluate progressive deployment (canary via CodeDeploy) | deployment-strategy.md | High | After 3+ successful deployments |

---

## 4. Technical Debt Identified

| ID | Debt Item | Origin | Risk if Unaddressed | Suggested Resolution |
|----|-----------|--------|---------------------|---------------------|
| TD-01 | 7 packages missing `lint`/`typecheck` scripts | ci-pipeline quality-gates | CI quality gates partially ineffective | Add scripts before first feature merge |
| TD-02 | 59 skipped integration tests (require real DB/services) | build-test-results.md | Coverage gap for data layer | Enable in CI with test database service |
| TD-03 | No DAST scanning configured | team.md deployment section | Unknown web vulnerabilities | Add OWASP ZAP in validation window |
| TD-04 | Audit log S3 archival pipeline not implemented | log-queries.md | 365-day retention unmet | Implement Kinesis Firehose export |
| TD-05 | platform-api scale-out gated by collaboration POC | deployment-pipeline | Single task = SPOF | Yjs coordination POC required |

---

## 5. Operational Risks Accepted

| Risk | Mitigation | Residual Impact | Review Trigger |
|------|-----------|-----------------|----------------|
| Single-task platform-api (SPOF) | Stop-before-start with ~30s planned downtime on rollback | Brief service interruption during deploys/rollbacks | Collaboration coordination POC completion |
| No multi-AZ for ElastiCache | cache.t4g.micro cost-optimized; Redis used for session/rate-limit only (not durable state) | Cache unavailability forces PostgreSQL fallback | Traffic > 500 RPS or SLO budget consumption > 25% |
| Single shared environment | Isolated validation window for destructive tests; smoke tests gate deploys | No production-like staging for integration testing | Team grows beyond 4 contributors |
| Anomaly detection disabled at deploy | 2-week training requirement; standard alarms provide initial coverage | May miss novel degradation patterns in first 2 weeks | Week 3 activation |

---

## 6. Next Ideation Cycle Inputs

When the team decides to start a new iteration, these items should be considered:

### Feature Candidates (from operational observation)
- Real-time collaboration scaling (Yjs → multi-instance platform-api)
- Progressive deployment capability (canary with traffic shifting)
- Advanced observability (distributed tracing drill-down dashboards)

### Quality Improvements
- Integration test infrastructure (test database + Redis in CI)
- DAST in validation pipeline
- Accessibility testing automation (axe-core in Chromium E2E)

### Infrastructure Evolution
- Multi-AZ Redis (if traffic justifies cost)
- Aurora Serverless v2 evaluation (if RDS utilization is highly variable)
- CDN edge compute for auth token validation

---

## 7. Feedback Collection Mechanisms

| Mechanism | Frequency | Owner | Input To |
|-----------|-----------|-------|----------|
| Weekly SLO review | Weekly | Primary on-call | This document |
| Monthly cost review | Monthly | Project owner | cost-analysis.md |
| Post-incident review | Per incident | Both contributors | incident-plan.md |
| Quarterly architecture review | Quarterly | Both + project owner | Next ideation cycle |
| User feedback (if available) | Continuous | Product owner | Feature backlog |
