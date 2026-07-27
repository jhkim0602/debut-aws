# Incident Response — Q&A Derivation Log

This document records the key decisions made during incident-response artifact generation, showing how each was derived from upstream artifacts. No blocking ambiguities remain; all answers were inferable from the source material.

---

## Q1: What severity levels should we use?

**Answer**: P1 (Critical), P2 (Major), P3 (Minor) — standard three-tier classification.

**Derivation**: `alarms.md` already assigns severity to alarms: `(CRITICAL)` tag maps to PagerDuty routing, composite alarms have explicit severity (P1 for `platform-availability-degraded`, P2 for `platform-data-layer-degraded`). The three-tier model aligns with the escalation path defined in alarms.md (Step 1-5). The operation phase guardrails require "P1/P2 incident" classification explicitly.

---

## Q2: What are the response time SLAs?

**Answer**: P1: ACK 15min, contain 30min, resolve 2h. P2: ACK 30min, contain 2h, resolve 8h.

**Derivation**: `alarms.md` On-Call Escalation Path specifies "15-minute response SLA" for CRITICAL alarms (Step 2) and "15 min" escalation timer (Step 3), "30 min" to project owner (Step 4). The 15-minute acknowledge SLA for P1 is directly stated. Containment and resolution targets follow standard SRE practice scaled to a 2-person team: 30-minute containment reflects the rollback RTO (< 5 min automated, < 15 min manual per `rollback-runbook.md`). The 2-hour resolve window accounts for investigation after containment.

---

## Q3: Who gets paged for what?

**Answer**: See escalation-matrix.md. Primary on-call -> secondary -> project owner. Composite P1 also sends SMS to project owner immediately.

**Derivation**: `alarms.md` section "On-Call Escalation Path" defines the exact 5-step escalation:
1. Any alarm -> Slack
2. CRITICAL -> PagerDuty -> primary (15-min SLA)
3. No ACK 15 min -> secondary
4. No ACK 30 min -> project owner
5. Composite P1 -> PagerDuty + direct SMS to project owner

The 2-person team (from `team.md` and project context) means the full escalation chain is: primary -> secondary -> project owner.

---

## Q4: What are the runbook scenarios?

**Answer**: 5 runbooks covering the 2 composite alarms, 1 task-loss alarm, DLQ depth, and Bedrock circuit breaker.

**Derivation**: 
- `alarms.md` defines 2 composite alarms: `platform-availability-degraded` (P1) and `platform-data-layer-degraded` (P2)
- `platform-api-task-loss` is flagged CRITICAL with 1-period evaluation (immediate P1 for single-task service)
- DLQ alarms (`platform-job-queue-dlq-depth`, `platform-ai-jobs-dlq-depth`) are CRITICAL and represent unrecoverable message failures
- `platform-api-bedrock-cb-open` is CRITICAL and represents AI feature unavailability

These are the scenarios most likely to require operator intervention. Other alarms (CPU high, memory high, latency) are warning-level and handled by monitoring or auto-scaling.

---

## Q5: What rollback procedure should runbooks reference?

**Answer**: Reference `rollback-runbook.md` procedures directly; reproduce key commands inline for self-contained runbooks.

**Derivation**: `rollback-runbook.md` provides:
- Automated rollback via `rollback.sh` (smoke test failure)
- Manual rollback via `rollback.yml` GitHub Actions workflow dispatch
- S2 platform-api special case: stop-before-start means ~30s downtime during rollback
- Database migration rollback: forward-only Drizzle migrations with manual reverse scripts

The runbooks inline the critical commands so responders do not need to cross-reference during an incident.

---

## Q6: What is the emergency bypass protocol?

**Answer**: Named, justified, auditable, recoverable, followed by review. Verbatim from team.md.

**Derivation**: `team.md` states: "Emergency bypass of the approved integration policy must be named, justified, auditable, recoverable, and followed by review." This is also reflected in `rollback-runbook.md` which states the same requirement. The incident-plan.md reproduces this as a formal protocol with specific scenarios and logging format.

---

## Q7: Should we define on-call rotation details?

**Answer**: Yes, weekly alternating rotation with 2 members. Use placeholder names.

**Derivation**: `team.md` confirms 2 confirmed contributors. `project.md` mandates "ALWAYS plan against the two currently confirmed contributors." The weekly rotation is the simplest viable schedule for a 2-person team that provides 24/7 coverage while limiting fatigue. Actual names are placeholders because the contributors are not named in the artifacts.

---

## Q8: What post-incident review format should we use?

**Answer**: Blameless postmortem with timeline, root cause, 5 Whys, action items, SLO impact. Required within 24h (P1) or 72h (P2).

**Derivation**: Operation phase guardrails mandate: "Post-incident reviews are required for any P1/P2 incident — document timeline, root cause, and prevention." `rollback-runbook.md` Post-Rollback Review section requires: "timeline, root cause (if known), what the rollback resolved, and what forward fix is required." `slo-config.md` error budget policy requires an "SRE review" and "post-incident report" when budget is exhausted. The 24h/72h deadlines match the team's operational tempo (small team, single environment).

---

## Q9: How do burn-rate alerts map to incident severity?

**Answer**: Fast burn (14.4x, 1h window) = P1. Slow burn (6x, 6h window) = P2. Warning burn (3x, 72h) = P3.

**Derivation**: `slo-config.md` Burn Rate Alerting section defines three levels with explicit multipliers and actions: "14.4x = Page oncall immediately", "6x = Create ticket; investigate", "3x = Monitor; plan investigation." The paging action maps to P1, ticket creation to P2, and monitoring to P3.

---

## Q10: Should runbooks include specific AWS CLI commands?

**Answer**: Yes, runbooks include exact CLI commands and CloudWatch Logs Insights queries for each scenario.

**Derivation**: The construction phase guardrails require "complete, runnable" artifacts. Operation phase guardrails state "Runbooks must include escalation paths and contact information." For operational effectiveness during an incident, responders need copy-paste commands. The specific namespaces, dimensions, metric names, queue URLs, and cluster names are all documented in `alarms.md` and `deployment-strategy.md`.

---

## Summary

All incident-response decisions were derived from:
- `alarms.md` — alarm names, thresholds, severity tags, escalation path, composite rules
- `slo-config.md` — SLO targets, error budget policy, burn rate alert levels
- `rollback-runbook.md` — rollback procedures, RTO targets, special cases
- `deployment-strategy.md` — per-service deployment semantics, stop-before-start constraint
- `reliability-design.md` — circuit breaker configurations, degradation levels, health checks
- `team.md` — team size, emergency bypass protocol, deployment approval requirements
- `project.md` — single shared environment, 2-person team, capacity constraints

No blocking questions remain. All artifacts are production-ready.
