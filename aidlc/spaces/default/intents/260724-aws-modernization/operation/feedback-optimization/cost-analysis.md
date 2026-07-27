# AWS Cost Analysis & Optimization

## Upstream Coverage

- Consumes: `operation/observability-setup/alarms.md` (resource topology — ECS services, RDS, ElastiCache, SQS)
- Consumes: `operation/observability-setup/slo-config.md` (SLO targets constraining cost reduction)
- Consumes: `operation/deployment-execution/deployment-log.md` (deployment topology reference)
- Consumes: `operation/observability-setup/dashboards.md` (resource utilization metrics to track)

---

## Status: ESTIMATED (Pre-Deployment)

No AWS resources are currently deployed. Estimates below are based on provisioned specifications from infrastructure-design artifacts and published AWS pricing (us-east-1, July 2026).

---

## 1. Monthly Cost Estimate

### 1.1 Compute (ECS Fargate)

| Service | vCPU | Memory | Min Tasks | Max Tasks | Hours/Month | Est. Monthly Cost |
|---------|------|--------|-----------|-----------|-------------|-------------------|
| web (Next.js) | 0.5 | 1 GB | 1 | 4 | 730 (1 task) | $26.28 |
| platform-api (NestJS) | 1.0 | 2 GB | 1 | 1 | 730 | $52.56 |
| interview-runtime | 0.5 | 1 GB | 1 | 3 | 730 (1 task) | $26.28 |
| ai-job-worker | 0.5 | 1 GB | 0 | 3 | ~200 (burst) | $7.21 |
| ADOT sidecar (×3) | 0.25 | 0.5 GB | 3 | 3 | 2190 | $39.42 |
| **Compute subtotal** | | | | | | **~$152** |

### 1.2 Data Layer

| Resource | Spec | Est. Monthly Cost |
|----------|------|-------------------|
| RDS PostgreSQL 16 (db.t4g.medium) | Single-AZ, 50GB gp3 | $52 |
| ElastiCache Redis 7.2 (cache.t4g.micro) | Single-node, 0 replicas | $12 |
| **Data subtotal** | | **~$64** |

### 1.3 Networking & CDN

| Resource | Spec | Est. Monthly Cost |
|----------|------|-------------------|
| ALB (platform-alb) | 1 ALB + LCU usage | $22 + ~$5 LCU |
| CloudFront (web-shell) | PriceClass_100, ~50GB/month | $8 |
| NAT Gateway (1 AZ) | Per-hour + data | $32 + ~$5 data |
| VPC endpoints (3) | Interface endpoints | $22 |
| **Networking subtotal** | | **~$94** |

### 1.4 Storage & Messaging

| Resource | Spec | Est. Monthly Cost |
|----------|------|-------------------|
| S3 (assets, artifacts, logs) | ~100GB, infrequent access | $3 |
| SQS (2 queue pairs) | ~100K messages/month | $0.04 |
| ECR (container images) | ~5GB stored | $0.50 |
| **Storage subtotal** | | **~$4** |

### 1.5 Observability

| Resource | Spec | Est. Monthly Cost |
|----------|------|-------------------|
| CloudWatch Logs (4 log groups) | ~10GB ingestion | $5 |
| CloudWatch Metrics (custom) | ~200 metrics | $6 |
| CloudWatch Alarms (~30) | Standard resolution | $3 |
| X-Ray traces (5% sampling) | ~50K traces/month | $2.50 |
| CloudWatch Dashboards (1) | Standard | $3 |
| **Observability subtotal** | | **~$20** |

### 1.6 Security & Identity

| Resource | Spec | Est. Monthly Cost |
|----------|------|-------------------|
| Cognito User Pool | <1000 MAU (free tier) | $0 |
| WAF WebACL (1) + rules | Standard rate | $6 |
| Secrets Manager (5 secrets) | Per-secret + API calls | $2.50 |
| KMS (1 CMK) | Key + ~10K requests | $1.10 |
| **Security subtotal** | | **~$10** |

---

## 2. Total Monthly Estimate

| Category | Estimate |
|----------|----------|
| Compute | $152 |
| Data | $64 |
| Networking | $94 |
| Storage | $4 |
| Observability | $20 |
| Security | $10 |
| **Total** | **~$344/month** |

**Notes:**
- Free-tier credits may reduce actual costs in the first 12 months
- ai-job-worker is zero-based (scales from 0); actual hours depend on job submission rate
- Costs assume minimal traffic during initial operation

---

## 3. Cost Optimization Opportunities

### 3.1 Immediate (No Risk to SLOs)

| Opportunity | Estimated Savings | Effort | Risk |
|-------------|------------------|--------|------|
| Enable S3 Intelligent-Tiering for log archives | $1-2/month | Low | None |
| Reduce CloudWatch Logs retention (30d → 14d for non-audit) | $2/month | Low | Reduced investigation window |
| Use CloudWatch Logs Insights on-demand vs. always-on | Already designed | — | — |

### 3.2 Medium-Term (After Traffic Baseline Established)

| Opportunity | Estimated Savings | Effort | Risk |
|-------------|------------------|--------|------|
| Fargate Spot for ai-job-worker | 30-70% on burst compute | Medium | Task interruption (acceptable for async jobs) |
| RDS Reserved Instance (1yr no-upfront) | ~30% on db.t4g.medium | Low | Commitment lock-in |
| ElastiCache Reserved Node (1yr) | ~30% on cache.t4g.micro | Low | Commitment lock-in |
| Savings Plans (Compute, 1yr no-upfront) | ~20% on Fargate | Low | Commitment lock-in |

### 3.3 Future (Scale-Dependent)

| Opportunity | Trigger | Impact |
|-------------|---------|--------|
| CloudFront Functions for auth token validation | > 1M requests/month | Reduce origin calls |
| Aurora Serverless v2 | If RDS utilization is highly variable | Pay-per-ACU vs fixed instance |
| S3 Express One Zone for hot assets | If CDN cache miss rate > 20% | Faster origin response |

---

## 4. Cost Monitoring Setup

### 4.1 AWS Budgets

| Budget | Threshold | Alert |
|--------|-----------|-------|
| Monthly total | $400 (115% of estimate) | Email to project owner |
| Monthly total | $500 (145% of estimate) | Email + Slack |
| Daily forecast | > $15/day sustained 3 days | Email to both contributors |

### 4.2 Cost Allocation Tags

All resources are tagged for cost attribution:

| Tag Key | Values | Purpose |
|---------|--------|---------|
| `project` | `aws-debut` | Top-level allocation |
| `service` | `web`, `platform-api`, `interview-runtime`, `ai-job-worker`, `shared` | Per-service cost |
| `environment` | `shared` | Single environment |
| `managed-by` | `cdk` | Infrastructure source |

### 4.3 Monthly Review Checklist

1. Compare actual vs estimated for each category
2. Check for unexpected cost spikes (NAT Gateway data transfer is the usual surprise)
3. Review Right Sizing recommendations in AWS Compute Optimizer
4. Check for idle resources (ECS tasks running but receiving no traffic)
5. Validate RDS storage auto-scaling hasn't triggered unexpectedly
