/**
 * Average Load Test — 100 VUs, 5 minutes
 * Purpose: Validate p95/p99 latency targets under normal production load.
 * Run: k6 run packages/platform-api/test/load/average-load.js
 */
import { check, sleep } from 'k6';
import {
  BASE_URL,
  THRESHOLDS,
  getAuthToken,
  getJobs,
  getProfile,
  sloViolationRate,
} from './lib/helpers.js';

export const options = {
  stages: [
    { duration: '30s', target: 100 },  // ramp up
    { duration: '4m', target: 100 },   // sustain
    { duration: '30s', target: 0 },    // ramp down
  ],
  thresholds: THRESHOLDS,
  tags: { test_type: 'average_load' },
};

export default function () {
  const token = getAuthToken();
  if (!token) {
    sloViolationRate.add(1);
    sleep(1);
    return;
  }

  // Simulate realistic user flow
  const jobsRes = getJobs(token);
  const jobsOk = check(jobsRes, {
    'jobs: status 200': (r) => r.status === 200,
    'jobs: p95 < 150ms': (r) => r.timings.duration < 150,
  });
  if (!jobsOk) sloViolationRate.add(1);
  else sloViolationRate.add(0);

  sleep(0.5);

  const profileRes = getProfile(token);
  const profileOk = check(profileRes, {
    'profile: status 200': (r) => r.status === 200,
    'profile: p95 < 100ms': (r) => r.timings.duration < 100,
  });
  if (!profileOk) sloViolationRate.add(1);
  else sloViolationRate.add(0);

  sleep(1);
}
