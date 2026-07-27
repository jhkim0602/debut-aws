# Bolt 01 — Walking Skeleton Code Generation Plan

## 목표

인증+프로필 수직 슬라이스: UI → API → DB → AWS 환경 → telemetry → rollback 경로 증명

## 생성 항목

### 1. data-contracts (minimal)
- [x] Drizzle schema: users, user_profiles
- [x] SQL migration: 0001_create_users.sql
- [x] package.json + drizzle.config.ts
- [x] Type exports (User, UserProfile, NewUser, NewUserProfile)

### 2. platform-api (auth + profile)
- [ ] NestJS bootstrap (main.ts, app.module.ts)
- [ ] Auth module (Cognito JWT strategy, guard, decorator)
- [ ] Profile module (controller, service, drizzle provider)
- [ ] Health module (terminus)
- [ ] OpenTelemetry tracing setup
- [ ] Dockerfile
- [ ] E2E test skeleton

### 3. web-shell (login + profile page)
- [ ] Next.js 15 App Router setup
- [ ] NextAuth v5 Cognito provider
- [ ] Login page
- [ ] Profile page (protected)
- [ ] API client library
- [ ] Middleware (route protection)
- [ ] Dockerfile

### 4. infra (CDK)
- [ ] VPC (2 AZ, 1 NAT)
- [ ] RDS PostgreSQL (t4g.micro)
- [ ] Cognito User Pool + Client
- [ ] ECS Cluster + 2 Fargate services
- [ ] ALB with path routing
- [ ] CloudWatch log groups

### 5. Root config
- [x] docker-compose.yml (postgres, platform-api, web-shell, otel-collector)
- [x] pnpm-workspace.yaml
- [x] Root package.json
- [x] .env.example
- [x] otel-collector-config.yaml

## 검증 기준

1. `docker compose up` → postgres healthy, platform-api /health 200
2. Cognito JWT mock으로 GET /profile 인증 통과
3. web-shell login → callback → profile 표시
4. CDK synth 성공 (CloudFormation template 생성)
5. OTel trace 수집 확인 (debug exporter)
