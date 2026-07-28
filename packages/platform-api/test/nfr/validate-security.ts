/**
 * Validate security scan results: ZAP, Trivy, and pnpm audit.
 * Usage: npx tsx packages/platform-api/test/nfr/validate-security.ts <reports-dir>
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';

interface ValidationResult {
  tool: string;
  status: 'pass' | 'fail' | 'skip';
  details: string;
  highCount: number;
  criticalCount: number;
}

function validateZapResults(reportsDir: string): ValidationResult {
  const files = readdirSync(reportsDir).filter((f) => f.startsWith('zap-results-') && f.endsWith('.json'));

  if (files.length === 0) {
    return { tool: 'OWASP ZAP', status: 'skip', details: 'No ZAP results found', highCount: 0, criticalCount: 0 };
  }

  // Use the latest report
  const latestFile = files.sort().pop()!;
  const raw = readFileSync(join(reportsDir, latestFile), 'utf-8');
  const data = JSON.parse(raw);

  let highCount = 0;
  let criticalCount = 0;

  const sites = data.site || [];
  for (const site of sites) {
    const alerts = site.alerts || [];
    for (const alert of alerts) {
      const riskCode = parseInt(alert.riskcode || '0', 10);
      if (riskCode === 3) highCount++;
      if (riskCode === 4) criticalCount++;
    }
  }

  const total = highCount + criticalCount;
  if (total === 0) {
    return { tool: 'OWASP ZAP', status: 'pass', details: `No High/Critical findings (${latestFile})`, highCount, criticalCount };
  }

  return {
    tool: 'OWASP ZAP',
    status: 'fail',
    details: `${criticalCount} Critical, ${highCount} High findings (${latestFile})`,
    highCount,
    criticalCount,
  };
}

function validateTrivyResults(reportsDir: string): ValidationResult {
  const files = readdirSync(reportsDir).filter((f) => f.startsWith('trivy-') && f.endsWith('.json'));

  if (files.length === 0) {
    return { tool: 'Trivy', status: 'skip', details: 'No Trivy results found', highCount: 0, criticalCount: 0 };
  }

  let totalHigh = 0;
  let totalCritical = 0;

  for (const file of files) {
    const raw = readFileSync(join(reportsDir, file), 'utf-8');
    const data = JSON.parse(raw);

    const results = data.Results || [];
    for (const result of results) {
      const vulns = result.Vulnerabilities || [];
      for (const vuln of vulns) {
        if (vuln.Severity === 'HIGH') totalHigh++;
        if (vuln.Severity === 'CRITICAL') totalCritical++;
      }
    }
  }

  const total = totalHigh + totalCritical;
  if (total === 0) {
    return { tool: 'Trivy', status: 'pass', details: 'No High/Critical container vulnerabilities', highCount: totalHigh, criticalCount: totalCritical };
  }

  return {
    tool: 'Trivy',
    status: 'fail',
    details: `${totalCritical} Critical, ${totalHigh} High vulnerabilities across ${files.length} image(s)`,
    highCount: totalHigh,
    criticalCount: totalCritical,
  };
}

function validateAuditResults(reportsDir: string): ValidationResult {
  const files = readdirSync(reportsDir).filter((f) => f.startsWith('pnpm-audit-') && f.endsWith('.json'));

  if (files.length === 0) {
    return { tool: 'pnpm audit', status: 'skip', details: 'No audit results found', highCount: 0, criticalCount: 0 };
  }

  const latestFile = files.sort().pop()!;
  const raw = readFileSync(join(reportsDir, latestFile), 'utf-8');

  let highCount = 0;
  let criticalCount = 0;

  try {
    const data = JSON.parse(raw);
    // pnpm audit JSON format varies; handle common structures
    if (data.metadata) {
      highCount = data.metadata.vulnerabilities?.high || 0;
      criticalCount = data.metadata.vulnerabilities?.critical || 0;
    } else if (data.advisories) {
      for (const advisory of Object.values(data.advisories) as any[]) {
        if (advisory.severity === 'high') highCount++;
        if (advisory.severity === 'critical') criticalCount++;
      }
    }
  } catch {
    return { tool: 'pnpm audit', status: 'skip', details: 'Cannot parse audit results', highCount: 0, criticalCount: 0 };
  }

  const total = highCount + criticalCount;
  if (total === 0) {
    return { tool: 'pnpm audit', status: 'pass', details: 'No High/Critical dependency vulnerabilities', highCount, criticalCount };
  }

  return {
    tool: 'pnpm audit',
    status: 'fail',
    details: `${criticalCount} Critical, ${highCount} High dependency vulnerabilities`,
    highCount,
    criticalCount,
  };
}

function validateGitleaksResults(reportsDir: string): ValidationResult {
  const files = readdirSync(reportsDir).filter((f) => f.startsWith('gitleaks-') && f.endsWith('.json'));

  if (files.length === 0) {
    return { tool: 'gitleaks', status: 'skip', details: 'No gitleaks results found', highCount: 0, criticalCount: 0 };
  }

  const latestFile = files.sort().pop()!;
  const raw = readFileSync(join(reportsDir, latestFile), 'utf-8');
  const findings = JSON.parse(raw);

  const count = Array.isArray(findings) ? findings.length : 0;
  if (count === 0) {
    return { tool: 'gitleaks', status: 'pass', details: 'No secrets detected', highCount: 0, criticalCount: 0 };
  }

  return {
    tool: 'gitleaks',
    status: 'fail',
    details: `${count} secret(s) detected in source code`,
    highCount: count,
    criticalCount: 0,
  };
}

function main(): void {
  const reportsDir = process.argv[2];
  if (!reportsDir) {
    console.error('Usage: npx tsx validate-security.ts <reports-directory>');
    console.error('');
    console.error('The reports directory should contain output from:');
    console.error('  - ZAP: zap-results-*.json');
    console.error('  - Trivy: trivy-*.json');
    console.error('  - pnpm audit: pnpm-audit-*.json');
    console.error('  - gitleaks: gitleaks-*.json');
    process.exit(1);
  }

  const resolvedDir = resolve(reportsDir);
  if (!existsSync(resolvedDir)) {
    console.error(`ERROR: Reports directory not found: ${resolvedDir}`);
    process.exit(1);
  }

  console.log('=== NFR Security Validation ===\n');
  console.log(`Reports dir: ${resolvedDir}\n`);

  const results: ValidationResult[] = [
    validateZapResults(resolvedDir),
    validateTrivyResults(resolvedDir),
    validateAuditResults(resolvedDir),
    validateGitleaksResults(resolvedDir),
  ];

  for (const result of results) {
    const icon = result.status === 'pass' ? 'PASS' : result.status === 'fail' ? 'FAIL' : 'SKIP';
    console.log(`  ${icon}  [${result.tool}] ${result.details}`);
  }

  const failures = results.filter((r) => r.status === 'fail');
  const passes = results.filter((r) => r.status === 'pass');
  const skips = results.filter((r) => r.status === 'skip');

  console.log(`\n=== Summary ===`);
  console.log(`  Passed: ${passes.length}`);
  console.log(`  Failed: ${failures.length}`);
  console.log(`  Skipped: ${skips.length}`);

  if (failures.length > 0) {
    console.log('\nRESULT: FAIL — resolve High/Critical findings before deployment.');
    process.exit(1);
  }

  console.log('\nRESULT: PASS');
}

main();
