# Observability Setup — Clarifying Questions and Answers

## Questions and Answers

**Q1: What monitoring and alerting tools are in use?**

Answer: AWS CloudWatch (metrics, logs, alarms, dashboards), AWS X-Ray (distributed tracing), ADOT sidecar (OpenTelemetry export). No third-party APM. All observability infrastructure provisioned via CDK in ObservabilityStack.

Source: infrastructure-services.md §Observability, deployment-architecture.md §3.2 (ADOT Sidecar)

---

**Q2: What are the SLO definitions and error budget policies?**

Answer: See slo-config.md. Key SLOs: 99.5% availability (30-day), p95 job search < 500ms, p95 job apply < 800ms. Error budget exhaustion at 75% freezes non-critical deployments; at 100% freezes all deployments.

Source: performance-design.md, reliability-design.md

---

**Q3: What log retention requirements exist?**

Answer: Security-required audit logs: 90 days CloudWatch (minimum), 365 days S3 archival. Application logs: 30 days CloudWatch. ALB access logs: 90-day transition to IA, 365-day expiry (configured in infrastructure-services.md S3 lifecycle).

Source: security-design.md (compliance audit log retention), infrastructure-services.md

---

**Q4: Is distributed tracing required?**

Answer: Yes. ADOT sidecar in all ECS task definitions. X-Ray as backend. correlationId header propagation across all services. 5% sampling in production; 100% for errors and slow requests.

Source: performance-design.md, deployment-architecture.md §3.2

## Auto-Derived Answers Note

All answers were derived from construction-phase artifacts (nfr-design, infrastructure-design). No blocking ambiguities remain. The observability configuration is fully specified by the upstream NFR and infrastructure design.
