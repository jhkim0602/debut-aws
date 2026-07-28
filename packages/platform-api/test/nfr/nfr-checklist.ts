/**
 * NFR Validation Checklist
 * Maps each NFR-* requirement to its validation test/tool.
 */

export interface NfrCheck {
  id: string;
  category: 'performance' | 'security' | 'reliability' | 'scalability';
  description: string;
  validationMethod: 'k6' | 'zap' | 'trivy' | 'gitleaks' | 'pnpm-audit' | 'coverage' | 'manual';
  threshold: string;
  scriptPath: string;
  automated: boolean;
}

export const NFR_CHECKLIST: NfrCheck[] = [
  // --- Performance ---
  {
    id: 'NFR-PERF-01',
    category: 'performance',
    description: 'GET /jobs p95 latency < 150ms',
    validationMethod: 'k6',
    threshold: 'p95 < 150ms, p99 < 300ms',
    scriptPath: 'packages/platform-api/test/load/average-load.js',
    automated: true,
  },
  {
    id: 'NFR-PERF-02',
    category: 'performance',
    description: 'POST /auth/login p95 latency < 200ms',
    validationMethod: 'k6',
    threshold: 'p95 < 200ms, p99 < 500ms',
    scriptPath: 'packages/platform-api/test/load/average-load.js',
    automated: true,
  },
  {
    id: 'NFR-PERF-03',
    category: 'performance',
    description: 'GET /users/me/profile p95 latency < 100ms',
    validationMethod: 'k6',
    threshold: 'p95 < 100ms, p99 < 200ms',
    scriptPath: 'packages/platform-api/test/load/average-load.js',
    automated: true,
  },
  {
    id: 'NFR-PERF-04',
    category: 'performance',
    description: 'WebSocket connection p95 < 500ms',
    validationMethod: 'k6',
    threshold: 'p95 < 500ms',
    scriptPath: 'packages/platform-api/test/load/average-load.js',
    automated: true,
  },
  {
    id: 'NFR-PERF-05',
    category: 'performance',
    description: 'Overall API p95 < 300ms, p99 < 1s',
    validationMethod: 'k6',
    threshold: 'p95 < 300ms, p99 < 1000ms',
    scriptPath: 'packages/platform-api/test/load/average-load.js',
    automated: true,
  },
  {
    id: 'NFR-PERF-06',
    category: 'performance',
    description: 'No memory leaks under sustained load (30min soak)',
    validationMethod: 'k6',
    threshold: 'Latency creep < 2x baseline over 30 min',
    scriptPath: 'packages/platform-api/test/load/soak.js',
    automated: true,
  },

  // --- Security ---
  {
    id: 'NFR-SEC-01',
    category: 'security',
    description: 'Zero High/Critical DAST findings',
    validationMethod: 'zap',
    threshold: 'High=0, Critical=0',
    scriptPath: 'packages/security/scripts/dast-scan.sh',
    automated: true,
  },
  {
    id: 'NFR-SEC-02',
    category: 'security',
    description: 'Zero High/Critical container vulnerabilities',
    validationMethod: 'trivy',
    threshold: 'High=0, Critical=0',
    scriptPath: 'packages/security/scripts/container-scan.sh',
    automated: true,
  },
  {
    id: 'NFR-SEC-03',
    category: 'security',
    description: 'No secrets in source code',
    validationMethod: 'gitleaks',
    threshold: 'Findings=0',
    scriptPath: 'packages/security/scripts/secrets-scan.sh',
    automated: true,
  },
  {
    id: 'NFR-SEC-04',
    category: 'security',
    description: 'Zero High/Critical dependency vulnerabilities',
    validationMethod: 'pnpm-audit',
    threshold: 'Critical=0, High=0',
    scriptPath: 'packages/security/scripts/dependency-audit.sh',
    automated: true,
  },

  // --- Reliability ---
  {
    id: 'NFR-REL-01',
    category: 'reliability',
    description: 'Error rate < 1% under normal load',
    validationMethod: 'k6',
    threshold: 'http_req_failed rate < 0.01',
    scriptPath: 'packages/platform-api/test/load/average-load.js',
    automated: true,
  },
  {
    id: 'NFR-REL-02',
    category: 'reliability',
    description: 'Graceful degradation under spike (5xx < 5%)',
    validationMethod: 'k6',
    threshold: 'http_req_failed rate < 0.05 during spike',
    scriptPath: 'packages/platform-api/test/load/spike.js',
    automated: true,
  },
  {
    id: 'NFR-REL-03',
    category: 'reliability',
    description: 'Migration rollback + re-apply produces identical schema',
    validationMethod: 'manual',
    threshold: 'Schema diff = empty',
    scriptPath: 'scripts/migration/rehearse-rollback.sh',
    automated: true,
  },

  // --- Scalability ---
  {
    id: 'NFR-SCALE-01',
    category: 'scalability',
    description: 'System handles 200 concurrent users sustained',
    validationMethod: 'k6',
    threshold: 'Error rate < 3% at 200 VUs for 10 min',
    scriptPath: 'packages/platform-api/test/load/stress.js',
    automated: true,
  },

  // --- Code Quality ---
  {
    id: 'NFR-QUAL-01',
    category: 'reliability',
    description: 'Line coverage >= 80% per package',
    validationMethod: 'coverage',
    threshold: '>= 80% lines per package',
    scriptPath: 'packages/platform-api/test/nfr/validate-coverage.ts',
    automated: true,
  },
];

/**
 * Get checks by category
 */
export function getChecksByCategory(category: NfrCheck['category']): NfrCheck[] {
  return NFR_CHECKLIST.filter((c) => c.category === category);
}

/**
 * Get all automated checks
 */
export function getAutomatedChecks(): NfrCheck[] {
  return NFR_CHECKLIST.filter((c) => c.automated);
}
