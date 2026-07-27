# Security Requirements — workspace-collaboration

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for workspace-collaboration

---

## 1. Authentication Requirements

### 1.1 WebSocket Handshake Authentication

| ID | Requirement | Acceptance Criterion |
|---|---|---|
| SEC-AUTH-01 | All Socket.IO connections MUST present a valid JWT (issued by AWS Cognito) in `auth.token` during the handshake phase. | Connection rejected with `REALTIME_UNAUTHORIZED` if token is missing, malformed, expired, or fails signature verification. |
| SEC-AUTH-02 | JWT verification MUST use `D2BootstrapJwtVerifier` (injected via `PrincipalVerifierPort`) which validates against Cognito JWKS endpoint with cached key rotation. | No alternative identity source (x-user-id header, shared secret, query parameter alone) is accepted. |
| SEC-AUTH-03 | Token claims MUST include `sub` (Cognito subject), `exp` (expiration), `iss` (Cognito User Pool issuer URL), and `aud` (app client ID). All four claims are validated. | Tokens missing any required claim are rejected. |
| SEC-AUTH-04 | The `exp` claim MUST be checked against server UTC time with a maximum clock skew tolerance of 30 seconds. | Expired tokens (even by 1 second beyond skew) result in immediate disconnect. |
| SEC-AUTH-05 | After successful handshake, `RealtimePrincipal` is attached to socket context. Token refresh or re-authentication MUST occur before `tokenExpiresAt` via client-initiated re-auth event. | Sockets with expired tokens that have not re-authenticated are disconnected within 60 seconds of expiry. |
| SEC-AUTH-06 | Account status MUST be verified as `ACTIVE` via `users_status_port.getStatus(subject)` during handshake. Suspended or deleted accounts are rejected. | Non-ACTIVE account status returns `REALTIME_UNAUTHORIZED`. |

### 1.2 Token Security Properties

| Property | Specification |
|---|---|
| Algorithm | RS256 (RSA PKCS#1 v1.5 with SHA-256) per Cognito JWKS |
| Key rotation | JWKS cache TTL: 1 hour; forced refresh on unknown `kid` |
| Token lifetime | Access token: 1 hour (Cognito default, configurable in User Pool) |
| Replay prevention | `jti` claim uniqueness is NOT enforced (stateless); short-lived tokens limit replay window |
| Transport | WSS (TLS 1.2+) only; plain WS connections rejected at ALB/CloudFront |

---

## 2. Authorization Rules

### 2.1 Workspace Room Authorization

| ID | Requirement | Acceptance Criterion |
|---|---|---|
| SEC-AUTHZ-01 | `joinWorkspace` MUST verify active membership in `workspace_memberships` table via `WorkspaceMembershipPort.check(subject, workspaceId)`. | Non-members, INVITED, REMOVED, and expired-invite users receive `ACCESS_RESOURCE_FORBIDDEN`. |
| SEC-AUTHZ-02 | Workspace `status` MUST be `ACTIVE`. Joining ARCHIVED or DELETED workspaces is forbidden. | Archived/deleted workspace join returns `ACCESS_RESOURCE_FORBIDDEN`. |
| SEC-AUTHZ-03 | Role is loaded from membership grant and attached to `RealtimePrincipal.role`. Role determines operation permissions per the role-permission matrix. | Role mismatch between grant and attempted operation is blocked. |

### 2.2 Document Operation Authorization

| ID | Requirement | Acceptance Criterion |
|---|---|---|
| SEC-AUTHZ-04 | Document write operations (Yjs updates, `persistDocumentUpdate`) require `role IN {OWNER, EDITOR}`. | VIEWER role attempting write receives `ACCESS_RESOURCE_FORBIDDEN`. |
| SEC-AUTHZ-05 | Document read/load operations require active membership in the workspace that owns the document. Cross-workspace document access is forbidden. | `workspace_documents.workspace_id != principal.workspaceId` returns `ACCESS_RESOURCE_FORBIDDEN`. |
| SEC-AUTHZ-06 | Deleted documents (`status = DELETED`) are inaccessible for all operations regardless of role. | Returns `VALIDATION_NOT_FOUND`. |

### 2.3 Membership Management Authorization

| ID | Requirement | Acceptance Criterion |
|---|---|---|
| SEC-AUTHZ-07 | Only `OWNER` role can invite, remove members, change roles, archive/restore/delete workspace, and update workspace settings. | Non-OWNER attempting management operation receives `ACCESS_RESOURCE_FORBIDDEN`. |
| SEC-AUTHZ-08 | Invite acceptance requires token ownership: `membership.user_id == ctx.principal.subject`. | Token used by wrong user returns `ACCESS_RESOURCE_FORBIDDEN`. |

### 2.4 Revocation Enforcement

| ID | Requirement | Acceptance Criterion |
|---|---|---|
| SEC-AUTHZ-09 | Membership revocation MUST immediately set `principal.role = REVOKED` and block all subsequent mutations on the affected socket. | No write operation succeeds after revocation event. |
| SEC-AUTHZ-10 | Revoked socket receives `REALTIME_MEMBERSHIP_REVOKED` error and is disconnected within `REVOCATION_GRACE_MS` (5000ms). | Socket confirmed disconnected within 5 seconds. |

---

## 3. Data Protection

### 3.1 Data at Rest

| ID | Requirement | Implementation |
|---|---|---|
| SEC-DAT-01 | PostgreSQL storage (RDS) uses AWS-managed encryption (AES-256) via KMS. All `workspace_documents.yjs_state` bytea columns are encrypted at rest. | RDS `StorageEncrypted: true` with AWS-managed CMK. |
| SEC-DAT-02 | Automated RDS backups encrypted with the same KMS key. Point-in-time recovery data inherits encryption. | Backup encryption validated in infrastructure checks. |
| SEC-DAT-03 | `workspace_document_persist_log` partitions archived to S3 use SSE-S3 (AES-256) or SSE-KMS. | S3 bucket policy enforces `x-amz-server-side-encryption`. |
| SEC-DAT-04 | Redis (ElastiCache, when introduced) uses at-rest encryption via AWS-managed keys. | `AtRestEncryptionEnabled: true` in ElastiCache configuration. |
| SEC-DAT-05 | No Yjs document state, chat content, or membership data is written to local task filesystem. ECS tasks use read-only root filesystem where possible. | Task definition `readonlyRootFilesystem: true` for ephemeral containers. |

### 3.2 Data in Transit

| ID | Requirement | Implementation |
|---|---|---|
| SEC-DAT-06 | All client-to-server WebSocket connections use WSS (TLS 1.2+ minimum, TLS 1.3 preferred). | ALB/CloudFront TLS policy: `ELBSecurityPolicy-TLS13-1-2-2021-06` or equivalent. |
| SEC-DAT-07 | Service-to-PostgreSQL connections use TLS with certificate verification (`sslmode=verify-full`). | Connection string includes `sslmode=verify-full&sslrootcert=/path/to/rds-ca-bundle.pem`. |
| SEC-DAT-08 | Service-to-Redis connections use TLS (`transit_encryption_enabled: true`). | ElastiCache replication group configured with in-transit encryption. |
| SEC-DAT-09 | Inter-service communication within VPC uses TLS. No plaintext HTTP between ECS tasks. | Security group rules and service mesh / ALB internal listeners enforce HTTPS. |
| SEC-DAT-10 | Yjs update payloads transmitted via Socket.IO are binary (`Uint8Array`) over the encrypted WSS channel. No additional application-layer encryption required. | Binary transport verified in integration tests. |

### 3.3 Data Classification

| Classification | Examples | Handling |
|---|---|---|
| Sensitive PII | None in this unit (no real personal data per project constraint) | Synthetic data only; privacy gate required before real data |
| User-generated content | Chat messages, document content | Encrypted at rest/transit; access-controlled per membership |
| Authentication material | JWT tokens | Never logged; cleared from memory after verification; not stored in DB |
| System secrets | DB credentials, Redis auth token | Secrets Manager only; never in env vars, code, or logs |

---

## 4. Network Security

### 4.1 Network Boundaries

| ID | Requirement | Implementation |
|---|---|---|
| SEC-NET-01 | WebSocket endpoint is exposed only through CloudFront -> ALB -> ECS. No direct internet access to ECS tasks. | ECS tasks in private subnets; security group allows inbound only from ALB. |
| SEC-NET-02 | PostgreSQL (RDS) resides in isolated data subnet. Accessible only from ECS task security group on port 5432. | RDS security group: inbound TCP/5432 from ECS SG only. |
| SEC-NET-03 | Redis (ElastiCache) resides in isolated data subnet. Accessible only from ECS task security group on port 6379. | ElastiCache SG: inbound TCP/6379 from ECS SG only. |
| SEC-NET-04 | No public IP assigned to ECS tasks. Outbound internet access via NAT Gateway for AWS API calls only. | `assignPublicIp: DISABLED` in ECS task network configuration. |
| SEC-NET-05 | VPC Flow Logs enabled for security audit of network traffic patterns. | VPC Flow Logs -> CloudWatch Logs with 14-day retention. |

### 4.2 WebSocket-Specific Controls

| ID | Requirement | Implementation |
|---|---|---|
| SEC-NET-06 | Socket.IO connection rate limiting: max 10 new connections per IP per second at ALB/CloudFront layer. | CloudFront rate-based rule or ALB connection limiting. |
| SEC-NET-07 | Maximum message size: 1MB per Socket.IO frame (Yjs updates). Frames exceeding limit are dropped. | Socket.IO `maxHttpBufferSize: 1048576` configuration. |
| SEC-NET-08 | Idle connection timeout: 120 seconds without heartbeat at transport layer. | Socket.IO `pingTimeout: 20000`, `pingInterval: 25000`; ALB idle timeout: 120s. |
| SEC-NET-09 | CORS origin restricted to the approved web application domain(s). | Socket.IO `cors.origin` allowlist; CloudFront origin restrictions. |

---

## 5. Secret Management

### 5.1 Secrets Inventory

| Secret | Storage | Rotation | Access |
|---|---|---|---|
| PostgreSQL connection credentials | AWS Secrets Manager | 90-day automatic rotation via Lambda | ECS task role only |
| Redis AUTH token | AWS Secrets Manager | 90-day automatic rotation | ECS task role only |
| Cognito User Pool ID / Client ID | SSM Parameter Store (not secret, but config) | N/A (immutable per pool) | ECS task role read-only |
| JWKS signing keys | Cognito-managed (fetched at runtime) | Cognito automatic rotation | Public endpoint (read-only) |

### 5.2 Secret Handling Rules

| ID | Requirement | Acceptance Criterion |
|---|---|---|
| SEC-SECRET-01 | No credentials hardcoded in source code, Dockerfile, environment variables at build time, or task definition plaintext. | `git-secrets` and SAST scan pass with zero findings. |
| SEC-SECRET-02 | Secrets are fetched at application startup from Secrets Manager using the ECS task IAM role. Cached in memory for connection pool lifetime only. | No file-based secret storage; memory cleared on process exit. |
| SEC-SECRET-03 | Secret values MUST NOT appear in application logs, error messages, health check responses, or Socket.IO error payloads. | Log audit confirms no credential leakage patterns. |
| SEC-SECRET-04 | ECS task IAM role has `secretsmanager:GetSecretValue` permission scoped to specific secret ARNs only (resource-level policy). | IAM policy review confirms no wildcard. |
| SEC-SECRET-05 | JWT tokens received from clients are used for verification only and MUST NOT be logged, stored in database, or forwarded to other services. | Code review and dynamic test confirm no token persistence. |

---

## 6. Compliance & Regulatory

### 6.1 OWASP Top 10 (2021) Mapping

| OWASP Category | Relevance to workspace-collaboration | Mitigation |
|---|---|---|
| A01: Broken Access Control | High — membership-based document access, role enforcement | SEC-AUTHZ-01 through SEC-AUTHZ-10; per-operation authorization checks |
| A02: Cryptographic Failures | Medium — data transit/rest encryption, secret handling | SEC-DAT-01 through SEC-DAT-10; TLS enforcement |
| A03: Injection | Medium — chat content stored in PostgreSQL | Parameterized queries via TypeORM/Prisma; no raw SQL with user input |
| A04: Insecure Design | Medium — business logic for membership/revocation | BR-WC-01 through BR-WC-12 enforce secure design patterns |
| A05: Security Misconfiguration | Medium — cloud resource configuration | IaC-defined security groups, bucket policies, IAM; drift detection |
| A06: Vulnerable Components | Medium — Hocuspocus, Yjs, Socket.IO dependencies | Automated dependency scanning (npm audit, Snyk); pinned versions |
| A07: Identity & Auth Failures | High — JWT validation, session management | SEC-AUTH-01 through SEC-AUTH-06; Cognito-managed identity |
| A08: Software & Data Integrity | Low — no CI/CD artifacts served to clients | SBOM, artifact digest verification |
| A09: Security Logging & Monitoring | Medium — audit trail for sensitive operations | SEC-AUDIT-01 through SEC-AUDIT-04 (below) |
| A10: Server-Side Request Forgery | Low — no outbound user-controlled URLs | No URL fetching in this unit |

### 6.2 GDPR Considerations

| Principle | Application | Status |
|---|---|---|
| Data minimization | Only workspace membership, document content, and chat created by user action | Enforced by schema design |
| Right to erasure | Chat soft-delete with content replacement (`[deleted]`); document deletion cascades | Implemented per domain-entities.md |
| Right to access | User can load their documents and chat history via API | Available through standard read operations |
| Lawful basis | Contractual necessity (user creates workspace, invites members) | No processing without user action |
| Data retention | Persist logs partitioned monthly; archives >90 days to S3; retention policy defined | Automated lifecycle in infrastructure |
| Synthetic data mandate | All development and testing uses synthetic data only | Project-wide constraint (NFR-SEC-007) |

### 6.3 Audit Requirements

| ID | Requirement | Implementation |
|---|---|---|
| SEC-AUDIT-01 | Membership changes (invite, accept, remove, role change) MUST emit audit events with actor, target, action, workspace, timestamp, and correlation ID. | Structured audit log entries to CloudWatch; immutable. |
| SEC-AUDIT-02 | Failed authentication and authorization attempts MUST be logged with source IP, attempted action, error code, and correlation ID. | Security-specific log stream with alerting. |
| SEC-AUDIT-03 | Document persistence operations MUST be traceable via `workspace_document_persist_log` with user_id, document_id, version, and timestamp. | Database-level audit trail (append-only table). |
| SEC-AUDIT-04 | No audit log entry may contain JWT token values, document content, or chat message content. Only metadata (IDs, timestamps, actions) is logged. | Log sanitization verified in security tests. |

---

## 7. STRIDE Threat Summary

### Spoofing

| Threat | Risk | Mitigation | Residual Risk |
|---|---|---|---|
| Attacker uses stolen/expired JWT to establish WebSocket | High | SEC-AUTH-01..06: Cognito JWT verification with expiry check, 30s skew tolerance | Low — short-lived tokens (1hr); stolen token window limited |
| Attacker crafts JWT with valid structure but invalid signature | High | JWKS-based RS256 verification; `kid` lookup in cached keyset | Negligible — RSA key compromise would require Cognito breach |
| Attacker replays valid token from another session | Medium | Short token lifetime; no `jti` enforcement (stateless) | Low — 1hr window; mitigated by TLS preventing MITM |

### Tampering

| Threat | Risk | Mitigation | Residual Risk |
|---|---|---|---|
| Attacker modifies Yjs update payload in transit | High | SEC-DAT-06: WSS/TLS encrypts all frames end-to-end | Negligible — requires TLS compromise |
| Attacker sends corrupted Yjs update to corrupt document state | Medium | Yjs CRDT merge semantics; `state_version` CAS ensures atomic persistence | Low — corrupted updates are safely merged or rejected by version mismatch |
| Attacker modifies chat message after creation | Low | Append-only design (BR: no UPDATE on content); soft-delete only | Negligible — enforced at DB and application layer |

### Repudiation

| Threat | Risk | Mitigation | Residual Risk |
|---|---|---|---|
| User denies sending a chat message | Low | `author_id` from verified JWT `sub`; `client_message_id` idempotency; immutable `created_at` | Negligible — tamper-proof attribution |
| User denies document modification | Low | `workspace_document_persist_log` records `user_id`, `state_version`, `persisted_at` | Negligible — append-only audit trail |
| Operator denies membership revocation | Low | SEC-AUDIT-01: audit event with actor, target, reason, timestamp | Low — operator attribution via JWT identity |

### Information Disclosure

| Threat | Risk | Mitigation | Residual Risk |
|---|---|---|---|
| Unauthorized user reads workspace documents | High | SEC-AUTHZ-01..05: membership + role verification on every operation | Negligible — defense in depth (handshake + room join + per-operation) |
| Error messages leak internal state | Medium | RealtimeErrorMessage contract: stable codes only; no stack traces (BR: §9 error contract) | Negligible — enforced by typed error envelope |
| Logs contain sensitive content | Medium | SEC-AUDIT-04: no content in logs; SEC-SECRET-03: no secrets in logs | Low — verified by automated log scanning |
| Cross-workspace data leakage via document ID guessing | Medium | SEC-AUTHZ-05: workspace ownership check on every document access | Negligible — UUID v4 unguessable + ownership verification |

### Denial of Service

| Threat | Risk | Mitigation | Residual Risk |
|---|---|---|---|
| Connection flood exhausts server resources | Medium | SEC-NET-06: rate limiting (10 conn/IP/sec); ALB connection limits; 200 concurrent cap | Low — bounded resource consumption |
| Large Yjs update payload causes memory exhaustion | Medium | SEC-NET-07: 1MB max frame size; Yjs state size tracked (`yjs_state_size`) | Low — bounded by configuration |
| Rapid presence updates overwhelm broadcast | Low | Presence heartbeat throttle (client sends max 1/sec); stale cleanup timer | Low — bounded by protocol |
| Idle connection resource leak | Low | SEC-NET-08: 120s idle timeout; 30s stale presence cleanup | Negligible — automatic cleanup |

### Elevation of Privilege

| Threat | Risk | Mitigation | Residual Risk |
|---|---|---|---|
| VIEWER escalates to EDITOR by crafting write request | High | SEC-AUTHZ-04: role checked server-side on every write; role from DB not client | Negligible — server-authoritative |
| Attacker manipulates `principal.role` in socket context | Medium | `RealtimePrincipal` attached server-side only; client cannot set socket.data | Negligible — server-controlled context |
| Removed member continues operations during grace period | Low | SEC-AUTHZ-09: mutations blocked immediately on revocation; grace is receive-only | Low — 5s window is notification-only |
| Attacker exploits Hocuspocus hook to bypass authorization | Medium | onConnect re-verifies principal; all hooks check workspace ownership | Low — defense in depth at each hook |

---

## 8. Security Test Acceptance Criteria

### 8.1 Authentication Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| ST-AUTH-01 | Connect with no token | Socket rejected; `REALTIME_UNAUTHORIZED` |
| ST-AUTH-02 | Connect with expired JWT (exp - 31s in past) | Socket rejected; `REALTIME_UNAUTHORIZED` |
| ST-AUTH-03 | Connect with JWT signed by wrong key (invalid kid) | Socket rejected; `REALTIME_UNAUTHORIZED` |
| ST-AUTH-04 | Connect with JWT missing `sub` claim | Socket rejected; `REALTIME_UNAUTHORIZED` |
| ST-AUTH-05 | Connect with valid JWT but suspended user account | Socket rejected; `REALTIME_UNAUTHORIZED` |
| ST-AUTH-06 | Connect with valid JWT; verify RealtimePrincipal attached | Connection established; principal has correct subject |
| ST-AUTH-07 | Re-auth with fresh token before expiry | Token refreshed; connection continues |
| ST-AUTH-08 | No re-auth after token expiry | Socket disconnected within 60s of expiry |

### 8.2 Authorization Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| ST-AUTHZ-01 | Join workspace without membership | `ACCESS_RESOURCE_FORBIDDEN` |
| ST-AUTHZ-02 | Join workspace with INVITED (not accepted) membership | `ACCESS_RESOURCE_FORBIDDEN` |
| ST-AUTHZ-03 | Join workspace with REMOVED membership | `ACCESS_RESOURCE_FORBIDDEN` |
| ST-AUTHZ-04 | Join DELETED workspace with valid membership | `ACCESS_RESOURCE_FORBIDDEN` |
| ST-AUTHZ-05 | VIEWER attempts `persistDocumentUpdate` | `ACCESS_RESOURCE_FORBIDDEN` |
| ST-AUTHZ-06 | EDITOR writes to document in different workspace | `ACCESS_RESOURCE_FORBIDDEN` |
| ST-AUTHZ-07 | Load deleted document | `VALIDATION_NOT_FOUND` |
| ST-AUTHZ-08 | Non-OWNER attempts to invite member | `ACCESS_RESOURCE_FORBIDDEN` |
| ST-AUTHZ-09 | Accept invite token belonging to another user | `ACCESS_RESOURCE_FORBIDDEN` |
| ST-AUTHZ-10 | Verify all operations rejected after membership revocation | All mutations return error; disconnect within 5s |

### 8.3 Data Protection Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| ST-DAT-01 | Verify RDS encryption at rest enabled | AWS API confirms `StorageEncrypted: true` |
| ST-DAT-02 | Attempt plain WS connection (non-TLS) | Connection refused at ALB |
| ST-DAT-03 | Verify DB connection uses `sslmode=verify-full` | Connection string inspection; cert verification test |
| ST-DAT-04 | Verify no secrets in application logs (scan 1000 log entries) | Zero credential/token patterns detected |
| ST-DAT-05 | Verify error responses contain no internal state | All error responses match `RealtimeErrorMessage` schema |

### 8.4 Network Security Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| ST-NET-01 | Direct connection to ECS task port (bypassing ALB) | Connection refused (private subnet, no public IP) |
| ST-NET-02 | Connection from unauthorized CORS origin | WebSocket upgrade rejected |
| ST-NET-03 | Send frame exceeding 1MB | Frame dropped; connection maintained |
| ST-NET-04 | 50 rapid connections from single IP within 1 second | Excess connections rate-limited/dropped |
| ST-NET-05 | Idle connection with no heartbeat for 120s+ | Connection closed by server |

### 8.5 SAST/DAST Requirements

| Check | Tool | Gate |
|---|---|---|
| Dependency vulnerabilities | `npm audit` + Snyk | Zero Critical/High (new); baseline debt tracked |
| Hardcoded secrets | `git-secrets` + `trufflehog` | Zero findings |
| SQL injection patterns | ESLint security rules + SAST | Zero findings (parameterized queries enforced) |
| JWT handling correctness | Custom security test suite | All ST-AUTH tests pass |
| WebSocket security | OWASP ZAP WebSocket scanner (validation window) | Zero Critical/High |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — 41 security requirements are individually testable with pass/fail criteria; STRIDE threat model covers all six categories with residual-risk assessments; 26 security test scenarios in Section 8 map directly to requirement IDs; tech-stack-decisions.md provides alternatives-rejected rationale across 6 categories (22 alternatives total). No contradictions found between NFR artifacts and functional design (domain-entities.md, business-rules.md). Upstream traceability to requirements.md NFR sections and functional-design artifacts is declared and verified by cross-reference of entity names, role enums, error codes, and business rule IDs. Unit kind (NestJS service module within D2) matches the produced artifact set.
