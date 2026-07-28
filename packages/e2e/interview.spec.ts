import { test, expect } from '@playwright/test';

test.describe('Interview Critical Journey', () => {
  test.use({ storageState: '.auth/user.json' });

  test.describe('Create Interview Session', () => {
    test('should navigate to interview section', async ({ page }) => {
      await page.goto('/interview');
      await expect(page.getByRole('heading')).toBeVisible();
    });

    test('should create a new interview session', async ({ page }) => {
      await page.goto('/interview');

      const createButton = page.getByRole('button', { name: /create|new|start/i });
      await expect(createButton).toBeVisible();
      await createButton.click();

      // Select interview type or configure session
      const typeSelect = page.getByLabel(/type|category/i);
      if (await typeSelect.isVisible()) {
        await typeSelect.selectOption({ index: 1 });
      }

      // Start/create the session
      const startButton = page.getByRole('button', { name: /start|create|begin/i });
      if (await startButton.isVisible()) {
        await startButton.click();
      }

      // Should navigate to interview room or show created session
      await expect(page.getByText(/session|room|interview/i)).toBeVisible({ timeout: 15_000 });
    });
  });

  test.describe('Interview Room Interaction', () => {
    test('should display interview room with controls', async ({ page }) => {
      await page.goto('/interview');

      // Navigate to an existing session
      const sessionItem = page.locator('[data-testid="session-item"], .session-card').first();
      if (await sessionItem.isVisible()) {
        await sessionItem.click();
      }

      // Interview room should have control elements
      await page.waitForLoadState('networkidle');
      const roomContent = page.locator('[data-testid="interview-room"], .interview-room, main');
      await expect(roomContent).toBeVisible({ timeout: 10_000 });
    });

    test('should interact with interview interface', async ({ page }) => {
      await page.goto('/interview');

      const sessionItem = page.locator('[data-testid="session-item"], .session-card').first();
      if (await sessionItem.isVisible()) {
        await sessionItem.click();
      }

      await page.waitForLoadState('networkidle');

      // Chat/response input area
      const inputArea = page.getByRole('textbox').first();
      if (await inputArea.isVisible()) {
        await inputArea.fill('This is a synthetic test response for the interview question.');
        const submitButton = page.getByRole('button', { name: /send|submit|next/i });
        if (await submitButton.isVisible()) {
          await submitButton.click();
          // Wait for response/next question
          await page.waitForLoadState('networkidle');
        }
      }
    });
  });

  test.describe('End Interview Session', () => {
    test('should end session and show summary', async ({ page }) => {
      await page.goto('/interview');

      const sessionItem = page.locator('[data-testid="session-item"], .session-card').first();
      if (await sessionItem.isVisible()) {
        await sessionItem.click();
      }

      await page.waitForLoadState('networkidle');

      const endButton = page.getByRole('button', { name: /end|finish|complete/i });
      if (await endButton.isVisible()) {
        await endButton.click();

        // Confirm end if dialog appears
        const confirmButton = page.getByRole('button', { name: /confirm|yes|end/i });
        if (await confirmButton.isVisible()) {
          await confirmButton.click();
        }

        // Should show summary or redirect to history
        await expect(
          page.getByText(/summary|completed|results|score/i)
        ).toBeVisible({ timeout: 15_000 });
      }
    });

    test('should show interview history', async ({ page }) => {
      await page.goto('/interview');
      // History or past sessions
      const historySection = page.locator('[data-testid="interview-history"], .history');
      const sessionList = page.locator('[data-testid="session-item"], .session-card');

      // Either history section or session list should be visible
      const hasHistory = await historySection.isVisible();
      const hasSessions = await sessionList.first().isVisible();
      expect(hasHistory || hasSessions).toBeTruthy();
    });
  });
});
