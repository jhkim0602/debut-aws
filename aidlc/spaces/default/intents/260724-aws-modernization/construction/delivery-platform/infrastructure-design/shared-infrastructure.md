# Shared Infrastructure — delivery-platform

## Upstream Coverage

| Artifact | Path |
|---|---|
| Tech Stack Decisions | `construction/delivery-platform/nfr-requirements/tech-stack-decisions.md` §3, §4 |
| Security Design | `construction/delivery-platform/nfr-design/security-design.md` |
| Security Requirements | `construction/delivery-platform/nfr-requirements/security-requirements.md` §4 |
| Services Design | `inception/application-design/services.md` §3 |
| Project Constraints | `project.md` — single account, single region, single VPC, no EKS |

---

## 1. VPC Design

### 1.1 Network Topology

| Property | Value |
|---|---|
| VPC CIDR | `10.0.0.0/16` (65,536 IPs) |
| Region | `us-east-1` |
| Availability Zones | `us-east-1a`, `us-east-1b` |
| DNS Hostnames | Enabled |
| DNS Support | Enabled |

### 1.2 Subnet Layout

| Subnet Type | AZ-a CIDR | AZ-b CIDR | Route Table | Purpose |
|---|---|---|---|---|
| Public | `10.0.0.0/24` | `10.0.1.0/24` | IGW route `0.0.0.0/0` | ALB, NAT Gateway |
| Private (with egress) | `10.0.16.0/22` | `10.0.20.0/22` | NAT route `0.0.0.0/0` | ECS Fargate tasks (S1-S5) |
| Isolated | `10.0.32.0/24` | `10.0.33.0/24` | No internet route | RDS, ElastiCache |

**CIDR rationale**:
- Public `/24` (254 IPs per AZ): Only ALB and NAT Gateway; minimal IP consumption.
- Private `/22` (1022 IPs per AZ): ECS tasks get ENIs; sufficient for scaling up to ~200 concurrent tasks per AZ.
- Isolated `/24` (254 IPs per AZ): Database and cache endpoints only; no growth pressure.
- Total allocated: ~2,800 IPs of 65,536 available; leaves ample room for future expansion.

### 1.3 NAT Gateway

| Property | Value |
|---|---|
| Count | 1 (single NAT in AZ-a for cost optimization) |
| Subnet | Public AZ-a |
| Elastic IP | Allocated and associated |
| High Availability | CDK parameter to add second NAT in AZ-b when needed |

**Cost decision**: Single NAT saves ~$32/month. If AZ-a fails, ECS tasks in AZ-b lose outbound internet (ECR pulls, Bedrock calls). Mitigation: VPC endpoints for critical AWS services reduce NAT dependency. CDK construct accepts `natGateways: 2` parameter for future HA upgrade.

### 1.4 VPC Flow Logs

| Property | Value |
|---|---|
| Traffic Type | REJECT (minimum; upgrade to ALL for investigation) |
| Destination | CloudWatch Logs (`/aws/vpc/flowlogs`) |
| Retention | 30 days |
| IAM Role | Dedicated flow log role with `logs:CreateLogGroup`, `logs:PutLogEvents` |

---

## 2. Shared Application Load Balancer

### 2.1 ALB Configuration

| Property | Value |
|---|---|
| Name | `platform-alb` |
| Scheme | Internet-facing |
| Type | Application |
| Subnets | Public (both AZs) |
| Security Group | `sg-alb` |
| Idle Timeout | 300s (WebSocket support) |
| HTTP/2 | Enabled |
| Access Logs | S3 bucket `{account-id}-platform-alb-logs` |
| Deletion Protection | Enabled |

### 2.2 Security Group: `sg-alb`

| Rule | Protocol | Port | Source | Purpose |
|---|---|---|---|---|
| Inbound | TCP | 443 | `0.0.0.0/0` | HTTPS from internet |
| Inbound | TCP | 80 | `0.0.0.0/0` | HTTP redirect to HTTPS |
| Outbound | TCP | 3000 | `sg-ecs-web` | Forward to S1 |
| Outbound | TCP | 4000 | `sg-ecs-api` | Forward to S2 |
| Outbound | TCP | 8000 | `sg-ecs-interview` | Forward to S3 |

### 2.3 Listeners

| Listener | Port | Protocol | Action |
|---|---|---|---|
| HTTPS | 443 | HTTPS (TLS 1.2+) | Forward to target groups (rules below) |
| HTTP | 80 | HTTP | Redirect to HTTPS (301) |

### 2.4 Routing Rules

| Priority | Condition | Target Group | Stickiness |
|---|---|---|---|
| 1 | Path: `/api/interview/*` | `tg-interview-runtime` | None |
| 2 | Path: `/ws/interview/*` | `tg-interview-runtime` | None (WebSocket) |
| 3 | Path: `/api/*` | `tg-platform-api` | None |
| 4 | Path: `/socket.io/*` | `tg-platform-api` | None (WebSocket) |
| 5 | Default | `tg-web` | None |

### 2.5 Target Groups

| Name | Port | Protocol | Health Check | Deregistration Delay |
|---|---|---|---|---|
| `tg-web` | 3000 | HTTP | GET `/api/health` (15s interval) | 30s |
| `tg-platform-api` | 4000 | HTTP | GET `/health` (15s interval) | 120s |
| `tg-interview-runtime` | 8000 | HTTP | GET `/health` (15s interval) | 120s |

### 2.6 ACM Certificate

| Property | Value |
|---|---|
| Domain | `*.{domain}` (wildcard; specific domain TBD) |
| Validation | DNS validation via Route 53 |
| Key Algorithm | RSA 2048 or ECDSA P-256 |
| Auto-Renewal | Enabled (ACM managed) |
| Association | ALB HTTPS listener + CloudFront distribution |

---

## 3. RDS Cluster (PostgreSQL 16)

| Property | Value |
|---|---|
| Engine | PostgreSQL 16.x |
| Instance Identifier | `platform-db` |
| Instance Class | `db.t4g.medium` (2 vCPU, 4 GB) |
| Multi-AZ | Disabled initially (CDK parameter: `multiAz: false`) |
| Subnet Group | Isolated subnets (both AZs) |
| Security Group | `sg-rds` |
| Storage | 50 GB gp3, auto-scaling max 200 GB |
| IOPS | gp3 baseline (3000 IOPS, 125 MB/s throughput) |
| Encryption at Rest | AES-256 (`aws/rds` managed key) |
| Encryption in Transit | Enforced (`sslmode=require`) |
| Publicly Accessible | `false` |
| Backup Retention | 7 days |
| Backup Window | 03:00-04:00 UTC |
| Maintenance Window | Sun 04:00-05:00 UTC |
| Performance Insights | Enabled (7-day free tier) |
| Enhanced Monitoring | 60s interval |
| Deletion Protection | Enabled |
| Final Snapshot | Required before deletion |
| Master Credentials | Secrets Manager with 30-day rotation |
| Parameter Group | Custom (see below) |

### 3.1 Custom Parameter Group

| Parameter | Value | Purpose |
|---|---|---|
| `log_statement` | `ddl` | Audit schema changes |
| `log_min_duration_statement` | `1000` (ms) | Log slow queries > 1s |
| `shared_preload_libraries` | `pg_stat_statements` | Query performance monitoring |
| `max_connections` | `100` | Sufficient for t4g.medium |
| `idle_in_transaction_session_timeout` | `60000` (ms) | Prevent long idle transactions |
| `statement_timeout` | `30000` (ms) | Prevent runaway queries |

### 3.2 Security Group: `sg-rds`

| Rule | Protocol | Port | Source | Purpose |
|---|---|---|---|---|
| Inbound | TCP | 5432 | `sg-ecs-api` | S2 platform-api access |
| Inbound | TCP | 5432 | `sg-ecs-interview` | S3 interview-runtime access |
| Inbound | TCP | 5432 | `sg-ecs-crawler` | S5 crawler-task access |
| Outbound | None | — | — | No outbound required |

### 3.3 Database Users

| User | Service | Privileges | Notes |
|---|---|---|---|
| `platform_admin` | Migrations (CDK/CI) | ALL on owned schemas | Used only during migration execution |
| `platform_api` | S2 | SELECT, INSERT, UPDATE, DELETE on owned tables | No DDL permissions |
| `interview_runtime` | S3 | SELECT, INSERT, UPDATE, DELETE on interview tables | No DDL permissions |
| `crawler_task` | S5 | SELECT, INSERT, UPDATE, DELETE on content tables | No DDL permissions |

---

## 4. ElastiCache Cluster (Redis 7)

| Property | Value |
|---|---|
| Engine | Redis OSS 7.2.x |
| Cluster ID | `platform-redis` |
| Node Type | `cache.t4g.micro` (0.5 GB) |
| Cluster Mode | Disabled |
| Num Replicas | 0 (single node; CDK parameter for replica) |
| Subnet Group | Isolated subnets (both AZs) |
| Security Group | `sg-redis` |
| Encryption at Rest | Enabled |
| Encryption in Transit | Enabled (TLS required) |
| AUTH Token | Secrets Manager (manual secret) |
| Snapshot Retention | 3 days |
| Snapshot Window | 05:00-06:00 UTC |
| Maintenance Window | Mon 06:00-07:00 UTC |
| Eviction Policy | `allkeys-lru` |
| Max Memory | 80% of node memory |

### 4.1 Security Group: `sg-redis`

| Rule | Protocol | Port | Source | Purpose |
|---|---|---|---|---|
| Inbound | TCP | 6379 | `sg-ecs-api` | S2 platform-api (session, rate limit, pub/sub) |
| Inbound | TCP | 6379 | `sg-ecs-interview` | S3 interview-runtime (optional session cache) |
| Outbound | None | — | — | No outbound required |

---

## 5. S3 Buckets

### 5.1 Static Assets Bucket

| Property | Value |
|---|---|
| Name | `{account-id}-platform-static-assets` |
| Purpose | Tech logos (90+ SVGs), portfolio backgrounds, sample images, Next.js static exports |
| Versioning | Disabled (content addressed by hash) |
| Encryption | SSE-S3 (AES-256) |
| Block Public Access | All blocked |
| Access | CloudFront OAC only (no direct public access) |
| CORS | Origins: `https://*.{domain}`; Methods: GET, HEAD |
| Lifecycle | None (permanent assets) |

### 5.2 Deployment Audit Bucket

| Property | Value |
|---|---|
| Name | `{account-id}-platform-deploy-audit` |
| Purpose | `last-stable.json`, SBOMs, deployment logs, CDK diff outputs |
| Versioning | Enabled |
| Encryption | SSE-S3 (AES-256) |
| Block Public Access | All blocked |
| Access | Deploy role (write); operator IAM (read) |
| Lifecycle | `deploy-artifacts/*` expire 90 days; `rollback-state/*` expire 7 days |

### 5.3 ALB Access Logs Bucket

| Property | Value |
|---|---|
| Name | `{account-id}-platform-alb-logs` |
| Purpose | ALB access logs |
| Versioning | Disabled |
| Encryption | SSE-S3 |
| Block Public Access | All blocked |
| Access | AWS ELB service account (write) |
| Lifecycle | Expire after 30 days |

All buckets enforce `aws:SecureTransport` condition (deny HTTP) and `s3:x-amz-server-side-encryption` condition on PutObject.

---

## 6. CloudFront Distribution

| Property | Value |
|---|---|
| Distribution ID | CDK-generated |
| Alternate Domain Names | `{domain}`, `*.{domain}` (after Route 53 setup) |
| Default Root Object | — (forwarded to ALB origin) |
| Price Class | PriceClass_100 (US, Canada, Europe) |
| HTTP Version | HTTP/2 |
| TLS | TLSv1.2_2021 minimum |
| Viewer Protocol | redirect-to-https |
| IPv6 | Enabled |
| Logging | S3 bucket (optional; deferred to reduce cost) |

### 6.1 Origins

| Origin ID | Type | Domain | Protocol | Notes |
|---|---|---|---|---|
| `s3-assets` | S3 | `{assets-bucket}.s3.amazonaws.com` | OAC (Origin Access Control) | Static assets only |
| `alb-origin` | Custom | `{alb-dns}` | HTTPS only (443) | Application traffic |

### 6.2 Behaviors

| Path Pattern | Origin | Cache Policy | Origin Request Policy | TTL |
|---|---|---|---|---|
| `/static/*` | `s3-assets` | CachingOptimized | — | 30 days |
| `/assets/*` | `s3-assets` | CachingOptimized | — | 7 days |
| `/api/*` | `alb-origin` | CachingDisabled | AllViewerExceptHostHeader | 0 (no cache) |
| `/socket.io/*` | `alb-origin` | CachingDisabled | AllViewerExceptHostHeader | 0 |
| `/ws/*` | `alb-origin` | CachingDisabled | AllViewerExceptHostHeader | 0 |
| `*` (default) | `alb-origin` | CachingDisabled | AllViewerExceptHostHeader | 0 |

### 6.3 Origin Access Control (S3)

| Property | Value |
|---|---|
| Signing Protocol | SigV4 |
| Signing Behavior | Always |
| Origin Type | S3 |

S3 bucket policy allows `s3:GetObject` only from the CloudFront distribution's OAC service principal. No public bucket access.

---

## 7. Route 53 Hosted Zone

| Property | Value |
|---|---|
| Zone Type | Public hosted zone |
| Domain | TBD (registered domain) |
| Records | A/AAAA alias to CloudFront distribution |
| Health Checks | CloudFront distribution health (automatic) |

### 7.1 DNS Records (planned)

| Record | Type | Value | Purpose |
|---|---|---|---|
| `{domain}` | A (Alias) | CloudFront distribution | Root domain |
| `*.{domain}` | A (Alias) | CloudFront distribution | Wildcard subdomains |
| `_acme-challenge.{domain}` | CNAME | ACM validation | Certificate validation |
| `auth.{domain}` | CNAME | Cognito custom domain | Authentication UI |

---

## 8. ACM Certificates

| Certificate | Domain | Region | Associated With |
|---|---|---|---|
| Primary | `*.{domain}`, `{domain}` | `us-east-1` | CloudFront distribution, ALB |

ACM certificates in `us-east-1` can be used by both CloudFront (global) and the regional ALB. DNS validation via Route 53 enables automatic renewal.

---

## 9. Security Groups Summary

| Security Group | Attached To | Inbound | Outbound |
|---|---|---|---|
| `sg-alb` | ALB | 443, 80 from `0.0.0.0/0` | 3000, 4000, 8000 to ECS SGs |
| `sg-ecs-web` | S1 tasks | 3000 from `sg-alb` | All (NAT egress) |
| `sg-ecs-api` | S2 tasks | 4000 from `sg-alb` | All (NAT egress) |
| `sg-ecs-interview` | S3 tasks | 8000 from `sg-alb` | All (NAT egress) |
| `sg-ecs-worker` | S4 tasks | None (no inbound) | All (NAT egress) |
| `sg-ecs-crawler` | S5 tasks | None (no inbound) | All (NAT egress) |
| `sg-rds` | RDS instance | 5432 from `sg-ecs-api`, `sg-ecs-interview`, `sg-ecs-crawler` | None |
| `sg-redis` | ElastiCache | 6379 from `sg-ecs-api`, `sg-ecs-interview` | None |
| `sg-vpc-endpoints` | VPC Endpoints | 443 from private subnets CIDR | None |

---

## 10. VPC Endpoints

| Endpoint | Type | Subnet | Security Group | Purpose |
|---|---|---|---|---|
| `com.amazonaws.us-east-1.s3` | Gateway | N/A (route table) | N/A | S3 access without NAT |
| `com.amazonaws.us-east-1.ecr.api` | Interface | Private | `sg-vpc-endpoints` | ECR API |
| `com.amazonaws.us-east-1.ecr.dkr` | Interface | Private | `sg-vpc-endpoints` | Docker image pull |
| `com.amazonaws.us-east-1.logs` | Interface | Private | `sg-vpc-endpoints` | CloudWatch Logs |
| `com.amazonaws.us-east-1.monitoring` | Interface | Private | `sg-vpc-endpoints` | CloudWatch Metrics |
| `com.amazonaws.us-east-1.secretsmanager` | Interface | Private | `sg-vpc-endpoints` | Secrets Manager |
| `com.amazonaws.us-east-1.ssm` | Interface | Private | `sg-vpc-endpoints` | Parameter Store |
| `com.amazonaws.us-east-1.sqs` | Interface | Private | `sg-vpc-endpoints` | SQS |
| `com.amazonaws.us-east-1.bedrock-runtime` | Interface | Private | `sg-vpc-endpoints` | Bedrock model calls |

VPC endpoints reduce NAT Gateway traffic and cost for AWS service API calls. The S3 gateway endpoint is free; interface endpoints cost ~$7.20/month each.

---

## 11. CDK Stack Organization

| Stack Name | Resources | Dependencies |
|---|---|---|
| `PlatformNetworkStack` | VPC, subnets, NAT, IGW, route tables, flow logs, VPC endpoints | None |
| `PlatformSecurityStack` | Security groups, IAM roles, OIDC provider, permission boundary | Network |
| `PlatformDataStack` | RDS, ElastiCache, Secrets Manager secrets | Network, Security |
| `PlatformStorageStack` | S3 buckets, ECR repositories | Security |
| `PlatformComputeStack` | ECS cluster, task definitions, services, auto-scaling | Network, Security, Data, Storage |
| `PlatformEdgeStack` | ALB, CloudFront, WAF, ACM, Route 53 | Network, Security, Compute |
| `PlatformObservabilityStack` | CloudWatch log groups, dashboards, alarms, SNS topics, X-Ray | Compute |

Each stack is independently deployable. Circular dependencies are prevented by passing outputs via SSM Parameter Store or CloudFormation exports.

---

## 12. Cost Estimate (Monthly)

| Resource | Estimated Cost | Notes |
|---|---|---|
| ECS Fargate (S1: 0.25 vCPU, 0.5 GB avg) | $15 | 1 task avg |
| ECS Fargate (S2: 1 vCPU, 2 GB fixed) | $60 | 1 task always-on |
| ECS Fargate (S3: 0.5 vCPU, 1 GB avg) | $30 | 1-2 tasks avg |
| ECS Fargate (S4: 0.25 vCPU, 0.5 GB avg) | $10 | 0-2 tasks, scales to 0 |
| ECS Fargate (S5: one-shot daily) | $2 | ~5 min/day |
| RDS db.t4g.medium (single AZ) | $55 | On-demand |
| RDS Storage (50 GB gp3) | $6 | |
| ElastiCache cache.t4g.micro | $12 | |
| NAT Gateway (1x) | $32 | Fixed + data processing |
| ALB | $22 | Fixed + LCU |
| CloudFront | $10-50 | Traffic-dependent |
| S3 (all buckets) | $5 | Storage + requests |
| ECR | $3 | Image storage |
| VPC Endpoints (9 interface) | $65 | $7.20 each |
| Secrets Manager (4 secrets) | $2 | |
| CloudWatch (logs, metrics, alarms) | $20-40 | Retention + custom metrics |
| WAF | $6 | Web ACL + rules |
| Route 53 | $1 | Hosted zone |
| **Total Estimate** | **$350-450/month** | Conservative baseline |

Cost optimization levers:
- Savings Plans (Fargate): 20-30% reduction for committed usage
- Reserved RDS: 30-40% reduction for 1-year term
- Remove unused VPC endpoints after traffic pattern analysis
- Single NAT (already chosen)
- S4 scales to 0 when idle

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — shared infrastructure covers VPC, ALB, RDS, ElastiCache, S3, CloudFront, Route 53, ACM, security groups, VPC endpoints, and CDK stack organization within single-account/single-region/no-EKS constraints with cost transparency.
