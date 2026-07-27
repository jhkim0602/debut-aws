# Feedback & Optimization — Q&A Derivation Log

## Upstream Coverage

- Consumes: `operation/observability-setup/dashboards.md`
- Consumes: `operation/observability-setup/alarms.md`
- Consumes: `operation/observability-setup/slo-config.md`
- Consumes: `operation/deployment-execution/deployment-log.md`
- Consumes: `operation/performance-validation/load-test-results.md`
- Consumes: `operation/incident-response/incident-plan.md`

---

## Q1: Are SLOs being met? What is the error budget burn rate?

**Answer**: NOT YET MEASURABLE. Environment not provisioned; no traffic exists. All 7 SLOs (platform-api availability 99.5%, 4 latency SLOs, interview-runtime 99% session success, ai-job-worker 98% completion rate) have fully specified measurement infrastructure (CloudWatch metrics, custom metrics, burn rate alerts) but no data points.

**Rationale**: deployment-log.md confirms "Not yet executed" status. slo-config.md provides complete SLI definitions that will activate on first deploy. Error budget burn rate is 0x (no failures possible without traffic).

---

## Q2: Are there cost optimization opportunities?

**Answer**: Yes — three tiers identified from infrastructure-design specifications and AWS pricing:
1. **Immediate** (no risk): S3 Intelligent-Tiering, log retention adjustment — ~$3/month savings
2. **Medium-term** (after baseline): Fargate Spot for ai-job-worker (~30-70% savings on burst), Reserved Instances for RDS/ElastiCache (~30% each)
3. **Future** (scale-dependent): Compute Savings Plans, CloudFront Functions, Aurora Serverless v2

**Rationale**: Total estimated monthly cost is ~$344 based on provisioned specs. The largest cost drivers are ECS Fargate ($152), Networking ($94), and Data Layer ($64). Fargate Spot for the async ai-job-worker is the highest-impact low-risk opportunity.

---

## Q3: Is there configuration or infrastructure drift?

**Answer**: No live infrastructure exists, so no runtime drift is possible. Design-to-implementation audit finds no drift: CDK stacks implement the alarm, dashboard, and SLO specifications as designed. Post-deployment drift detection will use:
- CloudFormation weekly drift detection (all 5 stacks)
- AWS Config rules (6 rules covering security, backup, network)
- CloudTrail monitoring for non-CDK API calls

**Rationale**: Single source of truth is CDK (IaC). All resources tagged `managed-by: cdk`. Console modifications restricted by IAM policy. The drift risk is low for a fresh deployment but increases over time with manual interventions.

---

## Q4: What operational toil can be automated?

**Answer**: Key automation opportunities identified:
1. **Already automated**: Deployment (deploy.yml), rollback (rollback.sh on smoke failure), auto-scaling (ECS Application Auto Scaling), alerting (CloudWatch → SNS → PagerDuty)
2. **To add post-deployment**: Log archive rotation (Kinesis Firehose), secret rotation (Secrets Manager auto-rotate), weekly drift detection (EventBridge scheduled CFN drift)
3. **Manual by design**: Project owner deployment approval, post-incident review, SLO budget policy decisions (freeze at 75%), anomaly detection activation at week 3

**Rationale**: team.md requires human review for security, infrastructure, database, and shared-environment changes. Automation handles deterministic operational tasks; human judgment retained for risk decisions.

---

## Q5: What user behavior patterns suggest new features?

**Answer**: Cannot be assessed pre-deployment. Mechanisms planned for post-deployment observation:
- Per-endpoint request volume from ALB access logs (which features are most used)
- Error patterns from CloudWatch Logs Insights (where users hit failures)
- Latency hotspots from X-Ray service map (where experience degrades)
- Session duration and flow from custom metrics (how users navigate)

**Rationale**: load-test-results.md is "NOT YET EXECUTED" — no synthetic or real user patterns available. Feedback collection mechanisms documented in feedback-loop.md §7 for post-deployment activation.
