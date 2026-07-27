# Tracing Configuration

Defines AWS X-Ray distributed tracing configuration via the ADOT (AWS Distro for OpenTelemetry) sidecar. Derived from `delivery-platform/infrastructure-design/deployment-architecture.md` §3.2 (ADOT sidecar in all ECS task definitions) and `construction/platform-core/nfr-design/performance-design.md` (latency budgets).

## ADOT Collector Configuration

The ADOT sidecar runs as a container in every ECS task definition. It exposes two receivers: OTLP gRPC (4317) for application instrumentation and OTLP HTTP (4318) for browser/Lambda SDKs. All traces route to AWS X-Ray as the primary backend; metrics route to CloudWatch.

```yaml
# adot-collector-config.yaml
# Mounted into each ECS task via ECS task definition environment
# or stored in SSM Parameter Store at /platform/adot/config

extensions:
  health_check:
    endpoint: 0.0.0.0:13133

receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
      http:
        endpoint: 0.0.0.0:4318

processors:
  batch:
    timeout: 1s
    send_batch_size: 512
  resource:
    attributes:
      - action: insert
        key: deployment.environment
        value: production
      - action: insert
        key: service.namespace
        value: platform

  # Tail sampling: 5% base rate + 100% for errors/slow requests
  # Applied after trace data arrives to catch errors and slow traces
  probabilistic_sampler:
    hash_seed: 22
    sampling_percentage: 5.0

exporters:
  awsxray:
    region: us-east-1
    local_mode: false
    no_verify_ssl: false
  awsemf:
    namespace: platform-core
    region: us-east-1
    log_group_name: /platform/otel-metrics
    log_stream_name: otel-{TaskARN}

service:
  extensions: [health_check]
  pipelines:
    traces:
      receivers: [otlp]
      processors: [resource, batch]
      exporters: [awsxray]
    metrics:
      receivers: [otlp]
      processors: [resource, batch]
      exporters: [awsemf]
```

**Note on sampling**: Sampling decisions are made at the application SDK level (see Per-Service Instrumentation below) via `ParentBasedSampler` + `TraceIdRatioBased`. The `probabilistic_sampler` block above is a documentation artifact — it is NOT wired into any pipeline, and must NOT be added to `service.pipelines.traces.processors`; doing so would double-sample and discard the SDK's error/slow-request overrides. Remove it before building the collector image.

**OTLP transport**: The SDK uses gRPC on port 4317. The `OTEL_EXPORTER_OTLP_ENDPOINT` env var set to `http://localhost:4318` in the ECS task definition targets HTTP; the explicit SDK `url: 'http://localhost:4317'` overrides this env var for platform-api. New services that rely solely on the env var will use HTTP port 4318 — the collector's HTTP listener handles both. Use port 4317 (gRPC) for new service SDKs for consistency with platform-api.

## Per-Service Instrumentation

### platform-api (NestJS 11)

NestJS OpenTelemetry auto-instrumentation via `@opentelemetry/auto-instrumentations-node`. Instruments: HTTP (incoming + outgoing), `@nestjs/core`, `pg` (via `@opentelemetry/instrumentation-pg`), `ioredis` (via `@opentelemetry/instrumentation-redis`), `aws-sdk` (SQS, Bedrock, DynamoDB calls).

```typescript
// packages/platform-api/src/tracing.ts — loaded before NestJS bootstrap
import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-grpc';
import { Resource } from '@opentelemetry/resources';
import { SemanticResourceAttributes } from '@opentelemetry/semantic-conventions';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { ParentBasedSampler, TraceIdRatioBased } from '@opentelemetry/sdk-trace-node';

const sdk = new NodeSDK({
  resource: new Resource({
    [SemanticResourceAttributes.SERVICE_NAME]: 'platform-api',
    [SemanticResourceAttributes.SERVICE_VERSION]: process.env.APP_VERSION ?? 'unknown',
  }),
  traceExporter: new OTLPTraceExporter({
    url: 'http://localhost:4317',
  }),
  sampler: new ParentBasedSampler({
    root: new TraceIdRatioBased(0.05),  // 5% base — ADOT collector receives the span
  }),
  instrumentations: [getNodeAutoInstrumentations()],
});

sdk.start();
```

### platform-web (Next.js 15)

OpenTelemetry Node.js SDK in the Next.js server runtime. Browser-side traces not implemented (adds ~45 KB to client bundle; deferred). Server-side auto-instrumentation covers HTTP server spans and `fetch` outgoing calls.

### interview-runtime (Node.js with Socket.IO)

Auto-instrumentation via `@opentelemetry/auto-instrumentations-node`. Socket.IO v4 spans are manually created for session lifecycle events (session_start, participant_join, session_end) to correlate with interview session SLOs.

### ai-job-worker (Worker process)

SQS message processing spans are manually created using `opentelemetry.context.with()` to propagate the trace context extracted from the SQS message attributes. Each job creates a root span `ai.job.process` with `job.type`, `job.id`, and `job.user_id` attributes.

## Sampling Configuration

| Scenario | Sampling Rate | Implementation |
|----------|--------------|----------------|
| Normal requests | 5% | `TraceIdRatioBased(0.05)` in SDK |
| Errors (HTTP 4xx/5xx) | 100% | `AlwaysOnSampler` via span processor intercept |
| Slow requests (> 2× SLO target) | 100% | Custom span processor checks `http.response_time` before end |
| Health check endpoints (`/health`, `/healthz`) | 0% | `AlwaysOffSampler` for path prefix |
| Auth endpoints (security audit) | 100% | Override for `/api/auth/*` prefix |

The 5% base rate at current traffic estimates (~500 req/min peak) yields ~25 sampled traces per minute — sufficient for latency distribution analysis. X-Ray storage cost at 5% = approximately $0.50/month for 1M traces at $5/million.

## X-Ray Service Map

The X-Ray service map for this platform shows the following node topology:

```
Internet
  │
  ▼
CloudFront (platform-web-cf)
  │
  ▼
ALB (platform-alb)
  ├── platform-web (Next.js SSR)
  │     └── platform-api HTTP (via ALB rule /api/*)
  └── platform-api (NestJS)
        ├── PostgreSQL (platform-db) — pg instrumentation
        ├── ElastiCache Redis — ioredis instrumentation
        ├── SQS (platform-job-queue) — aws-sdk instrumentation (job submission to S4)
        ├── Amazon Bedrock (haiku-3.5, sonnet-3.7) — aws-sdk instrumentation
        └── DynamoDB (platform-checkpoints) — aws-sdk instrumentation

SQS (ai-jobs-queue)
  └── ai-job-worker
        └── Amazon Bedrock (haiku-3.5)

Socket.IO (ECS service platform-interview-runtime)
  ├── PostgreSQL (read: session state lookup)
  └── Redis (Yjs collaboration state via ioredis)
```

## Trace Analysis Filter Expressions

Useful X-Ray filter expressions for the AWS Console or CLI:

```
# Find slow auth flows (> 500ms)
service("platform-api") AND http.url CONTAINS "/api/auth" AND responseTime > 0.5

# Find Bedrock throttles
service("platform-api") AND fault = true AND http.url CONTAINS "bedrock"

# Find job processing failures
service("ai-job-worker") AND error = true

# Find interview session errors
service("platform-interview-runtime") AND error = true

# Trace a specific user's request
annotation.userId = "usr_xyz789"

# Find requests exceeding job search SLO (500ms)
service("platform-api") AND http.url CONTAINS "/api/jobs" AND responseTime > 0.5

# Find requests exceeding job apply SLO (800ms)
service("platform-api") AND http.url CONTAINS "/api/applications" AND responseTime > 0.8
```

Custom annotations added to spans:
- `userId`: extracted from JWT in NestJS request interceptor
- `correlationId`: from `X-Correlation-ID` request header
- `jobType`: on ai-job-worker SQS processing spans
- `sessionId`: on interview-runtime session spans

## X-Ray Groups

X-Ray Groups allow pre-filtered views for recurring investigation patterns:

| Group Name | Filter Expression | Purpose |
|-----------|-----------------|---------|
| `auth-traces` | `service("platform-api") AND http.url CONTAINS "/api/auth"` | Auth flow analysis |
| `slow-traces` | `responseTime > 1.0` | Tail latency investigation |
| `error-traces` | `error = true OR fault = true` | Error analysis |
| `bedrock-calls` | `service("platform-api") AND http.url CONTAINS "bedrock"` | AI inference latency |

X-Ray Groups are provisioned in `ObservabilityStack` via the `aws_xray_group` CDK L1 construct.
