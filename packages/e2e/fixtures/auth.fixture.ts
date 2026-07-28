import { test as base, type Page } from '@playwright/test';
import path from 'path';

/** Synthetic test user credentials — never real data. */
export const TEST_USER = {
  email: 'e2e-user@test.synthetic.local',
  password: 'SyntheticPass123!',
  name: 'E2E Test User',
};

const STORAGE_STATE_PATH = path.join(__dirname, '../.auth/user.json');

/**
 * Authenticate once and reuse storage state across tests.
 * This fixture runs beforeAll to establish a shared session cookie.
 */
async function authenticate(page: Page): Promise<void> {
  await page.goto('/auth/login');
  await page.getByLabel('Email').fill(TEST_USER.email);
  await page.getByLabel('Password').fill(TEST_USER.password);
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  // Wait for redirect to dashboard after successful login
  await page.waitForURL('**/dashboard**', { timeout: 15_000 });
}

/**
 * Setup fixture that creates authenticated storage state.
 * Run as a project dependency or in globalSetup.
 */
export async function globalAuthSetup(page: Page): Promise<void> {
  await authenticate(page);
  await page.context().storageState({ path: STORAGE_STATE_PATH });
}

/**
 * Extended test fixture with authenticated page.
 */
export const test = base.extend<{ authenticatedPage: Page }>({
  authenticatedPage: async ({ browser }, use) => {
    const context = await browser.newContext({
      storageState: STORAGE_STATE_PATH,
    });
    const page = await context.newPage();
    await use(page);
    await context.close();
  },
});

export { expect } from '@playwright/test';
export { STORAGE_STATE_PATH };
