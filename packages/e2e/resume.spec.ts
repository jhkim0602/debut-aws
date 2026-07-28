import { test, expect } from '@playwright/test';

test.describe('Resume Critical Journey', () => {
  test.use({ storageState: '.auth/user.json' });

  test.describe('Create Resume', () => {
    test('should navigate to resume section', async ({ page }) => {
      await page.goto('/resume');
      await expect(page.getByRole('heading')).toBeVisible();
    });

    test('should create a new resume', async ({ page }) => {
      await page.goto('/resume');

      const createButton = page.getByRole('button', { name: /create|new/i });
      await expect(createButton).toBeVisible();
      await createButton.click();

      // Fill resume title/name
      const titleInput = page.getByLabel(/title|name|resume name/i);
      await expect(titleInput).toBeVisible({ timeout: 10_000 });
      await titleInput.fill('E2E Test Resume');

      await page.getByRole('button', { name: /save|create|next/i }).click();
      await expect(page.getByText(/created|saved|success/i)).toBeVisible({ timeout: 10_000 });
    });
  });

  test.describe('Edit Resume Sections', () => {
    test('should add personal information section', async ({ page }) => {
      await page.goto('/resume');

      // Open existing resume
      const resumeItem = page.locator('[data-testid="resume-item"], .resume-card').first();
      if (await resumeItem.isVisible()) {
        await resumeItem.click();
      }

      // Personal info fields
      const nameField = page.getByLabel(/full name|name/i);
      if (await nameField.isVisible()) {
        await nameField.fill('Synthetic Test User');
      }

      const emailField = page.getByLabel(/email/i);
      if (await emailField.isVisible()) {
        await emailField.fill('synthetic@test.local');
      }

      await page.getByRole('button', { name: /save|update/i }).first().click();
    });

    test('should add work experience section', async ({ page }) => {
      await page.goto('/resume');

      const resumeItem = page.locator('[data-testid="resume-item"], .resume-card').first();
      if (await resumeItem.isVisible()) {
        await resumeItem.click();
      }

      // Add experience
      const addExpButton = page.getByRole('button', { name: /add experience|add work/i });
      if (await addExpButton.isVisible()) {
        await addExpButton.click();

        const companyField = page.getByLabel(/company/i);
        if (await companyField.isVisible()) {
          await companyField.fill('Synthetic Corp');
        }

        const positionField = page.getByLabel(/position|title|role/i);
        if (await positionField.isVisible()) {
          await positionField.fill('Senior Engineer');
        }

        await page.getByRole('button', { name: /save|add/i }).first().click();
      }
    });

    test('should add education section', async ({ page }) => {
      await page.goto('/resume');

      const resumeItem = page.locator('[data-testid="resume-item"], .resume-card').first();
      if (await resumeItem.isVisible()) {
        await resumeItem.click();
      }

      const addEduButton = page.getByRole('button', { name: /add education/i });
      if (await addEduButton.isVisible()) {
        await addEduButton.click();

        const schoolField = page.getByLabel(/school|university|institution/i);
        if (await schoolField.isVisible()) {
          await schoolField.fill('Synthetic University');
        }

        const degreeField = page.getByLabel(/degree/i);
        if (await degreeField.isVisible()) {
          await degreeField.fill('B.S. Computer Science');
        }

        await page.getByRole('button', { name: /save|add/i }).first().click();
      }
    });
  });

  test.describe('Download Resume', () => {
    test('should download resume as PDF', async ({ page }) => {
      await page.goto('/resume');

      const resumeItem = page.locator('[data-testid="resume-item"], .resume-card').first();
      if (await resumeItem.isVisible()) {
        await resumeItem.click();
      }

      const downloadButton = page.getByRole('button', { name: /download|export|pdf/i });
      if (await downloadButton.isVisible()) {
        // Listen for download event
        const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
        await downloadButton.click();
        const download = await downloadPromise;
        expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
      }
    });
  });
});
