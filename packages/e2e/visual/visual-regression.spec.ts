import { test, expect } from '@playwright/test';

/**
 * Visual regression tests capture screenshots at key breakpoints.
 * First run generates baseline images; subsequent runs compare against them.
 *
 * Breakpoints per refined-mockups:
 * - 1280px (desktop)
 * - 1024px (large tablet/small desktop)
 * - 768px (tablet)
 * - 375px (mobile)
 */
const VIEWPORTS = [
  { width: 1280, height: 720, name: 'desktop' },
  { width: 1024, height: 768, name: 'tablet-landscape' },
  { width: 768, height: 1024, name: 'tablet' },
  { width: 375, height: 812, name: 'mobile' },
] as const;

test.describe('Visual Regression — Dashboard', () => {
  test.use({ storageState: '.auth/user.json' });

  for (const viewport of VIEWPORTS) {
    test(`dashboard at ${viewport.name} (${viewport.width}x${viewport.height})`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/dashboard');
      await page.waitForLoadState('networkidle');
      // Allow animations to settle
      await page.waitForTimeout(500);
      await expect(page).toHaveScreenshot(`dashboard-${viewport.name}.png`, {
        fullPage: true,
        maxDiffPixelRatio: 0.001,
      });
    });
  }
});

test.describe('Visual Regression — Job Listing', () => {
  test.use({ storageState: '.auth/user.json' });

  for (const viewport of VIEWPORTS) {
    test(`job listing at ${viewport.name} (${viewport.width}x${viewport.height})`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/jobs');
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(500);
      await expect(page).toHaveScreenshot(`jobs-${viewport.name}.png`, {
        fullPage: true,
        maxDiffPixelRatio: 0.001,
      });
    });
  }
});

test.describe('Visual Regression — Portfolio Showcase', () => {
  test.use({ storageState: '.auth/user.json' });

  for (const viewport of VIEWPORTS) {
    test(`portfolio showcase at ${viewport.name} (${viewport.width}x${viewport.height})`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/portfolio');
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(500);
      await expect(page).toHaveScreenshot(`portfolio-${viewport.name}.png`, {
        fullPage: true,
        maxDiffPixelRatio: 0.001,
      });
    });
  }
});

test.describe('Visual Regression — Profile Edit', () => {
  test.use({ storageState: '.auth/user.json' });

  for (const viewport of VIEWPORTS) {
    test(`profile edit at ${viewport.name} (${viewport.width}x${viewport.height})`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/profile');
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(500);
      await expect(page).toHaveScreenshot(`profile-${viewport.name}.png`, {
        fullPage: true,
        maxDiffPixelRatio: 0.001,
      });
    });
  }
});

test.describe('Visual Regression — Interview Room', () => {
  test.use({ storageState: '.auth/user.json' });

  for (const viewport of VIEWPORTS) {
    test(`interview room at ${viewport.name} (${viewport.width}x${viewport.height})`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/interview');
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(500);
      await expect(page).toHaveScreenshot(`interview-${viewport.name}.png`, {
        fullPage: true,
        maxDiffPixelRatio: 0.001,
      });
    });
  }
});
