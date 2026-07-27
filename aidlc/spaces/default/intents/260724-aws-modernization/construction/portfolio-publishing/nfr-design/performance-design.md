# Performance Design -- portfolio-publishing

## Upstream Coverage

| Artifact | Path |
|---|---|
| Performance Requirements | `construction/portfolio-publishing/nfr-requirements/performance-requirements.md` |
| Tech Stack Decisions | `construction/portfolio-publishing/nfr-requirements/tech-stack-decisions.md` |
| Domain Entities | `construction/portfolio-publishing/functional-design/domain-entities.md` |
| Business Logic Model | `construction/portfolio-publishing/functional-design/business-logic-model.md` |
| Security Requirements | `construction/portfolio-publishing/nfr-requirements/security-requirements.md` |

---

## 1. Caching Architecture

### 1.1 Three-Tier Cache Strategy

```
Tier 1: CloudFront Edge Cache (CDN)
  - Published portfolio pages: TTL 86400s (24h), invalidated on publish/unpublish
  - Static assets (images, PDFs): TTL 31536000s (1 year), immutable keys
  - Hit ratio target: >= 85% for published reads

Tier 2: Application In-Process Cache (LRU)
  - JWKS public keys: TTL 3600s, refresh on 401
  - User handle lookup: TTL 300s, 100 entries max, event-driven invalidation
  - Portfolio count per user: TTL 60s, invalidate on create/delete

Tier 3: Database (no application-layer DB cache)
  - CDN handles read caching; DB queries are fast enough (PK lookup < 15ms)
  - No Redis/ElastiCache for query results -- avoids invalidation complexity
```

### 1.2 CDN Cache Configuration

```typescript
// CloudFront behavior for published portfolio pages
const portfolioReadBehavior: cloudfront.BehaviorOptions = {
  origin: albOrigin,
  viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
  cachePolicy: new cloudfront.CachePolicy(this, 'PortfolioPageCache', {
    defaultTtl: Duration.seconds(86400),    // 24 hours
    maxTtl: Duration.seconds(86400),
    minTtl: Duration.seconds(0),            // respect invalidation
    headerBehavior: cloudfront.CacheHeaderBehavior.none(),
    queryStringBehavior: cloudfront.CacheQueryStringBehavior.none(),
    cookieBehavior: cloudfront.CacheCookieBehavior.none(),
    enableAcceptEncodingGzip: true,
    enableAcceptEncodingBrotli: true,
  }),
  responseHeadersPolicy: securityHeadersPolicy,
};

// CloudFront behavior for static assets (S3 origin)
const assetBehavior: cloudfront.BehaviorOptions = {
  origin: s3Origin, // OAC
  viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
  cachePolicy: new cloudfront.CachePolicy(this, 'ImmutableAssetCache', {
    defaultTtl: Duration.seconds(31536000), // 1 year
    maxTtl: Duration.seconds(31536000),
    minTtl: Duration.seconds(31536000),     // force immutable
  }),
};
```

### 1.3 Cache Invalidation Triggers

| Trigger Event | Invalidation Path | Mechanism |
|---|---|---|
| Portfolio published | `/p/{handle}/{slug}*` | CloudFront `CreateInvalidation` API (async, fire-and-forget with retry) |
| Portfolio unpublished | `/p/{handle}/{slug}*` | CloudFront `CreateInvalidation` API |
| Portfolio re-published | `/p/{handle}/{slug}*` | CloudFront `CreateInvalidation` API |
| Handle changed | `/p/{oldHandle}/*` and `/p/{newHandle}/*` | CloudFront `CreateInvalidation` API |
| Asset re-uploaded | None needed | New asset UUID = new S3 key = new CDN URL (immutable addressing) |

### 1.4 In-Process Cache Implementation

```typescript
// LRU cache for user handle lookup
import { LRUCache } from 'lru-cache';

@Injectable()
export class HandleCacheService {
  private cache = new LRUCache<string, string>({
    max: 100,          // max 100 entries
    ttl: 300_000,      // 300s TTL
  });

  async getHandle(userId: string): Promise<string> {
    const cached = this.cache.get(userId);
    if (cached) return cached;

    const handle = await this.identityClient.getHandle(userId);
    this.cache.set(userId, handle);
    return handle;
  }

  // Called by UserHandleChanged event handler
  invalidate(userId: string): void {
    this.cache.delete(userId);
  }
}
```

---

## 2. Latency Budget Allocation

### 2.1 Request Processing Pipeline (Authenticated Write)

```
Total Budget: p95 <= 100ms (CRUD), p95 <= 150ms (Publish)

[ALB routing]       5ms
[TLS termination]   (included in ALB)
[Auth middleware]    10ms  (JWT parse + verify against cached JWKS)
[CSRF check]        1ms   (cookie compare)
[Zod validation]    3-5ms (schema parse, depends on payload size)
[Ownership guard]   8ms   (DB PK lookup for portfolio)
[Business logic]    5-10ms (domain validation, CAS check)
[DB write]          10-15ms (parameterized INSERT/UPDATE)
[Serialization]     2-3ms (response DTO construction)
[Total]             44-57ms (p50), leaving margin for p95 variance
```

### 2.2 Public Read Path Budget

```
CDN HIT path: p95 <= 40ms (CloudFront only, no origin contact)

CDN MISS path (origin): p95 <= 120ms
[ALB routing]       5ms
[Route match]       1ms   (no auth middleware on public path)
[DB PK lookup]      12-15ms (published_portfolio_views.query_key)
[JSONB serialization] 3-5ms (snapshotData is pre-built at publish time)
[Network return]    5ms
[Total]             26-31ms (p50)
```

### 2.3 Measurement Strategy

| Metric | Collection Point | Tool |
|---|---|---|
| p50/p95/p99 per endpoint | ALB access logs + application middleware | CloudWatch Metrics + custom histogram |
| CDN hit ratio | CloudFront standard metrics | CloudWatch `CacheHitRate` metric |
| DB query duration | Drizzle query logger | Custom metric: `db.query.duration` |
| Connection pool utilization | `pg` pool events | Custom metric: `db.pool.active`, `db.pool.waiting` |

```typescript
// Request timing middleware
@Injectable()
export class LatencyMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    const start = performance.now();
    res.on('finish', () => {
      const duration = performance.now() - start;
      this.metricsService.recordLatency({
        endpoint: `${req.method} ${req.route?.path || req.path}`,
        statusCode: res.statusCode,
        durationMs: duration,
      });
    });
    next();
  }
}
```

---

## 3. Connection Pooling Configuration

### 3.1 PostgreSQL Connection Pool (node-postgres `pg`)

```typescript
import { Pool } from 'pg';

const pool = new Pool({
  host: process.env.DB_HOST,
  port: parseInt(process.env.DB_PORT, 10),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  ssl: { rejectUnauthorized: true, ca: rdsRootCert },

  // Pool sizing
  max: 10,                    // 10 connections per task (2 tasks = 20 total at minimum)
  min: 2,                     // keep 2 idle connections warm
  idleTimeoutMillis: 30_000,  // release idle connections after 30s
  connectionTimeoutMillis: 5_000, // fail fast if pool exhausted (max queue wait)
  maxLifetimeMillis: 1_800_000,   // recycle connections every 30 min (handles RDS failover)

  // Statement timeout
  statement_timeout: 5_000,   // 5s max query execution

  // Application name for RDS monitoring
  application_name: 'portfolio-publishing',
});
```

### 3.2 Pool Monitoring

```typescript
// Pool event monitoring
pool.on('connect', () => metrics.increment('db.pool.connections.created'));
pool.on('remove', () => metrics.increment('db.pool.connections.removed'));
pool.on('error', (err) => {
  metrics.increment('db.pool.errors');
  logger.error('Pool error', { error: err.message });
});

// Periodic pool stats (every 30s)
setInterval(() => {
  metrics.gauge('db.pool.total', pool.totalCount);
  metrics.gauge('db.pool.idle', pool.idleCount);
  metrics.gauge('db.pool.waiting', pool.waitingCount);
}, 30_000);
```

### 3.3 Pool Exhaustion Handling

| Condition | Behavior |
|---|---|
| Pool at 80% (8/10 active) | Emit warning metric; auto-scaling may trigger |
| Pool at 100% (10/10 active) | New requests queue for up to 5s (`connectionTimeoutMillis`) |
| Queue wait exceeds 5s | Request fails with 503 (`DATABASE_POOL_EXHAUSTED`) |
| Connection error | Retry per reliability policy (2 retries, 100ms/500ms backoff) |

---

## 4. Async Processing Design

### 4.1 AI Generation Pipeline (SQS-Based)

```
User Request                  SQS Queue                    Worker (same app)
     |                            |                              |
     | POST /generate             |                              |
     | (sync: validate,           |                              |
     |  send message,             |                              |
     |  update status)            |                              |
     |--------- SendMessage ----->|                              |
     | <-- 202 Accepted (40ms) -- |                              |
     |                            |-- ReceiveMessage (long poll)->|
     |                            |                              |
     |                            |        Bedrock Invoke (60-120s)
     |                            |                              |
     |                            |                              |-- Write result to DB
     |                            |<-- DeleteMessage ------------|
     |                            |                              |
     | GET /portfolio/:id         |                              |
     | (poll generation_status)   |                              |
```

### 4.2 SQS Consumer Configuration

```typescript
// SQS consumer within NestJS application
@Injectable()
export class GenerationConsumer implements OnModuleInit {
  private isProcessing = false;

  async onModuleInit() {
    this.startPolling();
  }

  private async startPolling() {
    while (true) {
      if (this.isProcessing) {
        await sleep(1000); // back-pressure: process one at a time
        continue;
      }
      const messages = await this.sqsClient.send(new ReceiveMessageCommand({
        QueueUrl: this.queueUrl,
        MaxNumberOfMessages: 1,           // one job at a time
        WaitTimeSeconds: 20,              // long polling (reduces empty responses)
        VisibilityTimeout: 300,           // 5 min processing window
        MessageAttributeNames: ['All'],
      }));

      if (messages.Messages?.length) {
        this.isProcessing = true;
        try {
          await this.processGeneration(messages.Messages[0]);
          await this.sqsClient.send(new DeleteMessageCommand({
            QueueUrl: this.queueUrl,
            ReceiptHandle: messages.Messages[0].ReceiptHandle,
          }));
        } catch (error) {
          // Message becomes visible again after visibility timeout
          logger.error('Generation processing failed', { error, messageId: messages.Messages[0].MessageId });
        } finally {
          this.isProcessing = false;
        }
      }
    }
  }
}
```

### 4.3 Back-Pressure Mechanism

| Signal | Threshold | Action |
|---|---|---|
| SQS `ApproximateNumberOfMessagesVisible` | > 50 | Emit alarm; consider pausing dispatch acceptance |
| SQS `ApproximateAgeOfOldestMessage` | > 600s (10 min) | Emit alarm; investigate consumer health |
| DLQ depth | > 0 | Immediate alert; manual investigation required |
| Consumer processing time | > 120s per message | Log slow processing; monitor for Bedrock throttling |

### 4.4 CloudFront Invalidation (Fire-and-Forget)

```typescript
@Injectable()
export class CdnInvalidationService {
  async invalidate(paths: string[]): Promise<void> {
    // Fire-and-forget with retry -- does not block the calling operation
    setImmediate(async () => {
      await this.withRetry(async () => {
        await this.cloudFrontClient.send(new CreateInvalidationCommand({
          DistributionId: this.distributionId,
          InvalidationBatch: {
            Paths: { Quantity: paths.length, Items: paths },
            CallerReference: `inv-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
          },
        }));
      }, { maxRetries: 3, backoff: [1000, 4000, 16000] });
    });
  }
}
```

---

## 5. Query Optimization Strategy

### 5.1 Index Utilization Map

| Query Pattern | Index Used | Expected Cost |
|---|---|---|
| List portfolios by user | `idx_portfolios_user_updated` (B-tree) | Index scan; 20 rows max per page |
| Get portfolio by ID (owner) | `pk_portfolios` (PK) | Single-row PK lookup; < 1ms |
| Public read by query_key | `pk_published_views` (PK) | Single-row PK lookup; < 1ms |
| Find active generation | `idx_portfolios_generation_active` (partial) | Partial index scan; typically 0-5 rows |
| List assets for portfolio | `idx_assets_portfolio` (B-tree) | Index scan; 0-50 rows per portfolio |
| Find pending stale assets | `idx_assets_pending_stale` (partial) | Partial index scan; cleanup batch |
| Find expired drafts | `idx_drafts_expires` (partial) | Partial index scan; reaper batch |

### 5.2 Pagination Strategy

```typescript
// Cursor-based pagination for portfolio listing (avoids OFFSET performance degradation)
async listPortfolios(userId: string, cursor?: string, limit = 20): Promise<PaginatedResult> {
  const query = db.select()
    .from(portfolios)
    .where(and(
      eq(portfolios.userId, userId),
      cursor ? lt(portfolios.updatedAt, new Date(cursor)) : undefined,
    ))
    .orderBy(desc(portfolios.updatedAt))
    .limit(limit + 1); // fetch one extra to determine hasNext

  const rows = await query;
  const hasNext = rows.length > limit;
  const items = hasNext ? rows.slice(0, limit) : rows;
  const nextCursor = hasNext ? items[items.length - 1].updatedAt.toISOString() : null;

  return { items, nextCursor, hasNext };
}
```

### 5.3 Batch Operations

| Operation | Batch Size | Rationale |
|---|---|---|
| S3 object cleanup (post-delete) | 1000 objects per `DeleteObjects` call | S3 API limit; single portfolio unlikely to exceed |
| Draft reaper | DELETE with LIMIT 100 per execution | Prevent long-running transactions; run every 15 min |
| Pending asset cleanup | DELETE with LIMIT 50 per execution | Low priority; run every hour |
| Handle sync (multi-portfolio) | One transaction per portfolio | Each portfolio is independent; partial success acceptable |

### 5.4 JSONB Query Optimization

The public read path returns the entire `snapshot_data` JSONB column without decomposition. This avoids JSONB path extraction at query time. The snapshot is pre-built at publish time with all necessary data, making the read path a simple column fetch.

For the owner detail view, the portfolio JSONB columns (hero, about, projects, etc.) are returned as-is. No JSONB operators are needed in SELECT queries; they are used only in:
- Partial index conditions (compile-time, not query-time)
- Domain validation (application layer, not DB)

---

## 6. Scheduled Job Performance

| Job | Target Duration | Query | Optimization |
|---|---|---|---|
| Expired draft reaper (15 min) | < 30s | `DELETE FROM generated_drafts WHERE expires_at < now() LIMIT 100` | Partial index `idx_drafts_expires`; batch delete |
| Orphaned asset cleanup (1 hour) | < 60s | `UPDATE portfolio_assets SET upload_status='ORPHANED' WHERE upload_status='PENDING' AND uploaded_at < now() - '1h'` | Partial index `idx_assets_pending_stale` |
| Stuck generation recovery (5 min) | < 10s | `UPDATE portfolios SET generation_status='IDLE' WHERE generation_status='GENERATING' AND updated_at < now() - '10min'` | Partial index `idx_portfolios_generation_active` |

---

## 7. Performance Monitoring Dashboard

### 7.1 Key Metrics (CloudWatch Custom Namespace: `PortfolioPublishing`)

| Metric | Dimensions | Alarm Threshold |
|---|---|---|
| `request.latency.p95` | endpoint, method | > 200ms for CRUD; > 300ms for publish |
| `request.latency.p99` | endpoint, method | > 500ms for any operation |
| `cdn.hit_ratio` | distribution | < 70% sustained 5 min |
| `cdn.invalidation.latency` | -- | p95 > 60s |
| `db.pool.active` | -- | > 8 (80% of pool) sustained 2 min |
| `db.pool.waiting` | -- | > 0 sustained 1 min |
| `db.query.duration.p95` | query_name | > 50ms |
| `generation.queue.age` | -- | > 600s |
| `generation.processing.duration.p95` | -- | > 120s |
| `request.error_rate` | status_class (5xx) | >= 1% over 5 min |
