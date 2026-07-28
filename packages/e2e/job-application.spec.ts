import { test, expect } from '@playwright/test';

test.describe('Job Application Critical Journey', () => {
  test.use({ storageState: '.auth/user.json' });

  test.describe('Browse Jobs', () => {
    test('should display job listing page with available positions', async ({ page }) => {
      await page.goto('/jobs');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      // Job cards or list items should be present
      const jobItems = page.locator('[data-testid="job-card"], [role="article"], .job-listing');
      await expect(jobItems.first()).toBeVisible({ timeout: 10_000 });
    });

    test('should filter jobs by keyword search', async ({ page }) => {
      await page.goto('/jobs');
      const searchInput = page.getByPlaceholder(/search|find/i);
      if (await searchInput.isVisible()) {
        await searchInput.fill('developer');
        await searchInput.press('Enter');
        // Wait for filtered results
        await page.waitForLoadState('networkidle');
      }
    });

    test('should navigate to job detail page', async ({ page }) => {
      await page.goto('/jobs');
      const firstJob = page.locator('[data-testid="job-card"], [role="article"], .job-listing').first();
      await firstJob.click();
      // Should navigate to a detail page
      await page.waitForURL(/\/jobs\/[a-zA-Z0-9-]+/);
      await expect(page.getByRole('heading')).toBeVisible();
    });
  });

  test.describe('Apply for Job', () => {
    test('should show apply button on job detail page', async ({ page }) => {
      await page.goto('/jobs');
      const firstJob = page.locator('[data-testid="job-card"], [role="article"], .job-listing').first();
      await firstJob.click();
      await page.waitForURL(/\/jobs\/[a-zA-Z0-9-]+/);
      await expect(page.getByRole('button', { name: /apply/i })).toBeVisible();
    });

    test('should submit application successfully', async ({ page }) => {
      await page.goto('/jobs');
      const firstJob = page.locator('[data-testid="job-card"], [role="article"], .job-listing').first();
      await firstJob.click();
      await page.waitForURL(/\/jobs\/[a-zA-Z0-9-]+/);

      await page.getByRole('button', { name: /apply/i }).click();

      // Application form or confirmation
      const coverLetterField = page.getByLabel(/cover letter|message/i);
      if (await coverLetterField.isVisible()) {
        await coverLetterField.fill('I am interested in this position and bring relevant experience.');
        await page.getByRole('button', { name: /submit|send/i }).click();
      }

      // Confirm application submitted
      await expect(
        page.getByText(/applied|submitted|success/i)
      ).toBeVisible({ timeout: 10_000 });
    });
  });

  test.describe('Track Application Status', () => {
    test('should display applications list with status', async ({ page }) => {
      await page.goto('/applications');
      await expect(page.getByRole('heading')).toBeVisible();
      // Should show at least one application
      const applicationItems = page.locator('[data-testid="application-item"], .application-card, tr');
      await expect(applicationItems.first()).toBeVisible({ timeout: 10_000 });
    });

    test('should show application status indicator', async ({ page }) => {
      await page.goto('/applications');
      // Status badges or labels
      const statusBadge = page.locator('[data-testid="status-badge"], .status, [role="status"]');
      await expect(statusBadge.first()).toBeVisible({ timeout: 10_000 });
    });
  });
});
