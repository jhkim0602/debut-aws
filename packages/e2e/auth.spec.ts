import { test, expect } from '@playwright/test';
import { TEST_USER } from './fixtures/auth.fixture';

test.describe('Authentication Critical Journey', () => {
  test.describe('Login Flow', () => {
    test('should display login page with email and password fields', async ({ page }) => {
      await page.goto('/auth/login');
      await expect(page.getByLabel('Email')).toBeVisible();
      await expect(page.getByLabel('Password')).toBeVisible();
      await expect(page.getByRole('button', { name: /sign in|log in/i })).toBeVisible();
    });

    test('should reject invalid credentials with error message', async ({ page }) => {
      await page.goto('/auth/login');
      await page.getByLabel('Email').fill('invalid@example.com');
      await page.getByLabel('Password').fill('WrongPassword123!');
      await page.getByRole('button', { name: /sign in|log in/i }).click();
      await expect(page.getByText(/invalid|incorrect|failed/i)).toBeVisible({ timeout: 10_000 });
    });

    test('should login successfully and redirect to dashboard', async ({ page }) => {
      await page.goto('/auth/login');
      await page.getByLabel('Email').fill(TEST_USER.email);
      await page.getByLabel('Password').fill(TEST_USER.password);
      await page.getByRole('button', { name: /sign in|log in/i }).click();
      await page.waitForURL('**/dashboard**', { timeout: 15_000 });
      await expect(page).toHaveURL(/dashboard/);
    });
  });

  test.describe('Authenticated Navigation', () => {
    test.use({ storageState: '.auth/user.json' });

    test('should access dashboard when authenticated', async ({ page }) => {
      await page.goto('/dashboard');
      await expect(page).toHaveURL(/dashboard/);
      // Dashboard should show user greeting or nav elements
      await expect(page.getByRole('navigation')).toBeVisible();
    });

    test('should navigate to profile page', async ({ page }) => {
      await page.goto('/dashboard');
      await page.getByRole('link', { name: /profile/i }).click();
      await page.waitForURL('**/profile**');
      await expect(page).toHaveURL(/profile/);
      await expect(page.getByText(TEST_USER.name)).toBeVisible();
    });

    test('should display user profile information', async ({ page }) => {
      await page.goto('/profile');
      await expect(page.getByText(TEST_USER.email)).toBeVisible();
    });
  });

  test.describe('Logout Flow', () => {
    test.use({ storageState: '.auth/user.json' });

    test('should logout and redirect to login page', async ({ page }) => {
      await page.goto('/dashboard');
      // Find and click logout — may be in a dropdown or nav
      const logoutButton = page.getByRole('button', { name: /log ?out|sign ?out/i });
      const logoutLink = page.getByRole('link', { name: /log ?out|sign ?out/i });

      if (await logoutButton.isVisible()) {
        await logoutButton.click();
      } else if (await logoutLink.isVisible()) {
        await logoutLink.click();
      } else {
        // Try user menu dropdown first
        const userMenu = page.getByRole('button', { name: /menu|account|avatar/i });
        if (await userMenu.isVisible()) {
          await userMenu.click();
          await page.getByRole('menuitem', { name: /log ?out|sign ?out/i }).click();
        }
      }

      await page.waitForURL('**/auth/login**', { timeout: 15_000 });
      await expect(page).toHaveURL(/auth\/login/);
    });

    test('should not access protected routes after logout', async ({ page, context }) => {
      // Clear storage state to simulate logged-out user
      await context.clearCookies();
      await page.goto('/dashboard');
      // Should redirect to login
      await page.waitForURL('**/auth/login**', { timeout: 15_000 });
      await expect(page).toHaveURL(/auth\/login/);
    });
  });
});
