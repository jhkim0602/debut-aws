# Performance Design — ai-jobs (U5)

## Upstream Coverage

- Consumes: `construction/ai-jobs/nfr-requirements/performance-requirements.md` (latency budgets, throughput targets, caching, resource bounds, async processing)
- Consumes: `construction/ai-jobs/nfr-requirements/tech-stack-decisions.md` (Node.js 20, AWS SDK v3, ECS Fargate 1vCPU/2GB, DynamoDB on-demand, Bedrock Converse API)
- Consumes: `construction/ai-jobs/functional-design/business-logic-model.md` (SQS consumer loop, handler dispatch, heartbeat, Bedrock invocation)
- Consumes: `construction/ai-jobs/functional-design/domain-entities.md` (WorkerConfig, JobTypeConfig, concurrency weights)

---

## 1. Caching Architecture

### 1.1 Cache Tier Summary

ai-jobs employs three caching mechanisms; notably there is NO application-level result cache and NO Redis/ElastiCache dependency.

| Cache Tier | Storage | Purpose | TTL | Invalidation |
|---|---|---|---|---|
| LangGraph Checkpoint | DynamoDB | Resume interrupted multi-step workflows | 7 days | DynamoDB TTL (automatic) |
| AWS SDK Connection Pool | In-process (Node.js Agent) | Amortize TLS handshake cost across messages | Keep-alive 5s | Connection idle timeout |
| Idempotency Check | U2's claim() response | Prevent duplicate Bedrock invocations for completed jobs | N/A (authoritative) | Not cached locally; always calls U2 |

### 1.2 LangGraph Checkpoint Cache Design

```
Job starts (GENERATE_PORTFOLIO or GENERATE_INTERVIEW_REPORT)
  │
  ├─ LangGraph reads DynamoDB: thread_id = "{graph_name}:{job_id}"
  │   ├─ HIT: Resume from last checkpoint (skip completed steps)
  │   └─ MISS: Start from step 0 (first execution)
  │
  ├─ After each graph step completes:
  │   └─ LangGraph writes checkpoint to DynamoDB
  │       ├─ PK: thread_id
  │       ├─ SK: checkpoint_ns
  │       ├─ channel_values: serialized graph state (references only, no PII)
  │       └─ ttl: now() + 7 days (epoch seconds)
  │
  └─ Job completes or fails:
      └─ Checkpoint remains (TTL will garbage-collect in 7 days)
```

**Performance Characteristics**:
- DynamoDB checkpoint write: P50 20ms, P95 80ms (consistent write, small items)
- DynamoDB checkpoint read on resume: P50 15ms, P95 50ms (consistent read, point query)
- Checkpoint size: typically 1-10 KB (references only, never raw document content)
- Write frequency: 3-8 writes per multi-step job (one per graph node completion)

### 1.3 AWS SDK Connection Pool Configuration

```typescript
// adapters/aws-sdk-config.ts
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { Agent } from 'node:https';

const sharedHttpAgent = new Agent({
  keepAlive: true,
  keepAliveMsecs: 5_000,
  maxSockets: 50,          // Per-origin max
  maxFreeSockets: 10,      // Idle pool size
  timeout: 30_000,         // Socket timeout
});

const sharedHandler = new NodeHttpHandler({
  httpsAgent: sharedHttpAgent,
  connectionTimeout: 5_000,
  socketTimeout: 30_000,
});

// All AWS SDK clients share this handler
export const sqsClient = new SQSClient({ requestHandler: sharedHandler });
export const bedrockClient = new BedrockRuntimeClient({ requestHandler: sharedHandler });
export const dynamoClient = new DynamoDBClient({ requestHandler: sharedHandler });
export const s3Client = new S3Client({ requestHandler: sharedHandler });
```

**Connection Reuse Measurement**:
- Custom metric `ConnectionReuseRate` emitted every 30s
- Target: > 90% reuse under sustained load
- Calculated: `(totalRequests - newConnections) / totalRequests`

### 1.4 No Application-Level Result Cache — Rationale

| Factor | Design Choice |
|---|---|
| Data ownership | Results owned by U2; worker is stateless |
| Ephemeral tasks | Local cache does not survive scaling events or deploys |
| Idempotency | Handled by U2's claim() semantics (returns ALREADY_TERMINAL) |
| Cost | Avoiding Redis saves $13+/mo and operational burden |
| Consistency | Single source of truth in U2; no stale cache risk |

---

## 2. Latency Budget Architecture

### 2.1 Per-Operation Latency Breakdown

```
Total Job Processing Time = Internal Overhead + External Dependency Time

Internal Overhead Budget: P95 < 1000ms total
├─ SQS message parse + Zod validation:     P95 < 15ms
├─ JobExecutionPort.claim() HTTP:           P95 < 200ms
├─ JobExecutionPort.progress() HTTP:        P95 < 150ms  (×N heartbeats)
├─ JobExecutionPort.complete()/fail() HTTP: P95 < 300ms
├─ S3 GetObject (snapshot):                 P95 < 200ms
├─ S3 PutObject (report):                   P95 < 300ms
└─ DynamoDB checkpoint R/W:                 P95 < 80ms   (×N steps)

External Dependency Time (measured but not controlled):
├─ Bedrock Haiku invocation:                P95 < 8s
├─ Bedrock Sonnet invocation:               P95 < 20s
└─ SafeFetchPort external URL fetch:        P95 < 10s
```

### 2.2 Latency Measurement Implementation

```typescript
// observability/latency-tracker.ts
import { metrics } from '@opentelemetry/api';

const meter = metrics.getMeter('ai-jobs');

const jobDurationHistogram = meter.createHistogram('job.processing.duration_ms', {
  description: 'Total job processing duration',
  unit: 'ms',
  advice: { explicitBucketBoundaries: [100, 500, 1000, 3000, 5000, 10000, 30000, 60000, 120000, 300000] },
});

const internalOverheadHistogram = meter.createHistogram('job.internal_overhead_ms', {
  description: 'Internal processing overhead excluding Bedrock and external fetch',
  unit: 'ms',
  advice: { explicitBucketBoundaries: [10, 50, 100, 200, 500, 1000, 2000] },
});

const bedrockLatencyHistogram = meter.createHistogram('bedrock.invocation.latency_ms', {
  description: 'Bedrock API call latency',
  unit: 'ms',
  advice: { explicitBucketBoundaries: [500, 1000, 2000, 5000, 8000, 15000, 20000, 30000] },
});

// Per-job tracking
class LatencyTracker {
  private readonly marks: Map<string, number> = new Map();
  private bedrockTotal = 0;
  private externalFetchTotal = 0;

  mark(label: string): void { this.marks.set(label, performance.now()); }
  
  addBedrockLatency(ms: number): void { this.bedrockTotal += ms; }
  addExternalFetchLatency(ms: number): void { this.externalFetchTotal += ms; }

  emit(jobType: string, outcome: string): void {
    const total = performance.now() - this.marks.get('start')!;
    const internalOverhead = total - this.bedrockTotal - this.externalFetchTotal;

    jobDurationHistogram.record(total, { job_type: jobType, outcome });
    internalOverheadHistogram.record(internalOverhead, { job_type: jobType });
  }
}
```

### 2.3 P50/P95/P99 CloudWatch Metrics

| Metric Name | Dimensions | Alarm Threshold |
|---|---|---|
| `JobProcessingDuration` | JobType, Outcome | P95 > 2x target for 10 min |
| `BedrockInvocationLatency` | ModelId, JobType | P95 > threshold for 3 consecutive 5-min windows |
| `InternalOverheadDuration` | JobType | P95 > 1000ms for 5 min |
| `S3OperationLatency` | Operation (Get/Put) | P99 > 500ms for 5 min |
| `DynamoDBLatency` | Operation (Read/Write) | P95 > 100ms for 5 min |
| `JobExecutionPortLatency` | Method (claim/progress/complete/fail) | P95 > 300ms for 5 min |

---

## 3. Connection Pooling Configuration

### 3.1 Pool Sizing per Endpoint

| Endpoint | Max Connections | Rationale | Overflow Strategy |
|---|---|---|---|
| U2 JobExecutionPort (HTTPS) | 10 | 5 concurrent handlers x 2 (claim + heartbeat overlap) | Queue with 10s timeout; emit `connection.pool.wait` metric |
| SQS endpoint | 5 | 1-2 ReceiveMessage + DeleteMessage concurrent | SDK default retry handles connection wait |
| Bedrock Runtime endpoint | 10 | Up to 5 concurrent Bedrock invocations (1 per handler) | SDK exponential backoff on connection failure |
| DynamoDB endpoint | 10 | Checkpoint writes concurrent with reads (LangGraph) | SDK default retry |
| S3 endpoint | 10 | Concurrent snapshot reads and report writes | SDK default retry |

### 3.2 Connection Lifecycle

```typescript
// Connection health monitoring
setInterval(() => {
  const agentStatus = sharedHttpAgent.getCurrentStatus();
  const activeConnections = Object.values(agentStatus).reduce(
    (sum, host) => sum + host.createSocketCount - host.closeSocketCount, 0
  );
  const waitingRequests = Object.values(agentStatus).reduce(
    (sum, host) => sum + host.requestCount - host.createSocketCount, 0
  );

  meter.createObservableGauge('connections.active').addCallback((obs) => {
    obs.observe(activeConnections);
  });
  meter.createObservableGauge('connections.waiting').addCallback((obs) => {
    obs.observe(waitingRequests);
  });
}, 30_000);
```

### 3.3 Connection Failure Handling

| Failure | Detection | Recovery |
|---|---|---|
| Socket timeout (30s) | Request aborted | SDK retry with new connection |
| Connection refused | ECONNREFUSED | Circuit breaker increment; retry with backoff |
| Connection reset | ECONNRESET | Transparent SDK retry (idempotent operations) |
| Pool exhaustion | All sockets busy; queue timeout (10s) | Emit metric; handler proceeds after wait |
| Keep-alive timeout | Server closes idle connection | New connection on next request (transparent) |

---

## 4. Async Processing Design

### 4.1 SQS Consumer Loop with Backpressure

```typescript
// consumer/sqs-consumer-loop.ts
class SqsConsumerLoop {
  private readonly semaphore: Semaphore;
  private polling = true;
  private batchSize: number;

  constructor(private config: WorkerConfig) {
    this.semaphore = new Semaphore(config.concurrency_limit); // Default: 5 slots
    this.batchSize = config.sqs_max_messages;                 // Default: 5
  }

  async run(): Promise<void> {
    while (this.polling) {
      // Backpressure: only fetch if semaphore has free slots
      const availableSlots = this.semaphore.available();
      if (availableSlots === 0) {
        // All slots occupied — wait for one to free
        await this.semaphore.waitForRelease();
        continue;
      }

      // Adaptive batch size based on memory pressure
      const effectiveBatch = this.getEffectiveBatchSize(availableSlots);

      const response = await this.sqsClient.send(new ReceiveMessageCommand({
        QueueUrl: this.config.sqs_queue_url,
        MaxNumberOfMessages: effectiveBatch,
        WaitTimeSeconds: this.config.sqs_wait_time_s,  // 20s long-poll
        VisibilityTimeout: this.config.sqs_visibility_timeout_s,  // 300s
        AttributeNames: ['ApproximateReceiveCount'],
      }));

      if (!response.Messages?.length) continue;

      // Process messages concurrently within semaphore bounds
      for (const message of response.Messages) {
        const weight = this.getConcurrencyWeight(message);
        // Non-blocking: acquire semaphore slot, dispatch handler
        this.semaphore.acquire(weight).then(() => {
          this.processMessage(message).finally(() => {
            this.semaphore.release(weight);
          });
        });
      }
    }
  }

  private getEffectiveBatchSize(available: number): number {
    // Memory pressure: reduce batch if RSS > 1.5GB
    if (process.memoryUsage().rss > 1.5 * 1024 * 1024 * 1024) return 1;
    // Event loop lag: reduce batch if lag > 200ms
    if (this.eventLoopLag > 200) return 1;
    // Normal: min(config batch, available slots)
    return Math.min(this.batchSize, available);
  }
}
```

### 4.2 Weighted Semaphore Implementation

```typescript
// concurrency/weighted-semaphore.ts
class WeightedSemaphore {
  private current = 0;
  private readonly waitQueue: Array<{ weight: number; resolve: () => void }> = [];

  constructor(private readonly capacity: number) {} // Default: 5

  get available(): number { return this.capacity - this.current; }

  async acquire(weight: number): Promise<void> {
    if (this.current + weight <= this.capacity) {
      this.current += weight;
      return;
    }
    return new Promise<void>((resolve) => {
      this.waitQueue.push({ weight, resolve });
    });
  }

  release(weight: number): void {
    this.current -= weight;
    // Wake waiters that now fit
    while (this.waitQueue.length > 0 && this.waitQueue[0].weight + this.current <= this.capacity) {
      const waiter = this.waitQueue.shift()!;
      this.current += waiter.weight;
      waiter.resolve();
    }
  }
}
```

### 4.3 Graceful Shutdown Sequence

```typescript
// lifecycle/shutdown.ts
async function gracefulShutdown(consumer: SqsConsumerLoop, activeHandlers: Set<Promise<void>>): Promise<void> {
  const shutdownTimeout = config.graceful_shutdown_timeout_s * 1000; // 60s
  const shutdownStart = Date.now();

  // Phase 1: Stop polling (immediate)
  consumer.stopPolling();
  logger.info('Shutdown: stopped polling SQS');

  // Phase 2: Wait for in-flight handlers to complete
  if (activeHandlers.size > 0) {
    logger.info(`Shutdown: waiting for ${activeHandlers.size} in-flight handlers`);

    const deadline = shutdownStart + shutdownTimeout;
    const remaining = deadline - Date.now();

    const result = await Promise.race([
      Promise.allSettled([...activeHandlers]),
      sleep(remaining).then(() => 'timeout'),
    ]);

    if (result === 'timeout') {
      // Phase 3: Extend visibility for incomplete messages (they will retry via SQS)
      logger.warn('Shutdown: timeout reached; extending visibility for incomplete messages');
      for (const handler of activeHandlers) {
        await extendVisibility(handler.receiptHandle, 300); // Full visibility timeout
      }
    }
  }

  logger.info('Shutdown: complete');
  process.exit(0);
}

process.on('SIGTERM', () => gracefulShutdown(consumer, activeHandlers));
```

---

## 5. Query Optimization Strategy

### 5.1 DynamoDB Access Patterns

| Access Pattern | Key Design | Optimization |
|---|---|---|
| Read last checkpoint | PK=`thread_id`, SK=`checkpoint_ns` (point read) | Consistent read; single item; P95 < 50ms |
| Write checkpoint | PK=`thread_id`, SK=`checkpoint_ns` (put item) | Single-writer guarantee (no conditional writes needed) |
| List checkpoints by thread | PK=`thread_id`, Query on checkpoint_id-index | Rarely used (debugging only); not performance-critical |
| TTL cleanup | DynamoDB handles internally | Zero application overhead |

### 5.2 S3 Access Patterns

| Pattern | Key Design | Optimization |
|---|---|---|
| Read snapshot | `snapshots/{job_id}/{timestamp}.json` | UUID prefix ensures even partition distribution; VPC gateway endpoint |
| Write report | `reports/{job_type}/{job_id}/{timestamp}.json` | UUID ensures distribution within type prefix |
| Content-addressed | `version_id` in SnapshotRef | Guarantees immutability; no conditional GET needed |

### 5.3 Batch Processing Opportunities

| Operation | Batching | Justification |
|---|---|---|
| SQS ReceiveMessage | Batch up to 5 messages per call | Reduces API calls; matches concurrency limit |
| SQS DeleteMessage | Individual (after each job completes) | Cannot batch: each message has unique completion time |
| DynamoDB writes | Individual (LangGraph writes per step) | Graph steps are sequential; no batch opportunity |
| Bedrock invocations | Individual (per handler) | Each invocation has different input; no batch API |
| CloudWatch metrics | Batched via OTEL collector (ADOT sidecar) | Sidecar batches spans and metrics; reduces PutMetricData calls |

---

## 6. Event Loop Protection

### 6.1 Event Loop Lag Monitoring

```typescript
// observability/event-loop-monitor.ts
import { monitorEventLoopDelay } from 'node:perf_hooks';

const histogram = monitorEventLoopDelay({ resolution: 10 }); // 10ms resolution
histogram.enable();

setInterval(() => {
  const p50 = histogram.percentile(50) / 1_000_000; // ns to ms
  const p95 = histogram.percentile(95) / 1_000_000;
  const p99 = histogram.percentile(99) / 1_000_000;

  eventLoopLagGauge.record(p95, { percentile: 'p95' });

  if (p95 > 100) {
    logger.warn('Event loop lag elevated', { p50, p95, p99 });
    // Trigger backpressure: reduce batch size
  }

  if (p99 > 500) {
    logger.error('Event loop lag critical', { p50, p95, p99 });
    // Potential GC pressure or CPU-bound operation
  }

  histogram.reset();
}, 10_000); // Emit every 10 seconds
```

### 6.2 CPU-Bound Operation Isolation

| Operation | Nature | Mitigation |
|---|---|---|
| JSON.parse (SQS message) | CPU-bound but bounded (< 64KB message) | No mitigation needed; < 1ms |
| Zod schema validation | CPU-bound but bounded | No mitigation needed; < 5ms |
| SHA-256 hash computation | CPU-bound | Use `crypto.createHash` (native C++); < 1ms for typical inputs |
| Document text extraction | Delegated to content-ingestion | content-ingestion handles chunking internally |

---

## 7. Node.js Runtime Configuration

```dockerfile
# Dockerfile (production)
FROM node:20-alpine AS runtime
ENV NODE_OPTIONS="--max-old-space-size=1536 --enable-source-maps"
ENV UV_THREADPOOL_SIZE=16
# 1536 MB heap + 512 MB for new-space/native/OS = 2048 MB task memory
```

| Parameter | Value | Purpose |
|---|---|---|
| `--max-old-space-size` | 1536 MB | Leave 512 MB for new-space, native buffers, OS |
| `UV_THREADPOOL_SIZE` | 16 | DNS lookups and crypto operations use libuv thread pool |
| `--enable-source-maps` | enabled | Stack traces map to TypeScript source |
