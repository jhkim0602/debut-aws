# Incident Response Stage Diary

## Interpretations

- 2026-07-28T10:00:00Z — Single shared AWS environment (no prod/staging separation). Incident response targets one environment. Rollback via deployment-pipeline rollback-runbook.md (ECS service update to previous stable SHA).
- 2026-07-28T10:01:00Z — 2-person team. PagerDuty on-call for CRITICAL/composite alarms. Direct escalation to project owner on P1. No formal NOC/SRE team.
- 2026-07-28T10:02:00Z — Degradation hierarchy from reliability-design.md: U2_DOWN (S2 platform-api unreachable) is highest severity. S2 stop-before-start deployment means any upgrade causes brief planned downtime.

## Deviations

- 2026-07-28T10:03:00Z — No dedicated post-incident review template because the team is 2 people; audit.md and github issues are sufficient tracking mechanisms. Template captures key fields rather than a formal process doc.

## Tradeoffs

- 2026-07-28T10:04:00Z — PagerDuty vs SNS email/SMS for on-call: PagerDuty chosen for CRITICAL alarms because SNS email has ~1 min delivery latency (unacceptable for P1 SLO breach). SNS email covers P2/warning.
