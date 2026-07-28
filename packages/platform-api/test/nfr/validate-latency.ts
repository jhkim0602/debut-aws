/**
 * Validate k6 results JSON against NFR latency thresholds.
 * Usage: npx tsx packages/platform-api/test/nfr/validate-latency.ts <k6-summary.json>
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface K6Metric {
  type: string;
  contains: string;
  values: {
    avg?: number;
    min?: number;
    med?: number;
    max?: number;
    'p(90)'?: number;
    'p(95)'?: number;
    'p(99)'?: number;
    count?: number;
    rate?: number;
  };
}

interface K6Summary {
  metrics: Record<string, K6Metric>;
}

interface ThresholdRule {
  metric: string;
  percentile: 'p(95)' | 'p(99)' | 'avg';
  maxMs: number;
  description: string;
}

const THRESHOLDS: ThresholdRule[] = [
  { metric: 'jobs_list_latency', percentile: 'p(95)', maxMs: 150, description: 'GET /jobs p95' },
  { metric: 'jobs_list_latency', percentile: 'p(99)', maxMs: 300, description: 'GET /jobs p99' },
  { metric: 'auth_latency', percentile: 'p(95)', maxMs: 200, description: 'POST /auth/login p95' },
  { metric: 'auth_latency', percentile: 'p(99)', maxMs: 500, description: 'POST /auth/login p99' },
  { metric: 'profile_latency', percentile: 'p(95)', maxMs: 100, description: 'GET /users/me/profile p95' },
  { metric: 'profile_latency', percentile: 'p(99)', maxMs: 200, description: 'GET /users/me/profile p99' },
  { metric: 'ws_connect_latency', percentile: 'p(95)', maxMs: 500, description: 'WebSocket connect p95' },
  { metric: 'http_req_duration', percentile: 'p(95)', maxMs: 300, description: 'Overall API p95' },
  { metric: 'http_req_duration', percentile: 'p(99)', maxMs: 1000, description: 'Overall API p99' },
];

function validate(summaryPath: string): void {
  const raw = readFileSync(resolve(summaryPath), 'utf-8');
  const summary: K6Summary = JSON.parse(raw);

  console.log('=== NFR Latency Validation ===\n');
  console.log(`Source: ${summaryPath}\n`);

  let passed = 0;
  let failed = 0;
  let skipped = 0;

  for (const rule of THRESHOLDS) {
    const metric = summary.metrics[rule.metric];

    if (!metric) {
      console.log(`  SKIP  ${rule.description} — metric "${rule.metric}" not found`);
      skipped++;
      continue;
    }

    const actual = metric.values[rule.percentile];
    if (actual === undefined) {
      console.log(`  SKIP  ${rule.description} — percentile "${rule.percentile}" not available`);
      skipped++;
      continue;
    }

    if (actual <= rule.maxMs) {
      console.log(`  PASS  ${rule.description}: ${actual.toFixed(1)}ms <= ${rule.maxMs}ms`);
      passed++;
    } else {
      console.log(`  FAIL  ${rule.description}: ${actual.toFixed(1)}ms > ${rule.maxMs}ms`);
      failed++;
    }
  }

  // Check error rate
  const failedReqs = summary.metrics['http_req_failed'];
  if (failedReqs?.values?.rate !== undefined) {
    const errorRate = failedReqs.values.rate;
    if (errorRate < 0.01) {
      console.log(`  PASS  Error rate: ${(errorRate * 100).toFixed(2)}% < 1%`);
      passed++;
    } else {
      console.log(`  FAIL  Error rate: ${(errorRate * 100).toFixed(2)}% >= 1%`);
      failed++;
    }
  }

  console.log(`\n=== Summary ===`);
  console.log(`  Passed: ${passed}`);
  console.log(`  Failed: ${failed}`);
  console.log(`  Skipped: ${skipped}`);

  if (failed > 0) {
    console.log('\nRESULT: FAIL');
    process.exit(1);
  }

  console.log('\nRESULT: PASS');
}

// CLI entry point
const inputPath = process.argv[2];
if (!inputPath) {
  console.error('Usage: npx tsx validate-latency.ts <k6-summary.json>');
  console.error('');
  console.error('Generate k6 summary JSON with:');
  console.error('  k6 run --out json=results.json test/load/average-load.js');
  process.exit(1);
}

validate(inputPath);
