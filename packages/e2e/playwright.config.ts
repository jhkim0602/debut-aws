import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright configuration for AWS Debut E2E tests.
 *
 * Chromium runs in the candidate gate (every PR).
 * Firefox and WebKit run only in the validation window (pre-deployment).
 */
export default defineConfig({
  testDir: '.',
  testMatch: ['**/*.spec.ts'],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI
    ? [['html', { open: 'never' }], ['junit', { outputFile: 'test-results/results.xml' }]]
    : [['html', { open: 'on-failure' }]],
  timeout: 60_000,
  expect: {
    timeout: 10_000,
    toHaveScreenshot: {
      maxDiffPixelRatio: 0.001, // 0.1% threshold
    },
  },
  use: {
    baseURL: process.env.BASE_URL || 'http://localhost:3000',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    // Candidate gate: Chromium only
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    // Validation window: Firefox
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
    // Validation window: WebKit
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
  ],
  webServer: process.env.CI
    ? undefined
    : {
        command: 'pnpm --filter @aws-debut/web-shell dev',
        url: 'http://localhost:3000',
        reuseExistingServer: true,
        timeout: 120_000,
      },
});
