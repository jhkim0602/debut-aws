# Observability Setup Stage Diary

## Interpretations

- 2026-07-28T04:00:00Z — ADOT sidecar specified in deployment-architecture.md §3.2 for all ECS task definitions. X-Ray as trace backend. CloudWatch Metrics + Logs + Alarms as the full observability stack. No third-party APM required.
- 2026-07-28T04:01:00Z — SLO targets derived from platform-core performance-design.md: p95 job search < 500ms, job apply < 800ms, auth < 500ms, portfolio < 400ms. Availability target 99.5% per 30-day window from reliability requirements.
- 2026-07-28T04:02:00Z — 7 artifacts generated in parallel workflow (dashboards, alarms, slo-config, log-queries, tracing-config, anomaly-config, questions).

## Deviations

- 2026-07-28T04:03:00Z — CloudWatch Anomaly Detection requires 2-week training period on live data. Anomaly alarms documented with a delayed activation note (enable at week 3 of live operation). This is a known CloudWatch limitation.
- 2026-07-28T04:04:00Z — Actual dashboard CDK deployment deferred; dashboards.md documents widget specifications and CDK IaC reference rather than live dashboard screenshots.

## Tradeoffs

- 2026-07-28T04:05:00Z — Third-party APM (Datadog, New Relic) vs AWS-native observability: chose AWS-native (CloudWatch + X-Ray + ADOT). Rationale: 2-person team; no additional vendor cost; sufficient for single-environment operation; ADOT provides vendor-agnostic instrumentation so migration to third-party is possible later.
- 2026-07-28T04:06:00Z — Trace sampling rate: 5% base in production. Higher rates increase X-Ray cost linearly. 5% provides statistically significant sample for latency analysis. 100% sampling for errors and slow requests ensures full diagnostic coverage for issues.

## Open Questions

- 2026-07-28T04:07:00Z — SNS topic oncall subscription: email address for oncall rotation not yet configured. Needs to be set up during environment provisioning. Alert routing is documented but email/PagerDuty config is a post-provisioning step.
- 2026-07-28T04:08:00Z — CloudFront metrics (5xxErrorRate, OriginLatency) require enhanced CloudFront metrics (additional cost ~$10/month for 50 additional metrics). Given the 2-person team, confirm this cost is acceptable before enabling.
