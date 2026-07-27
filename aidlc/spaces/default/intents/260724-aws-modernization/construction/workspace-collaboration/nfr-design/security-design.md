# Security Design — workspace-collaboration

## Upstream Coverage

| Consumed Artifact | Path | Sections Used |
|---|---|---|
| Security Requirements | `construction/workspace-collaboration/nfr-requirements/security-requirements.md` | SEC-AUTH-01..06, SEC-AUTHZ-01..10, SEC-DAT-01..10, SEC-NET-01..09, SEC-SECRET-01..05, SEC-AUDIT-01..04, STRIDE model |
| Tech Stack Decisions | `construction/workspace-collaboration/nfr-requirements/tech-stack-decisions.md` | §2.5 jose, §4.4 Cognito/Secrets Manager/KMS/IAM, §3.1 PostgreSQL sslmode |
| Domain Entities | `construction/workspace-collaboration/functional-design/domain-entities.md` | RealtimePrincipal, RealtimeErrorMessage, WorkspaceRole, membership lifecycle |
| Business Logic Model | `construction/workspace-collaboration/functional-design/business-logic-model.md` | authenticateHandshake, joinWorkspace, revocation observer, Hocuspocus hooks |

---

## 1. Authentication Architecture

### 1.1 JWT Verification Pipeline

```
Client (WSS) --> CloudFront (TLS 1.3) --> ALB --> Socket.IO Middleware --> JWT Verifier
                                                         |
                                              +----------+---------+
                                              |                    |
                                    PrincipalVerifierPort     UsersStatusPort
                                    (D2BootstrapJwtVerifier)  (lightweight status check)
                                              |
                                    Cognito JWKS (cached)
```

**Implementation**: The `jose` library (5.9.x) performs RS256 verification against Cognito JWKS.

| Component | Responsibility | Library |
|---|---|---|
| `D2BootstrapJwtVerifier` | Implements `PrincipalVerifierPort`; validates `sub`, `exp`, `iss`, `aud` claims; enforces 30s clock skew tolerance | `jose` 5.9.x (`jwtVerify`, `createRemoteJWKSet`) |
| `JwksCache` | Caches Cognito public keys; TTL 60 min; forced refresh on unknown `kid` | `jose` internal JWKS cache via `createRemoteJWKSet` |
| `UsersStatusPort` | Verifies account status is ACTIVE via single-column query | `pg` (node-postgres) |
| `TokenExpiryMonitor` | Tracks `exp` per connection; schedules disconnect 60s after expiry if no re-auth | Node.js `setTimeout` per socket |

### 1.2 Token Lifecycle Management

```typescript
// Middleware registration in CollaborationGateway
@WebSocketGateway({ namespace: '/collaboration' })
class CollaborationGateway {
  afterInit(server: Server) {
    server.use(async (socket, next) => {
      const result = await this.authenticateHandshake(socket);
      if (result.isErr()) {
        return next(new Error(result.error.code));
      }
      socket.data.principal = result.value;
      this.scheduleTokenExpiryCheck(socket, result.value.tokenExpiresAt);
      next();
    });
  }
}
```

**Re-authentication flow**: Client emits `auth.refresh` with new JWT before expiry. Server verifies new token; updates `tokenExpiresAt` on principal; reschedules expiry timer. If no refresh arrives within 60s of expiry, socket disconnects with `REALTIME_UNAUTHORIZED`.

### 1.3 JWKS Circuit Breaker Integration

| State | Behavior |
|---|---|
| Closed | Normal JWKS fetch on unknown `kid` |
| Open (cached keys < 24h old) | Use cached keys; reject connections with truly unknown `kid` |
| Open (no valid cache) | Reject all new connections with `REALTIME_UNAUTHORIZED` |
| Half-open | Single probe fetch; close on success |

---

## 2. Authorization Architecture

### 2.1 Defense-in-Depth Layers

```
Layer 1: Handshake  -->  JWT valid + account ACTIVE
Layer 2: Room Join  -->  workspace_memberships check (ACTIVE membership)
Layer 3: Operation  -->  per-event role check (OWNER/EDITOR/VIEWER matrix)
Layer 4: Revocation -->  real-time role downgrade + disconnect
```

### 2.2 Per-Operation Authorization Guard

```typescript
// NestJS guard applied to every WebSocket event handler
@Injectable()
class WorkspaceAuthorizationGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const socket = context.switchToWs().getClient();
    const principal: RealtimePrincipal = socket.data.principal;
    
    if (!principal || !principal.workspaceId) return false;
    if (principal.role === 'REVOKED') return false;
    
    const requiredRoles = this.reflector.get<WorkspaceRole[]>('roles', context.getHandler());
    if (requiredRoles && !requiredRoles.includes(principal.role as WorkspaceRole)) {
      return false;
    }
    return true;
  }
}
```

### 2.3 Role-Permission Enforcement Points

| Operation | Required Role | Enforcement Location |
|---|---|---|
| `document.update` (persist) | OWNER, EDITOR | `CollaborationApplication.persistDocumentUpdate` |
| `document.load` | OWNER, EDITOR, VIEWER | `CollaborationApplication.loadDocument` |
| `chat.send` | OWNER, EDITOR (VIEWER if `settings.viewerCanChat`) | `CollaborationApplication.postChat` |
| `workspace.join` | Any ACTIVE membership | `CollaborationApplication.joinWorkspace` |
| Member management (REST) | OWNER only | `MembershipController` guards |

### 2.4 Revocation Enforcement

Real-time revocation uses an in-process Observable pattern (NestJS EventEmitter / RxJS Subject):

1. Owner calls `removeMember` via REST
2. `MembershipRepository.remove()` sets status=REMOVED in DB
3. `MembershipRevocationSubject.next({ workspaceId, userId })` fires
4. Per-connection revocation observer receives event
5. `principal.role = 'REVOKED'` set immediately (blocks all subsequent mutations)
6. Error emitted to client: `REALTIME_MEMBERSHIP_REVOKED`
7. Socket disconnected after 5000ms grace period

---

## 3. Encryption Design

### 3.1 Data at Rest

| Data Store | Encryption | Key Management | Configuration |
|---|---|---|---|
| RDS PostgreSQL | AES-256 via KMS | AWS-managed CMK (`aws/rds`) | `StorageEncrypted: true` in RDS instance |
| RDS Automated Backups | Same KMS key as instance | Inherited from RDS | Automatic |
| S3 Persist Log Archive | SSE-S3 (AES-256) | AWS-managed | Bucket policy: `"x-amz-server-side-encryption": "AES256"` |
| ElastiCache Redis (future) | AES-256 via KMS | AWS-managed | `AtRestEncryptionEnabled: true` |
| ECS Task filesystem | N/A | N/A | `readonlyRootFilesystem: true`; no application writes |

### 3.2 Data in Transit

| Connection | Protocol | Policy | Verification |
|---|---|---|---|
| Client to CloudFront | TLS 1.3 (preferred), TLS 1.2 (minimum) | `TLSv1.2_2021` security policy | CloudFront viewer protocol: HTTPS only |
| CloudFront to ALB | TLS 1.2+ | Origin protocol HTTPS only | ALB HTTPS listener |
| ALB to ECS | TLS 1.2 | Target group protocol HTTPS | Container serves TLS or ALB terminates with internal HTTPS |
| ECS to RDS | TLS with cert verification | `sslmode=verify-full` | `sslrootcert=/app/certs/rds-ca-bundle.pem` in connection string |
| ECS to ElastiCache | TLS | `transit_encryption_enabled: true` | `ioredis` TLS configuration |
| Socket.IO transport | WSS (WebSocket over TLS) | Plain WS rejected at ALB | ALB listener rule: HTTPS only |

### 3.3 Binary Payload Handling

Yjs updates are transmitted as `Uint8Array` binary frames over the encrypted WSS channel. No additional application-layer encryption is applied (redundant given TLS). Binary encoding provides:
- Compact representation (Yjs delta encoding)
- No serialization vulnerabilities (no JSON parsing of user content in transport)
- Integrity via TLS record layer MAC

---

## 4. Input Validation Strategy

### 4.1 Validation Boundary

All external input is validated at the Socket.IO event handler entry point before reaching application logic.

```typescript
// Validation pipe applied at gateway level
@UsePipes(new ZodValidationPipe())
@WebSocketGateway({ namespace: '/collaboration' })
class CollaborationGateway {
  @SubscribeMessage('document.update')
  async handleDocumentUpdate(
    @ConnectedSocket() socket: Socket,
    @MessageBody(DurableDocumentUpdateSchema) payload: DurableDocumentUpdate,
  ) { ... }
}
```

### 4.2 Validation Rules by Input Type

| Input | Library | Rules |
|---|---|---|
| JWT token (handshake) | `jose` 5.9.x | RS256 signature, `exp`/`iss`/`aud`/`sub` claims, max 30s skew |
| `workspaceId` (UUID) | `zod` 3.23.x | `z.string().uuid()` |
| `documentId` (UUID) | `zod` | `z.string().uuid()` |
| `yjsUpdate` (binary) | Custom + size check | `instanceof Uint8Array`, `length <= 1048576` (1MB) |
| `idempotencyKey` | `zod` | `z.string().min(1).max(128)` |
| `expectedVersion` | `zod` | `z.bigint().nonnegative()` |
| `chat.content` | `zod` | `z.string().min(1).max(4000)` |
| `client_message_id` | `zod` | `z.string().min(1).max(128)` |
| `presence.cursor` | `zod` | `z.object({ anchor: z.instanceof(Uint8Array), head: z.instanceof(Uint8Array), color: z.string().regex(/^#[0-9a-f]{6}$/i) })` |

### 4.3 SQL Injection Prevention

- All database queries use parameterized statements via `pg` (node-postgres) prepared statements
- No raw SQL string concatenation with user input anywhere in the codebase
- Repository methods accept typed parameters; query builders use `$1`, `$2` positional parameters
- ESLint `eslint-plugin-security` rule `detect-non-literal-query` enforced in CI

### 4.4 Prototype Pollution Prevention

- `Object.freeze` on all configuration objects
- No `Object.assign` or spread from untrusted input without explicit allowlisting
- `eslint-plugin-security` rule `detect-object-injection` enabled
- Socket.IO `maxHttpBufferSize: 1048576` prevents oversized frames

---

## 5. Secrets Management

### 5.1 Architecture

```
+-------------------+     GetSecretValue      +----------------------+
| ECS Task Role     | ----------------------> | AWS Secrets Manager  |
| (scoped IAM)      |                         |                      |
+-------------------+                         | /d2/db-credentials   |
        |                                     | /d2/redis-auth-token |
        | GetParameter                        +----------------------+
        v
+-------------------+
| SSM Parameter     |
| Store             |
| /d2/cognito-pool-id |
| /d2/cognito-client-id |
+-------------------+
```

### 5.2 Secret Retrieval Pattern

```typescript
// Startup secret resolution (runs once at NestJS module init)
@Injectable()
class SecretsProvider implements OnModuleInit {
  private dbCredentials: { username: string; password: string };
  
  async onModuleInit() {
    const client = new SecretsManagerClient({ region: process.env.AWS_REGION });
    const response = await client.send(new GetSecretValueCommand({
      SecretId: process.env.DB_SECRET_ARN, // ARN passed via task definition
    }));
    this.dbCredentials = JSON.parse(response.SecretString!);
    // Credentials held in memory only; used for pg-pool initialization
  }
}
```

### 5.3 IAM Policy (Least Privilege)

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": [
        "arn:aws:secretsmanager:us-east-1:ACCOUNT:secret:/d2/db-credentials-*",
        "arn:aws:secretsmanager:us-east-1:ACCOUNT:secret:/d2/redis-auth-token-*"
      ]
    },
    {
      "Effect": "Allow",
      "Action": "ssm:GetParameter",
      "Resource": [
        "arn:aws:ssm:us-east-1:ACCOUNT:parameter/d2/cognito-*"
      ]
    }
  ]
}
```

### 5.4 Secret Rotation Handling

| Secret | Rotation Period | Mechanism | Application Impact |
|---|---|---|---|
| DB credentials | 90 days | Secrets Manager Lambda rotation | Connection pool recreated on next connection failure (circuit breaker triggers reconnect with fresh credentials) |
| Redis AUTH token | 90 days | Secrets Manager Lambda rotation | ioredis reconnect with fresh token on AUTH failure |
| JWKS keys | Cognito-managed | Automatic; `kid` rotation | `jose` fetches new keyset on unknown `kid` |

---

## 6. Audit Logging Design

### 6.1 Audit Event Schema

```typescript
interface SecurityAuditEvent {
  readonly timestamp: string;        // ISO 8601
  readonly correlationId: string;    // UUID v4
  readonly eventType: SecurityEventType;
  readonly actor: {
    subject: string;                 // Cognito sub (never full JWT)
    sourceIp: string;                // From socket handshake
    connectionId: string;
  };
  readonly target: {
    resourceType: 'workspace' | 'document' | 'membership' | 'connection';
    resourceId: string;
  };
  readonly action: string;           // e.g. 'membership.remove', 'document.persist'
  readonly outcome: 'success' | 'denied' | 'error';
  readonly metadata: Record<string, string | number>;  // role, workspaceId, etc.
}

type SecurityEventType =
  | 'AUTH_SUCCESS' | 'AUTH_FAILURE'
  | 'AUTHZ_DENIED'
  | 'MEMBERSHIP_CHANGE'
  | 'DOCUMENT_PERSIST'
  | 'REVOCATION'
  | 'TOKEN_EXPIRY_DISCONNECT';
```

### 6.2 Audit Event Emission Points

| Event | Trigger | Data Captured | Data Excluded |
|---|---|---|---|
| `AUTH_SUCCESS` | Successful handshake | subject, sourceIp, connectionId, timestamp | JWT token value |
| `AUTH_FAILURE` | Failed handshake | sourceIp, error code, timestamp | Token content |
| `AUTHZ_DENIED` | Authorization check fails | subject, operation, resource, role, workspace | Request payload |
| `MEMBERSHIP_CHANGE` | invite/accept/remove/role-change | actor, target user, workspace, old role, new role | N/A |
| `DOCUMENT_PERSIST` | Successful persist | subject, documentId, version, size | Document content, Yjs state |
| `REVOCATION` | Member removed while connected | actor, target, workspace, reason | N/A |

### 6.3 Log Routing

```
Application (Pino) --> stdout (JSON) --> CloudWatch Logs Agent --> CloudWatch Log Group
                                                                         |
                                                             +-----------|----------+
                                                             |           |          |
                                                     /d2/app-logs  /d2/security  /d2/audit
                                                     (general)    (auth failures) (membership)
```

- Security events routed to dedicated `/d2/security` log group via Pino child logger with `{ component: 'security' }` binding
- Membership audit events additionally written to `workspace_document_persist_log` (DB-level audit trail)
- Log retention: 30 days in CloudWatch; 90 days in S3 archive (lifecycle policy)
- **Sanitization guarantee**: Pino serializer strips JWT tokens, document content, and chat message content from all log entries

---

## 7. Compliance Controls Traceability

| OWASP 2021 | Control | Verification |
|---|---|---|
| A01: Broken Access Control | 3-layer defense (handshake + room + operation); per-event role guard; revocation within 5s | ST-AUTHZ-01..10 |
| A02: Cryptographic Failures | TLS 1.2+ enforced; RDS/S3/ElastiCache encrypted; secrets in Secrets Manager | ST-DAT-01..05 |
| A03: Injection | Parameterized queries; Zod validation; no raw SQL | ESLint security rules; SAST scan |
| A04: Insecure Design | STRIDE threat model; role-permission matrix; CAS persistence | Security test suite |
| A05: Security Misconfiguration | IaC-defined security groups; no public IPs; read-only filesystem | Infrastructure validation |
| A06: Vulnerable Components | `npm audit` + Snyk; pinned versions; automated scanning | CI gate: zero Critical/High new |
| A07: Identity & Auth Failures | Cognito RS256 JWT; short-lived tokens; JWKS rotation; account status check | ST-AUTH-01..08 |
| A09: Security Logging | Structured audit events; correlation IDs; no content in logs | ST-DAT-04; log audit scan |

---

## 8. Security Headers (WebSocket Context)

While traditional HTTP security headers (CSP, X-Frame-Options) apply to the UI unit, the WebSocket endpoint enforces:

| Header/Control | Value | Enforcement Point |
|---|---|---|
| CORS origin | Allowlist of approved web app domains | Socket.IO `cors.origin` configuration |
| `Upgrade` validation | Only `websocket` protocol accepted | ALB + Socket.IO handshake |
| `Sec-WebSocket-Protocol` | No subprotocol required (Socket.IO manages framing) | Socket.IO transport |
| Rate limiting | 10 connections/IP/second | CloudFront WAF rate-based rule |
| Frame size limit | 1MB maximum | Socket.IO `maxHttpBufferSize` |

CloudFront response headers policy (for health check HTTP endpoint):
- `Strict-Transport-Security: max-age=31536000; includeSubDomains`
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Cache-Control: no-store` (health endpoint only)
