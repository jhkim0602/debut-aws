# Performance Test Instructions

Performance tests validate that the platform meets its NFR latency and throughput targets under realistic load. The SLO targets below are sourced from the NFR requirements artifacts in `construction/<unit>/nfr-requirements/` and confirmed in each unit's `code-summary.md`. No performance test should run against the shared AWS execution environment without the project owner's prior approval — use an ephemeral test resource or the isolated validation window.

## NFR Latency and Throughput Targets

| Endpoint / Path | p95 target | p99 target | Throughput target | Notes |
|-----------------|-----------|-----------|-------------------|-------|
| `GET /jobs` (list, paginated) | < 150ms | < 300ms | 200 RPS | Primary read path |
| `GET /jobs/:id` | < 100ms | < 200ms | 300 RPS | Cached via CDN |
| `POST /auth/login` | < 200ms | < 500ms | 50 RPS | BCrypt adds latency |
| `POST /applications` | < 250ms | < 500ms | 30 RPS | Writes to DB + SQS |
| `GET /users/me/profile` | < 100ms | < 200ms | 150 RPS | Auth required |
| WebSocket connect | < 500ms | < 1s | 500 concurrent | workspace-server |
| Next.js page (SSR) | < 300ms | < 800ms | 100 RPS | web-shell |
| AI job processing (SQS) | < 30s | < 60s | 10 msg/min | Background worker |

Overall API SLO: p95 < 300ms, p99 < 1s. The AI worker is a background process and is not subject to synchronous latency SLOs.

## k6 Load Test Setup

Install k6:

```bash
# macOS
brew install k6

# Linux
sudo gpg -k
sudo gpg --no-default-keyring \
  --keyring /usr/share/keyrings/k6-archive-keyring.gpg \
  --keyserver hkp://keyserver.ubuntu.com:80 --recv-keys C5AD17C747E3415A3642D57D77C6C491D6AC1D69
echo "deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main" \
  | sudo tee /etc/apt/sources.list.d/k6.list
sudo apt-get update
sudo apt-get install k6
```

k6 test scripts live in `packages/platform-api/test/load/`. Reference scripts were generated as part of the `platform-core` unit's `code-generation-plan.md`.

## Running Load Tests

### Smoke test (validate target is reachable, 1 VU, 1 minute)

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/platform-api
BASE_URL=http://localhost:3000 k6 run test/load/smoke.js
```

### Average load test (100 VUs, 5 minutes)

```bash
BASE_URL=http://localhost:3000 \
  k6 run --vus 100 --duration 5m test/load/average-load.js
```

### Spike test (ramp from 10 to 500 VUs over 30 seconds)

```bash
BASE_URL=http://localhost:3000 \
  k6 run test/load/spike.js
```

### Soak test (50 VUs, 30 minutes — validates memory stability)

```bash
BASE_URL=http://localhost:3000 \
  k6 run --vus 50 --duration 30m test/load/soak.js
```

### Custom thresholds check

k6 scripts encode the SLO thresholds directly:

```javascript
// test/load/average-load.js (example threshold block)
export const options = {
  thresholds: {
    'http_req_duration{name:list-jobs}': ['p(95)<150', 'p(99)<300'],
    'http_req_duration{name:auth-login}': ['p(95)<200', 'p(99)<500'],
    'http_req_failed': ['rate<0.01'],   // < 1% error rate
  },
};
```

A k6 run exits with code 99 when any threshold is breached. The CI pipeline treats exit code 99 as a failing gate.

## WebSocket Performance Test

The `workspace-server` concurrency target is 500 simultaneous connected clients. Use k6's WebSocket API:

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/workspace-server
WS_URL=ws://localhost:3001 \
  k6 run --vus 500 --duration 2m test/load/ws-concurrent.js
```

The test validates that all 500 connections are established within 500ms (p95) and that no connection is dropped during the 2-minute soak. The `workspace-collaboration` unit's `code-summary.md` specifies the room-join message format used in the test script.

## Node.js Profiling for NestJS Workers

For profiling CPU bottlenecks in `platform-api` during a load test:

```bash
# Start NestJS with the V8 profiler enabled
cd /Users/junghwan/Desktop/aws-debut/packages/platform-api
node --prof dist/main.js &
SERVER_PID=$!

# Run a short load test against it
BASE_URL=http://localhost:3000 k6 run --vus 50 --duration 60s test/load/average-load.js

# Stop the server
kill $SERVER_PID

# Process the isolate log file (created by --prof)
node --prof-process isolate-*.log > processed-profile.txt
```

For heap profiling to detect memory leaks during soak tests:

```bash
node --inspect dist/main.js &
# Open Chrome DevTools at chrome://inspect and take heap snapshots at t=0, t=5m, t=15m
# A leak shows as monotonically growing retained heap across snapshots
```

## `ai-job-worker` Throughput Benchmarking

The AI worker processes SQS messages at a target of 10 messages/minute with p99 < 60s. Benchmark using LocalStack:

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/ai-job-worker

# Enqueue 50 synthetic messages
node scripts/enqueue-test-messages.js --count 50 \
  --endpoint http://localhost:4566 \
  --queue ai-job-queue

# Start worker and observe throughput
AWS_ENDPOINT_URL=http://localhost:4566 \
SQS_QUEUE_URL=http://localhost:4566/000000000000/ai-job-queue \
  node --inspect dist/worker.js
```

Monitor CloudWatch metrics (or LocalStack equivalent) for `NumberOfMessagesSent`, `NumberOfMessagesDeleted`, and `ApproximateAgeOfOldestMessage`. The last metric must stay below 60s at steady state to meet the p99 target.

## CDK Infrastructure Performance Considerations

CDK synth and deploy times are not subject to the API SLOs, but the deployed infrastructure performance depends on CDK decisions. Verify these after any `infra` package changes:

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/infra

# Measure synth time
time pnpm run cdk synth

# Count total resources (high counts increase deploy time)
pnpm run cdk synth | grep "Type: AWS::" | wc -l
```

Lambda cold-start latency is a performance concern for the `ai-job-worker` if it is deployed as Lambda instead of ECS. The `delivery-platform` unit's `code-summary.md` records the chosen compute target; if Lambda is used, measure cold-start p95 during the soak test and compare against the 30s processing SLO.
