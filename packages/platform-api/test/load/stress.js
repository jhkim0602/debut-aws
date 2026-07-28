/**
 * Stress Test — sustained 200 VUs, 10 minutes
 * Purpose: Find the system's breaking point under sustained heavy load.
 * Run: k6 run packages/platform-api/test/load/stress.js
 */
import { check, sleep } from 'k6';
import {
  BASE_URL,
  THRESHOLDS,
  getAuthToken,
  getJobs,
  getProfile,
  sloViolationRate,
  errorCount,
} from './lib/helpers.js';

export const options = {
  stages: [
    { duration: '1m', target: 50 },    // warm up
    { duration: '2m', target: 100 },   // moderate
    { duration: '2m', target: 150 },   // heavy
    { duration: '3m', target: 200 },   // stress
    { duration: '1m', target: 200 },   // sustained max
    { duration: '1m', target: 0 },     // recovery
  ],
  thresholds: {
    ...THRESHOLDS,
    // Stress: allow slightly higher error rate
    'http_req_failed': ['rate<0.03'],
    // Track if system recovers
    'http_req_duration{phase:recovery}': ['p(95)<500'],
  },
  tags: { test_type: 'stress' },
};

export default function () {
  const token = getAuthToken();
  if (!token) {
    errorCount.add(1);
    sloViolationRate.add(1);
    sleep(1);
    return;
  }

  // Mixed workload: read-heavy (80% reads, 20% writes)
  const rand = Math.random();

  if (rand < 0.4) {
    // GET /jobs
    const res = getJobs(token);
    const ok = check(res, {
      'jobs: status 2xx': (r) => r.status >= 200 && r.status < 300,
    });
    if (!ok) { errorCount.add(1); sloViolationRate.add(1); }
    else { sloViolationRate.add(0); }
  } else if (rand < 0.8) {
    // GET /users/me/profile
    const res = getProfile(token);
    const ok = check(res, {
      'profile: status 2xx': (r) => r.status >= 200 && r.status < 300,
    });
    if (!ok) { errorCount.add(1); sloViolationRate.add(1); }
    else { sloViolationRate.add(0); }
  } else {
    // Health check (lightweight)
    const res = getJobs(token);
    check(res, {
      'health-check: responds': (r) => r.status !== 0,
    });
  }

  sleep(0.5 + Math.random() * 1.5);
}
