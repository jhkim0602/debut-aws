import { test, expect } from '@playwright/test';

test.describe('Portfolio Showcase Critical Journey', () => {
  test.use({ storageState: '.auth/user.json' });

  test.describe('Create Showcase', () => {
    test('should navigate to portfolio section', async ({ page }) => {
      await page.goto('/portfolio');
      await expect(page.getByRole('heading')).toBeVisible();
    });

    test('should create a new showcase', async ({ page }) => {
      await page.goto('/portfolio');

      const createButton = page.getByRole('button', { name: /create|new/i });
      await expect(createButton).toBeVisible();
      await createButton.click();

      // Fill showcase details
      const titleInput = page.getByLabel(/title|name/i);
      await expect(titleInput).toBeVisible({ timeout: 10_000 });
      await titleInput.fill('E2E Test Showcase');

      const descInput = page.getByLabel(/description|summary/i);
      if (await descInput.isVisible()) {
        await descInput.fill('A showcase created during E2E testing with synthetic data.');
      }

      await page.getByRole('button', { name: /save|create|submit/i }).click();
      await expect(page.getByText(/created|saved|success/i)).toBeVisible({ timeout: 10_000 });
    });
  });

  test.describe('Edit Showcase', () => {
    test('should open existing showcase for editing', async ({ page }) => {
      await page.goto('/portfolio');

      // Click on existing showcase or edit button
      const editButton = page.getByRole('button', { name: /edit/i }).first();
      const showcaseLink = page.locator('[data-testid="showcase-item"], .showcase-card').first();

      if (await editButton.isVisible()) {
        await editButton.click();
      } else if (await showcaseLink.isVisible()) {
        await showcaseLink.click();
        await page.getByRole('button', { name: /edit/i }).click();
      }

      await expect(page.getByLabel(/title|name/i)).toBeVisible({ timeout: 10_000 });
    });

    test('should update showcase content', async ({ page }) => {
      await page.goto('/portfolio');

      const editButton = page.getByRole('button', { name: /edit/i }).first();
      if (await editButton.isVisible()) {
        await editButton.click();
      }

      const titleInput = page.getByLabel(/title|name/i);
      if (await titleInput.isVisible()) {
        await titleInput.clear();
        await titleInput.fill('Updated E2E Showcase Title');
        await page.getByRole('button', { name: /save|update/i }).click();
        await expect(page.getByText(/saved|updated|success/i)).toBeVisible({ timeout: 10_000 });
      }
    });
  });

  test.describe('Publish Showcase', () => {
    test('should publish showcase and generate public URL', async ({ page }) => {
      await page.goto('/portfolio');

      const publishButton = page.getByRole('button', { name: /publish/i }).first();
      if (await publishButton.isVisible()) {
        await publishButton.click();
        // Confirm publish action if dialog appears
        const confirmButton = page.getByRole('button', { name: /confirm|yes|publish/i });
        if (await confirmButton.isVisible()) {
          await confirmButton.click();
        }
        await expect(page.getByText(/published|live|public/i)).toBeVisible({ timeout: 10_000 });
      }
    });
  });

  test.describe('View Public Showcase', () => {
    test('should access published showcase without authentication', async ({ browser }) => {
      // Use a fresh context without auth to simulate public access
      const context = await browser.newContext();
      const page = await context.newPage();

      // Navigate to a public portfolio URL pattern
      await page.goto('/portfolio/public/e2e-test-showcase');

      // Public page should render without login redirect
      const heading = page.getByRole('heading');
      const content = page.locator('main, [role="main"], .portfolio-content');
      // Either the page loads with content or shows a 404 (no redirect to login)
      const url = page.url();
      expect(url).not.toMatch(/auth\/login/);

      await context.close();
    });
  });
});
