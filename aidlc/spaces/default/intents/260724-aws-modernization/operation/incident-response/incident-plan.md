# Incident Response Plan

This document defines the incident classification, severity levels, response procedures, and post-incident review process for the AWS modernization platform. It is the authoritative reference for how the team handles production incidents.

## Team Context

- **Team size**: 2 confirmed contributors (primary on-call, secondary on-call)
- **Final escalation**: Project owner
- **Environment**: Single shared AWS environment (no dev/staging/prod separation)
- **Critical services**: platform-api (S2, single task, stop-before-start), web (S1), interview-runtime (S3), ai-job-worker (S4)

---

## 1. Severity Classification

### Severity Table

| Severity | Definition | User Impact | Examples |
|----------|-----------|-------------|----------|
| **P1 — Critical** | SLO breach imminent or in progress; user-visible service failure | Users cannot complete core workflows (login, job search, apply, portfolio) | Composite `platform-availability-degraded`; `platform-api-task-loss`; availability SLO fast-burn alert (14.4x) |
| **P2 — Major** | Degradation detected; SLO not yet breaching but at elevated risk | Partial functionality degraded; users experience slowness or feature unavailability | Composite `platform-data-layer-degraded`; DLQ depth > 0; Bedrock circuit OPEN; slow-burn alert (6x) |
| **P3 — Minor** | Warning condition; no current user impact | None visible to users; operational awareness | CPU/memory high (not composite); cache hit ratio low; storage warning; queue age high |

### Classification Criteria

To determine severity, evaluate in order:

1. **Is the core user workflow broken?** (login, search, apply, portfolio view) -> P1
2. **Is the availability SLO burning at > 14.4x?** -> P1
3. **Are composite alarms firing?** -> Severity matches alarm definition (P1 or P2)
4. **Is a single dependency degraded but the service is still serving (fallback active)?** -> P2
5. **Are warning thresholds exceeded without user-visible impact?** -> P3

### SLO Breach Mapping

| SLO | Target | P1 Threshold | P2 Threshold |
|-----|--------|-------------|-------------|
| platform-api availability | 99.5% (3.6h budget/30d) | Fast burn 14.4x: budget exhausted in < 2 days | Fast burn 6x: budget exhausted in < 5 days |
| Job search p95 latency | < 500ms | p95 > 2000ms sustained 5 min | p95 > 500ms sustained 15 min |
| Job apply p95 latency | < 800ms | p95 > 3000ms sustained 5 min | p95 > 800ms sustained 15 min |
| Auth login p95 latency | < 500ms | p95 > 2000ms sustained 5 min | p95 > 500ms sustained 15 min |
| Portfolio showcase p95 latency | < 400ms | p95 > 1600ms sustained 5 min | p95 > 400ms sustained 15 min |
| ai-job-worker completion rate | 98% (24h) | Completion < 90% in 1 hour | Completion < 98% in 6 hours |
| Interview session success | 99% (7d) | Success < 95% in 1 hour | Success < 99% in 24 hours |

---

## 2. Response Time SLAs

| Severity | Acknowledge | Contain | Resolve | Post-Incident Review |
|----------|-------------|---------|---------|---------------------|
| **P1** | 15 minutes | 30 minutes | 2 hours | Within 24 hours |
| **P2** | 30 minutes | 2 hours | 8 hours | Within 72 hours |
| **P3** | Next business day | N/A | Next sprint | Not required (track in backlog) |

### SLA Definitions

- **Acknowledge**: Responder has been notified, confirmed receipt, and posted an initial assessment to #platform-alerts.
- **Contain**: The immediate user impact has been stopped or reduced (e.g., via rollback, scale-up, traffic shed). The root cause may not yet be identified.
- **Resolve**: The service is operating within SLO targets and the immediate fix (rollback, configuration change, or hotfix) is stable. A permanent fix may still be pending.

---

## 3. Incident Lifecycle Phases

### Phase 1: Detect

**Owner**: Automated monitoring (CloudWatch alarms -> SNS -> PagerDuty/Slack)

| Activity | Detail |
|----------|--------|
| Alarm fires | CloudWatch evaluates metric; alarm transitions to ALARM state |
| Notification sent | SNS publishes to platform-alerts topic |
| Routing | CRITICAL alarms -> PagerDuty page; All alarms -> Slack #platform-alerts |
| On-call notified | PagerDuty pages `<primary-oncall>` via configured contact methods |

**Detection sources**:
- CloudWatch composite alarms (primary)
- CloudWatch individual alarms (secondary)
- Burn-rate alerts (SLO-driven)
- User reports via Slack (fallback)
- Deployment smoke test failure (automated)

### Phase 2: Triage

**Owner**: Primary on-call responder

| Activity | Detail |
|----------|--------|
| Acknowledge | Confirm receipt in PagerDuty; post to #platform-alerts |
| Classify severity | Apply severity table criteria; assign P1/P2/P3 |
| Identify scope | Which services, which users, what percentage of traffic |
| Select runbook | Match alarm to runbook (see `runbooks.md`) |
| Communicate | Post severity, scope, and initial assessment to #platform-alerts |

**Triage decision tree**:
1. Is this a known alarm with an existing runbook? -> Follow runbook.
2. Is this caused by a deployment in the last 30 minutes? -> Rollback first, investigate second.
3. Is the root cause unclear? -> Contain first (rollback/restart), then investigate.

### Phase 3: Contain

**Owner**: On-call responder (escalated pair if P1)

| Activity | Detail |
|----------|--------|
| Stop the bleeding | Execute containment action from runbook (rollback, restart, scale) |
| Verify containment | Confirm alarm returns to OK or error rate drops |
| Communicate | Post containment status to #platform-alerts |
| Preserve evidence | Note timestamps, commands executed, log queries used |

**Containment actions by type**:

| Issue Type | Containment Action | Expected Time |
|-----------|-------------------|---------------|
| Bad deployment | Rollback to last-stable.json | < 5 min (auto), < 15 min (manual) |
| Task crash | Force new deployment | < 2 min |
| Dependency failure | Wait for recovery (circuit breaker auto-heals) | Variable |
| Resource exhaustion | Scale up or flush cache | < 5 min |
| Data corruption | Stop services, assess scope | < 10 min |

### Phase 4: Resolve

**Owner**: On-call responder (with secondary if P1)

| Activity | Detail |
|----------|--------|
| Root cause identified | Determine what failed and why |
| Permanent fix applied | Code fix, configuration change, or architectural improvement |
| Monitoring confirmed | Verify alarms return to OK; SLO burn rate normalizes |
| Service validated | Smoke tests pass; user workflows confirmed working |
| Incident closed | Close PagerDuty incident; post resolution to #platform-alerts |

**Resolution criteria**:
- All triggered alarms are in OK state
- Availability SLO burn rate is at or below 1x for 15 minutes
- Smoke tests pass (`scripts/smoke-test.sh --env SHARED_AWS`)
- No active DLQ accumulation

### Phase 5: Review

**Owner**: Both team members (post-incident review meeting)

| Activity | Detail |
|----------|--------|
| Timeline reconstruction | Document every action with timestamps |
| Root cause analysis | 5 Whys or fault tree analysis |
| Prevention actions | Identify and assign preventive measures |
| Documentation | Write blameless postmortem; record in audit.md |
| Follow-up tracking | Create tickets for all action items |

---

## 4. Communication Protocol

### Status Update Cadence

| Severity | Initial Update | Subsequent Updates | Resolution Notice |
|----------|---------------|-------------------|-------------------|
| P1 | Within 15 min of detection | Every 15 minutes until contained; every 30 min until resolved | Immediately on resolution |
| P2 | Within 30 min of detection | Every hour until contained; every 2 hours until resolved | Within 1 hour of resolution |
| P3 | Next business day | Not required | Close in backlog |

### Communication Template

```
[P<severity>] <service-name> — <brief description>

Status: INVESTIGATING | CONTAINED | RESOLVED
Impact: <user-visible impact description>
Started: <ISO timestamp>
Duration: <elapsed time>
Next update: <expected time>

Actions taken:
- <action 1>
- <action 2>

Current hypothesis: <what we think is happening>
```

### Communication Channels

| Channel | Purpose | Audience |
|---------|---------|----------|
| PagerDuty | On-call notification and acknowledgement | On-call responders |
| Slack #platform-alerts | Real-time incident communication | All team members |
| SMS (P1 composite only) | Project owner notification for critical incidents | Project owner |
| GitHub Issues (post-incident) | Postmortem documentation and action tracking | All stakeholders |

---

## 5. Post-Incident Review Process

### Requirements

| Severity | Review Required | Deadline | Participants |
|----------|----------------|----------|-------------|
| P1 | Mandatory | Within 24 hours of resolution | Both team members + project owner |
| P2 | Mandatory | Within 72 hours of resolution | Both team members |
| P3 | Optional | Next sprint planning | Affected responder |

### Blameless Postmortem Template

```markdown
# Post-Incident Review: [Incident Title]

## Summary
- **Severity**: P1/P2
- **Duration**: <start> to <end> (<total minutes>)
- **Impact**: <user-visible impact; requests affected; SLO budget consumed>
- **Root Cause**: <one-sentence root cause>

## Timeline
| Time (UTC) | Event |
|-----------|-------|
| HH:MM | Alarm fired: <alarm-name> |
| HH:MM | On-call acknowledged |
| HH:MM | <investigation step> |
| HH:MM | Containment action: <what was done> |
| HH:MM | Resolution confirmed |

## Root Cause Analysis
<5 Whys or detailed technical explanation>

## What Went Well
- <positive observation>

## What Could Be Improved
- <area for improvement>

## Action Items
| Action | Owner | Due Date | Ticket |
|--------|-------|----------|--------|
| <preventive measure> | <name> | <date> | <link> |
| <detection improvement> | <name> | <date> | <link> |
| <runbook update> | <name> | <date> | <link> |

## SLO Impact
- Error budget consumed by this incident: <X minutes of Y remaining>
- Budget remaining after incident: <Z hours>
```

### Review Recording

Every post-incident review is documented in `audit.md` under the operations section with:
- Complete timeline
- Root cause determination
- All prevention actions with owners and due dates
- SLO budget impact assessment
- Link to the GitHub issue containing the full postmortem

---

## 6. Emergency Bypass Protocol

Per team.md, any emergency bypass of the approved integration, deployment, or operational policy must be:

| Requirement | Description |
|-------------|-------------|
| **Named** | The specific policy being bypassed is identified explicitly |
| **Justified** | A written rationale explains why the bypass is necessary and why normal process cannot be followed |
| **Auditable** | The bypass is logged in audit.md with timestamp, actor, and justification; the PagerDuty incident links to the audit entry |
| **Recoverable** | A tested rollback or recovery path exists and is documented before the bypass executes |
| **Followed by review** | A post-incident review (within 24h for P1, 72h for P2) evaluates whether the bypass was appropriate and whether the policy needs updating |

### Emergency Bypass Scenarios

| Scenario | Bypass Allowed | Additional Requirements |
|----------|---------------|------------------------|
| Deploy hotfix without full CI pipeline | Yes (P1 only) | Manual test evidence; rollback tested; CI backfill within 24h |
| Skip project owner approval for rollback | Yes (P1 only) | Notify project owner immediately; post-rollback review |
| Modify production IAM/security config directly | Yes (P1 only) | Document exact change; revert to IaC within 24h |
| Skip pre-deployment validation window | Yes (P1 hotfix only) | Expanded smoke test; full validation within 48h |

### Bypass Logging Format

```markdown
## Emergency Bypass Record
**Timestamp**: <ISO 8601>
**Actor**: <who executed the bypass>
**Severity**: P1
**Policy Bypassed**: <specific policy name>
**Justification**: <why normal process was insufficient>
**Recovery Path**: <what rollback is available>
**Follow-up**: <ticket/issue for post-bypass review>
```

---

## 7. On-Call Structure

### Rotation

| Role | Responsibility | Coverage |
|------|---------------|----------|
| Primary on-call | First responder; triage and contain | 24/7, weekly rotation |
| Secondary on-call | Backup; escalation for P1 | 24/7, inverse of primary |
| Project owner | Final escalation; deployment approval | Business hours + P1 page |

### Rotation Schedule

With a 2-person team, rotation alternates weekly:
- Week A: `<primary-oncall>` = Person 1, `<secondary-oncall>` = Person 2
- Week B: `<primary-oncall>` = Person 2, `<secondary-oncall>` = Person 1

### On-Call Handoff

At the start of each rotation:
1. Review open incidents and action items
2. Check error budget status (current burn rate)
3. Note any upcoming deployments or maintenance windows
4. Confirm PagerDuty schedule is correct
5. Verify contact methods are working (test page)

---

## 8. Incident Metrics (MTTR/MTTD Tracking)

### Metrics Tracked

| Metric | Definition | Target |
|--------|-----------|--------|
| MTTD (Mean Time to Detect) | Time from incident start to alarm firing | < 5 minutes (P1), < 15 minutes (P2) |
| MTTA (Mean Time to Acknowledge) | Time from alarm to on-call acknowledgement | < 15 minutes (P1), < 30 minutes (P2) |
| MTTC (Mean Time to Contain) | Time from alarm to user impact stopped | < 30 minutes (P1), < 2 hours (P2) |
| MTTR (Mean Time to Resolve) | Time from alarm to full resolution | < 2 hours (P1), < 8 hours (P2) |

### Monthly Review

At the end of each month:
1. Calculate MTTD/MTTA/MTTC/MTTR for all P1 and P2 incidents
2. Compare against targets; identify degrading trends
3. Review error budget consumption
4. Identify repeat incidents (same root cause) and prioritize prevention
5. Feed findings into the next iteration planning cycle (feedback to Ideation)
