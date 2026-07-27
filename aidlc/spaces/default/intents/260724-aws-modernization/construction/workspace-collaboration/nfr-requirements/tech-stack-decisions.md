# Tech Stack Decisions — workspace-collaboration

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for workspace-collaboration

---

## 1. Runtime & Language

### Node.js 20 LTS

| Attribute | Decision |
|---|---|
| Version | Node.js 20.18.x LTS (Active LTS until April 2026, Maintenance until April 2027) |
| Rationale | Hocuspocus 2.x and Socket.IO 4.x are Node.js-native. V8 engine provides optimized WebSocket handling and event-loop concurrency model ideal for persistent connections. Node 20 LTS provides stable `fetch`, `crypto.subtle`, `WebSocket` APIs without polyfills. |
| TypeScript | 5.5.x — strict mode enabled; `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` for safety |
| Module system | ESM (`"type": "module"` in package.json) with TypeScript path aliases |
| AWS target | ECS Fargate with Node.js 20 Alpine container image (~45MB compressed) |

### Decision Rationale

Node.js is the only runtime that provides first-class support for Hocuspocus (the chosen CRDT collaboration framework). The event-loop model handles thousands of concurrent WebSocket connections efficiently without thread-per-connection overhead. Node 20 LTS aligns with the project's 4-8 week timeline by being the current stable release with the longest remaining support window.

---

## 2. Framework & Libraries

### 2.1 NestJS 11.x (Application Framework)

| Attribute | Decision |
|---|---|
| Version | NestJS 11.0.x |
| Rationale | workspace-collaboration runs as a NestJS module within D2 (platform-api). NestJS provides dependency injection, lifecycle hooks, and the `@WebSocketGateway` decorator for Socket.IO integration. The D2 composition root injects verifiers and repositories via NestJS DI container. |
| Constraint respected | Module boundary enforcement (no U2 imports); port-based DI per application design. |

### 2.2 Hocuspocus 2.x (Collaboration Server)

| Attribute | Decision |
|---|---|
| Version | @hocuspocus/server 2.13.x |
| Rationale | Purpose-built Yjs WebSocket server with hook-based extension model (onConnect, onLoadDocument, onStoreDocument, onDisconnect). Provides debounced persistence, document lifecycle management, and awareness protocol support. Integrates directly with Socket.IO transport. |
| Extensions | @hocuspocus/extension-database (custom PostgreSQL adapter) |
| AWS target state | Runs within ECS Fargate Node.js process; no separate infrastructure needed |

### 2.3 Yjs 13.x (CRDT Engine)

| Attribute | Decision |
|---|---|
| Version | yjs 13.6.x |
| Rationale | Industry-standard CRDT library for real-time collaborative editing. Provides conflict-free merge semantics (eventual consistency guaranteed by mathematical properties), efficient binary encoding (`Y.encodeStateAsUpdate`, `Y.encodeStateVector`), and offline edit queue with automatic merge on reconnect. |
| Sub-packages | y-protocols 1.x (sync, awareness, auth protocols) |
| Performance | Binary Yjs updates are compact (delta encoding); full state snapshots for persistence |

### 2.4 Socket.IO 4.x (Transport Layer)

| Attribute | Decision |
|---|---|
| Version | socket.io 4.7.x (server), socket.io-client 4.7.x (for testing) |
| Rationale | Provides WebSocket transport with automatic fallback (HTTP long-polling), rooms/namespaces for workspace isolation, binary payload support for Yjs updates, middleware pipeline for authentication, and reconnection with exponential backoff. Widely adopted with proven stability at scale. |
| Configuration | Namespace: `/collaboration`; `maxHttpBufferSize: 1048576` (1MB); `pingTimeout: 20000`; `pingInterval: 25000`; CORS restricted to approved origins |
| AWS compatibility | WebSocket connections maintained through ALB with sticky sessions (not required due to single-task initial deployment) |

### 2.5 Supporting Libraries

| Library | Version | Purpose |
|---|---|---|
| `@nestjs/websockets` | 11.0.x | NestJS WebSocket gateway integration |
| `@nestjs/platform-socket.io` | 11.0.x | Socket.IO adapter for NestJS |
| `jose` | 5.9.x | JOSE/JWT verification (RS256, JWKS fetching, claim validation) |
| `@aws-sdk/client-cognito-identity-provider` | 3.650.x | Cognito User Pool metadata and JWKS endpoint discovery |
| `uuid` | 10.0.x | UUID v4 generation for connectionId, correlationId |
| `pino` | 9.4.x | Structured JSON logging with correlation ID propagation |
| `pino-http` | 10.3.x | HTTP request logging (health check endpoint) |
| `ioredis` | 5.4.x | Redis client for pub-sub (future multi-instance coordination) |
| `@socket.io/redis-adapter` | 8.3.x | Socket.IO Redis adapter for multi-instance room broadcast (future) |

---

## 3. Database & Storage

### 3.1 PostgreSQL 16

| Attribute | Decision |
|---|---|
| Version | PostgreSQL 16.x |
| Managed service | Amazon RDS for PostgreSQL (shared instance with D2 platform-api) |
| Rationale | Shared PostgreSQL instance owned by D2; workspace-collaboration owns its tables (`workspaces`, `workspace_memberships`, `workspace_documents`, `workspace_document_persist_log`, `workspace_chat_messages`). PostgreSQL 16 provides `jsonb` for settings/metadata, partial indexes for status-filtered queries, range partitioning for persist_log and chat_messages, and `bytea` for Yjs state storage. |
| Connection | Via `pg` (node-postgres) 8.12.x with connection pooling; `sslmode=verify-full` |
| Connection pool | `pg-pool` — min: 2, max: 10 connections per task (single-task deployment) |
| Schema authority | D2 migration authority (versioned migrations via a single schema owner) |

### 3.2 Redis 7 (Future — Coordination POC)

| Attribute | Decision |
|---|---|
| Version | Redis 7.2.x (ElastiCache Serverless or single-node) |
| Rationale | Required for multi-instance coordination: Socket.IO Redis adapter for cross-instance room broadcast, and Hocuspocus Redis extension for document state synchronization. NOT deployed initially (single-task deployment per BR-WC-08). Introduced only after coordination POC gate passes. |
| Protocol | Redis pub-sub for room events; Redis streams for membership revocation propagation |
| Encryption | In-transit TLS (`transit_encryption_enabled: true`); at-rest encryption enabled |
| AWS service | Amazon ElastiCache for Redis (Serverless preferred for cost at low connection count) |

### 3.3 Storage Patterns

| Data | Storage | Rationale |
|---|---|---|
| Yjs document state | PostgreSQL `bytea` column | Single source of truth; versioned with CAS; no separate object store needed at current scale |
| Chat messages | PostgreSQL table (partitioned monthly) | Relational queries (by workspace, time range, thread); moderate volume |
| Presence state | In-memory `Map` structures | Ephemeral by design; lost on restart (acceptable per BR-WC-09) |
| Persist audit log | PostgreSQL partitioned table -> S3 archive after 90 days | Compliance retention with cost optimization |

---

## 4. AWS Services

### 4.1 Compute

| Service | Usage | Configuration |
|---|---|---|
| ECS Fargate | Runs workspace-collaboration as part of D2 (platform-api) task | ARM64 (Graviton); 1 vCPU, 2GB RAM initial; single task (stop-before-start) |
| ECR | Container image registry | Image scanning enabled; lifecycle policy for untagged images |

### 4.2 Networking

| Service | Usage | Configuration |
|---|---|---|
| Application Load Balancer | WebSocket termination; routes `/collaboration` namespace to D2 | Idle timeout: 120s (WebSocket); sticky sessions: disabled (single task) |
| CloudFront | Edge TLS termination; WebSocket passthrough | WebSocket protocol support enabled; origin protocol: HTTPS |
| VPC | Network isolation | Private subnets for ECS; isolated subnets for RDS/ElastiCache |
| Security Groups | Port-level access control | ECS SG -> RDS (5432), ElastiCache (6379); ALB -> ECS (container port) |
| NAT Gateway | Outbound internet for AWS API calls | Single AZ initially (cost); multi-AZ at scale |

### 4.3 Data

| Service | Usage | Configuration |
|---|---|---|
| RDS PostgreSQL 16 | Primary data store | Multi-AZ: single instance initially; automated backups: 7 days; encryption: KMS |
| ElastiCache Redis 7 | Pub-sub coordination (post-POC) | Serverless or single-node; TLS enabled; auth token via Secrets Manager |
| S3 | Persist log archive (>90 days) | SSE-S3 encryption; lifecycle policy; versioning disabled (append-only) |

### 4.4 Security & Identity

| Service | Usage | Configuration |
|---|---|---|
| Cognito User Pool | JWT issuer; JWKS endpoint for token verification | User Pool shared with D2; no direct Cognito calls from U3 (verifier injected) |
| Secrets Manager | DB credentials, Redis auth token | 90-day rotation; resource-based access policy per task role |
| KMS | Encryption key management for RDS, Secrets Manager | AWS-managed CMK; key policy restricts to service roles |
| IAM | Task-level least-privilege roles | Separate task role from execution role; scoped to specific resource ARNs |

### 4.5 Observability

| Service | Usage | Configuration |
|---|---|---|
| CloudWatch Logs | Structured application logs (JSON via Pino) | 30-day retention; log group per service |
| CloudWatch Metrics | Custom metrics (connection count, message rate, presence count) | 1-minute resolution; anomaly detection |
| CloudWatch Alarms | Alerting on SLI breach, error rate, connection saturation | Action: SNS -> team notification |
| X-Ray / OTel | Distributed tracing with correlation IDs | Trace context propagated through Socket.IO events |

### 4.6 AWS Target State Alignment

All infrastructure choices use AWS-managed services exclusively (no third-party SaaS for runtime dependencies). This aligns with the project's AWS-only target state while maintaining the ability to swap individual services if POC evidence supports it (per project rule: AWS-only goal with POC-based swap decisions).

---

## 5. Testing Stack

### 5.1 Unit Testing

| Tool | Version | Purpose |
|---|---|---|
| Vitest | 2.1.x | Test runner; fast ESM-native execution; compatible with NestJS |
| @nestjs/testing | 11.0.x | NestJS test module builder for DI container testing |
| vitest-mock-extended | 2.0.x | Type-safe mock generation for ports and repositories |

### 5.2 Integration Testing

| Tool | Version | Purpose |
|---|---|---|
| Testcontainers | 10.13.x | Disposable PostgreSQL 16 container for repository integration tests |
| socket.io-client | 4.7.x | Client for WebSocket integration tests |
| @testcontainers/postgresql | 10.13.x | PostgreSQL-specific test container with migration support |

### 5.3 Contract Testing

| Tool | Version | Purpose |
|---|---|---|
| Custom Socket.IO contract harness | N/A | Validates event schema (client-to-server and server-to-client) per domain-entities.md §6 |
| Zod | 3.23.x | Runtime schema validation for Socket.IO event payloads in tests |

### 5.4 Security Testing

| Tool | Version | Purpose |
|---|---|---|
| npm audit | Built-in | Dependency vulnerability scanning |
| Snyk | Latest CLI | Deep dependency analysis; license compliance |
| ESLint security plugins | eslint-plugin-security 3.x | Static analysis for injection, prototype pollution |
| git-secrets | Latest | Pre-commit hook for credential detection |
| Custom JWT test suite | N/A | Authentication boundary tests (ST-AUTH-01..08) |

### 5.5 Performance Testing

| Tool | Version | Purpose |
|---|---|---|
| k6 | 0.52.x | WebSocket load testing (connection ramp, sustained broadcast) |
| k6-plugin-websocket | Built-in | Native WebSocket protocol support in k6 |
| Artillery | 2.0.x | Alternative for Socket.IO-specific protocol testing |

### 5.6 Coverage Requirements

| Metric | Target | Enforcement |
|---|---|---|
| Line coverage | >= 80% (per workload final floor) | Vitest coverage reporter; CI gate |
| Branch coverage | >= 70% (tracked, not blocking initially) | Ratchet from measured baseline |
| Changed-code coverage | Must not regress from baseline | Diff-based coverage check in CI |
| Critical path coverage | 100% for auth, authz, persistence paths | Explicit test inventory per security acceptance criteria |

---

## 6. Alternatives Rejected

### 6.1 Runtime Alternatives

| Alternative | Reason Rejected |
|---|---|
| **Deno** | Hocuspocus and Socket.IO do not officially support Deno. Ecosystem compatibility risk outweighs Deno's security model benefits for a 4-8 week timeline. |
| **Go (gorilla/websocket)** | No Yjs CRDT server implementation in Go. Would require reimplementing Hocuspocus protocol from scratch. Unacceptable effort for team of 2. |
| **Python (FastAPI + WebSocket)** | Yjs server libraries are Node.js-native. Python Yjs bindings (ypy) are experimental and lack Hocuspocus-equivalent hook system. |
| **Bun** | Hocuspocus and Socket.IO adapter tested primarily on Node.js. Bun's WebSocket API differences could introduce subtle bugs. Risk too high for collaboration reliability requirements (99.5% SLA). |

### 6.2 Framework Alternatives

| Alternative | Reason Rejected |
|---|---|
| **Express.js (standalone)** | No DI container; workspace-collaboration runs within D2's NestJS composition root. Standalone Express would break the architectural decision for shared lifecycle and port injection. |
| **Fastify** | D2 already uses NestJS. Running a separate Fastify process would violate the single-deployable constraint for initial single-task architecture. |
| **tRPC** | WebSocket support is limited; no Socket.IO room/namespace semantics; no Hocuspocus integration path. |

### 6.3 Collaboration Framework Alternatives

| Alternative | Reason Rejected |
|---|---|
| **Liveblocks** | Third-party SaaS; violates AWS-only target state. Vendor lock-in for core collaboration feature. Cost scales with connections. |
| **PartyKit** | Cloudflare-specific runtime; incompatible with ECS/AWS deployment model. |
| **Custom Yjs WebSocket server** | Hocuspocus already provides the debounced persistence, connection lifecycle, and extension hooks needed. Reimplementing these is unnecessary effort. |
| **ShareDB (OT-based)** | Operational Transform requires central server authority for every operation. Yjs CRDT provides conflict-free offline merge without server coordination, which better matches the eventual-consistency and reconnect requirements (FR-COL-002, FR-COL-003). |
| **Automerge** | Less mature ecosystem for WebSocket server integration. Hocuspocus + Yjs has more production deployments and better documentation. Binary encoding is less efficient than Yjs for document-sized states. |

### 6.4 Database Alternatives

| Alternative | Reason Rejected |
|---|---|
| **MongoDB** | Project standardizes on PostgreSQL 16. Adding a second database engine increases operational burden for 2-person team. PostgreSQL `bytea` + `jsonb` handles all workspace-collaboration data needs. |
| **DynamoDB** | Relational queries needed (membership checks, chat pagination, document ownership joins). DynamoDB single-table design would add complexity without performance benefit at current scale (200 connections/instance). |
| **Supabase Realtime** | Third-party managed service; violates AWS-only target state. Would replace both database and realtime layer, creating vendor dependency. |

### 6.5 Pub-Sub Alternatives (Future Multi-Instance)

| Alternative | Reason Rejected |
|---|---|
| **Amazon MQ (RabbitMQ)** | Heavier operational footprint than ElastiCache Redis. Socket.IO Redis adapter is battle-tested; no equivalent AMQP adapter exists. |
| **Amazon MSK (Kafka)** | Massive over-engineering for room-level pub-sub. Kafka's partition model does not map well to ephemeral WebSocket rooms. |
| **AWS IoT Core** | Designed for IoT device communication; WebSocket support exists but no Socket.IO/Yjs integration. Would require custom protocol bridge. |
| **SNS/SQS** | Pull-based (SQS) adds latency; SNS HTTP push requires public endpoints. Neither provides the sub-50ms pub-sub latency needed for Yjs updates. |

### 6.6 Testing Alternatives

| Alternative | Reason Rejected |
|---|---|
| **Jest** | Slower startup than Vitest for ESM projects. Vitest provides native ESM support, faster watch mode, and compatible assertion API. Project already uses Vitest for other workloads. |
| **Playwright** | Appropriate for E2E browser tests (used at system level) but too heavy for unit/integration testing of WebSocket server logic. |
| **Locust (Python)** | Team uses TypeScript; k6 provides JavaScript-native load test scripting with built-in WebSocket support. Avoids context-switching between languages. |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY
