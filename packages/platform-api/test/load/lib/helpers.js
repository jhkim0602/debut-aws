import http from 'k6/http';
import { Trend, Rate, Counter } from 'k6/metrics';

// --- Environment configuration ---
export const BASE_URL = __ENV.BASE_URL || 'http://localhost:3001';
export const WS_URL = __ENV.WS_URL || 'ws://localhost:3001';

// --- Custom metrics ---
export const authLatency = new Trend('auth_latency', true);
export const jobsLatency = new Trend('jobs_list_latency', true);
export const profileLatency = new Trend('profile_latency', true);
export const wsConnectLatency = new Trend('ws_connect_latency', true);
export const sloViolationRate = new Rate('slo_violations');
export const errorCount = new Counter('error_count');

// --- Shared thresholds (imported by each scenario) ---
export const THRESHOLDS = {
  // GET /jobs: p95 < 150ms, p99 < 300ms
  'jobs_list_latency': ['p(95)<150', 'p(99)<300'],
  // POST /auth/login: p95 < 200ms, p99 < 500ms
  'auth_latency': ['p(95)<200', 'p(99)<500'],
  // GET /users/me/profile: p95 < 100ms, p99 < 200ms
  'profile_latency': ['p(95)<100', 'p(99)<200'],
  // WebSocket connect: p95 < 500ms
  'ws_connect_latency': ['p(95)<500'],
  // Overall API: p95 < 300ms, p99 < 1000ms
  'http_req_duration': ['p(95)<300', 'p(99)<1000'],
  // Error rate below 1%
  'http_req_failed': ['rate<0.01'],
};

// --- Auth helper ---
export function getAuthToken() {
  const loginPayload = JSON.stringify({
    email: __ENV.TEST_USER_EMAIL || 'load-test@example.com',
    password: __ENV.TEST_USER_PASSWORD || 'SyntheticPass123!',
  });

  const res = http.post(`${BASE_URL}/auth/login`, loginPayload, {
    headers: { 'Content-Type': 'application/json' },
    tags: { name: 'POST /auth/login' },
  });

  authLatency.add(res.timings.duration);

  if (res.status !== 200 && res.status !== 201) {
    errorCount.add(1);
    sloViolationRate.add(1);
    return null;
  }

  sloViolationRate.add(0);
  const body = JSON.parse(res.body);
  return body.access_token || body.token || null;
}

// --- Request helpers ---
export function authHeaders(token) {
  return {
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
  };
}

export function getJobs(token) {
  const res = http.get(`${BASE_URL}/jobs`, {
    ...authHeaders(token),
    tags: { name: 'GET /jobs' },
  });
  jobsLatency.add(res.timings.duration);
  return res;
}

export function getProfile(token) {
  const res = http.get(`${BASE_URL}/users/me/profile`, {
    ...authHeaders(token),
    tags: { name: 'GET /users/me/profile' },
  });
  profileLatency.add(res.timings.duration);
  return res;
}
