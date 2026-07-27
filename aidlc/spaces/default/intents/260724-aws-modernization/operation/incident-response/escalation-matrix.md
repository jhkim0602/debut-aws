# Escalation Matrix

This document maps alarm severity to notification channels, contacts, SLAs, and escalation timers. It is the single source of truth for "who gets paged for what and when."

## Team Contacts

| Role | Placeholder | Notification Methods |
|------|-------------|---------------------|
| Primary On-Call | `<primary-oncall>` | PagerDuty (push + phone), Slack, Email |
| Secondary On-Call | `<secondary-oncall>` | PagerDuty (push + phone), Slack, Email |
| Project Owner | `<project-owner>` | PagerDuty (push), SMS (P1 composite), Slack, Email |

---

## Escalation Matrix

### P1 — Critical (Composite Alarms + Task Loss)

| Alarm | Channel | Contact | Acknowledge SLA | Escalation Timer | Next Escalation |
|-------|---------|---------|----------------|-----------------|-----------------|
| `platform-availability-degraded` | PagerDuty (HIGH) + SMS | `<primary-oncall>` | 15 min | +15 min unack | `<secondary-oncall>` |
| `platform-availability-degraded` | SMS (immediate) | `<project-owner>` | N/A (notification) | N/A | N/A |
| `platform-api-task-loss` | PagerDuty (HIGH) | `<primary-oncall>` | 15 min | +15 min unack | `<secondary-oncall>` |
| `platform-api-slo-fast-burn` (14.4x) | PagerDuty (HIGH) | `<primary-oncall>` | 15 min | +15 min unack | `<secondary-oncall>` |

### P2 — Major (Data Layer + DLQ + Circuit Breaker)

| Alarm | Channel | Contact | Acknowledge SLA | Escalation Timer | Next Escalation |
|-------|---------|---------|----------------|-----------------|-----------------|
| `platform-data-layer-degraded` | PagerDuty (MEDIUM) | `<primary-oncall>` | 30 min | +30 min unack | `<secondary-oncall>` |
| `platform-job-queue-dlq-depth` | PagerDuty (MEDIUM) | `<primary-oncall>` | 30 min | +30 min unack | `<secondary-oncall>` |
| `platform-ai-jobs-dlq-depth` | PagerDuty (MEDIUM) | `<primary-oncall>` | 30 min | +30 min unack | `<secondary-oncall>` |
| `platform-api-bedrock-cb-open` | PagerDuty (MEDIUM) | `<primary-oncall>` | 30 min | +30 min unack | `<secondary-oncall>` |
| `platform-api-pg-cb-open` | PagerDuty (MEDIUM) | `<primary-oncall>` | 30 min | +30 min unack | `<secondary-oncall>` |

### P3 — Warning (Individual Metric Alarms)

| Alarm Category | Channel | Contact | Acknowledge SLA | Escalation Timer | Next Escalation |
|---------------|---------|---------|----------------|-----------------|-----------------|
| ECS CPU/Memory high | Slack #platform-alerts | `<primary-oncall>` | Next business day | None | Backlog ticket |
| RDS latency/storage warn | Slack #platform-alerts | `<primary-oncall>` | Next business day | None | Backlog ticket |
| Redis hit ratio low | Slack #platform-alerts | `<primary-oncall>` | Next business day | None | Backlog ticket |
| ALB 5xx warning (> 1%) | Slack #platform-alerts | `<primary-oncall>` | Next business day | None | Backlog ticket |
| Queue age high | Slack #platform-alerts | `<primary-oncall>` | Next business day | None | Backlog ticket |
| CloudFront error rates | Slack #platform-alerts | `<primary-oncall>` | Next business day | None | Backlog ticket |

---

## Escalation Flow Diagram

```
Alarm fires
    |
    v
[All alarms] ---> Slack #platform-alerts (immediate, all severity)
    |
    +--[CRITICAL tag or composite]---> PagerDuty
    |                                      |
    |                                      v
    |                               Page <primary-oncall>
    |                                      |
    |                          [No ACK within 15 min (P1) / 30 min (P2)]
    |                                      |
    |                                      v
    |                               Page <secondary-oncall>
    |                                      |
    |                          [No ACK within 30 min (P1) / 60 min (P2)]
    |                                      |
    |                                      v
    |                               Page <project-owner>
    |
    +--[P1 Composite alarm]---> SMS to <project-owner> (immediate, in parallel)
```

---

## Escalation Timers (Detailed)

### P1 Escalation Timeline

| Elapsed Time | Action | Trigger |
|-------------|--------|---------|
| T+0 | Alarm fires; Slack notified; PagerDuty pages `<primary-oncall>` | Alarm -> SNS -> PagerDuty |
| T+0 | SMS sent to `<project-owner>` | Composite P1 alarm direct notification |
| T+15 min | If unacknowledged: PagerDuty escalates to `<secondary-oncall>` | PagerDuty escalation policy |
| T+30 min | If unacknowledged: PagerDuty escalates to `<project-owner>` | PagerDuty escalation policy |
| T+30 min | Containment SLA reached; if not contained: both responders collaborate | Policy |
| T+1 hour | If not resolved: `<project-owner>` joins investigation | Policy |
| T+2 hours | Resolve SLA reached; incident must be resolved or escalation rationale documented | Policy |

### P2 Escalation Timeline

| Elapsed Time | Action | Trigger |
|-------------|--------|---------|
| T+0 | Alarm fires; Slack notified; PagerDuty pages `<primary-oncall>` | Alarm -> SNS -> PagerDuty |
| T+30 min | If unacknowledged: PagerDuty escalates to `<secondary-oncall>` | PagerDuty escalation policy |
| T+60 min | If unacknowledged: PagerDuty escalates to `<project-owner>` | PagerDuty escalation policy |
| T+2 hours | Containment SLA reached; if not contained: `<secondary-oncall>` joins | Policy |
| T+4 hours | If not resolved: `<project-owner>` notified of extended incident | Policy |
| T+8 hours | Resolve SLA reached; must be resolved or carry plan documented | Policy |

---

## Promotion Rules

An incident can be promoted (severity increased) based on evolving conditions:

| Current Severity | Promote To | Condition |
|-----------------|-----------|-----------|
| P2 | P1 | Data layer degradation causes pg.circuit_breaker OPEN -> full API failure |
| P2 | P1 | DLQ depth growing + main queue stalled -> complete job processing failure |
| P2 | P1 | Bedrock circuit open + other circuit open -> cascading failure |
| P3 | P2 | Warning condition persists > 1 hour and a composite alarm child is now in ALARM |
| P3 | P2 | Multiple P3 alarms fire simultaneously indicating systemic issue |

---

## PagerDuty Configuration

### Service Configuration

| Property | Value |
|----------|-------|
| Service Name | `platform-cluster` |
| Integration | AWS SNS (HTTPS endpoint) |
| Urgency (P1) | HIGH (phone call + push + SMS) |
| Urgency (P2) | MEDIUM (push + email) |
| Auto-resolve | When alarm returns to OK state (via SNS OK action) |

### Escalation Policy

| Level | Timeout | Targets |
|-------|---------|---------|
| Level 1 | 15 min | `<primary-oncall>` (on-call schedule) |
| Level 2 | 15 min | `<secondary-oncall>` (on-call schedule, inverse) |
| Level 3 | 15 min | `<project-owner>` (fixed) |

### On-Call Schedule

| Schedule | Rotation | Members |
|----------|----------|---------|
| Primary | Weekly (Monday 09:00 UTC) | `<primary-oncall>`, `<secondary-oncall>` (alternating) |
| Secondary | Weekly (inverse of primary) | `<secondary-oncall>`, `<primary-oncall>` (alternating) |

---

## SNS Topic Routing

All alarms publish to a single SNS topic: `platform-alerts` (ARN: `arn:aws:sns:us-east-1:<account>:platform-alerts`).

### SNS Message Attributes

Two independent attributes are published on every CloudWatch alarm SNS notification:

1. **`Severity`** — controls whether the message is routed to PagerDuty at all. Value: `CRITICAL` (for P1 and P2 alarms that page on-call) or absent (for P3 warning alarms that go to Slack only).
2. **`IncidentSeverity`** — controls PagerDuty urgency (HIGH vs MEDIUM) and SMS routing. Value: `P1`, `P2`, or `P3`.

These are set by the CDK `ObservabilityStack` SNS publish action on each alarm. The `alarms.md` `(CRITICAL)` tag documents that the alarm should publish `Severity: CRITICAL` — it does NOT map to PagerDuty HIGH. PagerDuty urgency is governed exclusively by `IncidentSeverity`.

### Subscriber Routing Logic

| Subscriber | Filter | Receives |
|-----------|--------|----------|
| PagerDuty HTTPS endpoint | `Severity = CRITICAL` | All P1 and P2 alarms |
| PagerDuty urgency HIGH | `IncidentSeverity = P1` | P1 alarms only (phone call) |
| PagerDuty urgency MEDIUM | `IncidentSeverity = P2` | P2 alarms only (push notification) |
| Slack Lambda webhook | No filter (all messages) | All alarms (all severities) |
| Email (platform-team@{org}) | No filter (all messages) | All alarms (all severities) |
| SMS (`<project-owner>`) | `IncidentSeverity = P1` + composite alarm name `platform-availability-degraded` | Composite P1 availability alarm only |

### Severity Attribute Mapping

| Alarm | `Severity` attribute | `IncidentSeverity` attribute | PagerDuty Urgency |
|-------|---------------------|------------------------------|-------------------|
| `platform-availability-degraded` (composite) | CRITICAL | P1 | HIGH (phone + SMS to project owner) |
| `platform-api-task-loss` | CRITICAL | P1 | HIGH |
| `platform-api-slo-fast-burn` | CRITICAL | P1 | HIGH |
| `platform-data-layer-degraded` (composite) | CRITICAL | P2 | MEDIUM |
| `platform-job-queue-dlq-depth` | CRITICAL | P2 | MEDIUM |
| `platform-ai-jobs-dlq-depth` | CRITICAL | P2 | MEDIUM |
| `platform-api-bedrock-cb-open` | CRITICAL | P2 | MEDIUM |
| `platform-api-pg-cb-open` | CRITICAL | P2 | MEDIUM |
| All P3 warning alarms | (absent) | P3 | Not routed to PagerDuty |

The `(CRITICAL)` tag in `alarms.md` is a routing flag (→ PagerDuty), not a PagerDuty urgency level. `IncidentSeverity` is the urgency selector. This two-attribute design allows P2 alarms to use PagerDuty for its acknowledgement SLA tracking without triggering phone calls reserved for P1.

---

## Contact Verification

On-call responders must verify their PagerDuty contact methods are working at the start of each rotation:

1. Confirm phone number is current and not in Do Not Disturb
2. Confirm push notifications are enabled for PagerDuty app
3. Run a test page via PagerDuty "Send Test Notification"
4. Confirm Slack #platform-alerts notifications are not muted
5. Confirm email alerts are not filtered to spam

If a responder will be unreachable (flight, appointment, etc.), they must arrange a swap in advance via PagerDuty schedule override.
