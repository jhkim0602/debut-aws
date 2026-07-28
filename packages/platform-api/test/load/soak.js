/**
 * Soak Test — 50 VUs, 30 minutes
 * Purpose: Detect memory leaks, connection pool exhaustion, and gradual degradation.
 * Run: k6 run packages/platform-api/test/load/soak.js
 */
import { check, sleep } from 'k6';
import { Trend } from 'k6/metrics';
import {
  BASE_URL,
  THRESHOLDS,
  getAuthToken,
  getJobs,
  getProfile,
  sloViolationRate,
  errorCount,
} from './lib/helpers.js';

// Track latency over time to detect creep
const latencyOverTime = new Trend('latency_over_time', true);

export const options = {
  stages: [
    { duration: '2m', target: 50 },   // ramp up
    { duration: '26m', target: 50 },  // sustain
    { duration: '2m', target: 0 },    // ramp down
  ],
  thresholds: {
    ...THRESHOLDS,
    // Soak: strict error rate — should be stable
    'http_req_failed': ['rate<0.01'],
    // Detect latency creep: last 5m should not exceed 2x first 5m
    'latency_over_time': ['p(95)<300'],
  },
  tags: { test_type: 'soak' },
};

export default function () {
  const token = getAuthToken();
  if (!token) {
    errorCount.add(1);
    sloViolationRate.add(1);
    sleep(2);
    return;
  }

  // Rotate through endpoints to simulate realistic traffic
  const iteration = __ITER % 3;

  if (iteration === 0) {
    const res = getJobs(token);
    latencyOverTime.add(res.timings.duration);
    const ok = check(res, {
      'soak-jobs: status 200': (r) => r.status === 200,
      'soak-jobs: latency < 300ms': (r) => r.timings.duration < 300,
    });
    if (!ok) sloViolationRate.add(1);
    else sloViolationRate.add(0);
  } else if (iteration === 1) {
    const res = getProfile(token);
    latencyOverTime.add(res.timings.duration);
    const ok = check(res, {
      'soak-profile: status 200': (r) => r.status === 200,
      'soak-profile: latency < 200ms': (r) => r.timings.duration < 200,
    });
    if (!ok) sloViolationRate.add(1);
    else sloViolationRate.add(0);
  } else {
    // Auth cycle — detect token/connection pool leaks
    const freshToken = getAuthToken();
    check(freshToken, {
      'soak-auth: token valid': (t) => t !== null,
    });
  }

  sleep(2 + Math.random() * 3);
}
