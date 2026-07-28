/**
 * Validate LCOV coverage reports against 80% line coverage floor per package.
 * Usage: npx tsx packages/platform-api/test/nfr/validate-coverage.ts [workspace-root]
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, join, basename } from 'node:path';

interface PackageCoverage {
  name: string;
  lines: { found: number; hit: number };
  percentage: number;
}

const COVERAGE_FLOOR = 80; // 80% line coverage per package

const PACKAGES_TO_CHECK = [
  'platform-api',
  'web-shell',
  'data-contracts',
  'workspace-server',
  'infra',
];

function parseLcov(lcovPath: string): { found: number; hit: number } {
  const content = readFileSync(lcovPath, 'utf-8');
  let totalFound = 0;
  let totalHit = 0;

  for (const line of content.split('\n')) {
    if (line.startsWith('LF:')) {
      totalFound += parseInt(line.slice(3), 10);
    } else if (line.startsWith('LH:')) {
      totalHit += parseInt(line.slice(3), 10);
    }
  }

  return { found: totalFound, hit: totalHit };
}

function findCoverageFile(packageDir: string): string | null {
  // Common LCOV output locations
  const candidates = [
    join(packageDir, 'coverage', 'lcov.info'),
    join(packageDir, 'coverage', 'lcov-report', 'lcov.info'),
    join(packageDir, '.coverage', 'lcov.info'),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function main(): void {
  const workspaceRoot = resolve(process.argv[2] || '.');
  const packagesDir = join(workspaceRoot, 'packages');

  console.log('=== NFR Coverage Validation ===\n');
  console.log(`Workspace: ${workspaceRoot}`);
  console.log(`Floor: ${COVERAGE_FLOOR}% per package\n`);

  const results: PackageCoverage[] = [];
  let passed = 0;
  let failed = 0;
  let skipped = 0;

  for (const pkg of PACKAGES_TO_CHECK) {
    const pkgDir = join(packagesDir, pkg);

    if (!existsSync(pkgDir)) {
      console.log(`  SKIP  ${pkg} — package directory not found`);
      skipped++;
      continue;
    }

    const lcovPath = findCoverageFile(pkgDir);
    if (!lcovPath) {
      console.log(`  SKIP  ${pkg} — no coverage report (run tests with --coverage first)`);
      skipped++;
      continue;
    }

    const { found, hit } = parseLcov(lcovPath);
    const percentage = found > 0 ? (hit / found) * 100 : 0;

    results.push({ name: pkg, lines: { found, hit }, percentage });

    if (percentage >= COVERAGE_FLOOR) {
      console.log(`  PASS  ${pkg}: ${percentage.toFixed(1)}% (${hit}/${found} lines)`);
      passed++;
    } else {
      console.log(`  FAIL  ${pkg}: ${percentage.toFixed(1)}% < ${COVERAGE_FLOOR}% (${hit}/${found} lines)`);
      failed++;
    }
  }

  // Overall workspace coverage
  const totalFound = results.reduce((sum, r) => sum + r.lines.found, 0);
  const totalHit = results.reduce((sum, r) => sum + r.lines.hit, 0);
  const overallPct = totalFound > 0 ? (totalHit / totalFound) * 100 : 0;

  console.log(`\n=== Summary ===`);
  console.log(`  Passed: ${passed}`);
  console.log(`  Failed: ${failed}`);
  console.log(`  Skipped: ${skipped}`);
  console.log(`  Overall: ${overallPct.toFixed(1)}% (${totalHit}/${totalFound} lines)`);

  if (failed > 0) {
    console.log(`\nRESULT: FAIL — ${failed} package(s) below ${COVERAGE_FLOOR}% coverage floor.`);
    process.exit(1);
  }

  if (passed === 0 && skipped > 0) {
    console.log('\nRESULT: SKIP — no coverage reports found. Run tests with --coverage first.');
    process.exit(0);
  }

  console.log('\nRESULT: PASS');
}

main();
