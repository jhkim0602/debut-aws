/**
 * Spike Test — 10 to 500 VUs over 30s
 * Purpose: Verify graceful degradation under sudden traffic spikes.
 * Run: k6 run packages/platform-api/test/load/spike.js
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
    { duration: '10s', target: 10 },   // baseline
    { duration: '30s', target: 500 },  // spike up
    { duration: '1m', target: 500 },   // hold spike
    { duration: '30s', target: 10 },   // spike down
    { duration: '30s', target: 0 },    // recovery
  ],
  thresholds: {
    ...THRESHOLDS,
    // Relaxed during spike: allow 5% error rate
    'http_req_failed': ['rate<0.05'],
  },
  tags: { test_type: 'spike' },
};

export default function () {
  const token = getAuthToken();
  if (!token) {
    errorCount.add(1);
    sloViolationRate.add(1);
    sleep(0.5);
    return;
  }

  const jobsRes = getJobs(token);
  const jobsOk = check(jobsRes, {
    'jobs: status is 2xx or 429': (r) => r.status >= 200 && r.status < 300 || r.status === 429,
    'jobs: no 5xx': (r) => r.status < 500,
  });

  if (!jobsOk) {
    errorCount.add(1);
    sloViolationRate.add(1);
  } else {
    sloViolationRate.add(0);
  }

  sleep(0.3);

  const profileRes = getProfile(token);
  check(profileRes, {
    'profile: status is 2xx or 429': (r) => r.status >= 200 && r.status < 300 || r.status === 429,
    'profile: no 5xx': (r) => r.status < 500,
  });

  sleep(0.3);
}
