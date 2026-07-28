/**
 * Smoke Test — 1 VU, 1 minute
 * Purpose: Validate all endpoints are reachable and return expected status codes.
 * Run: k6 run packages/platform-api/test/load/smoke.js
 */
import { check, sleep } from 'k6';
import http from 'k6/http';
import {
  BASE_URL,
  THRESHOLDS,
  getAuthToken,
  getJobs,
  getProfile,
} from './lib/helpers.js';

export const options = {
  vus: 1,
  duration: '1m',
  thresholds: THRESHOLDS,
  tags: { test_type: 'smoke' },
};

export default function () {
  // 1. Health check (no auth required)
  const healthRes = http.get(`${BASE_URL}/health`, {
    tags: { name: 'GET /health' },
  });
  check(healthRes, {
    'health: status 200': (r) => r.status === 200,
  });

  // 2. Auth login
  const token = getAuthToken();
  check(token, {
    'auth: token received': (t) => t !== null && t.length > 0,
  });

  if (!token) {
    sleep(1);
    return;
  }

  // 3. GET /jobs
  const jobsRes = getJobs(token);
  check(jobsRes, {
    'jobs: status 200': (r) => r.status === 200,
    'jobs: is array': (r) => {
      try { return Array.isArray(JSON.parse(r.body)); } catch { return false; }
    },
  });

  // 4. GET /users/me/profile
  const profileRes = getProfile(token);
  check(profileRes, {
    'profile: status 200': (r) => r.status === 200,
    'profile: has email': (r) => {
      try { return JSON.parse(r.body).email !== undefined; } catch { return false; }
    },
  });

  sleep(1);
}
