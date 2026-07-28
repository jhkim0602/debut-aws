import { chromium, type FullConfig } from '@playwright/test';
import { globalAuthSetup } from './fixtures/auth.fixture';
import fs from 'fs';
import path from 'path';

/**
 * Global setup: authenticates a test user and saves storage state
 * for reuse across all test files that need an authenticated session.
 */
async function globalSetup(_config: FullConfig): Promise<void> {
  const authDir = path.join(__dirname, '.auth');
  if (!fs.existsSync(authDir)) {
    fs.mkdirSync(authDir, { recursive: true });
  }

  const browser = await chromium.launch();
  const page = await browser.newPage();

  try {
    await globalAuthSetup(page);
  } finally {
    await browser.close();
  }
}

export default globalSetup;
