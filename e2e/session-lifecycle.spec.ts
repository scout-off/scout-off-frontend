import { test, expect } from '@playwright/test';

const CONTRACT_ID = process.env.E2E_CONTRACT_ID;

test.describe('session lifecycle', () => {
  test('home page loads without wallet', async ({ page }) => {
    // This test runs always — no contract required
    await page.goto('/en');
    await expect(page).toHaveTitle(/ScoutOff/);
    await expect(page.getByRole('main')).toBeVisible();
  });

  test('root path redirects to a locale-prefixed URL', async ({ page }) => {
    // The middleware rewrites / → /en (or the detected locale)
    await page.goto('/');
    await expect(page).toHaveURL(/\/(en|fr|sw)(\/|$)/);
  });

  test.describe('contract-gated flows', () => {
    test.skip(
      !CONTRACT_ID,
      'Requires E2E_CONTRACT_ID — set up local Soroban network or export testnet contract id',
    );

    test('unauthenticated visit to scout dashboard shows the page without crashing', async ({
      page,
    }) => {
      await page.goto('/en/scout');
      // The route must load — not error or redirect to an unexpected place
      await expect(page.getByRole('main')).toBeVisible();
      await expect(page).toHaveURL(/\/en\/scout/);
    });

    test('unauthenticated visit to player dashboard shows the page without crashing', async ({
      page,
    }) => {
      await page.goto('/en/player');
      await expect(page.getByRole('main')).toBeVisible();
      await expect(page).toHaveURL(/\/en\/player/);
    });

    test('locale switcher navigates between languages', async ({ page }) => {
      await page.goto('/en');
      // Switch to French via URL
      await page.goto('/fr');
      await expect(page).toHaveURL(/\/fr(\/|$)/);
      await expect(page.getByRole('main')).toBeVisible();
    });
  });
});
